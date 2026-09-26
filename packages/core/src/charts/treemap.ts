import { ordinalColorScale, sequentialColorScale, sequential, rgbaToCss, parseColor } from '../color';
import { formatValue } from '../format';
import { fontString, measureText, ellipsize } from '../render/text';
import { accessor, toNumber, toKey } from '../util/data';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import { addOverlayText, drawTitleBlock, CHROME_PAD } from './chrome';
import type { ChartSpec, TreemapSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import type { ThemeTokens } from '../theme';
import type { InteractionModel } from '../interaction/types';
import type { RenderContext } from './index';
import type { Datum, Rect, RGBA, Size } from '../types';

export interface TreemapLayoutInput {
  value: number;
}

export interface TreemapLayoutNode<T extends TreemapLayoutInput = TreemapLayoutInput> {
  item: T;
  rect: Rect;
}

interface Leaf extends TreemapLayoutInput {
  key: string;
  category: unknown;
  categoryLabel: string;
  value: number;
  group?: unknown;
  groupKey?: string;
  groupLabel?: string;
  colorValue?: unknown;
  colorNumber?: number;
  colorNoData?: boolean;
  fill: RGBA;
  fillCss: string;
  sourceRows: number;
}

interface GroupItem extends TreemapLayoutInput {
  key: string;
  label: string;
  value: number;
  leaves: Leaf[];
}

interface Tile extends Leaf {
  rect: Rect;
}

const MIN_LABEL_WIDTH = 38;
const MIN_LABEL_HEIGHT = 24;

function cleanRect(rect: Rect): Rect {
  return {
    x: Number.isFinite(rect.x) ? rect.x : 0,
    y: Number.isFinite(rect.y) ? rect.y : 0,
    width: Math.max(0, Number.isFinite(rect.width) ? rect.width : 0),
    height: Math.max(0, Number.isFinite(rect.height) ? rect.height : 0),
  };
}

function worst(row: readonly number[], side: number): number {
  if (row.length === 0 || side <= 0) return Infinity;
  let sum = 0;
  let min = Infinity;
  let max = 0;
  for (const area of row) {
    sum += area;
    min = Math.min(min, area);
    max = Math.max(max, area);
  }
  if (sum <= 0 || min <= 0) return Infinity;
  const side2 = side * side;
  return Math.max((side2 * max) / (sum * sum), (sum * sum) / (side2 * min));
}

function layoutRow<T extends TreemapLayoutInput>(
  row: readonly { item: T; area: number }[],
  rect: Rect,
  out: TreemapLayoutNode<T>[],
): Rect {
  const area = row.reduce((sum, d) => sum + d.area, 0);
  if (area <= 0 || rect.width <= 0 || rect.height <= 0) return rect;

  if (rect.height >= rect.width) {
    const h = Math.min(rect.height, area / rect.width);
    let x = rect.x;
    for (let i = 0; i < row.length; i++) {
      const w = i === row.length - 1 ? rect.x + rect.width - x : row[i].area / h;
      out.push({ item: row[i].item, rect: { x, y: rect.y, width: Math.max(0, w), height: h } });
      x += w;
    }
    return { x: rect.x, y: rect.y + h, width: rect.width, height: Math.max(0, rect.height - h) };
  }

  const w = Math.min(rect.width, area / rect.height);
  let y = rect.y;
  for (let i = 0; i < row.length; i++) {
    const h = i === row.length - 1 ? rect.y + rect.height - y : row[i].area / w;
    out.push({ item: row[i].item, rect: { x: rect.x, y, width: w, height: Math.max(0, h) } });
    y += h;
  }
  return { x: rect.x + w, y: rect.y, width: Math.max(0, rect.width - w), height: rect.height };
}

/** Squarified treemap layout. Input order is preserved for deterministic agent output. */
export function layoutTreemap<T extends TreemapLayoutInput>(items: readonly T[], rect: Rect): TreemapLayoutNode<T>[] {
  const box = cleanRect(rect);
  const total = items.reduce((sum, item) => (Number.isFinite(item.value) && item.value > 0 ? sum + item.value : sum), 0);
  const area = box.width * box.height;
  if (total <= 0 || area <= 0) return [];

  const pending = items
    .filter((item) => Number.isFinite(item.value) && item.value > 0)
    .map((item) => ({ item, area: (item.value / total) * area }));
  const out: TreemapLayoutNode<T>[] = [];
  let rest = box;
  let row: { item: T; area: number }[] = [];
  let rowAreas: number[] = [];

  const flush = () => {
    if (row.length === 0) return;
    rest = layoutRow(row, rest, out);
    row = [];
    rowAreas = [];
  };

  for (const next of pending) {
    const side = Math.min(rest.width, rest.height);
    if (row.length === 0 || worst([...rowAreas, next.area], side) <= worst(rowAreas, side)) {
      row.push(next);
      rowAreas.push(next.area);
    } else {
      flush();
      row.push(next);
      rowAreas.push(next.area);
    }
  }
  flush();
  return out;
}

function insetRect(rect: Rect, pad: number): Rect {
  return {
    x: rect.x + pad,
    y: rect.y + pad,
    width: Math.max(0, rect.width - pad * 2),
    height: Math.max(0, rect.height - pad * 2),
  };
}

function labelFor(value: unknown): string {
  const key = toKey(value);
  return key === '' ? '(blank)' : key;
}

/**
 * A hand-drawn hachure shade for a tile fill: shifted *away* from the fill's own
 * luminance (darker for light tiles, lighter for dark tiles) so the "marker"
 * streaks stay visible on any colour in the sequential/ordinal scale.
 */
function textureShade(fill: RGBA): string {
  const lum = (0.299 * fill.r + 0.587 * fill.g + 0.114 * fill.b) / 255;
  const k = lum > 0.5 ? 0.68 : 1.4;
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n * k)));
  return rgbaToCss({ r: c(fill.r), g: c(fill.g), b: c(fill.b), a: 1 });
}

