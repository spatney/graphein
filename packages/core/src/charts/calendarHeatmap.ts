import { rgbaToCss } from '../color';
import { formatDate, formatMeasure } from '../format';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { CalendarHeatmapSpec, ChartSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, extentOf, sumField, toDate, toKey, toNumber, toTime } from '../util/data';
import type { InteractionModel } from '../interaction/types';
import type { RenderContext } from './index';
import { addOverlayText, drawTitleBlock } from './chrome';
import { FIELD_MAX_CELL, frameField, morphCells, paintCells, ringCell, type CellMark } from './cells';
import { colorLegendTitle, colorRamp, drawColorRampLegend, rampLegendConfig, rampLegendHeight, themedScheme, type ColorRamp } from './colorRamp';
import { rowsAlpha } from './emphasis';
import { perDraw } from './memo';
import { drawNoData } from './noData';

const DAY_MS = 86_400_000;
const QUARTER_MS = 900_000;
/** Space between days; it closes as cells shrink, so the color is what remains. */
const GAP = 2;
/** Cells prefer to be square, but may stretch this far toward the roomier axis. */
const MAX_ASPECT = 1.75;
/** Many stacked years make thin rows; wider cells keep their weeks apart. */
const MAX_STACKED_ASPECT = 4;
/** Space between stacked years, as far as the height allows. */
const MIN_YEAR_GAP = 3;
const MAX_YEAR_GAP = 10;
/** Week columns a year can touch. Longer ranges stack one block per calendar year. */
const MAX_STRIP_WEEKS = 54;
/** A longer run of years without data comes from a stray date rather than a quiet spell, and is skipped. */
const MAX_QUIET_YEARS = 5;
/** Months sit above every year while its cells keep this share of their width in height; else above the first. */
const MIN_REPEATED_HEADER_ASPECT = 0.75;
const LABELED_WEEKDAYS = [1, 3, 5];
/** January 2023 began on a Sunday, so its days name the weekdays. */
const weekdayLabel = (weekday: number): string => formatDate(new Date(2023, 0, 1 + weekday), '%a');

export interface CalendarDayValue {
  isoDate: string;
  date: Date;
  value: number;
  /** Source rows summed into the day. */
  rows?: Datum[];
}

