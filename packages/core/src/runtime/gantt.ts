/**
 * Gantt model builder.
 *
 * A `gantt` reads tidy rows of `{ task, start, end, group?, progress? }` and lays
 * one bar per row along a shared time (or numeric) axis, in one lane per distinct
 * task. Rows whose start/end are missing, invalid or reversed are skipped and
 * counted — never reordered or invented — and a row whose end equals its start
 * is a milestone. Like the waterfall / histogram builders it resolves a synthetic
 * vertical `base` {@link CartesianModel}: x is the time axis and y the task lanes,
 * so the shared chrome (`drawAxesUnderlay` / `drawOverlay`, annotations) renders
 * time gridlines, tick labels, task names in the left gutter, titles and the
 * group legend unchanged. `drawGantt` paints the lanes, bars and milestones.
 */

import type { Datum, Rect } from '../types';
import type { ThemeTokens } from '../theme';
import type { Annotation, BarSpec, GanttSpec, LegendConfig, LegendPosition } from '../spec/types';
import { accessor, inferType, toDate, toKey, toNumber } from '../util/data';
import { ticks as numericTicks, timeTicks } from '../ticks';
import { linearScale, timeScale, type ContinuousScale } from '../scales';
import { formatDate, formatNumber, formatValue, prettyDate } from '../format';
import { computeFrame, NO_PADDING, type Frame, type LegendItem } from '../layout';
import { fontString, measureText } from '../render/text';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import { ordinalColorScale, rgbaToCss } from '../color';
import { resolvePalette } from './categories';
import type { BuildOptions, CartesianModel, ResolvedSeries, Tick, XModel, YModel } from './cartesian';

/** Whether the shared axis measures dates (epoch ms) or abstract numeric units. */
export type GanttScaleKind = 'time' | 'linear';

export interface GanttGroup {
  key: string;
  label: string;
  raw: unknown;
  color: string;
}

/** One drawable row: a bar from `start` to `end`, or a milestone when they are equal. */
export interface GanttTask {
  /** Lane identity (the canonical task key). */
  key: string;
  /** Raw task value, published by click selections. */
  raw: unknown;
  label: string;
  /** Epoch milliseconds on a time axis, numeric units on a linear one. */
  start: number;
  end: number;
  milestone: boolean;
  groupKey?: string;
  groupLabel?: string;
  groupRaw?: unknown;
  color: string;
  /** Completed fraction, clamped to 0..1; absent when not encoded or unusable. */
  progress?: number;
  sourceIndex: number;
  row: Datum;
  /** Lane index after sorting (top to bottom). */
  lane: number;
  /** Bar rect, or the milestone diamond's bounding box, in pixels. */
  rect: Rect;
}

export interface GanttLane {
  key: string;
  raw: unknown;
  label: string;
  index: number;
  top: number;
  height: number;
  center: number;
  tasks: GanttTask[];
}

export interface GanttModel {
  spec: GanttSpec;
  tokens: ThemeTokens;
  frame: Frame;
  plot: Rect;
  kind: GanttScaleKind;
  /** Drawable rows in data order. */
  tasks: GanttTask[];
  lanes: GanttLane[];
  /** Groups present among drawable rows, in color-domain order. */
  groups: GanttGroup[];
  grouped: boolean;
  /** Axis domain (the data extent, snapped out to nearby ticks). */
  domain: [number, number];
  /** The drawable rows' own extent (plus annotated instants). */
  extent: [number, number];
  xScale: ContinuousScale;
  laneHeight: number;
  barHeight: number;
  milestoneRadius: number;
  cornerRadius: number;
  showLabels: boolean;
  /** Task names are drawn in the left gutter (so bar labels show details instead). */
  laneAxis: boolean;
  /** Input rows that could not be drawn (missing / invalid / reversed bounds). */
  skipped: number;
  base: CartesianModel;
  sketch: ResolvedSketch | null;
}

