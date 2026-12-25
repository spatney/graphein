import { parseColor, rgbaToCss } from '../color';
import { figurePrinter, formatMeasure, formatValue, word } from '../format';
import { addText } from '../axes/text';
import { makeMatcher } from '../interaction/predicate';
import type { InteractionModel } from '../interaction/types';
import { MIN_VIABLE_PLOT_SIZE } from '../layout';
import type { Surface } from '../render/surface';
import { fontString, measureText, widestText } from '../render/text';
import { RoughPen } from '../rough';
import { categoryRecords, type CategoryRecord } from '../runtime/categories';
import { orderCategories } from '../runtime/categoryOrder';
import { bandScale, type BandScale } from '../scales';
import { resolveSketch } from '../spec/sketch';
import type { AxisConfig, ChartSpec, FieldDef, HeatmapSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, FieldType, Rect, Size } from '../types';
import { accessor, inferType, toKey, toNumber } from '../util/data';
import type { RenderContext } from './index';
import { FIELD_MAX_CELL, frameField, morphCells, paintCells, ringCell, type CellMark } from './cells';
import { addOverlayText, drawTitleBlock } from './chrome';
import { colorLegendTitle, colorRamp, drawColorRampLegend, rampLegendConfig, rampLegendHeight, readableWithin, themedScheme, type ColorRamp } from './colorRamp';
import { rowAlpha } from './emphasis';
import { compositeOver, inkOn, knownBackdrop } from './legibility';
import { perDraw } from './memo';
import { drawNoData } from './noData';

