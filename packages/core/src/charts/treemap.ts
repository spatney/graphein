import { rgbaToCss, parseColor, contrastRatio } from '../color';
import { figurePrinter, formatMeasure, formatNumber, formatValue, word } from '../format';
import { fontString, measureText, ellipsize } from '../render/text';
import type { MarkBoundary } from '../render/evidence';
import { roundedRect } from '../shape';
import { accessor, extentOf, toNumber, toKey } from '../util/data';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import { addOverlayText, drawTitleBlock } from './chrome';
import { compositeOver, contrastTarget, inkOn, knownBackdrop, toneForContrast } from './legibility';
import type { ChartSpec, TreemapSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import type { ThemeTokens } from '../theme';
import type { HoverPaintState, InteractionModel } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import type { RenderContext } from './index';
import type { Datum, Rect, RGBA, Size } from '../types';
import { categoryColorOf } from '../runtime/categories';
import { colorRamp, themedScheme } from './colorRamp';
import { rowsAlpha } from './emphasis';
import { perDraw } from './memo';
import { addCenteredEmptyMessage } from './emptyOverlay';
import { lerp, lerpRect, lerpValue, mixFill, morphInput, morphKeyed, stashMorphFrame, switchAt, type MorphPlan, type RampStop } from './morphFrame';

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
  /** Where a quantitative color sits on the scheme's ramp, so a morph can travel along it. */
  ramp?: RampStop;
  /** Source rows summed into the tile. */
  rows: Datum[];
}

interface GroupItem extends TreemapLayoutInput {
  key: string;
  label: string;
  value: number;
  leaves: Leaf[];
}

interface Tile extends Leaf {
  /** Layout cell: the hit target, including this tile's share of the gutter. */
  rect: Rect;
  /** Painted tile: the cell inset by half the gutter on each side. */
  paint: Rect;
  /** Corner radius of the painted tile. */
  radius: number;
  /** Emphasis opacity the tile was painted with. */
  alpha: number;
}

const MIN_LABEL_WIDTH = 38;
const MIN_LABEL_HEIGHT = 24;
/** Background shows through this gap between neighbouring tiles. */
const TILE_GUTTER = 2;
const TILE_RADIUS = 3;
/** Tiles fainter than this against the backdrop get a tone-on-tone hairline (the report's mark floor is 1.5). */
const PALE_TILE_CONTRAST = 1.6;
const TEXT_CONTRAST_MIN = 4.5;

/** The painted tile inside a layout cell; tiny cells keep a sliver rather than vanishing. */
function tilePaintRect(cell: Rect, gutter: number): Rect {
  const inset = Math.min(gutter / 2, cell.width / 4, cell.height / 4);
  return insetRect(cell, inset);
}

function tileRadius(paint: Rect): number {
  return Math.max(0, Math.min(TILE_RADIUS, paint.width / 4, paint.height / 4));
}

function cleanRect(rect: Rect): Rect {
  return {
    x: Number.isFinite(rect.x) ? rect.x : 0,
    y: Number.isFinite(rect.y) ? rect.y : 0,
    width: Math.max(0, Number.isFinite(rect.width) ? rect.width : 0),
    height: Math.max(0, Number.isFinite(rect.height) ? rect.height : 0),
  };
}

/** Running totals of a row's tile areas, so testing one more tile doesn't rescan the row. */
interface RowAreas {
  sum: number;
  min: number;
  max: number;
}

const EMPTY_ROW: RowAreas = { sum: 0, min: Infinity, max: 0 };

function withArea({ sum, min, max }: RowAreas, area: number): RowAreas {
  return { sum: sum + area, min: Math.min(min, area), max: Math.max(max, area) };
}

