/**
 * Layout engine.
 *
 * Given the surface size, theme typography, and what the chart needs to show
 * (title, legend, axis tick labels), `computeFrame` reserves space for each
 * region and returns the plot rectangle where marks are drawn. It is pure (text
 * widths come from an injected measurer) so it unit-tests in node.
 */

import type { Insets, Rect } from '../types';
import type { LegendPosition } from '../spec/types';
import type { ThemeFont } from '../theme';
import { measureText, fontString, widestText } from '../render/text';
import { word } from '../format';

export interface LegendItem {
  label: string;
  color: string;
  /** Marker style; defaults to a filled swatch. */
  symbol?: 'square' | 'line' | 'circle';
}

export interface PositionedLegendItem extends LegendItem {
  x: number;
  y: number;
  /** Total item width (swatch + gap + label). */
  width: number;
}

/** An entry while the legend is laid out: an item, or the legend's title, which has no swatch. */
type LegendCell = LegendItem & { heading?: boolean };
type PositionedCell = PositionedLegendItem & { heading?: boolean };

export interface TitleInput {
  text?: string;
  subtitle?: string;
  align?: 'left' | 'center' | 'right';
}

export interface AxisInput {
  show: boolean;
  /** Formatted tick labels used to measure the gutter. */
  labels: string[];
  title?: string;
  /**
   * True when the first/last ticks sit exactly on the plot's horizontal edges
   * (linear/time scales), so half of each edge label overflows the plot and the
   * layout must reserve room for it. Band scales inset their labels, so this is
   * false/omitted for them.
   */
  edgeAnchored?: boolean;
  /**
   * Explicit tick-label rotation in degrees (0/45/90). When omitted, categorical
   * (non-edge-anchored) labels auto-rotate to 45° if they wouldn't fit; the
   * resolved angle is returned on {@link Frame.xLabelAngle}.
   */
  labelAngle?: number;
}

export interface FrameInput {
  width: number;
  height: number;
  padding: Insets;
  font: ThemeFont;
  /** Optional origin offset — lay the frame out within a sub-region (e.g. a facet cell). */
  originX?: number;
  originY?: number;
  title?: TitleInput;
  /** `rampHeight` reserves a band for a color ramp instead of listing items. */
  legend?: { items: LegendItem[]; position: LegendPosition; title?: string; rampHeight?: number };
  /** Cartesian charts pass both axes; non-cartesian omit them. */
  xAxis?: AxisInput;
  yAxis?: AxisInput;
  /** Secondary (right) y-axis for dual-axis combo charts; reserves a right gutter. */
  y2Axis?: AxisInput;
  /** Internal caption spacing for small-multiple panels; normal charts use density defaults. */
  titleGap?: number;
  /**
   * Pins the plot instead of fitting it between the chrome, so that the panels of a
   * grid line up. The caller leaves room around it for the labels it asks for.
   */
  plot?: Rect;
}

/** Resolved chrome density, derived only from the available layout size. */
export type FrameDensity = 'comfortable' | 'compact';

/** Chrome rungs removed to keep a viable mark area in very small containers. */
export type DroppedChrome = 'subtitle' | 'axis-titles' | 'legend' | 'title';

