import { sequential, sequentialColorScale, rgbaToCss } from '../color';
import { formatValue } from '../format';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { roundedRect } from '../shape';
import { resolveSketch } from '../spec/sketch';
import type { CalendarHeatmapSpec, ChartSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, extentOf, sumField, toDate, toNumber } from '../util/data';
import type { InteractionModel } from '../interaction/types';
import type { RenderContext } from './index';
import { addOverlayText, drawTitleBlock } from './chrome';
import { rowAlpha } from './emphasis';
import { drawCellBoundary } from './boundary';
import { drawNoData } from './noData';
import { lerp, lerpRect, mixFill, morphInput, morphKeyed, rampAt, stashMorphFrame, type MorphPlan, type RampFill } from './morphFrame';

const DAY_MS = 86_400_000;
const GAP = 2;
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface CalendarDayValue {
  isoDate: string;
  date: Date;
  value: number;
  row?: Datum;
  rawDate?: unknown;
  sourceRows?: number;
}

export interface CalendarGridCell {
  isoDate: string;
  date: Date;
  week: number;
  weekday: number;
  value?: number;
  row?: Datum;
  rawDate?: unknown;
  present: boolean;
}

export interface CalendarGrid {
  start: Date;
  end: Date;
  minDay: Date;
  maxDay: Date;
  weeks: number;
  cells: CalendarGridCell[];
  byIsoDate: Map<string, CalendarGridCell>;
}

interface LaidOutCell extends CalendarGridCell {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function isoDay(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function daySerial(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
}

function diffDays(a: Date, b: Date): number {
  return Math.round(daySerial(a) - daySerial(b));
}

function addDays(date: Date, days: number): Date {
  const d = startOfLocalDay(date);
  d.setDate(d.getDate() + days);
  return d;
}

function drawRoundedCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  ctx.beginPath();
  roundedRect(ctx, x, y, w, h, radius);
  ctx.fill();
}

function normalizeDays(
  days: ReadonlyMap<string, number> | readonly CalendarDayValue[],
): CalendarDayValue[] {
  if (Array.isArray(days)) {
    return days
      .filter((d) => Number.isFinite(d.value) && toDate(d.date) !== null)
      .map((d) => ({
        isoDate: isoDay(d.date),
        date: startOfLocalDay(d.date),
        value: d.value,
        row: d.row,
        rawDate: d.rawDate,
      }));
  }
  const out: CalendarDayValue[] = [];
  const dayMap = days as ReadonlyMap<string, number>;
  for (const [isoDate, value] of dayMap) {
    const date = toDate(isoDate);
    if (!date || !Number.isFinite(value)) continue;
    out.push({ isoDate: isoDay(date), date: startOfLocalDay(date), value });
  }
  return out;
}

export function buildCalendarGrid(
  days: ReadonlyMap<string, number> | readonly CalendarDayValue[],
): CalendarGrid {
  const values = normalizeDays(days).sort((a, b) => daySerial(a.date) - daySerial(b.date));
  if (values.length === 0) {
    const today = startOfLocalDay(new Date(0));
    return {
      start: today,
      end: today,
      minDay: today,
      maxDay: today,
      weeks: 0,
      cells: [],
      byIsoDate: new Map(),
    };
  }

  const minDay = values[0].date;
  const maxDay = values[values.length - 1].date;
  const start = addDays(minDay, -minDay.getDay());
  const end = addDays(maxDay, 6 - maxDay.getDay());
  const weeks = Math.floor(diffDays(end, start) / 7) + 1;
  const byValue = new Map(values.map((d) => [d.isoDate, { value: d.value, row: d.row, rawDate: d.rawDate }]));
  const cells: CalendarGridCell[] = [];
  const byIsoDate = new Map<string, CalendarGridCell>();

  for (let d = start; diffDays(end, d) >= 0; d = addDays(d, 1)) {
    const isoDate = isoDay(d);
    const dayValue = byValue.get(isoDate);
    const cell: CalendarGridCell = {
      isoDate,
      date: d,
      week: Math.floor(diffDays(d, start) / 7),
      weekday: d.getDay(),
      value: dayValue?.value,
      row: dayValue?.row,
      rawDate: dayValue?.rawDate,
      present: dayValue !== undefined,
    };
    cells.push(cell);
    byIsoDate.set(isoDate, cell);
  }

  return { start, end, minDay, maxDay, weeks, cells, byIsoDate };
}

function collectDays(spec: CalendarHeatmapSpec): CalendarDayValue[] {
  const readDate = accessor(spec.encoding.date.field);
  const readColor = accessor(spec.encoding.color.field);
  const totals = new Map<string, { date: Date; rows: Datum[] }>();

  for (const row of spec.data ?? []) {
    const rawDate = readDate(row as Datum);
    const date = toDate(rawDate);
    const value = toNumber(readColor(row as Datum));
    if (!date || !Number.isFinite(value)) continue;
    const day = startOfLocalDay(date);
    const isoDate = isoDay(day);
    const current = totals.get(isoDate);
    if (current) current.rows.push(row);
    else totals.set(isoDate, { date: day, rows: [row] });
  }

  const days: CalendarDayValue[] = [];
  for (const [isoDate, { date, rows }] of totals) {
    const value = sumField(rows, spec.encoding.color.field);
    if (Number.isFinite(value))
      days.push({ isoDate, date, value, row: rows[0], rawDate: readDate(rows[0] as Datum), sourceRows: rows.length });
  }
  return days;
}

function monthAnchors(grid: CalendarGrid): { label: string; week: number }[] {
  const seen = new Set<string>();
  const out: { label: string; week: number }[] = [];
  for (let d = grid.minDay; diffDays(grid.maxDay, d) >= 0; d = addDays(d, 1)) {
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: MONTH_LABELS[d.getMonth()], week: Math.floor(diffDays(d, grid.start) / 7) });
  }
  return out;
}