/** The most elongated aspect ratio in a row laid along `side`. */
function worst({ sum, min, max }: RowAreas, side: number): number {
  if (side <= 0 || sum <= 0 || min <= 0) return Infinity;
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
  let areas = EMPTY_ROW;

  const flush = () => {
    if (row.length === 0) return;
    rest = layoutRow(row, rest, out);
    row = [];
    areas = EMPTY_ROW;
  };

  for (const next of pending) {
    const side = Math.min(rest.width, rest.height);
    if (row.length > 0 && worst(withArea(areas, next.area), side) > worst(areas, side)) flush();
    row.push(next);
    areas = withArea(areas, next.area);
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

function labelFor(value: unknown, format?: string): string {
  return formatValue(value, format) || word('(blank)');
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
    if (!Number.isFinite(value)) continue;

    let leaf = totals.get(key);
    if (!leaf) {
      const colorValue = readColor ? readColor(row) : undefined;
      const colorNumber = colorValue === undefined ? undefined : toNumber(colorValue);
      leaf = {
        key,
        category: rawCategory,
        categoryLabel: labelFor(rawCategory, treemap.encoding.category.format),
        value: 0,
        group: rawGroup,
        groupKey,
        groupLabel: groupKey === undefined ? undefined : labelFor(rawGroup, treemap.encoding.group?.format),
        colorValue,
        colorNumber: Number.isFinite(colorNumber) ? colorNumber : undefined,
        fill: { r: 0, g: 0, b: 0, a: 1 },
        fillCss: '#000',
        rows: [],
      };
      totals.set(key, leaf);
      order.push(key);
    }
    leaf.value += value;
    leaf.rows.push(row);
  }

  // A refund can outweigh its sale: only the total decides whether a tile has area.
  return order.map((key) => totals.get(key)!).filter((leaf) => leaf.value > 0);
}

function colorLeaves(leaves: Leaf[], treemap: TreemapSpec, tokens: ThemeTokens, context: RenderContext | undefined): Leaf[] {
  const { color, group, category } = treemap.encoding;
  const fallback = parseColor(tokens.color.surface) ?? { r: 20, g: 184, b: 166, a: 1 };
  const numbers = leaves.map((leaf) => leaf.colorNumber ?? NaN);
  const quantitative = color?.type
    ? color.type === 'quantitative'
    : color !== undefined && leaves.length > 0 && numbers.every((n) => !Number.isNaN(n));
  if (color && quantitative) {
    const ramp = colorRamp(themedScheme(treemap.scheme, tokens), extentOf(numbers) ?? [0, 1], color.scale);
    for (const leaf of leaves) {
      leaf.colorNoData = leaf.colorNumber === undefined;
      if (leaf.colorNumber !== undefined) leaf.ramp = { scheme: ramp.scheme, at: ramp.at(leaf.colorNumber) };
      leaf.fill = leaf.colorNumber === undefined ? parseColor(tokens.color.border) ?? fallback : ramp.fill(leaf.colorNumber);
      leaf.fillCss = rgbaToCss(leaf.fill);
    }
    return leaves;
  }
  const field = (color ?? group ?? category).field;
  const colorOf = categoryColorOf(treemap.palette, tokens, field, treemap.data ?? [], context?.sourceData);
  for (const leaf of leaves) {
    leaf.fillCss = colorOf(color ? toKey(leaf.colorValue) : group ? leaf.groupKey ?? '' : toKey(leaf.category));
    leaf.fill = parseColor(leaf.fillCss) ?? fallback;
  }
  return leaves;
}

function buildGroups(leaves: readonly Leaf[]): GroupItem[] {
  const order: string[] = [];
  const groups = new Map<string, GroupItem>();
  for (const leaf of leaves) {
    const key = leaf.groupKey ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { key, label: leaf.groupLabel ?? word('(blank)'), value: 0, leaves: [] };
      groups.set(key, group);
      order.push(key);
    }
    group.value += leaf.value;
    group.leaves.push(leaf);
  }
  return order.map((key) => groups.get(key)!);
}

/** A pale tile's identifying hairline: its own hue, deepened just enough to read. */
function paleTileBoundary(tile: Leaf, backdrop: RGBA | null, tokens: ThemeTokens, opacity: number): MarkBoundary | undefined {
  if (!backdrop || contrastRatio(compositeOver(tile.fill, 1, backdrop), backdrop) >= PALE_TILE_CONTRAST) return undefined;
  const color = toneForContrast(tile.fillCss, contrastTarget(backdrop, tokens), backdrop, PALE_TILE_CONTRAST);
  return { color, opacity, width: 1 };
}