export interface Frame {
  width: number;
  height: number;
  /** Absolute origin offset of this frame within the surface (0 unless faceted). */
  originX: number;
  originY: number;
  /** The frame inside its padding: where titles, legends and axes start. */
  content: Rect;
  plot: Rect;
  titleRect?: Rect;
  subtitleRect?: Rect;
  legendRect?: Rect;
  legendItems?: PositionedLegendItem[];
  /** Where the legend's title goes: before the first item, or above them. */
  legendTitle?: { text: string; x: number; y: number };
  legendPosition?: LegendPosition;
  /** Resolved x tick-label rotation in degrees (0 = horizontal). */
  xLabelAngle: number;
  /**
   * Pixel budget one x tick label may occupy along its own text direction.
   * Rotated labels are capped so long names can't swallow the plot; renderers
   * ellipsize to this rather than overflowing the reserved band.
   */
  xLabelMaxWidth: number;
  /** Pixel budget for a left-gutter tick label, capped so one outlier value
   * can't consume the plot. Renderers ellipsize to it. */
  yLabelMaxWidth: number;
  /** Matching text budget for a secondary right-hand value axis. */
  y2LabelMaxWidth?: number;
  /** Legend items that did not fit and were dropped from {@link legendItems}. */
  legendOverflow: number;
  /** Where to draw the "+N more" chip, when {@link legendOverflow} is non-zero. */
  legendOverflowRect?: Rect;
  /** Pixel budget for a legend label, capped so long series names can't consume
   * the plot. Renderers ellipsize to it. */
  legendLabelMaxWidth: number;
  /**
   * Layout density derived from the available plot budget. `comfortable` is the
   * normal chrome used at dashboard/card sizes; `compact` marks small containers
   * so renderers can switch to their compact font/spacing ramp. It is never
   * spec-controlled.
   */
  density: FrameDensity;
  /**
   * Chrome rungs omitted, in priority order, so the mark area remains viable.
   * Dropped regions are not reserved in the frame.
   */
  dropped: DroppedChrome[];
}

export const TICK_SIZE = 6;

/**
 * The default outer padding for a visual: none. Charts reach the container edges
 * so the consuming application owns all outer spacing. Functional space (axis
 * gutters, title band, legend strips, mark-extent insets) is reserved on top of
 * this by {@link computeFrame} and the renderers, so nothing clips. Callers merge
 * `spec.padding` over it (`{ ...NO_PADDING, ...spec.padding }`) to allow overrides.
 */
export const NO_PADDING: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
const AXIS_LABEL_GAP = 6;
const AXIS_TITLE_GAP = 4;
/** A left gutter may never claim more than this share of the frame's width. */
const MAX_Y_GUTTER_FRACTION = 0.35;
/** Rotated x labels may never claim more than this share of the frame's height. */
const MAX_X_BAND_FRACTION = 0.4;
/** A vertical legend may never claim more than this share of the frame's width. */
const MAX_LEGEND_WIDTH_FRACTION = 0.3;
const LEGEND_SWATCH = 11;
const LEGEND_SWATCH_GAP = 6;
const LEGEND_ITEM_GAP = 16;
const LEGEND_ROW_GAP = 6;
const LEGEND_PAD = 4;
/** A plot must keep at least this many pixels on each side to render marks. */
export const MIN_VIABLE_PLOT_SIZE = 24;
const COMPACT_PLOT_WIDTH = 300;
const COMPACT_PLOT_HEIGHT = 180;

const lineHeight = (size: number): number => Math.round(size * 1.35);

interface LayoutMetrics {
  axisLabelGap: number;
  axisTitleGap: number;
  tickSize: number;
  legendSwatch: number;
  legendSwatchGap: number;
  legendItemGap: number;
  legendRowGap: number;
  legendPad: number;
  titleGap: number;
  chromeGap: number;
}

function metricsForDensity(density: FrameDensity, font: ThemeFont): LayoutMetrics {
  const compact = density === 'compact';
  return {
    axisLabelGap: AXIS_LABEL_GAP,
    axisTitleGap: AXIS_TITLE_GAP,
    tickSize: TICK_SIZE,
    legendSwatch: LEGEND_SWATCH,
    legendSwatchGap: LEGEND_SWATCH_GAP,
    legendItemGap: compact ? 10 : LEGEND_ITEM_GAP,
    legendRowGap: compact ? 3 : LEGEND_ROW_GAP,
    legendPad: compact ? 2 : LEGEND_PAD,
    titleGap: compact ? 8 : font.size.base,
    chromeGap: compact ? 8 : font.size.base,
  };
}


/**
 * Resolve the x tick-label rotation. An explicit `labelAngle` wins; otherwise
 * categorical (non-edge-anchored) labels rotate just far enough to stay legible:
 * flat while they fit, 45° when they don't, and 90° when even 45° would let
 * adjacent labels collide. The renderer thins only when even the rotated labels
 * cannot fit, and reports those omissions. Edge-anchored axes never auto-rotate.
 *
 * The 45°/90° choice is geometric: rotating by θ separates adjacent baselines by
 * `slot · sin θ`, so the smallest usable angle is the one where that clears a
 * line height.
 */