const MIN_GRID_SIZE = 8;
/** Steps of the color ramp that cells are painted in. */
const SHADES = 1000;
/** Above this cell count, sketch mode keeps clean cells (rough fills get too dense/slow). */
const MAX_ROUGH_CELLS = 800;
/** Rotated column labels may claim this share of the height, as on a cartesian axis. */
const MAX_LABEL_BAND_FRACTION = 0.4;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function heatmapColorDomain(rows: readonly Datum[], field: string): [number, number] | null {
  const read = accessor(field);
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    const value = toNumber(read(row));
    if (Number.isNaN(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return min === Infinity ? null : [min, max];
}

/** The categories along one side of the grid. */
interface HeatmapAxis {
  records: CategoryRecord[];
  /** Numbers and dates run in order, so a thinned set of labels still names every place. */
  ordered: boolean;
}

/**
 * Numbers and dates ascend and names keep the data's order, unless `scale.domain`
 * lists the categories to show. Two numbers or dates bound an ordered axis, as
 * they would a continuous one.
 */
function heatmapAxis(rows: readonly Datum[], def: FieldDef, axis: AxisConfig | undefined): HeatmapAxis {
  const type: FieldType = def.type ?? (rows.length ? inferType(rows, def.field) : 'nominal');
  const ordered = type === 'quantitative' || type === 'temporal';
  const domain = def.scale?.domain;
  const bounded = ordered && domain?.length === 2;
  const shown = bounded ? rows.filter(makeMatcher({ kind: 'range', field: def.field, min: domain[0], max: domain[1] })) : rows;
  const listed = bounded ? undefined : domain;
  const format = axis?.format ?? def.format;
  const records = categoryRecords(shown, def.field, listed, format).map((record) => ({
    ...record,
    label: (format && record.raw != null ? formatValue(record.raw, format) : record.label) || word('(blank)'),
  }));
  const placed = listed ? records : orderCategories(records, type);
  return { records: def.scale?.reverse ? [...placed].reverse() : placed, ordered };
}

interface HeatmapCell {
  column: number;
  line: number;
  value: number;
  row: Datum;
}

interface HeatmapData {
  x: HeatmapAxis;
  y: HeatmapAxis;
  /** One cell per x/y pair; when rows repeat a pair the last one wins, as it would have painted on top. */
  cells: HeatmapCell[];
  extent: [number, number] | null;
}

function readHeatmap(spec: HeatmapSpec): HeatmapData {
  const rows = spec.data ?? [];
  const { encoding, axes } = spec;
  const x = heatmapAxis(rows, encoding.x, axes?.x);
  const y = heatmapAxis(rows, encoding.y, axes?.y);
  const columnOf = new Map(x.records.map((record, i) => [record.key, i]));
  const lineOf = new Map(y.records.map((record, i) => [record.key, i]));
  const readX = accessor(encoding.x.field);
  const readY = accessor(encoding.y.field);
  const readColor = accessor(encoding.color.field);
  const cells = new Map<number, HeatmapCell>();
  for (const row of rows) {
    const value = toNumber(readColor(row));
    if (Number.isNaN(value)) continue;
    const column = columnOf.get(toKey(readX(row)));
    const line = lineOf.get(toKey(readY(row)));
    if (column === undefined || line === undefined) continue;
    cells.set(line * x.records.length + column, { column, line, value, row });
  }
  const drawn = [...cells.values()];
  return { x, y, cells: drawn, extent: heatmapColorDomain(drawn.map((cell) => cell.row), encoding.color.field) };
}

/** How the column labels are drawn: flat or rotated, and every how many columns. */
interface ColumnLabels {
  angle: number;
  every: number;
  /** Room one label has along its own direction. */
  budget: number;
  height: number;
}

/**
 * Flat labels while each column has room for its own. Every name matters, so
 * names that don't fit rotate, or else shorten to their column, as long as at
 * least half of each stays readable; numbers and dates (and names too dense for
 * either) are thinned instead.
 */
function planColumnLabels(axis: HeatmapAxis, width: number, height: number, tokens: ThemeTokens, labelAngle?: number): ColumnLabels {
  const { spacing, font } = tokens;
  const size = font.size.small;
  const step = width / axis.records.length;
  const widest = widestText(axis.records.map((record) => record.label), fontString(size, font.family, font.weight.normal));
  const flat = (every: number, budget: number): ColumnLabels => ({ angle: 0, every, budget: budget - spacing.xs, height: Math.ceil(size * 1.7) });
  const rotated = (angle: number): ColumnLabels => {
    const radians = (angle * Math.PI) / 180;
    const budget = Math.min(widest, height * MAX_LABEL_BAND_FRACTION);
    return {
      angle,
      budget,
      every: Math.max(1, Math.ceil(size / (step * Math.sin(radians)))),
      height: Math.ceil(budget * Math.sin(radians) + size * 1.35 * Math.cos(radians)) + 6,
    };
  };
  if (labelAngle !== undefined && labelAngle > 0) return rotated(Math.min(90, labelAngle));
  if (widest + spacing.md <= step) return flat(1, step);
  const every = Math.ceil((widest + spacing.md) / Math.max(1, step));
  const thinned = flat(every, Math.min(every * step, width / 3));
  if (labelAngle !== undefined || axis.ordered) return thinned;
  const diagonal = rotated(45);
  const legible = diagonal.every === 1;
  if (legible && diagonal.budget >= widest) return diagonal;
  if (step - spacing.xs >= widest / 2) return flat(1, step);
  return legible && diagonal.budget >= widest / 2 ? diagonal : thinned;
}

interface HeatmapLayout {
  grid: Rect;
  xScale: BandScale;
  yScale: BandScale;
  /** Cells too small for gaps and outlines: one contiguous field in a frame. */
  field: boolean;
  /** Null when hidden. */
  columnLabels: ColumnLabels | null;
  /** Room for row labels left of the grid; 0 when hidden. */
  rowGutter: number;
  xTitle?: string;
  yTitle?: string;
  legend: Rect | null;
}

/** Which optional chrome a layout keeps; the grid's own space comes first. */
interface HeatmapChrome {
  titles: boolean;
  legend: boolean;
}

function axisTitle(def: FieldDef, axis: AxisConfig | undefined): string | undefined {
  return axis?.show === false ? undefined : axis?.title ?? def.title;
}

const titleHeight = (tokens: ThemeTokens): number => Math.round(tokens.font.size.base * 1.35);

function layoutHeatmap(spec: HeatmapSpec, data: HeatmapData, content: Rect, tokens: ThemeTokens, clean: boolean): HeatmapLayout {
  const { x, y } = data;
  const { spacing, font } = tokens;
  const axes = spec.axes ?? {};
  const shows = (axis: AxisConfig | undefined): boolean => axis?.show !== false && axis?.labels !== false;
  const legend = rampLegendConfig(spec.legend, true);
  const widestRow = shows(axes.y)
    ? widestText(y.records.map((record) => record.label), fontString(font.size.small, font.family, font.weight.normal))
    : 0;
  const rowGutter = shows(axes.y) ? Math.ceil(clamp(widestRow + spacing.sm, 28, Math.min(110, content.width * 0.32))) : 0;

  const fit = (chrome: HeatmapChrome): HeatmapLayout => {
    const xTitle = chrome.titles ? axisTitle(spec.encoding.x, axes.x) : undefined;
    const yTitle = chrome.titles ? axisTitle(spec.encoding.y, axes.y) : undefined;
    const titleSpace = titleHeight(tokens) + spacing.xs;
    const left = rowGutter + (yTitle ? titleSpace : 0);
    const width = Math.max(0, content.width - left);
    const columnLabels = shows(axes.x) ? planColumnLabels(x, width, content.height, tokens, axes.x?.labelAngle) : null;
    const below = (columnLabels?.height ?? 0) + (xTitle ? titleSpace : 0);
    const legendHeight = rampLegendHeight(tokens);
    const legendSpace = legend && chrome.legend ? legendHeight + spacing.sm : 0;
    let grid: Rect = {
      x: content.x + left,
      y: content.y + (legend?.top ? legendSpace : 0),
      width,
      height: Math.max(0, content.height - below - legendSpace),
    };
    const field = clean && Math.min(grid.width / x.records.length, grid.height / y.records.length) < FIELD_MAX_CELL;
    const legendY = legend?.top ? content.y : grid.y + grid.height + below + spacing.xs;
    // A field's frame runs just outside its cells.
    if (field) grid = { x: grid.x + 1, y: grid.y + 1, width: Math.max(0, grid.width - 2), height: Math.max(0, grid.height - 2) };
    const padding = field ? { paddingInner: 0, paddingOuter: 0 } : { paddingInner: 0.06, paddingOuter: 0.02 };
    return {
      grid,
      xScale: bandScale({ domain: x.records.map((record) => record.key), range: [grid.x, grid.x + grid.width], ...padding }),
      yScale: bandScale({ domain: y.records.map((record) => record.key), range: [grid.y, grid.y + grid.height], ...padding }),
      field, columnLabels, rowGutter, xTitle, yTitle,
      legend: legendSpace ? { x: grid.x, y: legendY, width: grid.width, height: legendHeight } : null,
    };
  };

  const roomy = ({ grid }: HeatmapLayout): boolean => Math.min(grid.width, grid.height) >= MIN_VIABLE_PLOT_SIZE;
  let layout = fit({ titles: true, legend: true });
  if (!roomy(layout)) layout = fit({ titles: false, legend: true });
  if (!roomy(layout)) layout = fit({ titles: false, legend: false });
  return layout;
}

function heatmapMarks(data: HeatmapData, layout: HeatmapLayout, ramp: ColorRamp, tokens: ThemeTokens, emphasis: RenderContext['emphasis']): CellMark[] {
  const { xScale, yScale } = layout;
  const lefts = data.x.records.map((record) => xScale.map(record.key)!);
  const tops = data.y.records.map((record) => yScale.map(record.key)!);
  const radius = Math.min(2, tokens.radius.sm);
  // Thousands of cells share far fewer colors than an eye could tell apart, and each one costs parsing.
  const shades: string[] = [];
  return data.cells.map(({ column, line, value, row }) => ({
    key: `${data.x.records[column].key}\u0000${data.y.records[line].key}`,
    rect: { x: lefts[column], y: tops[line], width: xScale.bandwidth, height: yScale.bandwidth },
    radius,
    fill: shades[Math.round(ramp.at(value) * SHADES)] ??= rgbaToCss(ramp.fill(value)),
    ramp: { scheme: ramp.scheme, at: ramp.at(value) },
    emph: rowAlpha(emphasis, row),
    alpha: 1,
  }));
}

function drawHeatmapFrame(
  surface: Surface,
  tokens: ThemeTokens,
  grid: Rect,
  pen: RoughPen | null,
  roughness: number | null,
  field: boolean,
): void {
  const ctx = surface.marks.ctx;
  if (field) {
    frameField(ctx, grid, tokens);
  } else if (pen) {
    pen.rect(grid.x, grid.y, grid.width, grid.height, {
      stroke: tokens.color.border,
      roughness: (roughness ?? 0) * 0.6,
    });
  } else {
    ctx.strokeStyle = tokens.color.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(
      grid.x + 0.5,
      grid.y + 0.5,
      Math.max(0, grid.width - 1),
      Math.max(0, grid.height - 1),
    );
  }
}

/** Print each cell's value where it fits, in whichever ink contrasts with the cell as painted. */
function drawCellValues(surface: Surface, tokens: ThemeTokens, frame: readonly CellMark[], data: HeatmapData, layout: HeatmapLayout, format?: string): void {
  const { small, tiny } = tokens.font.size;
  const width = layout.xScale.bandwidth - 6;
  const height = layout.yScale.bandwidth - 2;
  const omit = (count: number, example?: string): void => {
    surface.labels?.omit({ role: 'data-label', reason: 'space', required: false, count, example, path: '/labels' });
  };
  if (height < tiny * 1.2 || width < tiny * 0.5) {
    omit(data.cells.length);
    return;
  }
  const values = new Map(data.cells.map((cell) => [`${data.x.records[cell.column].key}\u0000${data.y.records[cell.line].key}`, cell.value]));
  const print = figurePrinter(data.cells.map(({ value }) => value), format);
  const labelled = frame.flatMap((cell) => {
    const value = values.get(cell.key);
    return value === undefined || cell.alpha < 0.5 ? [] : [{ cell, text: print(value) }];
  });
  const weight = tokens.font.weight.medium;
  const fits = (text: string, size: number): boolean => measureText(text, fontString(size, tokens.font.family, weight)).width <= width;
  // One size across the grid: labels of mixed sizes would read as emphasis.
  const size = height >= small * 1.2 && labelled.every(({ text }) => fits(text, small)) ? small : tiny;
  const backdrop = knownBackdrop(surface, tokens);
  for (const { cell, text } of labelled) {
    if (!fits(text, size)) {
      omit(1, text);
      continue;
    }
    const fill = parseColor(cell.fill);
    const opacity = cell.emph * cell.alpha;
    const under = fill && (opacity < 1 && backdrop ? compositeOver(fill, opacity, backdrop) : { ...fill, a: 1 });
    addOverlayText(surface, tokens, {
      left: cell.rect.x + cell.rect.width / 2,
      top: cell.rect.y + cell.rect.height / 2,
      text,
      color: under ? inkOn(under, tokens) : tokens.color.text,
      size,
      weight,
      transform: 'translate(-50%, -50%)',
      background: under ? rgbaToCss(under) : undefined,
      path: '/labels',
    });
  }
}

function drawRowLabels(surface: Surface, tokens: ThemeTokens, layout: HeatmapLayout, { records, ordered }: HeatmapAxis): void {
  const { grid, yScale, rowGutter } = layout;
  if (!rowGutter) return;
  const size = tokens.font.size.small;
  const font = fontString(size, tokens.font.family, tokens.font.weight.normal);
  const budget = Math.max(0, rowGutter - tokens.spacing.sm);
  let previous = -Infinity;
  for (const { key, label } of records) {
    const middle = yScale.map(key)! + yScale.bandwidth / 2;
    const reason = middle - previous < size * 1.35 ? 'collision' : readableWithin(label, budget, font) ? null : 'unreadable';
    if (reason) {
      surface.labels?.omit({ role: 'axis-label', reason, required: !ordered, example: label, axis: 'y', path: '/encoding/y' });
      continue;
    }
    previous = middle;
    addOverlayText(surface, tokens, {
      left: grid.x - rowGutter,
      top: middle,
      width: budget,
      text: label,
      color: tokens.color.textMuted,
      size,
      align: 'right',
      transform: 'translateY(-50%)',
      maxWidth: budget,
      role: 'axis-label',
      axis: 'y',
      path: '/encoding/y',
    });
  }
}

function drawColumnLabels(surface: Surface, tokens: ThemeTokens, layout: HeatmapLayout, content: Rect, { records, ordered }: HeatmapAxis): void {
  const { grid, xScale, columnLabels: plan } = layout;
  if (!plan) return;
  const size = tokens.font.size.small;
  const font = fontString(size, tokens.font.family, tokens.font.weight.normal);
  const top = grid.y + grid.height + 6;
  const right = content.x + content.width;
  let previousEnd = -Infinity;
  records.forEach(({ key, label }, i) => {
    const omit = (reason: 'collision' | 'unreadable'): void =>
      surface.labels?.omit({ role: 'axis-label', reason, required: !ordered, example: label, axis: 'x', path: '/encoding/x' });
    if (i % plan.every !== 0) {
      omit('collision');
      return;
    }
    const center = xScale.map(key)! + xScale.bandwidth / 2;
    const base = { text: label, color: tokens.color.textMuted, size, role: 'axis-label', axis: 'x', path: '/encoding/x' } as const;
    if (plan.angle > 0) {
      // The text ends under its column and rises toward it from the left, where the canvas may be near.
      const cos = Math.cos((plan.angle * Math.PI) / 180);
      const budget = cos > 0.01 ? Math.min(plan.budget, (center - content.x) / cos) : plan.budget;
      if (!readableWithin(label, budget, font)) {
        omit('unreadable');
        return;
      }
      addText(surface, font, {
        ...base,
        left: Math.min(right - 1, center + (plan.angle === 90 ? size * 0.6 : 0)),
        top,
        align: 'right',
        transform: `translateX(-100%) rotate(-${plan.angle}deg)`,
        transformOrigin: '100% 0%',
        maxWidth: budget,
      });
      return;
    }
    if (!readableWithin(label, plan.budget, font)) {
      omit('unreadable');
      return;
    }
    const width = Math.min(plan.budget, measureText(label, font).width);
    const left = clamp(center - width / 2, content.x, right - width);
    if (left < previousEnd + 6) {
      omit('collision');
      return;
    }
    previousEnd = left + width;
    addOverlayText(surface, tokens, { ...base, left: left + width / 2, top, transform: 'translateX(-50%)', maxWidth: plan.budget });
  });
}

function drawAxisTitles(surface: Surface, tokens: ThemeTokens, spec: HeatmapSpec, layout: HeatmapLayout): void {
  const { grid, xTitle, yTitle, rowGutter, columnLabels } = layout;
  const { size, family, weight } = tokens.font;
  const font = fontString(size.base, family, weight.medium);
  const height = titleHeight(tokens);
  const text = { color: tokens.color.text, size: size.base, weight: weight.medium, role: 'axis-title' } as const;
  if (xTitle) {
    addText(surface, font, {
      ...text, text: xTitle, axis: 'x', left: grid.x + grid.width / 2, top: grid.y + grid.height + (columnLabels?.height ?? 0) + 2,
      transform: 'translateX(-50%)', maxWidth: grid.width,
    });
  }
  if (yTitle) {
    addText(surface, font, {
      ...text, text: yTitle, axis: 'y', left: grid.x - rowGutter - tokens.spacing.xs - height / 2, top: grid.y + grid.height / 2,
      transform: 'translate(-50%, -50%) rotate(-90deg)', maxWidth: grid.height,
    });
  }
  for (const [axis, drawn] of [['x', xTitle], ['y', yTitle]] as const) {
    const wanted = axisTitle(spec.encoding[axis], spec.axes?.[axis]);
    if (wanted && !drawn) surface.labels?.omit({ role: 'axis-title', reason: 'frame', required: true, example: wanted, axis, path: `/axes/${axis}` });
  }
}

function heatmapInteraction(spec: HeatmapSpec, data: HeatmapData, layout: HeatmapLayout, marks: readonly CellMark[], tokens: ThemeTokens): InteractionModel {
  const { x, y, color } = spec.encoding;
  const { grid, xScale, yScale } = layout;
  const columns = data.x.records.length;
  const at = new Map(data.cells.map((cell, i) => [cell.line * columns + cell.column, i]));
  const hit = (px: number, py: number): { cell: HeatmapCell; mark: CellMark } | null => {
    if (px < grid.x || px > grid.x + grid.width || py < grid.y || py > grid.y + grid.height) return null;
    const column = Math.floor((px - grid.x) / xScale.step);
    const line = Math.floor((py - grid.y) / yScale.step);
    const i = column < columns ? at.get(line * columns + column) : undefined;
    if (i === undefined) return null;
    const { rect } = marks[i];
    return px > rect.x + rect.width || py > rect.y + rect.height ? null : { cell: data.cells[i], mark: marks[i] };
  };

  return {
    region: grid,
    hitTest: (px, py) => {
      const found = hit(px, py);
      if (!found) return null;
      const { cell, mark } = found;
      return {
        key: mark.key,
        anchorX: mark.rect.x + mark.rect.width / 2,
        anchorY: mark.rect.y + mark.rect.height / 2,
        content: {
          title: `${data.x.records[cell.column].label} · ${data.y.records[cell.line].label}`,
          rows: [{ swatch: mark.fill, label: color.title ?? color.field, value: formatMeasure(cell.value, color.format) }],
        },
        draw: (ctx) => ringCell(ctx, mark.rect, mark.radius, tokens),
      };
    },
    pick: (px, py) => {
      const found = hit(px, py);
      if (!found) return null;
      const { row } = found.cell;
      return { kind: 'point', fields: [x.field, y.field], tuples: [[accessor(x.field)(row), accessor(y.field)(row)]] };
    },
  };
}

export function drawHeatmap(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const heatmap = spec as HeatmapSpec;
  const content = drawTitleBlock(surface, tokens, size, heatmap.title, heatmap.padding);
  const data = perDraw(context, 'heatmap', () => readHeatmap(heatmap));
  // No grid to draw: cells on screen fade out, and a later update fades its cells in.
  const drawLeavingCells = (): void => {
    const leaving = morphCells(surface, 'heatmap', [], context);
    if (leaving.length) paintCells(surface, leaving, tokens, null, { x: 0, y: 0, ...size });
  };

  if (!data.extent || content.width <= 0 || content.height <= 0) {
    drawLeavingCells();
    drawNoData(surface, tokens, content);
    return;
  }

  const sketch = resolveSketch(spec);
  const pen = sketch && data.x.records.length * data.y.records.length <= MAX_ROUGH_CELLS ? new RoughPen(surface.marks.ctx, sketch) : null;
  const layout = layoutHeatmap(heatmap, data, content, tokens, !pen);
  const { grid } = layout;
  if (grid.width < MIN_GRID_SIZE || grid.height < MIN_GRID_SIZE) {
    drawLeavingCells();
    return;
  }

  const { color } = heatmap.encoding;
  const ramp = colorRamp(themedScheme(heatmap.scheme, tokens), data.extent, color.scale, heatmap.midpoint);
  const marks = heatmapMarks(data, layout, ramp, tokens, context?.emphasis);
  const frame = morphCells(surface, 'heatmap', marks, context);
  paintCells(surface, frame, tokens, pen, grid);
  surface.evidence?.data(data.cells.length);

  drawHeatmapFrame(surface, tokens, grid, pen, sketch?.roughness ?? null, layout.field);
  if (heatmap.labels) {
    drawCellValues(surface, tokens, frame, data, layout, (typeof heatmap.labels === 'object' ? heatmap.labels.format : undefined) ?? color.format);
  }
  drawRowLabels(surface, tokens, layout, data.y);
  drawColumnLabels(surface, tokens, layout, content, data.x);
  drawAxisTitles(surface, tokens, heatmap, layout);
  if (layout.legend) {
    drawColorRampLegend(surface, tokens, layout.legend, {
      domain: ramp.domain,
      scheme: ramp.scheme,
      ramp,
      title: colorLegendTitle(heatmap, color),
      format: color.format,
      widthRatio: 0.48,
      minWidth: Math.min(grid.width, 120),
      maxWidth: Math.min(grid.width, 220),
      path: '/encoding/color',
    });
  } else if (rampLegendConfig(heatmap.legend, true)) {
    surface.labels?.omit({ role: 'legend', reason: 'frame', required: true, count: 1, path: '/legend' });
  }
  return heatmapInteraction(heatmap, data, layout, marks, tokens);
}