function drawTileShape(
  ctx: CanvasRenderingContext2D,
  pen: RoughPen | null,
  tile: Tile,
  stroke: string,
  boundary: MarkBoundary | undefined,
): void {
  const rect = tile.paint;
  if (rect.width <= 0 || rect.height <= 0) return;
  if (pen) {
    // A solid base keeps the value-encoding colour crisp (light tiles stay
    // legible on a dark page), while a same-family hachure overlay adds
    // hand-drawn "marker shading" so the tile doesn't read as a flat digital
    // block trapped inside a wobbly outline. The overlay carries the outline.
    pen.rect(rect.x, rect.y, rect.width, rect.height, { fill: tile.fillCss, fillStyle: 'solid' });
    pen.rect(rect.x, rect.y, rect.width, rect.height, {
      fill: textureShade(tile.fill),
      fillStyle: 'hachure',
      fillAlpha: 0.4,
      hachureGap: 7,
      stroke,
    });
    return;
  }
  ctx.fillStyle = tile.fillCss;
  ctx.beginPath();
  roundedRect(ctx, rect.x, rect.y, rect.width, rect.height, tile.radius);
  ctx.fill();
  if (boundary && rect.width > 1 && rect.height > 1) {
    ctx.strokeStyle = boundary.color;
    ctx.lineWidth = boundary.width;
    ctx.beginPath();
    roundedRect(ctx, rect.x + 0.5, rect.y + 0.5, rect.width - 1, rect.height - 1, Math.max(0, tile.radius - 0.5));
    ctx.stroke();
  }
}

/**
 * Name (bold) and value painted straight onto the tile in whichever neutral ink
 * contrasts more with the tile's own (possibly dimmed) colour — no badges.
 */