export interface CalendarGridCell {
  isoDate: string;
  date: Date;
  week: number;
  weekday: number;
  value?: number;
  rows?: Datum[];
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

/** A grid of week columns: the whole range, or one calendar year of a longer one. */
interface CalendarBlock {
  /** Named beside the block when it is one of a stack. */
  year?: number;
  weeks: number;
  /** Consecutive days; the first sits on its weekday in the first column. */
  cells: CalendarGridCell[];
  /** The week column each month starts in. */
  months: { label: string; week: number }[];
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

function weekStart(date: Date): Date {
  return addDays(date, -date.getDay());
}

function normalizeDays(
  days: ReadonlyMap<string, number> | readonly CalendarDayValue[],
): CalendarDayValue[] {
  if (Array.isArray(days)) {
    return days
      .filter((d) => Number.isFinite(d.value) && toDate(d.date) !== null)
      .map((d) => ({ ...d, isoDate: isoDay(d.date), date: startOfLocalDay(d.date) }));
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

/** Every day in [`from`, `to`], with its data and its place in the week columns starting at `start`. */
function dayCells(start: Date, from: Date, to: Date, days: readonly CalendarDayValue[]): CalendarGridCell[] {
  const byIsoDate = new Map(days.map((day) => [day.isoDate, day]));
  const first = diffDays(from, start);
  return Array.from({ length: diffDays(to, from) + 1 }, (_, i): CalendarGridCell => {
    const date = addDays(from, i);
    const isoDate = isoDay(date);
    const day = byIsoDate.get(isoDate);
    return {
      isoDate,
      date,
      week: Math.floor((first + i) / 7),
      weekday: date.getDay(),
      value: day?.value,
      rows: day?.rows,
      present: day !== undefined,
    };
  });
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
  const start = weekStart(minDay);
  const end = addDays(maxDay, 6 - maxDay.getDay());
  const cells = dayCells(start, start, end, values);
  return {
    start,
    end,
    minDay,
    maxDay,
    weeks: cells.length / 7,
    cells,
    byIsoDate: new Map(cells.map((cell) => [cell.isoDate, cell])),
  };
}

/** The first shown day of each month in [`from`, `to`], as week columns counted from `start`. */
function monthStarts(start: Date, from: Date, to: Date): CalendarBlock['months'] {
  const months: CalendarBlock['months'] = [];
  for (let day = from; diffDays(to, day) >= 0; day = new Date(day.getFullYear(), day.getMonth() + 1, 1)) {
    months.push({ label: formatDate(day, '%b'), week: Math.floor(diffDays(day, start) / 7) });
  }
  return months;
}

function yearBlock(year: number, days: readonly CalendarDayValue[]): CalendarBlock {
  const from = new Date(year, 0, 1);
  const to = new Date(year, 11, 31);
  const start = weekStart(from);
  return {
    year,
    weeks: Math.floor(diffDays(to, start) / 7) + 1,
    cells: dayCells(start, from, to, days),
    months: monthStarts(start, from, to),
  };
}

/** One strip of weeks for up to about a year of days; one block per calendar year beyond that. */
function calendarBlocks(days: readonly CalendarDayValue[]): CalendarBlock[] {
  let first = days[0].date;
  let last = first;
  for (const { date } of days) {
    if (date < first) first = date;
    if (date > last) last = date;
  }
  if (diffDays(last, weekStart(first)) < MAX_STRIP_WEEKS * 7) {
    const grid = buildCalendarGrid(days);
    return [{ weeks: grid.weeks, cells: grid.cells, months: monthStarts(grid.start, grid.minDay, grid.maxDay) }];
  }

  const byYear = new Map<number, CalendarDayValue[]>();
  for (const day of days) {
    const year = day.date.getFullYear();
    const group = byYear.get(year);
    if (group) group.push(day);
    else byYear.set(year, [day]);
  }
  const years = [...byYear.keys()].sort((a, b) => a - b);
  return years.flatMap((year, i) => {
    const quiet = i > 0 ? year - years[i - 1] - 1 : 0;
    const gaps = quiet <= MAX_QUIET_YEARS ? Array.from({ length: quiet }, (_, k) => yearBlock(year - quiet + k, [])) : [];
    return [...gaps, yearBlock(year, byYear.get(year)!)];
  });
}

/** A day being summed, with the instants it runs between. */
interface DaySum extends Required<CalendarDayValue> {
  from: number;
  to: number;
}

/** Sum the values of each local calendar day. */
function collectDays(spec: CalendarHeatmapSpec): CalendarDayValue[] {
  const readDate = accessor(spec.encoding.date.field);
  const readColor = accessor(spec.encoding.color.field);
  const byDay = new Map<number, DaySum>();
  // Finding an instant's local day builds several Dates; rows from the same quarter hour share the answer.
  const byQuarter = new Map<number, DaySum>();
  for (const row of spec.data ?? []) {
    const value = toNumber(readColor(row));
    const time = toTime(readDate(row));
    if (Number.isNaN(value) || Number.isNaN(time)) continue;
    const quarter = Math.floor(time / QUARTER_MS);
    let day = byQuarter.get(quarter);
    if (!day || time < day.from || time >= day.to) {
      const date = startOfLocalDay(new Date(time));
      const from = date.getTime();
      day = byDay.get(from);
      if (!day) byDay.set(from, (day = { isoDate: isoDay(date), date, value: 0, rows: [], from, to: addDays(date, 1).getTime() }));
      byQuarter.set(quarter, day);
    }
    day.value += value;
    day.rows.push(row);
  }
  // A running total can overflow and still end up finite; sumField handles that rare case.
  for (const sum of byDay.values()) if (!Number.isFinite(sum.value)) sum.value = sumField(sum.rows, spec.encoding.color.field);
  return [...byDay.values()].filter(({ value }) => Number.isFinite(value));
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
  /** Where each block's cells go. */
  grids: Rect[];
  /** All blocks together. */
  region: Rect;
  /** Outlines for tiny cells: one per block, or a single one when blocks sit too close. */
  frames: Rect[];
  cellW: number;
  cellH: number;
  gap: number;
  /** How many blocks, from the first, have month labels above them. */
  headers: number;
  headerHeight: number;
  staggerMonths: boolean;
  /** Room left of the cells for weekday labels (0 when rows are too short for them). */
  weekdayWidth: number;
  /** Room left of those for the year, when it doesn't share the month labels' line. */
  yearWidth: number;
  labelSize: number;
  lineHeight: number;
}

function layoutCalendar(blocks: readonly CalendarBlock[], content: Rect, tokens: ThemeTokens): CalendarLayout {
  const labelSize = tokens.font.size.tiny;
  const font = fontString(labelSize, tokens.font.family, tokens.font.weight.normal);
  const lineHeight = Math.ceil(labelSize * 1.2) + 2;
  const count = blocks.length;
  const weeks = blocks.reduce((most, block) => Math.max(most, block.weeks), 0);
  const { months } = blocks[0];
  const widest = (labels: readonly string[]): number =>
    Math.ceil(labels.reduce((most, label) => Math.max(most, measureText(label, font).width), 0) + tokens.spacing.sm);
  const weekdayLabels = widest(LABELED_WEEKDAYS.map(weekdayLabel));
  const yearLabels = count > 1 ? widest(blocks.map((block) => String(block.year))) : 0;

  const fit = (headers: number): CalendarLayout => {
    const shared = headers === count;
    // `frame` keeps room for the outline around a field of tiny cells.
    const sizes = (headerHeight: number, frame = 0) => {
      const height = content.height - headers * headerHeight - frame * 2;
      const between = count === 1 ? 0 : shared ? tokens.spacing.sm
        : Math.min(MAX_YEAR_GAP, Math.max(height / (8 * count), Math.min(MIN_YEAR_GAP, height / (4 * count))));
      const rows = height - between * (count - 1);
      const rawH = (gap: number) => (rows - gap * 6 * count) / (7 * count);
      const weekdayMinH = (gap: number) => Math.ceil((labelSize * 1.2) / 2) - gap;
      const weekdayWidth = rawH(GAP) >= weekdayMinH(GAP) ? weekdayLabels : 0;
      const yearWidth = shared ? Math.max(0, yearLabels - weekdayWidth) : yearLabels;
      const width = content.width - weekdayWidth - yearWidth - frame * 2;
      const rawW = (gap: number) => (width - gap * (weeks - 1)) / weeks;
      const smallest = (gap: number) => Math.min(rawW(gap), rawH(gap));
      const gap = smallest(GAP) >= 3 ? GAP : smallest(1) >= 2 ? 1 : 0;
      const whole = gap > 0 ? Math.floor : (v: number) => Math.max(0, v);
      return {
        cellW: whole(Math.min(rawW(gap), rawH(gap) * (count > 1 ? MAX_STACKED_ASPECT : MAX_ASPECT))),
        cellH: whole(Math.min(rawH(gap), Math.max(weekdayMinH(gap), rawW(gap) * MAX_ASPECT))),
        gap, between, weekdayWidth, yearWidth, width, rows, frame,
      };
    };
    let headerHeight = shared && count > 1 ? lineHeight + 2 : Math.ceil(labelSize * 1.7) + 2;
    const { cellW, gap } = sizes(headerHeight);
    const staggerMonths = months.some((month, i) =>
      i > 0 && (month.week - months[i - 1].week) * (cellW + gap) < measureText(months[i - 1].label, font).width + 3);
    if (staggerMonths) headerHeight += lineHeight;
    const roomy = sizes(headerHeight);
    const s = Math.min(roomy.cellW, roomy.cellH) < FIELD_MAX_CELL ? sizes(headerHeight, 1) : roomy;

    const blockH = 7 * s.cellH + 6 * s.gap;
    const gridW = (block: CalendarBlock) => block.weeks * (s.cellW + s.gap) - s.gap;
    // Center the calendar in any leftover space so the labels + cells sit balanced.
    const x = content.x + s.frame + s.weekdayWidth + s.yearWidth + Math.max(0, (s.width - weeks * (s.cellW + s.gap) + s.gap) / 2);
    let y = content.y + s.frame + Math.max(0, (s.rows - blockH * count) / 2);
    const grids = blocks.map((block, i) => {
      if (i < headers) y += headerHeight;
      const grid = { x, y, width: gridW(block), height: blockH };
      y += blockH + s.between;
      return grid;
    });
    const last = grids[count - 1];
    const region = { x, y: grids[0].y, width: weeks * (s.cellW + s.gap) - s.gap, height: last.y + last.height - grids[0].y };
    return {
      grids, region, frames: count > 1 && s.between < MIN_YEAR_GAP ? [region] : grids, cellW: s.cellW, cellH: s.cellH, gap: s.gap, headers, headerHeight, staggerMonths,
      weekdayWidth: s.weekdayWidth, yearWidth: s.yearWidth, labelSize, lineHeight,
    };
  };

  if (count === 1) return fit(1);
  const repeated = fit(count);
  return repeated.cellH >= repeated.cellW * MIN_REPEATED_HEADER_ASPECT && !repeated.staggerMonths ? repeated : fit(1);
}

function calendarMarks(
  blocks: readonly CalendarBlock[],
  layout: CalendarLayout,
  ramp: ColorRamp,
  tokens: ThemeTokens,
  emphasis: RenderContext['emphasis'],
): CellMark[] {
  const { cellW, cellH, gap } = layout;
  const radius = Math.min(3, tokens.radius.sm, Math.min(cellW, cellH) / 3);
  return blocks.flatMap((block, i) => block.cells.map((cell): CellMark => {
    const { value } = cell;
    return {
      key: cell.isoDate,
      rect: {
        x: layout.grids[i].x + cell.week * (cellW + gap),
        y: layout.grids[i].y + cell.weekday * (cellH + gap),
        width: cellW,
        height: cellH,
      },
      radius,
      fill: value === undefined ? tokens.color.surface : rgbaToCss(ramp.fill(value)),
      ramp: value === undefined ? undefined : { scheme: ramp.scheme, at: ramp.at(value) },
      empty: !cell.present,
      emph: cell.rows ? rowsAlpha(emphasis, cell.rows) : 1,
      alpha: 1,
    };
  }));
}

function drawMonthLabels(surface: Surface, tokens: ThemeTokens, content: Rect, layout: CalendarLayout, block: CalendarBlock, grid: Rect): void {
  const { labelSize, lineHeight } = layout;
  const font = fontString(labelSize, tokens.font.family, tokens.font.weight.normal);
  const rowEnds = Array.from({ length: layout.staggerMonths ? 2 : 1 }, () => -Infinity);
  for (const month of block.months) {
    const width = measureText(month.label, font).width + 1;
    const left = Math.max(content.x, Math.min(grid.x + month.week * (layout.cellW + layout.gap), content.x + content.width - width));
    const row = rowEnds.findIndex((end) => left >= end + 2);
    if (row < 0) {
      surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: true, example: month.label, path: '/encoding/date' });
      continue;
    }
    rowEnds[row] = left + width;
    addOverlayText(surface, tokens, {
      left,
      top: grid.y - layout.headerHeight + row * lineHeight,
      width,
      text: month.label,
      color: tokens.color.textMuted,
      size: labelSize,
      role: 'axis-label',
      path: '/encoding/date',
    });
  }
}

function drawGutterLabels(surface: Surface, tokens: ThemeTokens, layout: CalendarLayout, blocks: readonly CalendarBlock[]): void {
  const { grids, labelSize, lineHeight, weekdayWidth, yearWidth } = layout;
  const label = (text: string, right: number, top: number, middle: boolean, weight?: number, color = tokens.color.textMuted): void => {
    addOverlayText(surface, tokens, {
      left: right - weekdayWidth - yearWidth,
      top,
      width: weekdayWidth + yearWidth,
      text,
      color,
      size: labelSize,
      weight,
      align: 'right',
      transform: middle ? 'translateY(-50%)' : undefined,
      role: 'axis-label',
      path: '/encoding/date',
    });
  };
  if (!weekdayWidth) {
    surface.labels?.omit({ role: 'axis-label', reason: 'space', required: false, count: LABELED_WEEKDAYS.length * blocks.length, path: '/encoding/date' });
  }
  let previousYear = -Infinity;
  blocks.forEach(({ year }, i) => {
    const grid = grids[i];
    const right = grid.x - tokens.spacing.xs;
    if (weekdayWidth) {
      for (const weekday of LABELED_WEEKDAYS) {
        label(weekdayLabel(weekday), right, grid.y + weekday * (layout.cellH + layout.gap) + layout.cellH / 2, true);
      }
    }
    if (year === undefined) return;
    const bold = tokens.font.weight.bold;
    if (layout.headers === blocks.length) {
      label(String(year), right, grid.y - layout.headerHeight, false, bold, tokens.color.text);
      return;
    }
    const middle = grid.y + grid.height / 2;
    if (middle - previousYear < lineHeight) {
      surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: true, example: String(year), path: '/encoding/date' });
      return;
    }
    previousYear = middle;
    label(String(year), right - weekdayWidth, middle, true, bold, tokens.color.text);
  });
}