export interface GanttBuildOptions extends BuildOptions {
  /** Unfiltered rows, so group colors stay stable while a cross-filter subsets the data. */
  colorSource?: readonly Datum[];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const YEAR = 365 * DAY;
/** Very short tasks still draw a visible sliver. */
const MIN_BAR_WIDTH = 3;
const MAX_BAR_HEIGHT = 26;
const MAX_MILESTONE_RADIUS = 11;

function isFiniteNumber(value: number): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function labelFor(value: unknown): string {
  if (value == null || value === '') return '(blank)';
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? formatDate(value, '%b %e, %Y') : String(value);
  return String(value);
}

function titleInput(spec: GanttSpec): { text?: string; subtitle?: string; align?: 'left' | 'center' | 'right' } | undefined {
  if (typeof spec.title === 'string') return { text: spec.title };
  if (spec.title) return { text: spec.title.text, subtitle: spec.title.subtitle, align: spec.title.align };
  return undefined;
}

/**
 * A quantitative start/end (declared, or inferred from numeric values) selects a
 * linear axis of abstract units; everything else is a time axis.
 */
export function ganttScaleKind(spec: GanttSpec, data: readonly Datum[]): GanttScaleKind {
  const { start, end } = spec.encoding;
  const declared = start.type ?? end.type;
  if (declared === 'quantitative') return 'linear';
  if (declared === 'temporal') return 'time';
  const inferred = inferType(data, start.field);
  if (inferred === 'quantitative') return 'linear';
  if (inferred === 'temporal') return 'time';
  return inferType(data, end.field) === 'quantitative' ? 'linear' : 'time';
}

/** Parse a start/end/annotation value onto the axis (NaN when unusable). */
export function ganttValue(kind: GanttScaleKind, value: unknown): number {
  if (kind === 'linear') return toNumber(value);
  const date = toDate(value);
  return date ? date.getTime() : NaN;
}

interface ParsedRows {
  tasks: GanttTask[];
  skipped: number;
}

function parseRows(spec: GanttSpec, data: readonly Datum[], kind: GanttScaleKind): ParsedRows {
  const enc = spec.encoding;
  const readTask = accessor(enc.task.field);
  const readStart = accessor(enc.start.field);
  const readEnd = accessor(enc.end.field);
  const readGroup = enc.group ? accessor(enc.group.field) : null;
  const readProgress = enc.progress ? accessor(enc.progress.field) : null;
  const tasks: GanttTask[] = [];
  let skipped = 0;
  data.forEach((row, sourceIndex) => {
    const start = ganttValue(kind, readStart(row));
    const end = ganttValue(kind, readEnd(row));
    // Missing or reversed bounds are an unresolved data decision: the row is
    // disclosed as unrepresented, never swapped, clipped or given a duration.
    if (!isFiniteNumber(start) || !isFiniteNumber(end) || end < start) {
      skipped++;
      return;
    }
    const raw = readTask(row);
    const groupRaw = readGroup ? readGroup(row) : undefined;
    const progressValue = readProgress ? toNumber(readProgress(row)) : NaN;
    tasks.push({
      key: toKey(raw),
      raw,
      label: labelFor(raw),
      start,
      end,
      milestone: end === start,
      groupKey: readGroup ? toKey(groupRaw) : undefined,
      groupLabel: readGroup ? labelFor(groupRaw) : undefined,
      groupRaw,
      color: '',
      progress: isFiniteNumber(progressValue) ? clamp(progressValue, 0, 1) : undefined,
      sourceIndex,
      row,
      lane: 0,
      rect: { x: 0, y: 0, width: 0, height: 0 },
    });
  });
  return { tasks, skipped };
}

interface LaneOrder {
  key: string;
  raw: unknown;
  label: string;
  first: number;
  minStart: number;
  minEnd: number;
  total: number;
  tasks: GanttTask[];
}

/** One lane per distinct task, ordered by `sort` (ties keep first-seen order). */
function orderLanes(tasks: readonly GanttTask[], sort: GanttSpec['sort']): LaneOrder[] {
  const byKey = new Map<string, LaneOrder>();
  const lanes: LaneOrder[] = [];
  tasks.forEach((task, index) => {
    let lane = byKey.get(task.key);
    if (!lane) {
      lane = { key: task.key, raw: task.raw, label: task.label, first: index, minStart: task.start, minEnd: task.end, total: 0, tasks: [] };
      byKey.set(task.key, lane);
      lanes.push(lane);
    }
    lane.minStart = Math.min(lane.minStart, task.start);
    lane.minEnd = Math.min(lane.minEnd, task.end);
    lane.total += task.end - task.start;
    lane.tasks.push(task);
  });
  const metric: Record<string, ((lane: LaneOrder) => number) | undefined> = {
    start: (lane) => lane.minStart,
    end: (lane) => lane.minEnd,
    duration: (lane) => -lane.total,
  };
  const by = sort ? metric[sort] : undefined;
  return by ? lanes.slice().sort((a, b) => by(a) - by(b) || a.first - b.first) : lanes;
}

interface GroupResolution {
  groups: GanttGroup[];
  colorOf: (key: string) => string;
  grouped: boolean;
  /** Bars without a group: an explicit palette's first color, else the theme accent. */
  plain: string;
  /** Ungrouped milestones read as key dates in the theme's ink. */
  plainMilestone: string;
}

function resolveGroups(spec: GanttSpec, tokens: ThemeTokens, tasks: readonly GanttTask[], colorSource: readonly Datum[]): GroupResolution {
  const palette = resolvePalette(spec.palette, tokens);
  const plain = spec.palette !== undefined && palette.length > 0 ? palette[0] : tokens.color.accent;
  const groupDef = spec.encoding.group;
  if (!groupDef) return { groups: [], colorOf: () => plain, grouped: false, plain, plainMilestone: tokens.color.text };
  // Colors follow an explicit domain, then the unfiltered rows' first-seen order,
  // so a group keeps its color while cross-filters subset the plan.
  const explicit = groupDef.scale?.domain;
  const order = new Map<string, number>();
  const note = (key: string) => {
    if (!order.has(key)) order.set(key, order.size);
  };
  if (Array.isArray(explicit)) for (const value of explicit) note(toKey(value));
  const read = accessor(groupDef.field);
  for (const row of colorSource) note(toKey(read(row)));
  for (const task of tasks) note(task.groupKey!);
  const scale = ordinalColorScale({ domain: [...order.keys()], palette });
  const cache = new Map<string, string>();
  const colorOf = (key: string): string => {
    let color = cache.get(key);
    if (!color) cache.set(key, (color = rgbaToCss(scale.map(key))));
    return color;
  };
  const present = new Map<string, GanttGroup>();
  for (const task of tasks) {
    const key = task.groupKey!;
    if (!present.has(key)) present.set(key, { key, label: task.groupLabel!, raw: task.groupRaw, color: colorOf(key) });
  }
  const groups = [...present.values()].sort((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));
  return { groups, colorOf, grouped: true, plain, plainMilestone: tokens.color.text };
}

function legendShown(spec: GanttSpec, count: number): boolean {
  const cfg = spec.legend;
  if (cfg === false) return false;
  if (typeof cfg === 'object' && cfg.show === false) return false;
  return count > 1;
}

/** Values the annotations place on the time axis, so a deadline past the plan stays in view. */
function annotationValues(spec: GanttSpec, kind: GanttScaleKind): number[] {
  const list = Array.isArray(spec.annotations) ? spec.annotations : [];
  const out: number[] = [];
  const add = (value: unknown) => {
    const n = ganttValue(kind, value);
    if (isFiniteNumber(n)) out.push(n);
  };
  for (const ann of list as Annotation[]) {
    if (!ann || typeof ann !== 'object') continue;
    if (ann.type === 'point') add(ann.x);
    else if (ann.axis === 'x') {
      if (ann.value !== undefined) add(ann.value);
      if (ann.from !== undefined) add(ann.from);
      if (ann.to !== undefined) add(ann.to);
    }
  }
  return out;
}

function explicitDomain(spec: GanttSpec, kind: GanttScaleKind): [number, number] | null {
  const domain = spec.encoding.start.scale?.domain ?? spec.encoding.end.scale?.domain;
  if (!Array.isArray(domain) || domain.length !== 2) return null;
  const lo = ganttValue(kind, domain[0]);
  const hi = ganttValue(kind, domain[1]);
  return isFiniteNumber(lo) && isFiniteNumber(hi) && hi > lo ? [lo, hi] : null;
}

/** The data extent (plus annotated instants), widened when it is a single instant. */
function dataExtent(spec: GanttSpec, kind: GanttScaleKind, tasks: readonly GanttTask[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const task of tasks) {
    lo = Math.min(lo, task.start);
    hi = Math.max(hi, task.end);
  }
  if (tasks.length > 0) {
    for (const value of annotationValues(spec, kind)) {
      lo = Math.min(lo, value);
      hi = Math.max(hi, value);
    }
  }
  if (!isFiniteNumber(lo) || !isFiniteNumber(hi)) return kind === 'time' ? [0, DAY] : [0, 1];
  if (!isFiniteNumber(hi - lo)) return [lo, hi];
  if (hi === lo) {
    const pad = kind === 'time' ? DAY : Math.abs(lo) > 0 ? Math.abs(lo) * 0.1 : 1;
    return [lo - pad, hi + pad];
  }
  return [lo, hi];
}

function rawTicks(kind: GanttScaleKind, lo: number, hi: number, count: number): number[] {
  return kind === 'time' ? timeTicks(lo, hi, count) : numericTicks(lo, hi, count);
}

interface AxisTicks {
  domain: [number, number];
  values: number[];
}

/**
 * Ticks for the extent and the domain they imply: the extent snaps out to the
 * neighbouring ticks when that adds little empty time, so the axis usually
 * starts and ends on a labelled boundary. The domain and the ticks come from one
 * interval choice, so a snapped edge never shifts the tick step.
 */
function axisTicks(spec: GanttSpec, kind: GanttScaleKind, extent: [number, number], explicit: [number, number] | null, count: number): AxisTicks {
  const [lo, hi] = explicit ?? extent;
  const values = rawTicks(kind, lo, hi, count).filter(isFiniteNumber);
  const userTicks = spec.axes?.x?.tickValues;
  // Explicit ticks parse like the data (ISO strings or Dates on a time axis); if none are usable, keep the automatic ones.
  const parsed = Array.isArray(userTicks)
    ? userTicks.map((v) => ganttValue(kind, v)).filter(isFiniteNumber).sort((a, b) => a - b)
    : [];
  const ticks = parsed.length > 0 ? parsed : values;
  if (explicit) return { domain: explicit, values: ticks };
  const span = hi - lo;
  if (!(span > 0) || !isFiniteNumber(span) || values.length < 2) return { domain: [lo, hi], values: ticks };
  const first = values[0];
  const last = values[values.length - 1];
  return {
    domain: [
      first <= lo && lo - first <= span * 0.08 ? first : lo,
      last >= hi && last - hi <= span * 0.08 ? last : hi,
    ],
    values: ticks,
  };
}

function tickCountFor(spec: GanttSpec, width: number): number {
  const explicit = spec.axes?.x?.ticks;
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit >= 1) return Math.round(explicit);
  return clamp(Math.round(width / 80), 2, 10);
}

