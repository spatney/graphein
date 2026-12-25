import type { Surface } from '../render/surface';
import { fontString, measureText, widestText } from '../render/text';
import { RoughPen } from '../rough';
import { bandScale, type BandScale, type ContinuousScale } from '../scales';
import type { ChartSpec, DumbbellSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Rect, Size } from '../types';
import type { InteractionModel } from '../interaction/types';
import type { RenderContext } from './index';
import { placeXLabels } from '../axes/tickLabels';
import { crisp } from '../util/math';
import { buildDumbbellModel, type DumbbellDot, type DumbbellGroup, type DumbbellModel, type DumbbellRow } from '../runtime/dumbbell';
import { valueScale } from '../runtime/valueScale';
import { addOverlayText, CHROME_PAD, drawCategoricalLegend, drawTitleBlock, legendTitle, type LegendEntry } from './chrome';
import { rowAlpha } from './emphasis';
import { backdropColor } from './legibility';
import { lerp, lerpValue, mixColor, morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';
import { figurePrinter, formatMeasure, word } from '../format';

/** Band below the plot for the value tick labels. */
const TICK_BAND = 28;
/** Distance from a dot's edge to its value label. */
const VALUE_LABEL_GAP = 4;
/** Clear space between a category name and a value label left of the first dot. */
const NAME_CLEARANCE = 8;

interface PixelDot extends DumbbellDot {
  x: number;
  y: number;
  color: string;
  label: string;
  /** False when an explicit domain leaves the value off the axis: only the connector runs to the edge. */
  shown: boolean;
}

interface PixelRow extends DumbbellRow {
  y: number;
  pixelDots: PixelDot[];
}

/** A dot as drawn, keyed by group within its row. */
interface DumbbellMorphDot {
  key: string;
  x: number;
  color: string;
  value: number;
  /** Fade for a group arriving or leaving within a persisting row; 0 for an off-axis dot. */
  alpha: number;
  /** Highlight alpha of the dot's own row. */
  emph: number;
}

/** A row as drawn, keyed by category so an update carries it to its new slot and values. */
interface DumbbellMorphRow {
  key: string;
  label: string;
  y: number;
  /** x-sorted. */
  dots: DumbbellMorphDot[];
  r: number;
  connectorW: number;
  /** The connector's highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for rows arriving or leaving mid-morph. */
  alpha: number;
}

/** One persisting row's dots at `t`: arrivals slide out of the old connector, leavers into the new one. */
function morphDots(from: readonly DumbbellMorphDot[], to: readonly DumbbellMorphDot[], t: number): DumbbellMorphDot[] {
  const onto = (dots: readonly DumbbellMorphDot[], x: number): number =>
    dots.length > 0 ? clamp(x, dots[0].x, dots[dots.length - 1].x) : x;
  const { items, exits } = morphKeyed(from, to, t, {
    lerp: (a, b, k) => ({
      ...b,
      x: lerp(a.x, b.x, k),
      color: mixColor(a.color, b.color, k),
      value: lerpValue(a.value, b.value, k),
      alpha: lerp(a.alpha, b.alpha, k),
      emph: lerp(a.emph, b.emph, k),
    }),
    enter: (b, k) => ({ ...b, x: lerp(onto(from, b.x), b.x, k), alpha: b.alpha * k }),
    exit: (a, k) => ({ ...a, x: lerp(a.x, onto(to, a.x), k), alpha: a.alpha * (1 - k) }),
  });
  return [...items, ...exits].sort((p, q) => p.x - q.x);
}

const DUMBBELL_MORPH: MorphPlan<DumbbellMorphRow> = {
  lerp: (a, b, t) => ({
    ...b,
    y: lerp(a.y, b.y, t),
    dots: morphDots(a.dots, b.dots, t),
    r: lerp(a.r, b.r, t),
    connectorW: lerp(a.connectorW, b.connectorW, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => ({ ...b, alpha: t }),
  exit: (a, t) => ({ ...a, alpha: a.alpha * (1 - t) }),
};

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function drawConnector(ctx: CanvasRenderingContext2D, pen: RoughPen | null, x1: number, x2: number, y: number, width: number, tokens: ThemeTokens): void {
  if (pen) {
    pen.polyline(
      [
        { x: x1, y },
        { x: x2, y },
      ],
      { stroke: tokens.color.axis, roughness: 0.65 },
    );
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.strokeStyle = tokens.color.axis;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
}

function drawDot(ctx: CanvasRenderingContext2D, pen: RoughPen | null, x: number, y: number, r: number, color: string, ring: string): void {
  if (pen) {
    pen.circle(x, y, r + 1.5, { fill: ring, stroke: ring });
    pen.circle(x, y, r, { fill: color, stroke: ring });
    return;
  }
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, r * 0.3);
  ctx.strokeStyle = ring;
  ctx.stroke();
}

interface DumbbellLayout {
  plot: Rect;
  /** Right edge of the category names; value labels keep clear of it. */
  labelRight: number;
  labelWidth: number;
  band: BandScale;
  dotR: number;
  scale: ContinuousScale;
  valueTitle?: string;
  categoryTitle?: string;
  /** Writes a value label. */
  print(value: number): string;
  /** Titles given up so a short chart keeps its rows. */
  droppedTitles: { text: string; axis: 'x' | 'y' }[];
}

/**
 * Rows are sized first — their height sets the dot radius — and then the sides
 * reserve what overhangs the value axis: dots at the domain edges, half of the
 * outer tick labels, and the value labels beside the outermost dots.
 */
function layoutDumbbell(content: Rect, model: DumbbellModel, tokens: ThemeTokens): DumbbellLayout {
  const { axes, encoding, labels } = model.spec;
  const f = tokens.font;
  const tiny = fontString(f.size.tiny, f.family, f.weight.normal);
  const titleHeight = Math.round(f.size.base * 1.35);
  const valueLabels = axes?.x?.show !== false && axes?.x?.labels !== false;
  const categoryLabels = axes?.y?.show !== false && axes?.y?.labels !== false;
  let valueTitle = axes?.x?.show !== false ? axes?.x?.title ?? encoding.value.title : undefined;
  let categoryTitle = axes?.y?.show !== false ? axes?.y?.title ?? encoding.category.title : undefined;
  const droppedTitles: DumbbellLayout['droppedTitles'] = [];
  const tickBand = valueLabels ? TICK_BAND : 4;
  if ((valueTitle || categoryTitle) && content.height - tickBand - titleHeight < 72) {
    if (valueTitle) droppedTitles.push({ text: valueTitle, axis: 'x' });
    if (categoryTitle) droppedTitles.push({ text: categoryTitle, axis: 'y' });
    valueTitle = categoryTitle = undefined;
  }

  const height = Math.max(0, content.height - tickBand - (valueTitle ? titleHeight : 0));
  const band = bandScale({ domain: model.categories, range: [content.y, content.y + height], paddingInner: 0.45, paddingOuter: 0.25 });
  // Size dots (and their connector) to the row band so sparse, tall charts read
  // as substantial rather than a few small dots lost in whitespace.
  const dotR = clamp(band.bandwidth * 0.16, 4, 13);
  const overhang = dotR + VALUE_LABEL_GAP;

  const start = content.x + (categoryTitle ? titleHeight + 4 : 0);
  const names = widestText(model.rows.map((row) => row.catLabel), fontString(f.size.small, f.family, f.weight.normal));
  const nameGap = Math.max(tokens.spacing.sm, overhang);
  const gutter = categoryLabels ? Math.ceil(Math.min(content.width * 0.3, Math.max(42, names + nameGap))) : overhang;
  const labelRight = start + gutter - nameGap;
  const halfTick = valueLabels ? widestText(model.valueTicks.map((tick) => tick.label), tiny) / 2 + 3 : 0;
  const values = model.rows.flatMap(({ dots }) => dots.map(({ value }) => value));
  const print = figurePrinter(values, model.format);
  const widestValue = labels ? widestText(values.map(print), tiny) : 0;
  const right = content.x + content.width
    - Math.ceil(Math.max(8, overhang, Math.min(halfTick, content.width * 0.15), labels ? Math.min(content.width * 0.2, widestValue) + overhang + 1 : 0));

  let left = start + gutter;
  if (labels) {
    // A label left of a row's first dot must clear the category names, wherever
    // that dot lands: solve left + at·(right − left) − overhang − width ≥ labelRight + clearance.
    const unit = valueScale(encoding.value.scale, model.valueDomain, [0, 1]);
    for (const row of model.rows) {
      const placed = row.dots.map((dot) => ({ value: dot.value, at: unit.map(dot.value) })).filter((dot) => Number.isFinite(dot.at));
      if (placed.length < 2) continue;
      const first = placed.reduce((a, b) => (b.at < a.at ? b : a));
      const at = clamp(first.at, 0, 0.95);
      const room = labelRight + NAME_CLEARANCE + overhang + measureText(print(first.value), tiny).width;
      left = Math.max(left, (room - at * right) / (1 - at));
    }
    left = Math.min(left, content.x + content.width * 0.45);
  }
  const plot = { x: left, y: content.y, width: Math.max(0, right - left), height };
  return {
    plot, band, dotR, labelRight, print,
    labelWidth: categoryLabels ? Math.max(0, labelRight - start) : 0,
    scale: valueScale(encoding.value.scale, model.valueDomain, [plot.x, plot.x + plot.width]),
    valueTitle, categoryTitle, droppedTitles,
  };
}

function drawNoDumbbellValues(surface: Surface, tokens: ThemeTokens, content: Rect): void {
  addOverlayText(surface, tokens, {
    left: content.x,
    top: content.y + Math.max(CHROME_PAD.top, content.height / 2 - tokens.font.size.small / 2),
    width: content.width,
    text: word('No values'),
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'center',
  });
}

function contentWithLegend(surface: Surface, tokens: ThemeTokens, size: Size, dumbbell: DumbbellSpec, model: DumbbellModel): Rect {
  let content = drawTitleBlock(surface, tokens, size, dumbbell.title, dumbbell.padding);
  const activeGroups = new Set(model.rows.flatMap((row) => row.dots.map((dot) => dot.groupKey)));
  const legendEntries: LegendEntry[] = model.groups.filter((group) => activeGroups.has(group.key))
    .map((group) => ({ label: group.label, color: group.color, symbol: 'circle' }));
  if (dumbbell.legend !== false && !(typeof dumbbell.legend === 'object' && dumbbell.legend.show === false)) {
    const position = typeof dumbbell.legend === 'object' ? dumbbell.legend.position ?? 'top' : 'top';
    content = drawCategoricalLegend(surface, tokens, content, legendEntries, position, legendTitle(dumbbell.legend));
  }
  return content;
}

/** Gridlines, tick labels and titles: `axes.x` is the value axis, `axes.y` the categories. */
function drawDumbbellAxes(surface: Surface, tokens: ThemeTokens, content: Rect, model: DumbbellModel, layout: DumbbellLayout): void {
  const { plot, scale, band } = layout;
  const { axes } = model.spec;
  const f = tokens.font;
  const ctx = surface.marks.ctx;
  const ticks = model.valueTicks
    .map((tick) => ({ ...tick, pos: scale.map(tick.value) }))
    .filter((tick) => tick.pos >= plot.x - 0.5 && tick.pos <= plot.x + plot.width + 0.5)
    .sort((a, b) => a.pos - b.pos);
  ctx.save();
  ctx.strokeStyle = tokens.color.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (axes?.x?.grid !== false) {
    for (const tick of ticks) {
      ctx.moveTo(crisp(tick.pos), plot.y);
      ctx.lineTo(crisp(tick.pos), plot.y + plot.height);
    }
  }
  if (axes?.y?.grid === true) {
    for (const key of model.categories) {
      const y = crisp((band.map(key) ?? 0) + band.bandwidth / 2);
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.width, y);
    }
  }
  ctx.stroke();
  ctx.restore();

  if (axes?.x?.show !== false && axes?.x?.labels !== false) {
    const placed = placeXLabels(ticks, content.x, content.width, fontString(f.size.tiny, f.family, f.weight.normal));
    surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: false, count: ticks.length - placed.length, axis: 'x', path: '/axes/x' });
    for (const label of placed) {
      addOverlayText(surface, tokens, {
        left: label.left,
        top: plot.y + plot.height + 6,
        text: label.text,
        color: tokens.color.textMuted,
        size: f.size.tiny,
        transform: label.transform,
        maxWidth: content.width,
        role: 'axis-label',
        axis: 'x',
      });
    }
  }

  const title = { color: tokens.color.text, size: f.size.base, weight: f.weight.medium, role: 'axis-title' as const };
  if (layout.valueTitle) {
    addOverlayText(surface, tokens, {
      ...title,
      left: plot.x + plot.width / 2,
      top: content.y + content.height - Math.round(f.size.base * 1.35),
      text: layout.valueTitle,
      transform: 'translateX(-50%)',
      maxWidth: plot.width,
      axis: 'x',
    });
  }
  if (layout.categoryTitle) {
    addOverlayText(surface, tokens, {
      ...title,
      left: content.x + Math.round(f.size.base * 0.7),
      top: plot.y + plot.height / 2,
      text: layout.categoryTitle,
      transform: 'translate(-50%, -50%) rotate(-90deg)',
      maxWidth: plot.height,
      axis: 'y',
    });
  }
  for (const { text, axis } of layout.droppedTitles) {
    surface.labels?.omit({ role: 'axis-title', reason: 'frame', required: true, example: text, axis, path: `/axes/${axis}/title` });
  }
}

interface DumbbellRowsContext {
  surface: Surface;
  model: DumbbellModel;
  tokens: ThemeTokens;
  content: Rect;
  layout: DumbbellLayout;
  emphasis: RenderContext['emphasis'];
  pen: RoughPen | null;
  /** Paint of the ring around each dot (the chart's backdrop). */
  ring: string;
}

function addDumbbellRowLabel(ctx: DumbbellRowsContext, row: Pick<DumbbellMorphRow, 'label' | 'y'>, rowIndex: number, rowLabelEvery: number, labelFont: string): void {
  const { surface, tokens, layout, model } = ctx;
  if (model.spec.axes?.y?.show === false || model.spec.axes?.y?.labels === false) return;
  const omit = (reason: 'collision' | 'unreadable'): void =>
    surface.labels?.omit({ role: 'axis-label', reason, required: true, example: row.label, axis: 'y', path: '/encoding/category' });
  if (rowIndex % rowLabelEvery !== 0) return omit('collision');
  const { labelWidth, labelRight } = layout;
  if (labelWidth < 12 || measureText(row.label, labelFont).width > labelWidth * 2) return omit('unreadable');
  addOverlayText(surface, tokens, {
    left: labelRight - labelWidth,
    top: row.y,
    width: labelWidth,
    text: row.label,
    color: tokens.color.text,
    size: tokens.font.size.small,
    align: 'right',
    transform: 'translateY(-50%)',
    maxWidth: labelWidth,
    role: 'axis-label',
    axis: 'y',
  });
}

/**
 * Value labels flank a row — outward from its first and last dot — and sit above
 * the ones between. A number is never abbreviated: it is drawn whole or omitted.
 */
function addDumbbellValueLabels(ctx: DumbbellRowsContext, dots: readonly DumbbellMorphDot[], cy: number, dotR: number): void {
  const { surface, tokens, content, layout, model } = ctx;
  if (!model.spec.labels) return;
  const size = tokens.font.size.tiny;
  const font = fontString(size, tokens.font.family, tokens.font.weight.normal);
  const gap = Math.round(dotR + VALUE_LABEL_GAP);
  const rowGap = layout.band.step / 2;
  let aboveEnd = -Infinity;
  dots.forEach((dot, i) => {
    const text = layout.print(dot.value);
    const width = measureText(text, font).width;
    const fitsLeft = dot.x - gap - width >= layout.labelRight + NAME_CLEARANCE - 1;
    const fitsRight = dot.x + gap + width <= content.x + content.width;
    const first = i === 0;
    const last = i === dots.length - 1;
    const side = first && fitsLeft && !(last && fitsRight) ? 'left' : last && fitsRight ? 'right' : null;
    const base = { text, color: tokens.color.textMuted, size };
    if (side) {
      addOverlayText(surface, tokens, {
        ...base,
        left: side === 'left' ? dot.x - gap : dot.x + gap,
        top: cy,
        transform: side === 'left' ? 'translate(-100%,-50%)' : 'translateY(-50%)',
      });
      return;
    }
    const left = clamp(dot.x - width / 2, content.x, content.x + content.width - width);
    const height = size * 1.2;
    if (left < aboveEnd + 4 || dotR + 3 + height > rowGap) {
      surface.labels?.omit({ role: 'data-label', reason: 'collision', required: false, example: text, path: '/labels' });
      return;
    }
    addOverlayText(surface, tokens, { ...base, left, top: cy - dotR - 3 - height });
    aboveEnd = left + width;
  });
}

/** Lay rows out on the category bands; values a log axis cannot place are left out. */
function layoutDumbbellRows(ctx: DumbbellRowsContext): PixelRow[] {
  const { plot, band, scale } = ctx.layout;
  const groupByKey = new Map<string, DumbbellGroup>(ctx.model.groups.map((group) => [group.key, group]));
  const pixelRows: PixelRow[] = [];
  for (const row of ctx.model.rows) {
    const bandTop = band.map(row.catKey);
    if (bandTop === undefined) continue;
    const y = bandTop + band.bandwidth / 2;
    const pixelDots: PixelDot[] = [];
    for (const dot of row.dots) {
      const at = scale.map(dot.value);
      if (!Number.isFinite(at)) continue;
      const x = clamp(at, plot.x, plot.x + plot.width);
      const group = groupByKey.get(dot.groupKey);
      pixelDots.push({ ...dot, x, y, color: group?.color ?? ctx.tokens.color.text, label: group?.label ?? dot.groupKey, shown: Math.abs(at - x) < 0.5 });
    }
    if (pixelDots.length > 0) pixelRows.push({ ...row, y, pixelDots: pixelDots.sort((a, b) => a.x - b.x) });
  }
  return pixelRows;
}

/** One row's connector and dots, each at its own emphasis × fade. */
function paintDumbbellRow(surface: Surface, pen: RoughPen | null, tokens: ThemeTokens, ring: string, row: DumbbellMorphRow): void {
  const draw = surface.marks.ctx;
  const { dots, y, r, connectorW } = row;
  const first = dots[0];
  const last = dots[dots.length - 1];
  if (!first || !last) return;
  const alpha = row.emph * row.alpha;
  draw.globalAlpha = alpha;
  if (last.x > first.x) drawConnector(draw, pen, first.x, last.x, y, connectorW, tokens);
  for (const dot of dots) {
    if (dot.alpha === 0) continue;
    const dotAlpha = dot.emph * row.alpha;
    draw.globalAlpha = dotAlpha * dot.alpha;
    drawDot(draw, pen, dot.x, y, r, dot.color, ring);
    surface.evidence?.mark('point', dot.x - r, y - r, r * 2, r * 2, dot.color, dotAlpha, undefined, 1, undefined, dotAlpha < 1);
  }
  if (dots.length > 1) surface.evidence?.mark('comparison', first.x, y - connectorW / 2, last.x - first.x, connectorW, undefined, alpha);
  draw.globalAlpha = 1;
}

function drawDumbbellRows(ctx: DumbbellRowsContext, context: RenderContext | undefined): PixelRow[] {
  const { surface, tokens, layout, pen, ring } = ctx;
  const pixelRows = layoutDumbbellRows(ctx);
  const { dotR } = layout;
  const rowLabelEvery = Math.max(1, Math.ceil((tokens.font.size.small * 1.2 + 2) / Math.max(1, layout.band.step)));
  const labelFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  const finals = pixelRows.map((row): DumbbellMorphRow => {
    const dots = row.pixelDots.map((dot): DumbbellMorphDot => ({
      key: dot.groupKey, x: dot.x, color: dot.color, value: dot.value, alpha: dot.shown ? 1 : 0, emph: rowAlpha(ctx.emphasis, dot.rawRow),
    }));
    return {
      key: row.catKey,
      label: row.catLabel,
      y: row.y,
      dots,
      r: dotR,
      connectorW: Math.max(3, Math.min(9, dotR * 0.7)),
      // The gap is lit only when both of its ends are.
      emph: dots.reduce((alpha, dot) => Math.min(alpha, dot.emph), 1),
      alpha: 1,
    };
  });
  // Update morph: rows glide to their new slots and dots to their new values
  // from the ones on screen; arriving rows/groups fade in, leaving ones fade out.
  const morph = morphInput<DumbbellMorphRow[]>(context);
  const moved = morph ? morphKeyed(morph.from, finals, morph.t, DUMBBELL_MORPH) : null;
  const exits = moved?.exits ?? [];
  const items = moved?.items ?? finals;
  stashMorphFrame(surface, 'dumbbell', [...exits, ...items]);
  // A row keeps its labels while at least half shown: arrivals gain theirs
  // halfway in, leavers (unthinned rows only) hold theirs until half faded.
  const label = (row: DumbbellMorphRow, index: number): void => {
    if (row.alpha < 0.5) return;
    addDumbbellRowLabel(ctx, row, index, rowLabelEvery, labelFont);
    addDumbbellValueLabels(ctx, row.dots.filter((dot) => dot.alpha >= 0.5), row.y, row.r);
  };
  const draw = surface.marks.ctx;
  draw.save();
  for (const row of exits) paintDumbbellRow(surface, pen, tokens, ring, row);
  for (const row of items) paintDumbbellRow(surface, pen, tokens, ring, row);
  draw.restore();
  if (rowLabelEvery === 1) for (const row of exits) label(row, 0);
  items.forEach(label);
  return pixelRows;
}

/** With no rows to draw, ones an update removed still fade out (and the stash empties). */
function leaveDumbbellRows(surface: Surface, tokens: ThemeTokens, context: RenderContext | undefined): void {
  const morph = morphInput<DumbbellMorphRow[]>(context);
  const leaving = morph ? morphKeyed(morph.from, [], morph.t, DUMBBELL_MORPH).exits : [];
  for (const row of leaving) paintDumbbellRow(surface, null, tokens, backdropColor(surface, tokens), row);
  stashMorphFrame(surface, 'dumbbell', leaving);
}

/** The dot nearest the pointer, within its own radius and a little slack. */
function nearestDumbbellDot(pixelRows: readonly PixelRow[], dotR: number, px: number, py: number): { row: PixelRow; dot: PixelDot } | null {
  let best: { row: PixelRow; dot: PixelDot } | null = null;
  let bestD2 = (dotR + 4) ** 2;
  for (const row of pixelRows) {
    if (Math.abs(py - row.y) > dotR + 4) continue;
    for (const dot of row.pixelDots) {
      const d2 = (px - dot.x) ** 2 + (py - dot.y) ** 2;
      if (dot.shown && d2 <= bestD2) {
        best = { row, dot };
        bestD2 = d2;
      }
    }
  }
  return best;
}

function buildDumbbellInteraction({ plot, dotR }: DumbbellLayout, pixelRows: PixelRow[], model: DumbbellModel): InteractionModel {
  return {
    // Dots on the domain's edge overhang the plot by their radius.
    region: { x: plot.x - dotR, y: plot.y, width: plot.width + dotR * 2, height: plot.height },
    hitTest: (px, py) => {
      const hit = nearestDumbbellDot(pixelRows, dotR, px, py);
      if (!hit) return null;
      const gap = hit.row.max - hit.row.min;
      return {
        key: `${hit.row.catKey}/${hit.dot.groupKey}`,
        anchorX: hit.dot.x,
        anchorY: hit.dot.y,
        content: {
          title: hit.row.catLabel,
          rows: [
            ...hit.row.pixelDots.map((dot) => ({
              swatch: dot.color,
              label: dot.label,
              value: formatMeasure(dot.value, model.format),
              strong: dot.groupKey === hit.dot.groupKey,
            })),
            ...(hit.row.pixelDots.length > 1 ? [{ label: word('Gap'), value: formatMeasure(gap, model.format), muted: true }] : []),
          ],
        },
      };
    },
    pick: (px, py) => {
      const hit = nearestDumbbellDot(pixelRows, dotR, px, py);
      if (!hit) return null;
      return { kind: 'point', fields: [model.spec.encoding.category.field], tuples: [[hit.row.catRawValue]] };
    },
  };
}

export function drawDumbbell(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const dumbbell = spec as DumbbellSpec;
  const model = buildDumbbellModel(dumbbell, tokens, { ...size, colorSource: context?.sourceData });
  const content = contentWithLegend(surface, tokens, size, dumbbell, model);

  if (model.rows.length === 0 || model.groups.length === 0 || content.width <= 0 || content.height <= 0) {
    drawNoDumbbellValues(surface, tokens, content);
    leaveDumbbellRows(surface, tokens, context);
    return;
  }

  const layout = layoutDumbbell(content, model, tokens);
  if (layout.plot.width <= 8 || layout.plot.height <= 8) {
    leaveDumbbellRows(surface, tokens, context);
    return;
  }

  drawDumbbellAxes(surface, tokens, content, model, layout);
  const pixelRows = drawDumbbellRows({
    surface, model, tokens, content, layout,
    emphasis: context?.emphasis,
    pen: model.sketch ? new RoughPen(surface.marks.ctx, model.sketch) : null,
    ring: backdropColor(surface, tokens),
  }, context);

  surface.evidence?.data(pixelRows.reduce((n, row) => n + row.pixelDots.filter((dot) => dot.shown).length, 0));
  return buildDumbbellInteraction(layout, pixelRows, model);
}
