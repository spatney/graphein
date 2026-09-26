import { sequential, sequentialColorScale, rgbaToCss } from '../color';
import { formatValue } from '../format';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { bandScale } from '../scales';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, HeatmapSpec } from '../spec/types';
import type { Datum, Rect, Size } from '../types';
import type { ThemeTokens } from '../theme';
import { accessor, toKey, toNumber, uniqueValues } from '../util/data';
import type { InteractionModel } from '../interaction/types';
import type { RenderContext } from './index';
import { rowAlpha } from './emphasis';
import { addOverlayText, CHROME_PAD, drawTitleBlock } from './chrome';
import { drawCellBoundary } from './boundary';
import { drawNoData } from './noData';
import { drawColorRampLegend, readableWithin } from './colorRamp';

const MIN_GRID_SIZE = 8;
/** Above this cell count, sketch mode keeps clean cells (rough fills get too dense/slow). */
const MAX_ROUGH_CELLS = 800;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finite(value: number): boolean {
  return Number.isFinite(value);
}

interface CategoryValue {
  key: string;
  label: string;
  raw: unknown;
}

function categoryValues(rows: readonly Datum[], field: string, format?: string): CategoryValue[] {
  return uniqueValues(rows, field).map((raw) => ({
    key: toKey(raw),
    label: raw == null ? '' : formatValue(raw, format),
    raw,
  }));
}

function measureMax(labels: readonly string[], font: string): number {
  let max = 0;
  for (const label of labels) max = Math.max(max, measureText(label, font).width);
  return max;
}

export function heatmapColorDomain(rows: readonly Datum[], field: string): [number, number] | null {
  const read = accessor(field);
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    const value = toNumber(read(row));
    if (!finite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return min === Infinity ? null : [min, max];
}

function drawRoundedCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  if (!finite(x) || !finite(y) || !finite(width) || !finite(height) || width <= 0 || height <= 0)
    return;
  ctx.beginPath();
  roundedRect(ctx, x, y, width, height, Math.min(radius, width / 2, height / 2));
  ctx.fill();
}

type BandScaleModel = ReturnType<typeof bandScale>;
type HeatmapColorScale = ReturnType<typeof sequentialColorScale>;

interface HeatmapCellValue {
  value: number;
  xRaw: unknown;
  yRaw: unknown;
  fill: string;
}

interface HeatmapPaintArgs {
  surface: Surface;
  rows: readonly Datum[];
  readX: (row: Datum) => unknown;
  readY: (row: Datum) => unknown;
  readColor: (row: Datum) => unknown;
  xScale: BandScaleModel;
  yScale: BandScaleModel;
  cscale: HeatmapColorScale;
  grid: Rect;
  cellRadius: number;
  tokens: ThemeTokens;
  emphasis: RenderContext['emphasis'] | null;
  pen: RoughPen | null;
}

function paintHeatmapCells(args: HeatmapPaintArgs): Map<string, HeatmapCellValue> {
  const { surface, rows, readX, readY, readColor, xScale, yScale, cscale, grid, cellRadius, tokens, emphasis, pen } = args;
  const ctx = surface.marks.ctx;
  const cellValue = new Map<string, HeatmapCellValue>();
  let represented = 0;

  ctx.save();
  ctx.beginPath();
  ctx.rect(grid.x, grid.y, grid.width, grid.height);
  ctx.clip();

  for (const row of rows) {
    const value = toNumber(readColor(row));
    if (!finite(value)) continue;

    const rawX = readX(row);
    const rawY = readY(row);
    const xk = toKey(rawX);
    const yk = toKey(rawY);
    const sx = xScale.map(xk);
    const sy = yScale.map(yk);
    if (sx === undefined || sy === undefined) continue;

    const fill = rgbaToCss(cscale.map(value));
    cellValue.set(`${xk}\u0000${yk}`, { value, xRaw: rawX, yRaw: rawY, fill });
    const alpha = rowAlpha(emphasis, row);
    represented++;
    ctx.globalAlpha = alpha;
    if (pen) {
      pen.rect(sx, sy, xScale.bandwidth, yScale.bandwidth, { fill, fillStyle: 'solid' });
    } else {
      ctx.fillStyle = fill;
      drawRoundedCell(ctx, sx, sy, xScale.bandwidth, yScale.bandwidth, cellRadius);
    }
    const boundary = drawCellBoundary(
      ctx,
      sx,
      sy,
      xScale.bandwidth,
      yScale.bandwidth,
      cellRadius,
      tokens,
      alpha,
      pen,
    );
    surface.evidence?.mark(
      'cell',
      sx,
      sy,
      xScale.bandwidth,
      yScale.bandwidth,
      fill,
      alpha,
      grid,
      1,
      undefined,
      alpha < 1,
      boundary,
    );
    ctx.globalAlpha = 1;
  }

  ctx.restore();
  surface.evidence?.data(represented);
  return cellValue;
}