/**
 * Room for labelled time-axis rules and bands: their labels sit in a strip at
 * the top (or bottom) of the plot, so lanes start below it and the label never
 * covers a bar or its text.
 */
function annotationStrips(spec: GanttSpec, tokens: ThemeTokens, height: number): { top: number; bottom: number } {
  const list = Array.isArray(spec.annotations) ? spec.annotations : [];
  const strip = Math.ceil(tokens.font.size.small * 1.2 + 6);
  let top = 0;
  let bottom = 0;
  for (const ann of list as Annotation[]) {
    if (!ann || typeof ann !== 'object' || !ann.label || ann.type === 'point' || ann.axis !== 'x') continue;
    const position = ann.labelPosition ?? 'end';
    if (position === 'end') top = strip;
    else if (position === 'start') bottom = strip;
  }
  return height >= (top + bottom) * 3 ? { top, bottom } : { top: 0, bottom: 0 };
}

/**
 * Multi-scale time tick labels: years for yearly steps, month names with the
 * year where it changes, day dates for daily/weekly steps, and clock times with
 * the date at midnight for intraday steps.
 */
export function ganttTimeTickLabels(values: readonly number[], format?: string): string[] {
  if (format) return values.map((value) => formatValue(value, format));
  let step = Infinity;
  for (let i = 1; i < values.length; i++) step = Math.min(step, Math.abs(values[i] - values[i - 1]));
  if (!Number.isFinite(step)) step = DAY;
  return values.map((value, i) => {
    const date = new Date(value);
    if (step >= YEAR * 0.9) return formatDate(date, '%Y');
    if (step >= 27 * DAY) return i === 0 || date.getMonth() === 0 ? formatDate(date, '%b %Y') : formatDate(date, '%b');
    if (step >= DAY * 0.9) return formatDate(date, '%b %e');
    const midnight = date.getHours() === 0 && date.getMinutes() === 0;
    if (midnight) return formatDate(date, '%b %e');
    return i === 0 ? formatDate(date, '%b %e %H:%M') : formatDate(date, '%H:%M');
  });
}