function resolveXLabelAngle(axis: AxisInput, available: number, font: ThemeFont): number {
  if (axis.labelAngle != null) return Math.max(0, Math.min(90, axis.labelAngle));
  const labels = axis.labels;
  if (axis.edgeAnchored || labels.length < 2 || available <= 0) return 0;
  const wfont = fontString(font.size.small, font.family, font.weight.normal);
  const widest = widestText(labels, wfont);
  const slot = available / labels.length;
  if (slot >= widest + 10) return 0; // breathing room between flat labels
  // Rotating by θ separates adjacent labels' text bands by `slot · sin θ`. The
  // band is about one font size tall (the glyphs, not the full line box), so
  // 45° suffices until the slot gets too tight — then go fully vertical.
  return slot * Math.SQRT1_2 >= font.size.small ? 45 : 90;
}

function legendItemWidth({ label, heading }: LegendCell, font: ThemeFont, m: LayoutMetrics): number {
  const weight = heading ? font.weight.medium : font.weight.normal;
  const w = Math.ceil(measureText(label, fontString(font.size.small, font.family, weight)).width);
  return heading ? w : m.legendSwatch + m.legendSwatchGap + w;
}

interface LegendBlock {
  width: number;
  height: number;
  items: PositionedCell[];
  /** Items that did not fit and are represented by the overflow chip. */
  overflow: number;
  /** Block-local rect for the "+N more" chip, when one is needed. */
  overflowRow?: Rect;
}

/** Lay out legend items within a max width/height, returning size + positions. */
function layoutLegend(
  entries: LegendItem[],
  title: string | undefined,
  position: LegendPosition,
  font: ThemeFont,
  m: LayoutMetrics,
  maxWidth: number,
  maxHeight: number,
): LegendBlock {
  const rowH = Math.max(m.legendSwatch, lineHeight(font.size.small));
  const maxRows = Math.max(
    1,
    Math.floor((maxHeight - m.legendPad * 2 + m.legendRowGap) / (rowH + m.legendRowGap)),
  );
  const horizontal = position === 'top' || position === 'bottom';
  // A title is worth less than the items it would push out of a short legend.
  const items: LegendCell[] = title && (horizontal || maxRows >= 3) ? [{ label: title, color: '', heading: true }, ...entries] : entries;
  return horizontal
    ? layoutHorizontalLegend(items, font, m, maxWidth, rowH, maxRows)
    : layoutVerticalLegend(items, font, m, maxWidth, rowH, maxRows);
}

function layoutHorizontalLegend(
  items: LegendCell[],
  font: ThemeFont,
  m: LayoutMetrics,
  maxWidth: number,
  rowH: number,
  maxRows: number,
): LegendBlock {
  const rows: PositionedCell[][] = [[]];
  const innerWidth = Math.max(0, maxWidth - m.legendPad * 2);
  let x = 0;
  let row = 0;
  let overflow = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const w = Math.min(innerWidth, legendItemWidth(item, font, m));
    if (x > 0 && x + w > innerWidth) {
      if (row + 1 >= maxRows) {
        overflow = items.length - i;
        break;
      }
      row++;
      rows[row] = [];
      x = 0;
    }
    rows[row].push({ ...item, x, y: row * (rowH + m.legendRowGap), width: w });
    x += w + m.legendItemGap;
  }

  const overflowResult = placeHorizontalOverflow(rows, row, overflow, innerWidth, rowH, font, m);
  const overflowRow = overflowResult?.row;
  if (overflowResult) overflow = overflowResult.overflow;
  const rowWidths = rows.map((r) => (r.length ? r[r.length - 1].x + r[r.length - 1].width : 0));
  if (overflowRow) rowWidths[row] = overflowRow.x + overflowRow.width;
  let widest = 0;
  for (const width of rowWidths) widest = Math.max(widest, width);
  const height = rows.length * rowH + (rows.length - 1) * m.legendRowGap;
  const blockWidth = Math.min(innerWidth, widest);
  const positioned = centerLegendRows(rows, rowWidths, blockWidth, overflowRow, row);
  return {
    width: blockWidth + m.legendPad * 2,
    height: height + m.legendPad * 2,
    items: positioned,
    overflow,
    overflowRow,
  };
}