function buildLeaves(treemap: TreemapSpec): Leaf[] {
  const readCategory = accessor(treemap.encoding.category.field);
  const readValue = accessor(treemap.encoding.value.field);
  const readGroup = treemap.encoding.group ? accessor(treemap.encoding.group.field) : null;
  const readColor = treemap.encoding.color ? accessor(treemap.encoding.color.field) : null;
  const order: string[] = [];
  const totals = new Map<string, Leaf>();

  for (const row of treemap.data ?? []) {
    const rawCategory = readCategory(row);
    const categoryKey = toKey(rawCategory);
    const rawGroup = readGroup ? readGroup(row) : undefined;
    const groupKey = readGroup ? toKey(rawGroup) : undefined;
    const key = groupKey === undefined ? categoryKey : `${groupKey}\u0000${categoryKey}`;
    const value = toNumber(readValue(row));
    if (!Number.isFinite(value) || value <= 0) continue;

    let leaf = totals.get(key);
    if (!leaf) {
      const colorValue = readColor ? readColor(row) : undefined;
      const colorNumber = colorValue === undefined ? undefined : toNumber(colorValue);
      leaf = {
        key,
        category: rawCategory,
        categoryLabel: labelFor(rawCategory),
        value: 0,
        group: rawGroup,
        groupKey,
        groupLabel: groupKey === undefined ? undefined : labelFor(rawGroup),
        colorValue,
        colorNumber: Number.isFinite(colorNumber) ? colorNumber : undefined,
        fill: { r: 0, g: 0, b: 0, a: 1 },
        fillCss: '#000',
        sourceRows: 0,
      };
      totals.set(key, leaf);
      order.push(key);
    }
    leaf.value += value;
    leaf.sourceRows++;
  }

  return order.map((key) => totals.get(key)!);
}