function calendarInteraction(cal: CalendarHeatmapSpec, blocks: readonly CalendarBlock[], layout: CalendarLayout, marks: readonly CellMark[], tokens: ThemeTokens): InteractionModel {
  const { color, date } = cal.encoding;
  const { grids, cellW, cellH, gap } = layout;
  const readDate = accessor(date.field);
  const markOf = new Map(marks.map((mark) => [mark.key, mark]));
  const dayAt = (px: number, py: number): CalendarGridCell | null => {
    const i = grids.findIndex((grid) => py >= grid.y && py <= grid.y + grid.height);
    if (i < 0) return null;
    const x = px - grids[i].x;
    const y = py - grids[i].y;
    const week = Math.floor(x / (cellW + gap));
    const weekday = Math.floor(y / (cellH + gap));
    if (x < 0 || week >= blocks[i].weeks || weekday > 6 || x - week * (cellW + gap) > cellW || y - weekday * (cellH + gap) > cellH) return null;
    const { cells } = blocks[i];
    const cell = cells[week * 7 + weekday - cells[0].weekday];
    return cell?.present ? cell : null;
  };

  return {
    region: layout.region,
    hitTest: (px, py) => {
      const day = dayAt(px, py);
      const mark = day && markOf.get(day.isoDate);
      if (!day || !mark) return null;
      return {
        key: day.isoDate,
        anchorX: px,
        anchorY: py,
        content: {
          title: humanDate(day.date),
          rows: [{ swatch: mark.fill, label: color.title ?? color.field, value: formatMeasure(day.value, color.format) }],
        },
        draw: (ctx) => ringCell(ctx, mark.rect, mark.radius, tokens),
      };
    },
    pick: (px, py) => {
      const day = dayAt(px, py);
      if (!day) return null;
      // Each distinct timestamp of the day, so the selection matches every row its cell sums up.
      const raw = new Map((day.rows ?? []).map((row) => [toKey(readDate(row)), readDate(row)]));
      return { kind: 'point', fields: [date.field], tuples: [...raw.values()].map((value) => [value]) };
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
  let content = drawTitleBlock(surface, tokens, size, cal.title, cal.padding);
  const { days, blocks } = perDraw(context, 'calendarHeatmap', () => {
    const collected = collectDays(cal);
    return { days: collected, blocks: collected.length ? calendarBlocks(collected) : [] };
  });

  if (blocks.length === 0 || content.width <= 0 || content.height <= 0) {
    // Days on screen fade out; a later update fades its days in.
    const leaving = morphCells(surface, 'calendarHeatmap', [], context);
    if (leaving.length) paintCells(surface, leaving, tokens, null);
    drawNoData(surface, tokens, content, 'No data', 'aggregate');
    return;
  }

  const ramp = colorRamp(themedScheme(cal.scheme, tokens), extentOf(days.map((day) => day.value))!, cal.encoding.color.scale);
  const legend = rampLegendConfig(cal.legend, false);
  if (legend) {
    const strip = rampLegendHeight(tokens) + tokens.spacing.sm;
    const legendY = legend.top ? content.y : content.y + content.height - strip + tokens.spacing.sm;
    drawColorRampLegend(surface, tokens, { x: content.x, y: legendY, width: content.width, height: strip - tokens.spacing.sm }, {
      domain: ramp.domain, scheme: ramp.scheme, ramp, title: colorLegendTitle(cal, cal.encoding.color), format: cal.encoding.color.format,
      widthRatio: 0.48, minWidth: Math.min(content.width, 120), maxWidth: Math.min(content.width, 220), path: '/encoding/color',
    });
    content = { ...content, y: content.y + (legend.top ? strip : 0), height: Math.max(0, content.height - strip) };
  }

  const layout = layoutCalendar(blocks, content, tokens);
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  surface.evidence?.data(days.reduce((n, day) => n + (day.rows?.length ?? 0), 0), 'aggregate');

  const marks = calendarMarks(blocks, layout, ramp, tokens, context?.emphasis);
  paintCells(surface, morphCells(surface, 'calendarHeatmap', marks, context), tokens, pen);
  if (!pen && Math.min(layout.cellW, layout.cellH) < FIELD_MAX_CELL) {
    for (const frame of layout.frames) frameField(ctx, frame, tokens);
  }
  blocks.slice(0, layout.headers).forEach((block, i) => drawMonthLabels(surface, tokens, content, layout, block, layout.grids[i]));
  drawGutterLabels(surface, tokens, layout, blocks);
  return calendarInteraction(cal, blocks, layout, marks, tokens);
}