function placeHorizontalOverflow(
  rows: PositionedCell[][],
  row: number,
  overflow: number,
  innerWidth: number,
  rowH: number,
  font: ThemeFont,
  m: LayoutMetrics,
): { row: Rect; overflow: number } | undefined {
  if (overflow <= 0) return undefined;
  const last = rows[rows.length - 1];
  const fontStringValue = fontString(font.size.small, font.family, font.weight.normal);
  let chipWidth = 0;
  let chipX = 0;
  while (true) {
    chipWidth = Math.min(innerWidth, measureText(word('+{n} more', { n: overflow }), fontStringValue).width);
    const previous = last[last.length - 1];
    chipX = previous ? previous.x + previous.width + m.legendItemGap : 0;
    if (!previous || previous.heading || chipX + chipWidth <= innerWidth) break;
    last.pop();
    overflow++;
  }
  return { row: { x: chipX, y: row * (rowH + m.legendRowGap), width: chipWidth, height: rowH }, overflow };
}

function centerLegendRows(
  rows: PositionedCell[][],
  rowWidths: number[],
  blockWidth: number,
  overflowRow: Rect | undefined,
  overflowRowIndex: number,
): PositionedCell[] {
  const positioned: PositionedCell[] = [];
  for (let i = 0; i < rows.length; i++) {
    const offset = Math.max(0, (blockWidth - rowWidths[i]) / 2);
    for (const it of rows[i]) positioned.push({ ...it, x: it.x + offset });
    if (overflowRow && i === overflowRowIndex) overflowRow.x += offset;
  }
  return positioned;
}

function layoutVerticalLegend(
  items: LegendCell[],
  font: ThemeFont,
  m: LayoutMetrics,
  maxWidth: number,
  rowH: number,
  maxRows: number,
): LegendBlock {
  // Vertical (left/right): stack, truncating to the rows that fit. When items
  // must be dropped, the final row becomes a "+N more" chip so the legend is
  // honest about what it is not showing instead of silently hiding series.
  const overflowing = items.length > maxRows;
  const shown = overflowing ? items.slice(0, Math.max(0, maxRows - 1)) : items;
  const overflow = items.length - shown.length;
  const cap = Math.max(0, maxWidth * MAX_LEGEND_WIDTH_FRACTION);
  let natural = overflow > 0
    ? measureText(word('+{n} more', { n: overflow }), fontString(font.size.small, font.family)).width
    : 0;
  for (const item of shown) natural = Math.max(natural, legendItemWidth(item, font, m));
  const width = Math.min(natural, cap);
  const positioned = shown.map((it, i) => ({
    ...it,
    x: 0,
    y: i * (rowH + m.legendRowGap),
    width: Math.min(legendItemWidth(it, font, m), width),
  }));
  const rows = shown.length + (overflow > 0 ? 1 : 0);
  const height = Math.max(0, rows * rowH + (rows - 1) * m.legendRowGap);
  const overflowRow = overflow > 0
    ? { x: 0, y: shown.length * (rowH + m.legendRowGap), width, height: rowH }
    : undefined;
  return { width: width + m.legendPad * 2, height, items: positioned, overflow, overflowRow };
}

function viable(plot: Rect): boolean {
  return plot.width >= MIN_VIABLE_PLOT_SIZE && plot.height >= MIN_VIABLE_PLOT_SIZE;
}

function resolveDensity(frame: Frame): FrameDensity {
  return frame.plot.width < COMPACT_PLOT_WIDTH || frame.plot.height < COMPACT_PLOT_HEIGHT
    ? 'compact'
    : 'comfortable';
}