function linearTickLabels(values: readonly number[], format?: string): string[] {
  return values.map((value) => (format ? formatValue(value, format) : formatNumber(value, ',')));
}

function axisFormat(spec: GanttSpec): string | undefined {
  return spec.axes?.x?.format ?? spec.encoding.start.format;
}

function tickLabels(spec: GanttSpec, kind: GanttScaleKind, values: readonly number[]): string[] {
  return kind === 'time' ? ganttTimeTickLabels(values, axisFormat(spec)) : linearTickLabels(values, axisFormat(spec));
}

interface FrameInputs {
  laneLabels: string[];
  legendItems: LegendItem[];
  legendPosition: LegendPosition | null;
}

function ganttFrame(spec: GanttSpec, tokens: ThemeTokens, opts: BuildOptions, xLabels: string[], inputs: FrameInputs, position?: LegendPosition): Frame {
  const axes = spec.axes;
  const legendAt = position ?? inputs.legendPosition;
  return computeFrame({
    width: Math.max(0, opts.width),
    height: Math.max(0, opts.height),
    originX: opts.originX,
    originY: opts.originY,
    titleGap: opts.titleGap,
    minimumPlotSize: opts.minimumPlotSize,
    padding: { ...NO_PADDING, ...spec.padding },
    font: tokens.font,
    title: titleInput(spec),
    legend: legendAt && inputs.legendItems.length > 0 ? { items: inputs.legendItems, position: legendAt } : undefined,
    xAxis: {
      show: axes?.x?.show !== false,
      labels: axes?.x?.labels === false ? [] : xLabels,
      title: axes?.x?.title,
      edgeAnchored: true,
    },
    yAxis: {
      show: axes?.y?.show !== false,
      labels: axes?.y?.labels === false ? [] : inputs.laneLabels,
      title: axes?.y?.title ?? spec.encoding.task.title,
    },
  });
}

/**
 * Pick the legend side. An explicit position wins; otherwise a short legend
 * prefers the top band (keeping the time axis wide) and a long one the right
 * gutter, falling back to whichever side shows every group.
 */