function drawHeatmapFrame(
  surface: Surface,
  tokens: ThemeTokens,
  grid: Rect,
  pen: RoughPen | null,
  roughness: number | null,
): void {
  const ctx = surface.marks.ctx;
  if (pen) {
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

interface HeatmapLabelArgs {
  surface: Surface;
  tokens: ThemeTokens;
  content: Rect;
  grid: Rect;
  size: Size;
  xCats: readonly CategoryValue[];
  yCats: readonly CategoryValue[];
  xScale: BandScaleModel;
  yScale: BandScaleModel;
  labelSize: number;
  labelFont: string;
  leftGutter: number;
}

function drawHeatmapYLabels(args: HeatmapLabelArgs): void {
  const { surface, tokens, content, yCats, yScale, labelSize, labelFont, leftGutter } = args;
  const yLabelBudget = Math.max(0, leftGutter - tokens.spacing.sm);
  const yLabelMinGap = labelSize * 1.35;
  let lastYLabelMid = -Infinity;
  for (const cat of yCats) {
    const sy = yScale.map(cat.key);
    if (sy === undefined) continue;
    const mid = sy + yScale.bandwidth / 2;
    if (mid - lastYLabelMid < yLabelMinGap) {
      surface.labels?.omit({
        role: 'axis-label',
        reason: 'collision',
        required: true,
        example: cat.label,
        axis: 'y',
        path: '/encoding/y',
      });
      continue;
    }
    if (!readableWithin(cat.label, yLabelBudget, labelFont)) {
      surface.labels?.omit({
        role: 'axis-label',
        reason: 'unreadable',
        required: true,
        example: cat.label,
        axis: 'y',
        path: '/encoding/y',
      });
      continue;
    }
    addOverlayText(surface, tokens, {
      left: content.x,
      top: mid,
      width: yLabelBudget,
      text: cat.label,
      color: tokens.color.textMuted,
      size: labelSize,
      align: 'right',
      transform: 'translateY(-50%)',
      maxWidth: yLabelBudget,
      role: 'axis-label',
      axis: 'y',
      path: '/encoding/y',
    });
    lastYLabelMid = mid;
  }
}

function drawHeatmapXLabels(args: HeatmapLabelArgs): void {
  const { surface, tokens, grid, size, xCats, xScale, labelSize, labelFont } = args;
  const widestX = measureMax(xCats.map((cat) => cat.label), labelFont);
  const every = Math.max(1, Math.ceil((widestX + tokens.spacing.md) / Math.max(1, xScale.step)));
  const xLabelTop = grid.y + grid.height + 6;
  xCats.forEach((cat, index) => {
    if (index % every !== 0) {
      surface.labels?.omit({
        role: 'axis-label',
        reason: 'collision',
        required: true,
        example: cat.label,
        axis: 'x',
        path: '/encoding/x',
      });
      return;
    }
    const sx = xScale.map(cat.key);
    if (sx === undefined) return;
    const maxWidth = Math.max(0, Math.min(xScale.step - tokens.spacing.xs, size.width - 4));
    if (!readableWithin(cat.label, maxWidth, labelFont)) {
      surface.labels?.omit({
        role: 'axis-label',
        reason: 'unreadable',
        required: true,
        example: cat.label,
        axis: 'x',
        path: '/encoding/x',
      });
      return;
    }
    addOverlayText(surface, tokens, {
      left: sx + xScale.bandwidth / 2,
      top: xLabelTop,
      text: cat.label,
      color: tokens.color.textMuted,
      size: labelSize,
      transform: 'translateX(-50%)',
      maxWidth,
      role: 'axis-label',
      axis: 'x',
      path: '/encoding/x',
    });
  });
}

interface HeatmapInteractionArgs {
  heatmap: HeatmapSpec;
  tokens: ThemeTokens;
  grid: Rect;
  xCats: readonly CategoryValue[];
  yCats: readonly CategoryValue[];
  xScale: BandScaleModel;
  yScale: BandScaleModel;
  cellValue: ReadonlyMap<string, HeatmapCellValue>;
  cellRadius: number;
}

function buildHeatmapInteraction(args: HeatmapInteractionArgs): InteractionModel {
  const { heatmap, tokens, grid, xCats, yCats, xScale, yScale, cellValue, cellRadius } = args;
  const { x, y, color } = heatmap.encoding;
  const bw = xScale.bandwidth;
  const bh = yScale.bandwidth;
  const colorLabel = color.title ?? color.field;
  const hitCell = (px: number, py: number) => {
    if (px < grid.x || px > grid.x + grid.width || py < grid.y || py > grid.y + grid.height)
      return null;
    const xi = Math.floor((px - grid.x) / xScale.step);
    const yi = Math.floor((py - grid.y) / yScale.step);
    const xc = xCats[xi];
    const yc = yCats[yi];
    if (!xc || !yc) return null;
    const sx = xScale.map(xc.key);
    const sy = yScale.map(yc.key);
    if (sx === undefined || sy === undefined || px > sx + bw || py > sy + bh) return null;
    const cell = cellValue.get(`${xc.key}\u0000${yc.key}`);
    return cell ? { xc, yc, sx, sy, cell } : null;
  };

  return {
    region: grid,
    hitTest: (px, py) => {
      const hit = hitCell(px, py);
      if (!hit) return null;
      const { xc, yc, sx, sy, cell } = hit;
      return {
        key: `${xc.key}\u0000${yc.key}`,
        anchorX: sx + bw / 2,
        anchorY: sy + bh / 2,
        content: {
          title: `${xc.label} · ${yc.label}`,
          rows: [
            {
              swatch: cell.fill,
              label: colorLabel,
              value: formatValue(cell.value, color.format),
            },
          ],
        },
        draw: (ictx) => {
          ictx.save();
          ictx.beginPath();
          roundedRect(ictx, sx, sy, bw, bh, cellRadius);
          ictx.lineWidth = 3;
          ictx.strokeStyle = tokens.color.background;
          ictx.stroke();
          ictx.beginPath();
          roundedRect(ictx, sx, sy, bw, bh, cellRadius);
          ictx.lineWidth = 1.5;
          ictx.strokeStyle = tokens.color.text;
          ictx.stroke();
          ictx.restore();
        },
      };
    },
    pick: (px, py) => {
      const hit = hitCell(px, py);
      if (!hit) return null;
      return { kind: 'point', fields: [x.field, y.field], tuples: [[hit.cell.xRaw, hit.cell.yRaw]] };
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
  const emphasis = context?.emphasis ?? null;
  const content = drawTitleBlock(surface, tokens, size, heatmap.title);
  const rows = heatmap.data ?? [];
  const { x, y, color } = heatmap.encoding;
  const xCats = categoryValues(rows, x.field, x.format);
  const yCats = categoryValues(rows, y.field, y.format);
  const colorDomain = heatmapColorDomain(rows, color.field);

  if (
    xCats.length === 0 ||
    yCats.length === 0 ||
    !colorDomain ||
    content.width <= 0 ||
    content.height <= 0
  ) {
    drawNoData(surface, tokens, content);
    return;
  }

  const labelSize = tokens.font.size.small;
  const labelFont = fontString(labelSize, tokens.font.family, tokens.font.weight.normal);
  const yLabelWidth = measureMax(yCats.map((cat) => cat.label), labelFont);
  const leftGutter = Math.ceil(
    clamp(yLabelWidth + tokens.spacing.sm, 28, Math.min(110, content.width * 0.32)),
  );
  const xLabelHeight = Math.ceil(labelSize * 1.7);
  const legendHeight = Math.ceil(labelSize + 24);
  const gridTop = content.y + Math.min(tokens.spacing.xs, CHROME_PAD.top);
  const grid: Rect = {
    x: content.x + leftGutter,
    y: gridTop,
    width: Math.max(0, content.width - leftGutter),
    height: Math.max(
      0,
      content.y + content.height - gridTop - xLabelHeight - legendHeight - tokens.spacing.sm,
    ),
  };

  if (grid.width < MIN_GRID_SIZE || grid.height < MIN_GRID_SIZE) return;

  const xScale = bandScale({
    domain: xCats.map((cat) => cat.key),
    range: [grid.x, grid.x + grid.width],
    paddingInner: 0.06,
    paddingOuter: 0.02,
  });
  const yScale = bandScale({
    domain: yCats.map((cat) => cat.key),
    range: [grid.y, grid.y + grid.height],
    paddingInner: 0.06,
    paddingOuter: 0.02,
  });
  const interp = sequential(heatmap.scheme ?? 'teal');
  const cscale = sequentialColorScale({ domain: colorDomain, interpolator: interp });
  const readX = accessor(x.field);
  const readY = accessor(y.field);
  const readColor = accessor(color.field);
  const ctx = surface.marks.ctx;
  const cellRadius = Math.min(2, tokens.radius.sm);
  const sketch = resolveSketch(spec);
  const pen =
    sketch && xCats.length * yCats.length <= MAX_ROUGH_CELLS ? new RoughPen(ctx, sketch) : null;
  const cellValue = paintHeatmapCells({
    surface,
    rows,
    readX,
    readY,
    readColor,
    xScale,
    yScale,
    cscale,
    grid,
    cellRadius,
    tokens,
    emphasis,
    pen,
  });

  drawHeatmapFrame(surface, tokens, grid, pen, sketch?.roughness ?? null);
  const labelArgs = { surface, tokens, content, grid, size, xCats, yCats, xScale, yScale, labelSize, labelFont, leftGutter };
  drawHeatmapYLabels(labelArgs);
  drawHeatmapXLabels(labelArgs);

  drawColorRampLegend(
    surface,
    tokens,
    {
      x: grid.x,
      y: grid.y + grid.height + xLabelHeight + tokens.spacing.xs,
      width: grid.width,
      height: legendHeight,
    },
    {
      domain: colorDomain,
      scheme: heatmap.scheme ?? 'teal',
      format: heatmap.encoding.color.format,
      widthRatio: 0.48,
      minWidth: Math.min(grid.width, 120),
      maxWidth: Math.min(grid.width, 220),
      path: '/encoding/color',
    },
  );

  const tt = heatmap.tooltip;
  if (tt === false || (tt && typeof tt === 'object' && tt.show === false)) return;
  return buildHeatmapInteraction({ heatmap, tokens, grid, xCats, yCats, xScale, yScale, cellValue, cellRadius });
}