function addTileLabels(
  surface: Surface,
  tokens: ThemeTokens,
  tile: Tile,
  backdrop: RGBA | null,
  showValue: boolean,
  print: (value: number) => string,
): void {
  const rect = tile.paint;
  const compact = rect.width < MIN_LABEL_WIDTH || rect.height < MIN_LABEL_HEIGHT;
  const padX = compact ? 3 : 7;
  const padY = compact ? 2 : 6;
  const labelSize = tokens.font.size.small;
  const nameH = labelSize * 1.2;
  if (rect.width <= padX * 2 + 4 || rect.height < nameH + padY * 2) {
    surface.labels?.omit({ role: 'data-label', reason: 'space', required: true, example: tile.categoryLabel, path: '/labels' });
    return;
  }
  const valueSize = tokens.font.size.tiny;
  const labelFont = fontString(labelSize, tokens.font.family, tokens.font.weight.bold);
  const valueFont = fontString(valueSize, tokens.font.family);
  const maxTextWidth = rect.width - padX * 2;
  const labelText = ellipsize(tile.categoryLabel, maxTextWidth, labelFont);
  if (labelText === '' || labelText === '…' || (compact && labelText.length / Math.max(1, tile.categoryLabel.length) < 0.5)) {
    surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: true, example: tile.categoryLabel, path: '/labels' });
    return;
  }

  // The colour actually behind the text: the fill, composited when dimmed.
  const under = backdrop && (tile.alpha < 1 || tile.fill.a < 1)
    ? compositeOver(tile.fill, tile.alpha, backdrop)
    : { ...tile.fill, a: 1 };
  const ink = inkOn(under, tokens, TEXT_CONTRAST_MIN);
  const background = rgbaToCss(under);
  const inkRgba = parseColor(ink);
  const valueOpacity = inkRgba && contrastRatio(compositeOver(inkRgba, 0.82, under), under) >= TEXT_CONTRAST_MIN + 0.25 ? 0.82 : 1;

  addOverlayText(surface, tokens, {
    left: rect.x + padX,
    top: rect.y + padY,
    text: tile.categoryLabel,
    maxWidth: maxTextWidth,
    color: ink,
    size: labelSize,
    weight: tokens.font.weight.bold,
    background,
  });

  if (!showValue) return;
  const valueText = print(tile.value);
  // Show the value only when the whole number fits (a truncated number would
  // mislead) and the tile is tall enough for a second line.
  if (
    rect.height >= padY * 2 + nameH + 1 + valueSize * 1.2 &&
    measureText(valueText, valueFont).width <= maxTextWidth
  ) {
    addOverlayText(surface, tokens, {
      left: rect.x + padX,
      top: rect.y + padY + nameH + 1,
      text: valueText,
      color: ink,
      size: valueSize,
      opacity: valueOpacity === 1 ? undefined : valueOpacity,
      background,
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

/** A tile as drawn, keyed by group + category so an update can carry it to its new cell. */
interface TreemapMorphTile {
  key: string;
  /** The tile in pixel space; its `alpha` is the highlight, so emphasis changes fade instead of snapping. */
  tile: Tile;
  /** Fade for tiles arriving or leaving mid-morph. */
  alpha: number;
}

/** A group's frame and header, keyed by group. */
interface TreemapMorphGroup {
  key: string;
  group: GroupRect;
  alpha: number;
}

interface TreemapMorphFrame {
  tiles: TreemapMorphTile[];
  groups: TreemapMorphGroup[];
}

/** `rect` scaled by `k` about its center. */
function scaledRect(rect: Rect, k: number): Rect {
  return {
    x: rect.x + (rect.width * (1 - k)) / 2,
    y: rect.y + (rect.height * (1 - k)) / 2,
    width: rect.width * k,
    height: rect.height * k,
  };
}

/** `item` grown to fraction `k` of its size, about its center. */
function grownTile(item: TreemapMorphTile, k: number, alpha: number): TreemapMorphTile {
  const { tile } = item;
  return { ...item, tile: { ...tile, rect: scaledRect(tile.rect, k), paint: scaledRect(tile.paint, k), radius: tile.radius * k }, alpha };
}

const TREEMAP_MORPH: MorphPlan<TreemapMorphTile> = {
  lerp: (a, b, t) => {
    const { fill: fillCss, ramp } = mixFill({ fill: a.tile.fillCss, ramp: a.tile.ramp }, { fill: b.tile.fillCss, ramp: b.tile.ramp }, t);
    return {
      key: b.key,
      tile: {
        ...b.tile,
        rect: lerpRect(a.tile.rect, b.tile.rect, t),
        paint: lerpRect(a.tile.paint, b.tile.paint, t),
        radius: lerp(a.tile.radius, b.tile.radius, t),
        fill: fillCss === b.tile.fillCss ? b.tile.fill : (parseColor(fillCss) ?? b.tile.fill),
        fillCss,
        ramp,
        value: lerpValue(a.tile.value, b.tile.value, t),
        alpha: lerp(a.tile.alpha, b.tile.alpha, t),
      },
      alpha: lerp(a.alpha, b.alpha, t),
    };
  },
  enter: (b, t) => grownTile(b, t, t),
  exit: (a, t) => grownTile(a, 1 - t, a.alpha * (1 - t)),
};

const TREEMAP_GROUP_MORPH: MorphPlan<TreemapMorphGroup> = {
  lerp: (a, b, t) => ({
    key: b.key,
    group: { group: b.group.group, rect: lerpRect(a.group.rect, b.group.rect, t), headerH: switchAt(a.group.headerH, b.group.headerH, t) },
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => ({ ...b, alpha: t }),
  exit: (a, t) => ({ ...a, alpha: a.alpha * (1 - t) }),
};

/** A morph item as painted: its highlight scaled by its enter/exit fade. */
const fadedTile = (item: TreemapMorphTile): Tile => ({ ...item.tile, alpha: item.tile.alpha * item.alpha });

function drawNoPositiveTreemap(
  surface: Surface,
  tokens: ThemeTokens,
  content: Rect,
): void {
  addCenteredEmptyMessage(surface, tokens, content, word('No positive values'));
}

function layoutTreemapTiles(
  treemap: TreemapSpec,
  tokens: ThemeTokens,
  content: Rect,
  leaves: Leaf[],
  sketched: boolean,
  context?: RenderContext,
): { tiles: Tile[]; groupRects: GroupRect[] } {
  const tiles: Tile[] = [];
  const groupRects: GroupRect[] = [];
  // Modern tiles are separated by gutters and softly rounded; the hand-drawn
  // sketch style keeps its abutting tiles and wobbly outlines.
  const addTile = (leaf: Leaf, cell: Rect) => {
    const alpha = rowsAlpha(context?.emphasis, leaf.rows);
    const paint = sketched ? cell : tilePaintRect(cell, TILE_GUTTER);
    tiles.push({ ...leaf, rect: cell, paint, radius: sketched ? 0 : tileRadius(paint), alpha });
  };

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
      for (const leafNode of layoutTreemap(groupNode.item.leaves, inner)) addTile(leafNode.item, leafNode.rect);
    }
  } else {
    for (const leafNode of layoutTreemap(leaves, content)) addTile(leafNode.item, leafNode.rect);
  }
  return { tiles, groupRects };
}

/** Paint tiles at their own alpha; returns the source rows they represent. */
function paintTreemapTiles(
  surface: Surface,
  tokens: ThemeTokens,
  tiles: readonly Tile[],
  backdrop: RGBA | null,
  pen: RoughPen | null,
): number {
  const ctx = surface.marks.ctx;
  const stroke = tokens.color.textMuted;
  let represented = 0;
  ctx.save();
  for (const tile of tiles) {
    const { paint, alpha } = tile;
    const boundary = pen ? { color: stroke, opacity: 0.65, width: 1 } : paleTileBoundary(tile, backdrop, tokens, alpha);
    if (alpha !== 1) ctx.globalAlpha = alpha;
    drawTileShape(ctx, pen, tile, stroke, boundary);
    if (paint.width > 0 && paint.height > 0) {
      surface.evidence?.mark('tile', paint.x, paint.y, paint.width, paint.height, tile.fillCss, alpha, undefined, 1, undefined, alpha < 1, boundary);
      represented += tile.rows.length;
    }
    if (alpha !== 1) ctx.globalAlpha = 1;
  }
  ctx.restore();
  return represented;
}

function drawGroupFrames(
  surface: Surface,
  tokens: ThemeTokens,
  groups: readonly GroupRect[],
  pen: RoughPen | null,
  sketch: ReturnType<typeof resolveSketch>,
): void {
  const stroke = tokens.color.background;
  for (const { group, rect, headerH } of groups) {
    // Gutters already separate groups; only the hand-drawn style frames them.
    if (pen) pen.rect(rect.x, rect.y, rect.width, rect.height, { stroke, roughness: sketch!.roughness * 0.6 });
    if (headerH > 0) {
      const inset = pen ? 5 : 2 + TILE_GUTTER / 2;
      const headerW = Math.max(0, rect.width - inset * 2);
      addOverlayText(surface, tokens, {
        left: rect.x + inset,
        top: rect.y + 4,
        width: headerW,
        text: group.label,
        maxWidth: headerW,
        color: tokens.color.text,
        size: tokens.font.size.tiny,
        weight: tokens.font.weight.bold,
        opacity: 0.78,
      });
    } else {
      surface.labels?.omit({ role: 'data-label', reason: 'space', required: true, example: group.label, path: '/encoding/group' });
    }
  }
}

function buildTreemapInteraction(
  treemap: TreemapSpec,
  tokens: ThemeTokens,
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
  // Focus recedes every other tile; the hovered tile keeps its outline on top.
  const focusOn = hoverFocusEnabled(treemap);
  const veil = treemap.background ?? tokens.color.background;
  const paintTileHover = (ictx: CanvasRenderingContext2D, tile: Tile, strength: number): void => {
    const p = tile.paint;
    if (p.width <= 0 || p.height <= 0) return;
    if (focusOn) {
      paintCutoutVeil(ictx, content, veil, FOCUS_VEIL * strength, (c) => roundedRect(c, p.x, p.y, p.width, p.height, tile.radius));
    }
    // Outline the painted (rounded) tile: a background halo, then a crisp ink ring.
    ictx.save();
    ictx.globalAlpha = strength;
    for (const [width, color] of [[3, tokens.color.background], [1.5, tokens.color.text]] as const) {
      ictx.beginPath();
      roundedRect(ictx, p.x, p.y, p.width, p.height, tile.radius);
      ictx.lineWidth = width;
      ictx.strokeStyle = color;
      ictx.stroke();
    }
    ictx.restore();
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
          title: groupField ? `${tile.groupLabel ?? word('(blank)')} ▸ ${tile.categoryLabel}` : tile.categoryLabel,
          rows: [
            { swatch: tile.fillCss, label: valueLabel, value: formatMeasure(tile.value, treemap.encoding.value.format) },
            ...(colorLabel
              ? [{
                  label: colorLabel,
                  value: tile.colorNoData ? word('No data') : formatMeasure(tile.colorValue, treemap.encoding.color?.format),
                  muted: true,
                }]
              : []),
            { label: word('Share'), value: formatNumber(tile.value / total, '.1%'), muted: true },
          ],
        },
        paint: (ictx: CanvasRenderingContext2D, state: HoverPaintState) => paintTileHover(ictx, tile, state.focus),
        draw: (ictx: CanvasRenderingContext2D) => paintTileHover(ictx, tile, 1),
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
  const content = drawTitleBlock(surface, tokens, size, treemap.title, treemap.padding);
  const leaves = perDraw(context, 'treemap', () => colorLeaves(buildLeaves(treemap), treemap, tokens, context));
  const total = leaves.reduce((sum, leaf) => sum + leaf.value, 0);

  if (leaves.length === 0 || total <= 0 || content.width <= 0 || content.height <= 0) {
    // Tiles on screen shrink away; a later update grows its tiles in.
    const morph = morphInput<TreemapMorphFrame>(context);
    const leaving = morph ? morphKeyed(morph.from.tiles, [], morph.t, TREEMAP_MORPH).exits : [];
    stashMorphFrame<TreemapMorphFrame>(surface, 'treemap', { tiles: leaving, groups: [] });
    if (leaving.length) paintTreemapTiles(surface, tokens, leaving.map(fadedTile), knownBackdrop(surface, tokens), null);
    drawNoPositiveTreemap(surface, tokens, content);
    return;
  }

  // Morph frames paint on a transient view; its owner's ledger knows the backdrop.
  const backdrop = knownBackdrop(surface, tokens);
  const sketch = resolveSketch(treemap);
  const pen = sketch ? new RoughPen(surface.marks.ctx, sketch) : null;
  const { tiles, groupRects } = layoutTreemapTiles(treemap, tokens, content, leaves, pen !== null, context);
  // Update morph: tiles slide, resize and recolor from the ones on screen (new
  // ones grow out of their centers, removed ones shrink away), values count to
  // their new totals, and a changed highlight fades rather than snapping.
  const finalFrame: TreemapMorphFrame = {
    tiles: tiles.map((tile) => ({ key: tile.key, tile, alpha: 1 })),
    groups: groupRects.map((group) => ({ key: group.group.key, group, alpha: 1 })),
  };
  const morph = morphInput<TreemapMorphFrame>(context);
  const moved = morph && morphKeyed(morph.from.tiles, finalFrame.tiles, morph.t, TREEMAP_MORPH);
  const movedGroups = morph && morphKeyed(morph.from.groups, finalFrame.groups, morph.t, TREEMAP_GROUP_MORPH);
  stashMorphFrame<TreemapMorphFrame>(surface, 'treemap', moved && movedGroups
    ? { tiles: [...moved.exits, ...moved.items], groups: [...movedGroups.exits, ...movedGroups.items] }
    : finalFrame);

  const represented = paintTreemapTiles(surface, tokens, moved ? [...moved.exits, ...moved.items].map(fadedTile) : tiles, backdrop, pen);
  surface.evidence?.data(represented, 'aggregate');

  if (treemap.encoding.group) {
    const groups = movedGroups ? movedGroups.items.filter((item) => item.alpha >= 0.5).map((item) => item.group) : groupRects;
    drawGroupFrames(surface, tokens, groups, pen, sketch);
  }

  const labelled = moved ? moved.items.filter((item) => item.alpha >= 0.5).map(fadedTile) : tiles;
  const print = figurePrinter(labelled.map(({ value }) => value), treemap.encoding.value.format);
  for (const tile of labelled) addTileLabels(surface, tokens, tile, backdrop, treemap.labels !== false, print);

  return buildTreemapInteraction(treemap, tokens, content, tiles, total);
}