function chooseLegendFrame(spec: GanttSpec, tokens: ThemeTokens, opts: BuildOptions, xLabels: string[], inputs: FrameInputs): Frame {
  if (!inputs.legendPosition || inputs.legendItems.length === 0) return ganttFrame(spec, tokens, opts, xLabels, inputs);
  const explicit = typeof spec.legend === 'object' ? (spec.legend as LegendConfig).position : undefined;
  if (explicit) return ganttFrame(spec, tokens, opts, xLabels, inputs, explicit);
  const order: LegendPosition[] = inputs.legendItems.length > 8 ? ['right', 'top'] : ['top', 'right'];
  let best: Frame | null = null;
  for (const position of order) {
    const frame = ganttFrame(spec, tokens, opts, xLabels, inputs, position);
    const complete = frame.legendOverflow === 0 && !frame.dropped.includes('legend');
    if (complete) return frame;
    if (!best || hiddenGroups(frame, inputs) < hiddenGroups(best, inputs)) best = frame;
  }
  return best!;
}

function hiddenGroups(frame: Frame, inputs: FrameInputs): number {
  return frame.dropped.includes('legend') ? inputs.legendItems.length : frame.legendOverflow;
}

function placeTasks(tasks: GanttTask[], lanes: GanttLane[], xScale: ContinuousScale, plot: Rect, barHeight: number, radius: number): void {
  const right = plot.x + plot.width;
  for (const task of tasks) {
    const lane = lanes[task.lane];
    const x0 = xScale.map(task.start);
    if (task.milestone) {
      task.rect = { x: x0 - radius, y: lane.center - radius, width: radius * 2, height: radius * 2 };
      continue;
    }
    const x1 = xScale.map(task.end);
    let width = x1 - x0;
    let x = x0;
    if (width < MIN_BAR_WIDTH) {
      width = MIN_BAR_WIDTH;
      // Keep a widened sliver inside the plot rather than letting it hang off the edge.
      if (x + width > right && x <= right) x = Math.max(plot.x, right - width);
    }
    task.rect = { x, y: lane.center - barHeight / 2, width, height: barHeight };
  }
}

function finiteRect(rect: Rect): boolean {
  return isFiniteNumber(rect.x) && isFiniteNumber(rect.y) && isFiniteNumber(rect.width) && isFiniteNumber(rect.height) &&
    isFiniteNumber(rect.x + rect.width) && isFiniteNumber(rect.y + rect.height);
}

/** Font size of a mark's label: small type once lanes (milestones) or bars are roomy. */
export function ganttLabelSize(tokens: ThemeTokens, extent: number): number {
  return extent >= 18 ? tokens.font.size.small : tokens.font.size.tiny;
}