function colorLeaves(leaves: Leaf[], treemap: TreemapSpec, tokens: ThemeTokens): void {
  const fallback = parseColor(tokens.color.surface) ?? parseColor(tokens.color.palette[0] ?? '#14b8a6') ?? { r: 20, g: 184, b: 166, a: 1 };
  const color = treemap.encoding.color;
  const ordinal = ordinalColorScale({ palette: tokens.color.palette });
  const numericValues = color ? leaves.map((leaf) => leaf.colorNumber).filter((n): n is number => n !== undefined) : [];
  const numericColor = Boolean(color && (color.type === 'quantitative' || (numericValues.length > 0 && numericValues.length === leaves.length)));
  const domain: [number, number] = numericValues.length
    ? [Math.min(...numericValues), Math.max(...numericValues)]
    : [0, 1];
  const continuous = sequentialColorScale({ domain, interpolator: sequential(treemap.scheme ?? 'teal') });

  for (const leaf of leaves) {
    let fill: RGBA = fallback;
    if (color) {
      if (numericColor) {
        if (leaf.colorNumber === undefined) {
          fill = parseColor(tokens.color.border) ?? fallback;
          leaf.colorNoData = true;
        } else {
          fill = continuous.map(leaf.colorNumber);
        }
      }
      else fill = ordinal.map(toKey(leaf.colorValue));
    } else if (treemap.encoding.group && leaf.groupKey !== undefined) {
      fill = ordinal.map(leaf.groupKey);
    } else {
      fill = ordinal.map(leaf.categoryLabel);
    }
    leaf.fill = fill;
    leaf.fillCss = rgbaToCss(fill);
  }
}

function buildGroups(leaves: readonly Leaf[]): GroupItem[] {
  const order: string[] = [];
  const groups = new Map<string, GroupItem>();
  for (const leaf of leaves) {
    const key = leaf.groupKey ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { key, label: leaf.groupLabel ?? '(blank)', value: 0, leaves: [] };
      groups.set(key, group);
      order.push(key);
    }
    group.value += leaf.value;
    group.leaves.push(leaf);
  }
  return order.map((key) => groups.get(key)!);
}

function tileProbe(treemap: TreemapSpec, tile: Tile): Datum {
  const probe: Datum = { [treemap.encoding.category.field]: tile.category };
  const groupField = treemap.encoding.group?.field;
  if (groupField) probe[groupField] = tile.group;
  return probe;
}

function drawRect(ctx: CanvasRenderingContext2D, pen: RoughPen | null, rect: Rect, fill: RGBA, fillCss: string, stroke: string): void {
  if (rect.width <= 0 || rect.height <= 0) return;
  if (pen) {
    // A solid base keeps the value-encoding colour crisp (light tiles stay
    // legible on a dark page), while a same-family hachure overlay adds
    // hand-drawn "marker shading" so the tile doesn't read as a flat digital
    // block trapped inside a wobbly outline. The overlay carries the outline.
    pen.rect(rect.x, rect.y, rect.width, rect.height, { fill: fillCss, fillStyle: 'solid' });
    pen.rect(rect.x, rect.y, rect.width, rect.height, {
      fill: textureShade(fill),
      fillStyle: 'hachure',
      fillAlpha: 0.4,
      hachureGap: 7,
      stroke,
    });
    return;
  }
  ctx.fillStyle = fillCss;
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, Math.max(0, rect.width - 1), Math.max(0, rect.height - 1));
}

function addTileLabels(surface: Surface, tokens: ThemeTokens, tile: Tile, valueFormat?: string): void {
  const compact = tile.rect.width < MIN_LABEL_WIDTH || tile.rect.height < MIN_LABEL_HEIGHT;
  const pad = compact ? 2 : 5;
  const padX = compact ? 3 : 6;
  const padY = compact ? 1 : 2;
  const labelSize = tokens.font.size.small;
  if (tile.rect.width <= pad * 2 + padX * 2 + 2 ||
    tile.rect.height < labelSize + padY * 2 + pad * 2 + 2) {
    surface.labels?.omit({ role: 'data-label', reason: 'space', required: true, example: tile.categoryLabel, path: '/labels' });
    return;
  }
  const valueSize = tokens.font.size.tiny;
  const labelFont = fontString(labelSize, tokens.font.family, tokens.font.weight.bold);
  const valueFont = fontString(valueSize, tokens.font.family);
  // Text budget inside the tile padding and the pill's own padding + 1px border
  // on each side, so the rounded badge never spills past the tile edge.
  const maxTextWidth = tile.rect.width - pad * 2 - padX * 2 - 2;
  const labelText = ellipsize(tile.categoryLabel, maxTextWidth, labelFont);
  if (labelText === '' || labelText === '…' || (compact && labelText.length / Math.max(1, tile.categoryLabel.length) < 0.5)) {
    surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: true, example: tile.categoryLabel, path: '/labels' });
    return;
  }

  // A themed pill (solid fill + hairline border) keeps every label legible on
  // any tile colour, so labels read identically across fills — like the funnel.
  const pill = { background: tokens.color.surface, border: tokens.color.border, padX, padY } as const;

  addOverlayText(surface, tokens, {
    left: tile.rect.x + pad + 2,
    top: tile.rect.y + pad,
    text: tile.categoryLabel,
    maxWidth: maxTextWidth,
    color: tokens.color.text,
    size: labelSize,
    weight: tokens.font.weight.bold,
    pill,
  });

  const labelPillH = labelSize + padY * 2 + 2;
  const valuePillH = valueSize + padY * 2 + 2;
  const valueText = formatValue(tile.value, valueFormat);
  // Stack the value in its own pill only when the whole number fits (a truncated
  // number would mislead) and the tile is tall enough for a second row.
  if (
    tile.rect.height >= pad * 2 + labelPillH + 2 + valuePillH &&
    measureText(valueText, valueFont).width <= maxTextWidth
  ) {
    addOverlayText(surface, tokens, {
      left: tile.rect.x + pad + 2,
      top: tile.rect.y + pad + labelPillH + 2,
      text: valueText,
      color: tokens.color.textMuted,
      size: valueSize,
      pill,
    });
  } else {
    surface.labels?.omit({ role: 'data-label', reason: 'space', required: false, example: valueText, path: '/labels' });
  }
}