interface FrameBounds {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

function createInitialFrame(input: FrameInput, density: FrameDensity, dropped: DroppedChrome[], b: FrameBounds, ox: number, oy: number): Frame {
  const content = { x: b.left, y: b.top, width: Math.max(0, b.right - b.left), height: Math.max(0, b.bottom - b.top) };
  return {
    width: input.width,
    height: input.height,
    originX: ox,
    originY: oy,
    content,
    plot: content,
    xLabelAngle: 0,
    xLabelMaxWidth: Math.max(0, b.right - b.left),
    yLabelMaxWidth: Math.max(0, b.right - b.left),
    legendOverflow: 0,
    legendLabelMaxWidth: Math.max(0, b.right - b.left),
    density,
    dropped,
  };
}

function reserveTitle(input: FrameInput, frame: Frame, b: FrameBounds, font: ThemeFont, m: LayoutMetrics, drop: Set<DroppedChrome>): void {
  if (!input.title?.text || drop.has('title')) return;
  const titleH = lineHeight(font.size.title);
  frame.titleRect = { x: b.left, y: b.top, width: b.right - b.left, height: titleH };
  b.top += titleH;
  if (input.title.subtitle && !drop.has('subtitle')) {
    const subH = lineHeight(font.size.small);
    frame.subtitleRect = { x: b.left, y: b.top, width: b.right - b.left, height: subH };
    b.top += subH;
  }
  b.top += input.titleGap ?? m.titleGap;
}

function reserveLegend(input: FrameInput, frame: Frame, b: FrameBounds, font: ThemeFont, m: LayoutMetrics, drop: Set<DroppedChrome>): void {
  if (!input.legend || (input.legend.items.length === 0 && !input.legend.rampHeight) || drop.has('legend')) return;
  const pos = input.legend.position;
  const availW = b.right - b.left;
  const availH = b.bottom - b.top;
  if (input.legend.rampHeight) {
    frame.legendPosition = pos;
    placeLegendRect(pos, frame, b, { width: availW, height: input.legend.rampHeight, items: [], overflow: 0 }, availW, availH, m);
    return;
  }
  const horizontal = pos === 'top' || pos === 'bottom';
  const legendHeight = horizontal ? Math.max(0, availH * 0.25) : availH;
  const block = layoutLegend(input.legend.items, input.legend.title, pos, font, m, availW, legendHeight);
  frame.legendPosition = pos;
  frame.legendOverflow = block.overflow;
  frame.legendLabelMaxWidth = Math.max(
    0,
    block.width - m.legendPad * 2 - m.legendSwatch - m.legendSwatchGap,
  );
  placeLegendRect(pos, frame, b, block, availW, availH, m);
  const ox = frame.legendRect!.x + m.legendPad;
  const oy = frame.legendRect!.y + m.legendPad;
  const placed = block.items.map((it) => ({ ...it, x: it.x + ox, y: it.y + oy }));
  const heading = placed.find((it) => it.heading);
  if (heading) frame.legendTitle = { text: heading.label, x: heading.x, y: heading.y };
  frame.legendItems = placed.filter((it) => !it.heading);
  if (block.overflowRow) {
    frame.legendOverflowRect = { ...block.overflowRow, x: block.overflowRow.x + ox, y: block.overflowRow.y + oy };
  }
}

function placeLegendRect(pos: LegendPosition, frame: Frame, b: FrameBounds, block: LegendBlock, availW: number, availH: number, m: LayoutMetrics): void {
  if (pos === 'top') {
    frame.legendRect = { x: b.left, y: b.top, width: availW, height: block.height };
    b.top += block.height + m.chromeGap;
  } else if (pos === 'bottom') {
    frame.legendRect = { x: b.left, y: b.bottom - block.height, width: availW, height: block.height };
    b.bottom -= block.height + m.chromeGap;
  } else if (pos === 'left') {
    frame.legendRect = { x: b.left, y: b.top, width: block.width, height: availH };
    b.left += block.width + m.chromeGap;
  } else {
    frame.legendRect = { x: b.right - block.width, y: b.top, width: block.width, height: availH };
    b.right -= block.width + m.chromeGap;
  }
}

function axisGutter(axis: AxisInput, frame: Frame, font: ThemeFont, m: LayoutMetrics, span: number, side: 'left' | 'right'): number {
  let gutter = 0;
  if (axis.labels.length) {
    const wfont = fontString(font.size.small, font.family, font.weight.normal);
    const widest = widestText(axis.labels, wfont);
    // Cap the gutter so one outlier label (a long formatted currency value)
    // can't swallow the plot; renderers ellipsize to the capped width instead.
    const capped = Math.min(widest, Math.max(0, span * MAX_Y_GUTTER_FRACTION));
    if (side === 'left') frame.yLabelMaxWidth = capped;
    else frame.y2LabelMaxWidth = capped;
    gutter = Math.ceil(capped) + m.tickSize + m.axisLabelGap;
  }
  return gutter;
}

function reserveYAxis(input: FrameInput, frame: Frame, b: FrameBounds, font: ThemeFont, m: LayoutMetrics, drop: Set<DroppedChrome>): void {
  if (!input.yAxis?.show) return;
  let gutter = axisGutter(input.yAxis, frame, font, m, b.right - b.left, 'left');
  if (input.yAxis.title && !drop.has('axis-titles')) gutter += lineHeight(font.size.base) + m.axisTitleGap;
  b.left += gutter;
  reserveYTickHalfLine(b, font);
}

function reserveY2Axis(input: FrameInput, frame: Frame, b: FrameBounds, font: ThemeFont, m: LayoutMetrics, drop: Set<DroppedChrome>): void {
  if (!input.y2Axis?.show) return;
  let gutter = axisGutter(input.y2Axis, frame, font, m, b.right - b.left, 'right');
  if (input.y2Axis.title && !drop.has('axis-titles')) gutter += lineHeight(font.size.base) + m.axisTitleGap;
  b.right -= gutter;
  if (!input.yAxis?.show) reserveYTickHalfLine(b, font);
}

function reserveYTickHalfLine(b: FrameBounds, font: ThemeFont): void {
  // Reserve half a label line so the top/bottom tick labels (which center on
  // the plot edges) never collide with the legend above or x labels below.
  const yHalf = Math.ceil(lineHeight(font.size.small) / 2);
  b.top += yHalf;
  b.bottom -= yHalf;
}

function reserveXAxis(input: FrameInput, frame: Frame, b: FrameBounds, font: ThemeFont, m: LayoutMetrics, drop: Set<DroppedChrome>, ox: number): void {
  if (!input.xAxis?.show) return;
  const angle = resolveXLabelAngle(input.xAxis, b.right - b.left, font);
  frame.xLabelAngle = angle;
  const labelH = lineHeight(font.size.small);
  let labelBand = labelH;
  frame.xLabelMaxWidth = Math.max(0, b.right - b.left);
  if (angle > 0 && input.xAxis.labels.length) {
    const wfont = fontString(font.size.small, font.family, font.weight.normal);
    const widest = widestText(input.xAxis.labels, wfont);
    // Cap how much vertical room rotated labels may claim so very long names
    // don't swallow the plot; the band rounds up to whole pixels.
    const cappedW = Math.min(widest, (b.bottom - b.top) * MAX_X_BAND_FRACTION);
    frame.xLabelMaxWidth = Math.max(0, cappedW);
    const rad = (angle * Math.PI) / 180;
    labelBand = Math.ceil(cappedW * Math.sin(rad) + labelH * Math.cos(rad));
  }
  let gutter = input.xAxis.labels.length ? labelBand + m.tickSize + m.axisLabelGap : 0;
  if (input.xAxis.title && !drop.has('axis-titles')) gutter += lineHeight(font.size.base) + m.axisTitleGap;
  b.bottom -= gutter;
  reserveEdgeAnchoredXLabels(input, b, font, angle, ox);
}

function reserveEdgeAnchoredXLabels(input: FrameInput, b: FrameBounds, font: ThemeFont, angle: number, ox: number): void {
  if (!input.xAxis?.edgeAnchored || angle !== 0 || !input.xAxis.labels.length) return;
  const wfont = fontString(font.size.small, font.family, font.weight.normal);
  const labels = input.xAxis.labels;
  const firstHalf = Math.ceil(measureText(labels[0], wfont).width / 2);
  const lastHalf = Math.ceil(measureText(labels[labels.length - 1], wfont).width / 2);
  b.left = Math.max(b.left, ox + input.padding.left + firstHalf);
  b.right -= lastHalf;
}

function computeFramePass(
  input: FrameInput,
  density: FrameDensity,
  dropped: DroppedChrome[],
): Frame {
  const { width, height, padding, font } = input;
  const m = metricsForDensity(density, font);
  const drop = new Set<DroppedChrome>(dropped);
  const ox = input.originX ?? 0;
  const oy = input.originY ?? 0;
  const bounds = {
    top: oy + padding.top,
    right: ox + width - padding.right,
    bottom: oy + height - padding.bottom,
    left: ox + padding.left,
  };
  const frame = createInitialFrame(input, density, dropped, bounds, ox, oy);

  reserveTitle(input, frame, bounds, font, m, drop);
  reserveLegend(input, frame, bounds, font, m, drop);
  reserveYAxis(input, frame, bounds, font, m, drop);
  reserveY2Axis(input, frame, bounds, font, m, drop);
  reserveXAxis(input, frame, bounds, font, m, drop, ox);

  frame.plot = {
    x: bounds.left,
    y: bounds.top,
    width: Math.max(0, bounds.right - bounds.left),
    height: Math.max(0, bounds.bottom - bounds.top),
  };
  return frame;
}

/** The frame around a plot whose place is given. Its caption lines up with it, and goes when there is no room above. */
function pinnedFrame(input: FrameInput, plot: Rect): Frame {
  const { width, height, font, title, xAxis, yAxis, originX = 0, originY = 0 } = input;
  const captionHeight = lineHeight(font.size.title);
  const captioned = !!title?.text && plot.y - originY >= captionHeight;
  const bounds = { top: originY, right: originX + width, bottom: originY + height, left: originX };
  const frame = createInitialFrame(input, 'compact', title?.text && !captioned ? ['title'] : [], bounds, originX, originY);
  frame.plot = plot;
  if (captioned) frame.titleRect = { x: plot.x, y: originY, width: bounds.right - plot.x, height: captionHeight };
  if (yAxis?.show) frame.yLabelMaxWidth = Math.max(0, plot.x - originX - TICK_SIZE - AXIS_LABEL_GAP);
  if (!xAxis?.show || !xAxis.labels.length) return frame;
  frame.xLabelAngle = resolveXLabelAngle(xAxis, plot.width, font);
  if (frame.xLabelAngle > 0) {
    const band = bounds.bottom - plot.y - plot.height - TICK_SIZE - AXIS_LABEL_GAP;
    const radians = (frame.xLabelAngle * Math.PI) / 180;
    frame.xLabelMaxWidth = Math.max(0, (band - lineHeight(font.size.small) * Math.cos(radians)) / Math.sin(radians));
  }
  return frame;
}

/** Reserve space for every region and return the plot rect + positioned chrome. */
export function computeFrame(input: FrameInput): Frame {
  if (input.plot) return pinnedFrame(input, input.plot);
  const comfortable = computeFramePass(input, 'comfortable', []);
  const density = resolveDensity(comfortable);
  const dropped: DroppedChrome[] = [];
  let frame = density === 'comfortable' ? comfortable : computeFramePass(input, density, dropped);
  const ladder: DroppedChrome[] = ['subtitle', 'axis-titles', 'legend', 'title'];

  for (const rung of ladder) {
    if (viable(frame.plot)) break;
    if (
      (rung === 'subtitle' && !input.title?.subtitle) ||
      (rung === 'axis-titles' &&
        !input.xAxis?.title &&
        !input.yAxis?.title &&
        !input.y2Axis?.title) ||
      (rung === 'legend' && (!input.legend || input.legend.items.length === 0)) ||
      (rung === 'title' && !input.title?.text)
    ) {
      continue;
    }
    dropped.push(rung);
    frame = computeFramePass(input, density, [...dropped]);
  }

  return frame;
}