/** First index whose value is ≥ `value` in ascending `values`. */
export function lowerBound(values: readonly number[], value: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Spans up to this many pixels wide are found by a binary search; the few wider ones are scanned. */
const NARROW_SPAN = 128;

/** One lane's marks as pixel spans, indexed by left edge for "is anything in (lo, hi)?" queries. */
class LaneSpans {
  private readonly lefts: number[] = [];
  private readonly rights: number[] = [];
  private readonly owners: GanttTask[] = [];
  private reach = 0;
  private readonly wide: Array<{ left: number; right: number; task: GanttTask }> = [];

  constructor(tasks: readonly GanttTask[], xScale: ContinuousScale, radius: number) {
    const narrow: Array<{ left: number; right: number; task: GanttTask }> = [];
    for (const task of tasks) {
      const pad = task.milestone ? radius : 0;
      const left = xScale.map(task.start) - pad;
      const right = xScale.map(task.end) + pad;
      // A span without finite edges can never block a label.
      if (!isFiniteNumber(left) || !isFiniteNumber(right)) continue;
      (right - left <= NARROW_SPAN ? narrow : this.wide).push({ left, right, task });
    }
    narrow.sort((a, b) => a.left - b.left);
    for (const span of narrow) {
      this.lefts.push(span.left);
      this.rights.push(span.right);
      this.owners.push(span.task);
      this.reach = Math.max(this.reach, span.right - span.left);
    }
  }

  /** Whether a mark other than `self` overlaps the open interval (lo, hi). */
  hits(lo: number, hi: number, self: GanttTask): boolean {
    if (this.wide.some((span) => span.task !== self && span.left < hi && span.right > lo)) return true;
    for (let i = lowerBound(this.lefts, lo - this.reach); i < this.lefts.length && this.lefts[i] < hi; i++) {
      if (this.rights[i] > lo && this.owners[i] !== self) return true;
    }
    return false;
  }
}

/**
 * Extra right inset so a milestone near the end of the plan keeps its label
 * beside it: needed only when the label would run off the plot on the right and
 * cannot sit on the left either (the plot edge, or another mark of its lane).
 */
function milestoneLabelRoom(
  tasks: readonly GanttTask[],
  xScale: ContinuousScale,
  plot: Rect,
  radius: number,
  laneHeight: number,
  tokens: ThemeTokens,
  textOf: (task: GanttTask) => string,
): number {
  const size = ganttLabelSize(tokens, laneHeight);
  if (laneHeight < size * 1.2 + 1) return 0;
  const font = fontString(size, tokens.font.family, tokens.font.weight.medium);
  const right = plot.x + plot.width;
  const members = new Map<string, GanttTask[]>();
  for (const task of tasks) {
    const lane = members.get(task.key);
    if (lane) lane.push(task);
    else members.set(task.key, [task]);
  }
  // Indexed lazily: only lanes with a milestone that would overflow are ever queried.
  const lanes = new Map<string, LaneSpans>();
  const spansOf = (key: string): LaneSpans => {
    let spans = lanes.get(key);
    if (!spans) lanes.set(key, (spans = new LaneSpans(members.get(key) ?? [], xScale, radius)));
    return spans;
  };
  let need = 0;
  for (const task of tasks) {
    if (!task.milestone) continue;
    const x = xScale.map(task.start);
    const text = textOf(task);
    if (!isFiniteNumber(x) || !text) continue;
    const width = measureText(text, font).width;
    const overflow = x + radius + 4 + width + 2 - right;
    if (overflow <= need) continue;
    const leftEdge = x - radius - 4 - width;
    const leftFree = leftEdge >= plot.x + 1 && !spansOf(task.key).hits(leftEdge - 1, x - radius - 3, task);
    if (!leftFree) need = overflow;
  }
  return need;
}

function buildXModel(spec: GanttSpec, kind: GanttScaleKind, xScale: ContinuousScale): XModel {
  return {
    kind,
    field: spec.encoding.start.field,
    type: kind === 'time' ? 'temporal' : 'quantitative',
    continuous: xScale,
    bandwidth: 0,
    pixel: (value) => {
      const n = ganttValue(kind, value);
      if (!isFiniteNumber(n)) return undefined;
      const px = xScale.map(n);
      return isFiniteNumber(px) ? px : undefined;
    },
  };
}

function buildYModel(spec: GanttSpec, lanes: readonly GanttLane[], area: { y: number; height: number }, plot: Rect): YModel {
  const centers = new Map(lanes.map((lane) => [lane.key, lane.center]));
  const scale = linearScale({ domain: [0, Math.max(1, lanes.length)], range: [area.y, area.y + area.height] });
  return {
    field: spec.encoding.task.field,
    scale,
    baseline: plot.y + plot.height,
    // Lanes are keyed by task: a task (string, number or date) lands on its lane center.
    pixel: (value) => centers.get(toKey(value)) ?? NaN,
  };
}

function baseSpec(spec: GanttSpec, data: Datum[]): BarSpec {
  const axes = spec.axes;
  return {
    type: 'bar',
    data,
    encoding: {
      x: { field: spec.encoding.start.field },
      y: { field: spec.encoding.task.field, title: spec.encoding.task.title },
    },
    // Lanes carry their own separators; horizontal gridlines at lane centers would strike through bars.
    axes: { ...axes, x: { ...axes?.x }, y: { ...axes?.y, grid: false } },
    title: spec.title,
    padding: spec.padding,
    legend: spec.legend,
    tooltip: spec.tooltip,
    background: spec.background,
    annotations: spec.annotations,
  };
}

/**
 * Build a {@link GanttModel} from a {@link GanttSpec}. Pure: depends only on the
 * spec, theme tokens and target size (plus the optional unfiltered color source).
 */
export function buildGanttModel(spec: GanttSpec, tokens: ThemeTokens, opts: GanttBuildOptions): GanttModel {
  const data = (Array.isArray(spec.data) ? spec.data : []) as Datum[];
  const sketch = resolveSketch(spec);
  const kind = ganttScaleKind(spec, data);
  const { tasks: parsed, skipped: invalid } = parseRows(spec, data, kind);
  const laneOrder = orderLanes(parsed, spec.sort);
  const groupInfo = resolveGroups(spec, tokens, parsed, opts.colorSource ?? data);
  for (const task of parsed) {
    task.color = groupInfo.grouped ? groupInfo.colorOf(task.groupKey!) : task.milestone ? groupInfo.plainMilestone : groupInfo.plain;
  }

  const explicit = explicitDomain(spec, kind);
  const extent = explicit ?? dataExtent(spec, kind, parsed);
  const legendItems: LegendItem[] = legendShown(spec, groupInfo.groups.length)
    ? groupInfo.groups.map((group) => ({ label: group.label, color: group.color, symbol: 'square' }))
    : [];
  const inputs: FrameInputs = {
    laneLabels: laneOrder.map((lane) => lane.label),
    legendItems,
    legendPosition: legendItems.length > 0 ? 'top' : null,
  };

  // Two passes: estimate the tick density from the container, then refine it
  // from the plot width the frame actually leaves for the time axis.
  let count = tickCountFor(spec, Math.max(0, opts.width) * 0.75);
  let axis = axisTicks(spec, kind, extent, explicit, count);
  let frame = chooseLegendFrame(spec, tokens, opts, tickLabels(spec, kind, axis.values), inputs);
  const refined = tickCountFor(spec, frame.plot.width);
  if (refined !== count) {
    count = refined;
    axis = axisTicks(spec, kind, extent, explicit, count);
    frame = chooseLegendFrame(spec, tokens, opts, tickLabels(spec, kind, axis.values), inputs);
  }
  const { domain } = axis;
  const plot = frame.plot;

  const laneCount = Math.max(1, laneOrder.length);
  const strips = annotationStrips(spec, tokens, plot.height);
  const laneArea = { y: plot.y + strips.top, height: Math.max(0, plot.height - strips.top - strips.bottom) };
  const laneHeight = laneArea.height / laneCount;
  const barHeight = laneHeight >= 6 ? Math.min(laneHeight * 0.62, MAX_BAR_HEIGHT) : laneHeight * 0.8;
  const milestoneRadius = Math.max(2, Math.min(barHeight * 0.62, laneHeight * 0.46, MAX_MILESTONE_RADIUS));
  const lanes: GanttLane[] = laneOrder.map((lane, index) => {
    const top = laneArea.y + index * laneHeight;
    return { key: lane.key, raw: lane.raw, label: lane.label, index, top, height: laneHeight, center: top + laneHeight / 2, tasks: lane.tasks };
  });
  for (const lane of lanes) for (const task of lane.tasks) task.lane = lane.index;

  const laneAxis = spec.axes?.y?.show !== false && spec.axes?.y?.labels !== false;
  const showLabels = spec.labels !== false;
  // Inset the range so milestone diamonds and bar ends at the extremes stay inside
  // the plot, and widen the right inset when a late milestone's label needs room.
  const inset = Math.min(milestoneRadius + 3, plot.width * 0.08);
  const scaleWith = (right: number): ContinuousScale => {
    const range: [number, number] = [plot.x + inset, plot.x + plot.width - right];
    return kind === 'time' ? timeScale({ domain, range }) : linearScale({ domain, range });
  };
  let xScale = scaleWith(inset);
  if (showLabels) {
    const room = milestoneLabelRoom(parsed, xScale, plot, milestoneRadius, laneHeight, tokens,
      (task) => ganttLabelText({ laneAxis, kind, spec, extent }, task));
    if (room > 0) xScale = scaleWith(Math.min(inset + room, Math.max(inset, plot.width * 0.3)));
  }
  placeTasks(parsed, lanes, xScale, plot, barHeight, milestoneRadius);
  const tasks = parsed.filter((task) => finiteRect(task.rect));
  const skipped = invalid + (parsed.length - tasks.length);

  const labels = tickLabels(spec, kind, axis.values);
  const xTicks: Tick[] = [];
  axis.values.forEach((value, i) => {
    const pos = xScale.map(value);
    if (isFiniteNumber(pos) && pos >= plot.x - 0.5 && pos <= plot.x + plot.width + 0.5) xTicks.push({ value, pos, label: labels[i] });
  });
  const yTicks: Tick[] = lanes.map((lane) => ({ value: lane.key, pos: lane.center, label: lane.label }));
  const shownGroups = frame.legendItems ? groupInfo.groups.slice(0, frame.legendItems.length) : [];
  const groupRows = new Map<string, Datum[]>();
  for (const task of tasks) {
    if (task.groupKey === undefined) continue;
    const list = groupRows.get(task.groupKey);
    if (list) list.push(task.row);
    else groupRows.set(task.groupKey, [task.row]);
  }
  const series: ResolvedSeries[] = shownGroups.map((group) => ({
    key: group.key,
    label: group.label,
    color: group.color,
    value: group.raw,
    rows: groupRows.get(group.key) ?? [],
  }));

  const base: CartesianModel = {
    spec: baseSpec(spec, data),
    tokens,
    frame,
    plot,
    x: buildXModel(spec, kind, xScale),
    y: buildYModel(spec, lanes, laneArea, plot),
    series,
    seriesField: spec.encoding.group?.field,
    stacked: false,
    orientation: 'vertical',
    project: (c, v) => ({ x: c, y: v }),
    xTicks,
    yTicks,
    colorOf: (key) => groupInfo.colorOf(key),
    colorDomain: groupInfo.groups.map((group) => group.key),
    sketch,
  };

  return {
    spec,
    tokens,
    frame,
    plot,
    kind,
    tasks,
    lanes,
    groups: groupInfo.groups,
    grouped: groupInfo.grouped,
    domain,
    extent,
    xScale,
    laneHeight,
    barHeight,
    milestoneRadius,
    cornerRadius: Math.max(0, spec.cornerRadius ?? 3),
    showLabels,
    laneAxis,
    skipped,
    base,
    sketch,
  };
}

/* ------------------------------------------------------------------ */
/* Formatting shared by labels and tooltips                            */
/* ------------------------------------------------------------------ */

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function plural(value: number, unit: string): string {
  return `${formatNumber(value, ',')} ${unit}${value === 1 ? '' : 's'}`;
}

/** Whether `end` falls at the same local wall-clock time on the calendar day after `start`. */
function isNextCalendarDay(start: number, end: number): boolean {
  const a = new Date(start);
  const b = new Date(end);
  if (a.getHours() !== b.getHours() || a.getMinutes() !== b.getMinutes() || a.getSeconds() !== b.getSeconds() || a.getMilliseconds() !== b.getMilliseconds()) return false;
  const next = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 1);
  return b.getFullYear() === next.getFullYear() && b.getMonth() === next.getMonth() && b.getDate() === next.getDate();
}