interface GroupRect {
  group: GroupItem;
  rect: Rect;
  headerH: number;
}

function drawNoPositiveTreemap(
  surface: Surface,
  tokens: ThemeTokens,
  content: Rect,
): void {
  addOverlayText(surface, tokens, {
    left: content.x,
    top: content.y + Math.max(CHROME_PAD.top, content.height / 2 - tokens.font.size.small / 2),
    width: content.width,
    text: 'No positive values',
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'center',
  });
}

function drawTreemapTiles(
  surface: Surface,
  treemap: TreemapSpec,
  tokens: ThemeTokens,
  content: Rect,
  leaves: Leaf[],
  context?: RenderContext,
): { tiles: Tile[]; groupRects: GroupRect[]; represented: number; pen: RoughPen | null; sketch: ReturnType<typeof resolveSketch> } {
  const ctx = surface.marks.ctx;
  const emphasis = context?.emphasis ?? null;
  const sketch = resolveSketch(treemap);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  const tiles: Tile[] = [];
  const groupRects: GroupRect[] = [];
  const stroke = tokens.color.background;
  let represented = 0;
  const drawTile = (tile: Tile) => {
    const alpha = emphasis ? (emphasis.match(tileProbe(treemap, tile)) ? 1 : emphasis.dim) : 1;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    drawRect(ctx, pen, tile.rect, tile.fill, tile.fillCss, stroke);
    if (tile.rect.width > 0 && tile.rect.height > 0) {
      surface.evidence?.mark('tile', tile.rect.x, tile.rect.y, tile.rect.width, tile.rect.height, tile.fillCss, alpha, undefined, 1, undefined, alpha < 1);
      represented += tile.sourceRows;
    }
    if (alpha !== 1) ctx.globalAlpha = 1;
  };

  ctx.save();
  if (treemap.encoding.group) {
    const groups = buildGroups(leaves);
    for (const groupNode of layoutTreemap(groups, content)) {
      const gRect = groupNode.rect;
      const headerH = gRect.width >= 46 && gRect.height >= 40 ? tokens.font.size.tiny + 8 : 0;
      groupRects.push({ group: groupNode.item, rect: gRect, headerH });
      const inner = insetRect(
        { x: gRect.x, y: gRect.y + headerH, width: gRect.width, height: Math.max(0, gRect.height - headerH) },
        2,
      );
      for (const leafNode of layoutTreemap(groupNode.item.leaves, inner)) {
        const tile = { ...leafNode.item, rect: leafNode.rect };
        tiles.push(tile);
        drawTile(tile);
      }
    }
  } else {
    for (const leafNode of layoutTreemap(leaves, content)) {
      const tile = { ...leafNode.item, rect: leafNode.rect };
      tiles.push(tile);
      drawTile(tile);
    }
  }
  ctx.restore();

  return { tiles, groupRects, represented, pen, sketch };
}