function humanDate(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

interface CalendarLayout {
  labelSize: number;
  labelFont: string;
  leftGutter: number;
  anchors: { label: string; week: number }[];
  monthWidths: number[];
  labelLineHeight: number;
  labelHeight: number;
  cellW: number;
  cellH: number;
  stepX: number;
  stepY: number;
  gridRect: Rect;
  staggerMonths: boolean;
}

function buildCalendarLayout(grid: CalendarGrid, content: Rect, tokens: ThemeTokens): CalendarLayout | null {
  const labelSize = tokens.font.size.tiny;
  const labelFont = fontString(labelSize, tokens.font.family, tokens.font.weight.normal);
  const leftGutter = Math.ceil(
    Math.max(...['Mon', 'Wed', 'Fri'].map((d) => measureText(d, labelFont).width)) +
      tokens.spacing.sm,
  );
  const anchors = monthAnchors(grid);
  const monthWidths = anchors.map((anchor) => measureText(anchor.label, labelFont).width);
  const labelLineHeight = Math.ceil(labelSize * 1.2) + 2;
  let labelHeight = Math.ceil(labelSize * 1.7) + 2;
  const availableW = Math.max(0, content.width - leftGutter);
  // Fill the container on both axes. Cells prefer to be square, but may stretch
  // (up to MAX_ASPECT:1) toward the roomier axis so a year of days uses the whole
  // extent instead of a thin centered band. No fixed cap — size scales with the card.
  const MAX_ASPECT = 1.75;
  const rawW = (availableW - GAP * Math.max(0, grid.weeks - 1)) / grid.weeks;
  const firstRawH = (Math.max(0, content.height - labelHeight) - GAP * 6) / 7;
  const firstStepX = Math.floor(Math.max(1, Math.min(rawW, firstRawH * MAX_ASPECT))) + GAP;
  const staggerMonths = anchors.some(
    (anchor, i) =>
      i > 0 && (anchor.week - anchors[i - 1].week) * firstStepX < monthWidths[i - 1] + 3,
  );
  if (staggerMonths) labelHeight += labelLineHeight;
  const availableH = Math.max(0, content.height - labelHeight);
  const rawH = (availableH - GAP * 6) / 7;
  const cellW = Math.floor(Math.max(1, Math.min(rawW, rawH * MAX_ASPECT)));
  const weekdayMinH = Math.ceil((labelSize * 1.2) / 2) - GAP;
  const cellH = Math.floor(Math.max(1, Math.min(rawH, Math.max(weekdayMinH, rawW * MAX_ASPECT))));

  if (!Number.isFinite(cellW) || !Number.isFinite(cellH) || cellW <= 0 || cellH <= 0) {
    return null;
  }

  const stepX = cellW + GAP;
  const stepY = cellH + GAP;
  const gridW = grid.weeks * cellW + Math.max(0, grid.weeks - 1) * GAP;
  const gridH = 7 * cellH + 6 * GAP;
  // Center the block in any leftover space so the labels + grid sit balanced.
  const vpad = Math.max(0, (availableH - gridH) / 2);
  const hpad = Math.max(0, (availableW - gridW) / 2);
  const gridRect: Rect = {
    x: content.x + leftGutter + hpad,
    y: content.y + labelHeight + vpad,
    width: gridW,
    height: gridH,
  };
  return { labelSize, labelFont, leftGutter, anchors, monthWidths, labelLineHeight,
    labelHeight, cellW, cellH, stepX, stepY, gridRect, staggerMonths };
}

/** A day as drawn, keyed by date so an update can carry it to its new color and place. */
interface CalendarMorphCell extends RampFill {
  key: string;
  rect: Rect;
  radius: number;
  /** Whether the day has a value (the rest pad out the grid's weeks). */
  present: boolean;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for days arriving or leaving mid-morph. */
  alpha: number;
}

const CALENDAR_MORPH: MorphPlan<CalendarMorphCell> = {
  lerp: (a, b, t) => ({
    key: b.key,
    rect: lerpRect(a.rect, b.rect, t),
    radius: lerp(a.radius, b.radius, t),
    present: b.present,
    ...mixFill(a, b, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => ({ ...b, alpha: t }),
  exit: (a, t) => ({ ...a, alpha: a.alpha * (1 - t) }),
};

function layoutCalendarCells(
  grid: CalendarGrid,
  layout: CalendarLayout,
  color: { cscale: ReturnType<typeof sequentialColorScale>; domain: [number, number]; scheme: string },
  tokens: ThemeTokens,
  dateField: string,
  emphasis: RenderContext['emphasis'] | null,
): { cells: CalendarMorphCell[]; byPosition: Map<string, LaidOutCell> } {
  const byPosition = new Map<string, LaidOutCell>();
  const radius = Math.min(3, tokens.radius.sm, Math.min(layout.cellW, layout.cellH) / 3);
  const cells = grid.cells.map((c): CalendarMorphCell => {
    const x = layout.gridRect.x + c.week * layout.stepX;
    const y = layout.gridRect.y + c.weekday * layout.stepY;
    const value = c.present ? c.value : undefined;
    const fill = value !== undefined ? rgbaToCss(color.cscale.map(value)) : tokens.color.surface;
    byPosition.set(`${c.week},${c.weekday}`, { ...c, x, y, w: layout.cellW, h: layout.cellH, fill });
    const emph = c.present ? rowAlpha(emphasis, c.row ?? { [dateField]: c.rawDate ?? c.isoDate }) : 1;
    const rect = { x, y, width: layout.cellW, height: layout.cellH };
    const ramp = value !== undefined ? { scheme: color.scheme, at: rampAt(color.domain, value) } : undefined;
    return { key: c.isoDate, rect, radius, fill, present: c.present, ramp, emph, alpha: 1 };
  });
  return { cells, byPosition };
}

/** Paint day cells at their highlight × fade alpha. */
function paintCalendarCells(
  surface: Surface,
  cells: readonly CalendarMorphCell[],
  tokens: ThemeTokens,
  pen: RoughPen | null,
): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  for (const cell of cells) {
    const { x, y, width, height } = cell.rect;
    const alpha = cell.emph * cell.alpha;
    ctx.globalAlpha = alpha;
    if (pen) {
      pen.rect(x, y, width, height, {
        fill: cell.fill,
        fillStyle: 'solid',
      });
    } else {
      ctx.fillStyle = cell.fill;
      drawRoundedCell(ctx, x, y, width, height, cell.radius);
    }
    const boundary = drawCellBoundary(ctx, x, y, width, height, cell.radius, tokens, alpha, pen);
    if (cell.present)
      surface.evidence?.mark(
        'cell',
        x,
        y,
        width,
        height,
        cell.fill,
        alpha,
        undefined,
        1,
        undefined,
        alpha < 1,
        boundary,
      );
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

/** No grid to draw: days on screen fade out, and a later update fades its days in. */
function drawLeavingDays(surface: Surface, tokens: ThemeTokens, context?: RenderContext): void {
  const morph = morphInput<CalendarMorphCell[]>(context);
  const leaving = morph ? morphKeyed(morph.from, [], morph.t, CALENDAR_MORPH).exits : [];
  stashMorphFrame(surface, 'calendarHeatmap', leaving);
  if (leaving.length) paintCalendarCells(surface, leaving, tokens, null);
}

function drawCalendarLabels(surface: Surface, tokens: ThemeTokens, content: Rect, layout: CalendarLayout): void {
  const rowEnds = Array.from({ length: layout.staggerMonths ? 2 : 1 }, () => -Infinity);
  layout.anchors.forEach((m, i) => {
    const width = layout.monthWidths[i] + 1;
    const left = Math.max(
      content.x,
      Math.min(layout.gridRect.x + m.week * layout.stepX, content.x + content.width - width),
    );
    const row = rowEnds.findIndex((end) => left >= end + 2);
    if (row < 0) {
      surface.labels?.omit({
        role: 'axis-label',
        reason: 'collision',
        required: true,
        example: m.label,
        path: '/encoding/date',
      });
      return;
    }
    rowEnds[row] = left + width;
    addOverlayText(surface, tokens, {
      left,
      top: layout.gridRect.y - layout.labelHeight + row * layout.labelLineHeight,
      width,
      text: m.label,
      color: tokens.color.textMuted,
      size: layout.labelSize,
      role: 'axis-label',
      path: '/encoding/date',
    });
  });

  for (const weekday of [1, 3, 5]) {
    addOverlayText(surface, tokens, {
      left: content.x,
      top: layout.gridRect.y + weekday * layout.stepY + layout.cellH / 2,
      width: Math.max(0, layout.leftGutter - tokens.spacing.xs),
      text: WEEKDAY_LABELS[weekday],
      color: tokens.color.textMuted,
      size: layout.labelSize,
      align: 'right',
      transform: 'translateY(-50%)',
      role: 'axis-label',
      path: '/encoding/date',
    });
  }
}

function buildCalendarInteraction(
  cal: CalendarHeatmapSpec,
  layout: CalendarLayout,
  byPosition: ReadonlyMap<string, LaidOutCell>,
): InteractionModel {
  const colorLabel = cal.encoding.color.title ?? cal.encoding.color.field;
  const hitCell = (px: number, py: number): LaidOutCell | null => {
    const { gridRect, stepX, stepY, cellW, cellH } = layout;
    if (px < gridRect.x || py < gridRect.y || px > gridRect.x + gridRect.width || py > gridRect.y + gridRect.height)
      return null;
    const week = Math.floor((px - gridRect.x) / stepX);
    const weekday = Math.floor((py - gridRect.y) / stepY);
    const x = gridRect.x + week * stepX;
    const y = gridRect.y + weekday * stepY;
    if (week < 0 || weekday < 0 || weekday > 6 || px > x + cellW || py > y + cellH)
      return null;
    const match = byPosition.get(`${week},${weekday}`);
    return match?.present ? match : null;
  };

  return {
    region: layout.gridRect,
    hitTest: (px, py) => {
      const c = hitCell(px, py);
      if (!c || c.value === undefined) return null;
      return {
        key: c.isoDate,
        anchorX: px,
        anchorY: py,
        content: {
          title: humanDate(c.date),
          rows: [
            {
              swatch: c.fill,
              label: colorLabel,
              value: formatValue(c.value, cal.encoding.color.format),
            },
          ],
        },
      };
    },
    pick: (px, py) => {
      const c = hitCell(px, py);
      if (!c) return null;
      return { kind: 'point', fields: [cal.encoding.date.field], tuples: [[c.rawDate ?? c.isoDate]] };
    },
  };
}

export function drawCalendarHeatmap(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  surface.evidence?.data(0, 'aggregate');
  const cal = spec as CalendarHeatmapSpec;
  const ctx = surface.marks.ctx;
  const emphasis = context?.emphasis ?? null;
  const dateField = cal.encoding.date.field;
  const content = drawTitleBlock(surface, tokens, size, cal.title);
  const days = collectDays(cal);
  const grid = buildCalendarGrid(days);

  if (days.length === 0 || content.width <= 0 || content.height <= 0) {
    drawLeavingDays(surface, tokens, context);
    drawNoData(surface, tokens, content, 'No data', 'aggregate');
    return;
  }

  const layout = buildCalendarLayout(grid, content, tokens);
  if (!layout) {
    drawLeavingDays(surface, tokens, context);
    drawNoData(surface, tokens, content, 'No data', 'aggregate');
    return;
  }

  const values = days.map((d) => d.value);
  const [min, max] = extentOf(values)!;
  const interp = sequential(cal.scheme ?? 'teal');
  const cscale = sequentialColorScale({ domain: [min, max], interpolator: interp });
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  surface.evidence?.data(
    days.reduce((n, d) => n + (d.sourceRows ?? 0), 0),
    'aggregate',
  );

  const color = { cscale, domain: [min, max] as [number, number], scheme: cal.scheme ?? 'teal' };
  const { cells, byPosition } = layoutCalendarCells(grid, layout, color, tokens, dateField, emphasis);
  // Update morph: days recolor (and glide when the grid re-flows) from the ones
  // on screen, days entering or leaving the range fade, and a changed highlight
  // fades rather than snapping. Month and weekday labels are the final frame's.
  const morph = morphInput<CalendarMorphCell[]>(context);
  const moved = morph && morphKeyed(morph.from, cells, morph.t, CALENDAR_MORPH);
  const frame = moved ? [...moved.exits, ...moved.items] : cells;
  stashMorphFrame(surface, 'calendarHeatmap', frame);
  paintCalendarCells(surface, frame, tokens, pen);
  drawCalendarLabels(surface, tokens, content, layout);
  return buildCalendarInteraction(cal, layout, byPosition);
}