/** A task's length: `{ short: '18d', long: '18 days' }` on a time axis, units otherwise. */
export function ganttDuration(model: Pick<GanttModel, 'kind' | 'spec'>, task: Pick<GanttTask, 'start' | 'end'>): { short: string; long: string } {
  const span = task.end - task.start;
  if (model.kind === 'linear') {
    const text = formatValue(span, model.spec.encoding.end.format ?? model.spec.encoding.start.format ?? ',');
    return { short: text, long: text };
  }
  if (span < HOUR) {
    const minutes = round1(span / MINUTE);
    return { short: `${formatNumber(minutes, ',')}m`, long: `${formatNumber(minutes, ',')} min` };
  }
  if (span < DAY) {
    // A calendar day that loses an hour to daylight saving is still one day.
    if (isNextCalendarDay(task.start, task.end)) return { short: '1d', long: plural(1, 'day') };
    const hours = round1(span / HOUR);
    return { short: `${formatNumber(hours, ',')}h`, long: plural(hours, 'hour') };
  }
  if (span < YEAR) {
    const exact = span / DAY;
    // Whole calendar days stay whole across a daylight-saving shift.
    const days = Math.abs(exact - Math.round(exact)) < 0.05 ? Math.round(exact) : round1(exact);
    return { short: `${formatNumber(days, ',')}d`, long: plural(days, 'day') };
  }
  const years = round1(span / (365.25 * DAY));
  return { short: `${formatNumber(years, ',')}y`, long: plural(years, 'year') };
}