function drawGroupFrames(
  surface: Surface,
  tokens: ThemeTokens,
  treemap: TreemapSpec,
  groups: readonly GroupRect[],
  pen: RoughPen | null,
  sketch: ReturnType<typeof resolveSketch>,
): void {
  const ctx = surface.marks.ctx;
  const stroke = tokens.color.background;
  for (const { group, rect, headerH } of groups) {
    if (pen) pen.rect(rect.x, rect.y, rect.width, rect.height, { stroke, roughness: sketch!.roughness * 0.6 });
    else {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, Math.max(0, rect.width - 1), Math.max(0, rect.height - 1));
    }
    if (headerH > 0) {
      const headerW = Math.max(0, rect.width - 10);
      addOverlayText(surface, tokens, {
        left: rect.x + 5,
        top: rect.y + 4,
        width: headerW,
        text: group.label,
        maxWidth: headerW,
        color: tokens.color.text,
        size: tokens.font.size.tiny,
        weight: tokens.font.weight.bold,
        opacity: 0.78,
      });
    } else if (treemap.labels !== false) {
      surface.labels?.omit({ role: 'data-label', reason: 'space', required: true, example: group.label, path: '/encoding/group' });
    }
  }
}

function buildTreemapInteraction(
  treemap: TreemapSpec,
  content: Rect,
  tiles: readonly Tile[],
  total: number,
): InteractionModel {
  const valueLabel = treemap.encoding.value.title ?? treemap.encoding.value.field;
  const colorLabel = treemap.encoding.color?.title ?? treemap.encoding.color?.field;
  const categoryField = treemap.encoding.category.field;
  const groupField = treemap.encoding.group?.field;
  const hitTile = (px: number, py: number): Tile | null => {
    for (let i = tiles.length - 1; i >= 0; i--) {
      const tile = tiles[i];
      if (px >= tile.rect.x && px <= tile.rect.x + tile.rect.width && py >= tile.rect.y && py <= tile.rect.y + tile.rect.height) return tile;
    }
    return null;
  };

  return {
    region: { x: content.x, y: content.y, width: content.width, height: content.height },
    hitTest: (px, py) => {
      const tile = hitTile(px, py);
      if (!tile) return null;
      return {
        key: tile.key,
        anchorX: px,
        anchorY: py,
        content: {
          title: groupField ? `${tile.groupLabel ?? '(blank)'} ▸ ${tile.categoryLabel}` : tile.categoryLabel,
          rows: [
            { swatch: tile.fillCss, label: valueLabel, value: formatValue(tile.value, treemap.encoding.value.format) },
            ...(colorLabel
              ? [{
                  label: colorLabel,
                  value: tile.colorNoData ? 'no data' : formatValue(tile.colorValue, treemap.encoding.color?.format),
                  muted: true,
                }]
              : []),
            { label: 'share', value: `${((tile.value / total) * 100).toFixed(1)}%`, muted: true },
          ],
        },
      };
    },
    pick: (px, py) => {
      const tile = hitTile(px, py);
      if (!tile) return null;
      return groupField
        ? { kind: 'point', fields: [categoryField, groupField], tuples: [[tile.category, tile.group]] }
        : { kind: 'point', fields: [categoryField], tuples: [[tile.category]] };
    },
  };
}

export function drawTreemap(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  surface.evidence?.data(0, 'aggregate');
  const treemap = spec as TreemapSpec;
  const content = drawTitleBlock(surface, tokens, size, treemap.title);
  const leaves = buildLeaves(treemap);
  colorLeaves(leaves, treemap, tokens);
  const total = leaves.reduce((sum, leaf) => sum + leaf.value, 0);

  if (leaves.length === 0 || total <= 0 || content.width <= 0 || content.height <= 0) {
    drawNoPositiveTreemap(surface, tokens, content);
    return;
  }

  const { tiles, groupRects, represented, pen, sketch } = drawTreemapTiles(surface, treemap, tokens, content, leaves, context);
  surface.evidence?.data(represented, 'aggregate');

  if (treemap.encoding.group) {
    drawGroupFrames(surface, tokens, treemap, groupRects, pen, sketch);
  }

  if (treemap.labels !== false) {
    for (const tile of tiles) addTileLabels(surface, tokens, tile, treemap.encoding.value.format);
  }

  return buildTreemapInteraction(treemap, content, tiles, total);
}