/** A full instant for tooltips (`Jan 2, 2024`, or a formatted number on a linear axis). */
export function ganttInstant(model: Pick<GanttModel, 'kind' | 'spec'>, value: number, which: 'start' | 'end'): string {
  const def = which === 'start' ? model.spec.encoding.start : model.spec.encoding.end;
  const format = def.format ?? (which === 'end' ? model.spec.encoding.start.format : undefined);
  if (model.kind === 'linear') return format ? formatValue(value, format) : formatNumber(value, ',');
  return format ? formatValue(value, format) : prettyDate(value);
}

/**
 * A compact instant for milestone labels: `Mar 20` (with the year only when a
 * long plan crosses one), plus the clock time when it is not midnight — or just
 * the time within a plan of a day or two.
 */
export function ganttShortInstant(model: Pick<GanttModel, 'kind' | 'spec' | 'extent'>, value: number): string {
  const format = model.spec.encoding.start.format;
  if (model.kind === 'linear') return format ? formatValue(value, format) : formatNumber(value, ',');
  if (format) return formatValue(value, format);
  const date = new Date(value);
  const [lo, hi] = model.extent;
  const span = hi - lo;
  const midnight = date.getHours() === 0 && date.getMinutes() === 0;
  if (!midnight && span <= 2 * DAY) return formatDate(date, '%H:%M');
  const crossesYears = span > 31 * DAY && new Date(lo).getFullYear() !== new Date(hi).getFullYear();
  const day = crossesYears ? '%b %e, %Y' : '%b %e';
  return midnight ? formatDate(date, day) : formatDate(date, `${day} %H:%M`);
}

/**
 * The text a mark carries. Beside a task axis the gutter already names the lane,
 * so a bar shows its completed share (or its duration) and a milestone its date;
 * without one, every lane is named on its bars.
 */
export function ganttLabelText(
  model: Pick<GanttModel, 'laneAxis' | 'kind' | 'spec' | 'extent'>,
  task: Pick<GanttTask, 'label' | 'milestone' | 'start' | 'end' | 'progress'>,
): string {
  if (!model.laneAxis) return task.label;
  if (task.milestone) return ganttShortInstant(model, task.start);
  if (task.progress !== undefined) return `${Math.round(task.progress * 100)}%`;
  return ganttDuration(model, task).short;
}
