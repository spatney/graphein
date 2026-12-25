import { interpolateOklab, ordinalColorScale, parseColor, rgbaToCss } from '../color';
import { figurePrinter, formatMeasure, formatNumber, word } from '../format';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, SankeySpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
import { categoryRecords, paletteFor } from '../runtime/categories';
import type { HoverPaintState, InteractionModel, TooltipRow } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintFocusVeil } from '../interaction/veil';
import { boxesOverlap, fitLabel } from '../render/labelLedger';
import { addOverlayText, drawTitleBlock } from './chrome';
import type { RenderContext } from './index';
import { rowAlpha } from './emphasis';
import { alphaForContrast, knownBackdrop } from './legibility';
import { drawNoData } from './noData';
import { spreadCenters } from './labelLayout';
import { lerp, lerpValue, mixColor, morphInput, morphKeyed, stashMorphFrame, type KeyedMorph, type MorphPlan } from './morphFrame';

export interface SNode {
  /** Canonical identity (see toKey). */
  name: string;
  /** What the node is called on screen: a formatted date, else its name. */
  label: string;
  index: number;
  layer: number;
  value: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  color: string;
  sourceLinks: SLink[];
  targetLinks: SLink[];
}

export interface SLink {
  source: SNode;
  target: SNode;
  value: number;
  width: number;
  sy: number;
  ty: number;
  sourceValue: unknown;
  targetValue: unknown;
  /** The data row behind the link, so a highlight on any column can match it. */
  row: Datum;
  /** Position among the drawn links; parallel links share their endpoints. */
  index: number;
}

export interface Graph {
  nodes: SNode[];
  links: SLink[];
  columns: SNode[][];
  maxLayer: number;
  representedRows: number;
}

const center = (n: SNode): number => (n.y0 + n.y1) / 2;

/** Link fill opacity: translucent enough that crossings read, strong enough to carry hue. */
const LINK_ALPHA_LIGHT = 0.45;
const LINK_ALPHA_DARK = 0.58;
/** Pale link hues are lifted to this contrast over the backdrop (the report's mark floor is 1.5). */
const LINK_CONTRAST_MIN = 1.6;
const LINK_HOVER_ALPHA = 0.75;
const LINK_GRADIENT_STOPS = [0, 0.25, 0.5, 0.75, 1];

/** Subtle node rounding that never exceeds half a thin node's width or height. */
const nodeRadius = (width: number, height: number): number => Math.max(0, Math.min(2, width / 2, height / 2));

/** What painting a link reads: its band ends and the colors of the nodes it joins. */
type LinkShape = Pick<SLink, 'width' | 'sy' | 'ty'> & {
  source: Pick<SNode, 'x1' | 'color'>;
  target: Pick<SNode, 'x0' | 'color'>;
};

/** A link as drawn, keyed by its endpoints so an update carries it to its new place and width. */
interface SankeyMorphLink extends LinkShape {
  key: string;
  /** The ends, with the keys of the nodes they sit on. */
  source: LinkShape['source'] & { key: string };
  target: LinkShape['target'] & { key: string };
  /** Contrast-lifted fill opacity at the source / target end. */
  sourceAlpha: number;
  targetAlpha: number;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for links arriving or leaving mid-morph. */
  alpha: number;
}

/** A node as drawn, keyed by name so an update carries it to its new place and size. */
interface SankeyMorphNode {
  key: string;
  label: string;
  /** Column, so a leaving node can still place its label. */
  layer: number;
  x0: number;
  y0: number;
  y1: number;
  width: number;
  color: string;
  /** The throughput its value label shows. */
  value: number;
  emph: number;
  alpha: number;
}

/** Everything a frame paints: links (in paint order) beneath nodes. */
interface SankeyMarks {
  links: SankeyMorphLink[];
  nodes: SankeyMorphNode[];
}

/** `node` at fraction `k` of its height, grown out of (or shrunk onto) its center. */
function heldNode(node: SankeyMorphNode, k: number, alpha: number): SankeyMorphNode {
  const mid = (node.y0 + node.y1) / 2;
  return { ...node, y0: lerp(mid, node.y0, k), y1: lerp(mid, node.y1, k), alpha };
}

const NODE_MORPH: MorphPlan<SankeyMorphNode> = {
  lerp: (a, b, t) => ({
    key: b.key,
    label: b.label,
    layer: b.layer,
    x0: lerp(a.x0, b.x0, t),
    y0: lerp(a.y0, b.y0, t),
    y1: lerp(a.y1, b.y1, t),
    width: lerp(a.width, b.width, t),
    color: mixColor(a.color, b.color, t),
    value: lerpValue(a.value, b.value, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => heldNode(b, t, t),
  exit: (a, t) => heldNode(a, 1 - t, a.alpha * (1 - t)),
};

const lerpLink = (a: SankeyMorphLink, b: SankeyMorphLink, t: number): SankeyMorphLink => ({
  key: b.key,
  source: { key: b.source.key, x1: lerp(a.source.x1, b.source.x1, t), color: mixColor(a.source.color, b.source.color, t) },
  target: { key: b.target.key, x0: lerp(a.target.x0, b.target.x0, t), color: mixColor(a.target.color, b.target.color, t) },
  sy: lerp(a.sy, b.sy, t),
  ty: lerp(a.ty, b.ty, t),
  width: lerp(a.width, b.width, t),
  sourceAlpha: lerp(a.sourceAlpha, b.sourceAlpha, t),
  targetAlpha: lerp(a.targetAlpha, b.targetAlpha, t),
  emph: lerp(a.emph, b.emph, t),
  alpha: lerp(a.alpha, b.alpha, t),
});

type NodesByKey = ReadonlyMap<string, SankeyMorphNode>;

const byNodeKey = (nodes: readonly SankeyMorphNode[]): NodesByKey => new Map(nodes.map((node) => [node.key, node]));

/** `link`, laid out against the `laid` nodes, re-seated proportionally on where its end nodes are `now`. */
function seatLink(link: SankeyMorphLink, laid: NodesByKey, now: NodesByKey): SankeyMorphLink {
  const along = (y: number, was?: SankeyMorphNode, is?: SankeyMorphNode): number => {
    if (!was || !is) return y;
    const span = was.y1 - was.y0;
    return is.y0 + (span > 0 ? (y - was.y0) / span : 0.5) * (is.y1 - is.y0);
  };
  const source = now.get(link.source.key);
  const target = now.get(link.target.key);
  return {
    ...link,
    source: { ...link.source, x1: source ? source.x0 + source.width : link.source.x1 },
    target: { ...link.target, x0: target ? target.x0 : link.target.x0 },
    sy: along(link.sy, laid.get(link.source.key), source),
    ty: along(link.ty, laid.get(link.target.key), target),
  };
}

/**
 * One frame's link plan: shared flows interpolate (staying seated, as their
 * nodes interpolate alike); arriving ones grow from zero thickness and leaving
 * ones thin away, both re-seated on their end nodes as those move.
 */
function linkPlan(before: NodesByKey, after: NodesByKey, now: NodesByKey): MorphPlan<SankeyMorphLink> {
  return {
    lerp: lerpLink,
    enter: (b, t) => seatLink({ ...b, width: b.width * t, alpha: t }, after, now),
    exit: (a, t) => seatLink({ ...a, width: a.width * (1 - t), alpha: a.alpha * (1 - t) }, before, now),
  };
}

/**
 * The marks to paint this frame: `finals`, or mid-update-morph the marks on
 * screen carried toward them (arrivals grow in, leavers thin out), plus the
 * moving nodes (`items` index-aligned with the graph's) for labelling.
 */
function sankeyMorph(context: RenderContext | undefined, finals: SankeyMarks): { shown: SankeyMarks; moved: KeyedMorph<SankeyMorphNode> | null } {
  const morph = morphInput<SankeyMarks>(context);
  if (!morph) return { shown: finals, moved: null };
  const nodes = morphKeyed(morph.from.nodes, finals.nodes, morph.t, NODE_MORPH);
  const shownNodes = [...nodes.exits, ...nodes.items];
  const plan = linkPlan(byNodeKey(morph.from.nodes), byNodeKey(finals.nodes), byNodeKey(shownNodes));
  const links = morphKeyed(morph.from.links, finals.links, morph.t, plan);
  return {
    // Widest underneath by the widths on screen, so the stacking hands over as flows resize.
    shown: { links: [...links.exits, ...links.items].sort((a, b) => b.width - a.width), nodes: shownNodes },
    moved: nodes,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Read a row as a link, or null when it has no two distinct ends or no positive flow. */
function linkReader(spec: SankeySpec): (row: Datum) => { source: string; target: string; value: number; ends: [unknown, unknown] } | null {
  const readS = accessor(spec.encoding.source.field);
  const readT = accessor(spec.encoding.target.field);
  const readV = accessor(spec.encoding.value.field);
  return (row) => {
    const ends: [unknown, unknown] = [readS(row), readT(row)];
    const source = toKey(ends[0]);
    const target = toKey(ends[1]);
    const value = toNumber(readV(row));
    return source === '' || target === '' || source === target || !(value > 0) ? null : { source, target, value, ends };
  };
}

/** `colorRows` — the unfiltered rows — keep node colors stable while a cross-filter subsets the links. */
function buildGraph(spec: SankeySpec, tokens: ThemeTokens, colorRows: readonly Datum[] = spec.data ?? []): Graph {
  const read = linkReader(spec);
  const named = new Set<string>();
  for (const row of colorRows) {
    const link = read(row);
    if (link) named.add(link.source).add(link.target);
  }
  const scale = ordinalColorScale({ domain: [...named], palette: paletteFor(spec.palette, tokens, [...named]) });
  const nodeByName = new Map<string, SNode>();
  const order: SNode[] = [];
  const rawNames: unknown[] = [];

  const ensure = (name: string, raw: unknown): SNode => {
    let n = nodeByName.get(name);
    if (!n) {
      n = {
        name,
        label: name,
        index: order.length,
        layer: 0,
        value: 0,
        x0: 0,
        x1: 0,
        y0: 0,
        y1: 0,
        color: rgbaToCss(scale.map(name)),
        sourceLinks: [],
        targetLinks: [],
      };
      nodeByName.set(name, n);
      order.push(n);
      rawNames.push(raw);
    }
    return n;
  };

  const all: SLink[] = [];
  for (const row of spec.data ?? []) {
    const entry = read(row);
    if (!entry) continue;
    const [sourceValue, targetValue] = entry.ends;
    const source = ensure(entry.source, sourceValue);
    const target = ensure(entry.target, targetValue);
    const link: SLink = { source, target, value: entry.value, width: 0, sy: 0, ty: 0, sourceValue, targetValue, row, index: all.length };
    source.sourceLinks.push(link);
    target.targetLinks.push(link);
    all.push(link);
  }
  // Both columns name nodes, so their labels are resolved as one category list.
  const format = spec.encoding.source.format ?? spec.encoding.target.format;
  categoryRecords([], '', rawNames, format).forEach((record, i) => {
    order[i].label = record.label;
  });

  const feedback = removeFeedbackLinks(order);
  const links = feedback.size > 0 ? all.filter((link) => !feedback.has(link)) : all;
  computeNodeValues(order);
  assignLayers(order);
  const maxLayer = order.reduce((m, n) => Math.max(m, n.layer), 0);
  const columns: SNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const n of order) columns[n.layer].push(n);

  return { nodes: order, links, columns, maxLayer, representedRows: links.length };
}

/** Longest-path layering via Kahn topological order; sinks pushed to the last column. */
function assignLayers(nodes: SNode[]): void {
  for (const n of nodes) n.layer = 0;
  const indeg = new Map<SNode, number>();
  for (const n of nodes) indeg.set(n, n.targetLinks.length);
  const queue = nodes.filter((n) => (indeg.get(n) ?? 0) === 0);
  const seen = new Set<SNode>();
  for (let head = 0; head < queue.length; head += 1) {
    const n = queue[head];
    seen.add(n);
    for (const l of n.sourceLinks) {
      const t = l.target;
      if (t.layer < n.layer + 1) t.layer = n.layer + 1;
      const d = (indeg.get(t) ?? 0) - 1;
      indeg.set(t, d);
      if (d === 0) queue.push(t);
    }
  }
  for (const n of nodes) {
    if (!seen.has(n)) {
      seen.add(n);
      const incoming = n.targetLinks.reduce((m, l) => Math.max(m, l.source.layer + 1), 0);
      n.layer = Math.max(n.layer, incoming);
    }
  }
  const maxLayer = nodes.reduce((m, n) => Math.max(m, n.layer), 0);
  // Right-align pure sinks so terminal nodes line up on the right edge.
  for (const n of nodes) {
    if (n.sourceLinks.length === 0 && n.targetLinks.length > 0) n.layer = maxLayer;
  }
}

/**
 * Drop the links that close a cycle (depth first, so the first path into a node
 * wins). An explicit stack: a chain can be longer than the call stack is deep.
 */
function removeFeedbackLinks(nodes: SNode[]): Set<SLink> {
  const open = new Set<SNode>();
  const visited = new Set<SNode>();
  const feedback = new Set<SLink>();
  for (const root of nodes) {
    if (visited.has(root)) continue;
    const stack = [{ node: root, next: 0 }];
    visited.add(root);
    open.add(root);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const link = frame.node.sourceLinks[frame.next];
      frame.next += 1;
      if (!link) {
        open.delete(frame.node);
        stack.pop();
      } else if (open.has(link.target)) {
        feedback.add(link);
      } else if (!visited.has(link.target)) {
        visited.add(link.target);
        open.add(link.target);
        stack.push({ node: link.target, next: 0 });
      }
    }
  }
  if (feedback.size === 0) return feedback;
  for (const n of nodes) {
    n.sourceLinks = n.sourceLinks.filter((l) => !feedback.has(l));
    n.targetLinks = n.targetLinks.filter((l) => !feedback.has(l));
  }
  return feedback;
}

function computeNodeValues(nodes: SNode[]): void {
  for (const n of nodes) {
    const out = n.sourceLinks.reduce((s, l) => s + l.value, 0);
    const inc = n.targetLinks.reduce((s, l) => s + l.value, 0);
    n.value = Math.max(out, inc);
  }
}

function layout(graph: Graph, area: Rect, nodeWidth: number, pad: number): void {
  const { columns, links, maxLayer } = graph;
  const kx = maxLayer > 0 ? (area.width - nodeWidth) / maxLayer : 0;
  const maxColumnSize = columns.reduce((m, col) => Math.max(m, col.length), 0);
  // Node gaps should never dominate the height: cap the densest column's total
  // padding at ~35% of the area so the node/flow bands (the data) fill the rest.
  // This also subsumes the old overflow guard (pad * (n-1) >= height).
  const desiredPad = Math.max(0, pad);
  const effectivePad =
    maxColumnSize > 1
      ? Math.min(desiredPad, (area.height * 0.35) / (maxColumnSize - 1))
      : desiredPad;
  for (const col of columns) {
    for (const n of col) {
      n.x0 = area.x + n.layer * kx;
      n.x1 = n.x0 + nodeWidth;
    }
  }

  let ky = Infinity;
  for (const col of columns) {
    if (col.length === 0) continue;
    const sum = col.reduce((s, n) => s + n.value, 0);
    const avail = Math.max(0, area.height - (col.length - 1) * effectivePad);
    if (sum > 0) ky = Math.min(ky, avail / sum);
  }
  if (!Number.isFinite(ky) || ky < 0) ky = 0;

  for (const col of columns) {
    let y = area.y;
    for (const n of col) {
      n.y0 = y;
      n.y1 = y + Math.max(0, n.value * ky);
      y = n.y1 + effectivePad;
    }
    centerColumn(col, area);
  }
  for (const l of links) l.width = Math.max(0, l.value * ky);

  for (let i = 0; i < 6; i += 1) {
    const alpha = Math.pow(0.97, i);
    relax(columns, true, alpha);
    resolveAll(columns, area, effectivePad);
    relax(columns, false, alpha);
    resolveAll(columns, area, effectivePad);
  }
  computeLinkBreadths(graph);
}

export function buildSankeyLayout(
  spec: SankeySpec,
  tokens: ThemeTokens,
  area: Rect,
  options: { nodeWidth?: number; nodePadding?: number } = {},
): Graph {
  const graph = buildGraph(spec, tokens);
  layout(graph, area, options.nodeWidth ?? spec.nodeWidth ?? 16, options.nodePadding ?? spec.nodePadding ?? 14);
  return graph;
}

function centerColumn(col: SNode[], area: Rect): void {
  if (col.length === 0) return;
  const extent = col[col.length - 1].y1 - col[0].y0;
  const dy = area.y + (area.height - extent) / 2 - col[0].y0;
  if (Math.abs(dy) < 0.01) return;
  for (const n of col) {
    n.y0 += dy;
    n.y1 += dy;
  }
}

function relax(columns: SNode[][], leftToRight: boolean, alpha: number): void {
  const seq = leftToRight ? columns : [...columns].reverse();
  for (const col of seq) {
    for (const n of col) {
      const linkSet = leftToRight ? n.targetLinks : n.sourceLinks;
      let w = 0;
      let sum = 0;
      for (const l of linkSet) {
        const other = leftToRight ? l.source : l.target;
        sum += center(other) * l.value;
        w += l.value;
      }
      if (w <= 0) continue;
      const dy = (sum / w - center(n)) * alpha;
      n.y0 += dy;
      n.y1 += dy;
    }
  }
}

function resolveAll(columns: SNode[][], area: Rect, pad: number): void {
  for (const col of columns) resolveCollisions(col, area, pad);
}

function resolveCollisions(col: SNode[], area: Rect, pad: number): void {
  col.sort((a, b) => a.y0 - b.y0);
  let y = area.y;
  for (const n of col) {
    const dy = y - n.y0;
    if (dy > 0) {
      n.y0 += dy;
      n.y1 += dy;
    }
    y = n.y1 + pad;
  }
  y = area.y + area.height;
  for (let i = col.length - 1; i >= 0; i -= 1) {
    const n = col[i];
    const dy = n.y1 - y;
    if (dy > 0) {
      n.y0 -= dy;
      n.y1 -= dy;
    }
    y = n.y0 - pad;
  }
}

function computeLinkBreadths(graph: Graph): void {
  for (const n of graph.nodes) {
    n.sourceLinks.sort((a, b) => center(a.target) - center(b.target));
    n.targetLinks.sort((a, b) => center(a.source) - center(b.source));
    let sy = n.y0;
    for (const l of n.sourceLinks) {
      l.sy = sy + l.width / 2;
      sy += l.width;
    }
    let ty = n.y0;
    for (const l of n.targetLinks) {
      l.ty = ty + l.width / 2;
      ty += l.width;
    }
  }
}

/** Gradients of one paint pass: links between the same columns in the same hues share theirs. */
type LinkPaints = Map<string, string | CanvasGradient>;

function linkPaint(ctx: CanvasRenderingContext2D, link: LinkShape, sourceAlpha: number, targetAlpha: number, paints?: LinkPaints): string | CanvasGradient {
  if (!paints) return createLinkPaint(ctx, link, sourceAlpha, targetAlpha);
  const key = `${link.source.x1}|${link.target.x0}|${link.source.color}|${link.target.color}|${sourceAlpha}|${targetAlpha}`;
  let paint = paints.get(key);
  if (!paint) paints.set(key, (paint = createLinkPaint(ctx, link, sourceAlpha, targetAlpha)));
  return paint;
}

/**
 * A link's paint: a horizontal gradient from the source node's color to the
 * target's, each stop at its own legibility-checked opacity. Falls back to the
 * flat source color when a gradient cannot be built (degenerate span).
 */
function createLinkPaint(
  ctx: CanvasRenderingContext2D,
  link: LinkShape,
  sourceAlpha: number,
  targetAlpha: number,
): string | CanvasGradient {
  const a = parseColor(link.source.color);
  const b = parseColor(link.target.color);
  if (!a) return link.source.color;
  const from = rgbaToCss({ ...a, a: a.a * sourceAlpha });
  const x0 = link.source.x1;
  const x1 = link.target.x0;
  if (!b || !Number.isFinite(x0) || !Number.isFinite(x1) || Math.abs(x1 - x0) < 1e-6) return from;
  const gradient = ctx.createLinearGradient?.(x0, 0, x1, 0);
  if (!gradient || typeof gradient.addColorStop !== 'function') return from;
  // Interior stops blended in OKLab keep the hand-off perceptually even, avoiding
  // the dark, muddy midpoint plain sRGB interpolation gives complementary hues.
  const mix = interpolateOklab(a, b);
  for (const t of LINK_GRADIENT_STOPS) {
    const c = mix(t);
    gradient.addColorStop(t, rgbaToCss({ ...c, a: c.a * (sourceAlpha + (targetAlpha - sourceAlpha) * t) }));
  }
  return gradient;
}

function strokeLink(ctx: CanvasRenderingContext2D, l: SLink, alpha: number): void {
  const x0 = l.source.x1;
  const x1 = l.target.x0;
  const xm = (x0 + x1) / 2;
  ctx.lineWidth = l.width;
  ctx.strokeStyle = linkPaint(ctx, l, alpha, alpha);
  ctx.beginPath();
  ctx.moveTo(x0, l.sy);
  ctx.bezierCurveTo(xm, l.sy, xm, l.ty, x1, l.ty);
  ctx.stroke();
}

function paintLink(ctx: CanvasRenderingContext2D, link: LinkShape, sourceAlpha: number, targetAlpha: number, paints?: LinkPaints): void {
  const x0 = link.source.x1;
  const x1 = link.target.x0;
  const middle = (x0 + x1) / 2;
  const half = link.width / 2;
  ctx.beginPath();
  ctx.moveTo(x0, link.sy - half);
  ctx.bezierCurveTo(middle, link.sy - half, middle, link.ty - half, x1, link.ty - half);
  ctx.lineTo(x1, link.ty + half);
  ctx.bezierCurveTo(middle, link.ty + half, middle, link.sy + half, x0, link.sy + half);
  ctx.closePath();
  ctx.fillStyle = linkPaint(ctx, link, sourceAlpha, targetAlpha, paints);
  ctx.fill();
}

interface SankeyFrame {
  content: Rect;
  area: Rect;
  labelFont: string;
  valueFont: string;
  valuesRequested: boolean;
  nodeWidth: number;
  pad: number;
}

interface SankeyLabelRow {
  node: SNode;
  key: string;
  labelRight: boolean;
  centered: boolean;
  cy: number;
  left: number;
  maxWidth: number;
}

const nodePrinter = (graph: Graph, { encoding }: SankeySpec): PrintValue => figurePrinter(graph.nodes.map(({ value }) => value), encoding.value.format);

function prepareSankeyFrame(surface: Surface, sankey: SankeySpec, tokens: ThemeTokens, size: Size, graph: Graph): SankeyFrame {
  const content = drawTitleBlock(surface, tokens, size, sankey.title, sankey.padding);
  const f = tokens.font;
  const labelFont = fontString(f.size.small, f.family, f.weight.medium);
  const valueFont = fontString(f.size.tiny, f.family, f.weight.normal);
  const valuesRequested = sankey.nodeValues !== false;
  const labelGap = 6;
  const capGutter = content.width * 0.3;
  // Only the outermost columns render labels *outward* (into a gutter); interior
  // labels draw inward over the flows. So reserve horizontal room for the first
  // and last columns' labels only — not a symmetric gutter on both edges, which
  // previously left the whole opposite side empty.
  const print = nodePrinter(graph, sankey);
  const labelExtent = (n: SNode): number => {
    const nameW = measureText(n.label, labelFont).width;
    const valW = valuesRequested ? measureText(print(n.value), valueFont).width : 0;
    return Math.max(nameW, valW <= capGutter - labelGap - 4 ? valW : 0);
  };
  const colExtent = (col: SNode[]): number => col.reduce((m, n) => Math.max(m, labelExtent(n)), 0);
  const leftGutter = Math.min(colExtent(graph.columns[0] ?? []) + labelGap + 4, capGutter);
  const rightGutter =
    graph.maxLayer > 0 ? Math.min(colExtent(graph.columns[graph.maxLayer] ?? []) + labelGap + 4, capGutter) : 0;
  const nodeWidth = sankey.nodeWidth ?? 16;
  const pad = sankey.nodePadding ?? 14;
  return {
    content,
    labelFont,
    valueFont,
    valuesRequested,
    nodeWidth,
    pad,
    area: {
      x: content.x + leftGutter,
      y: content.y + 4,
      width: Math.max(10, content.width - leftGutter - rightGutter),
      height: Math.max(10, content.height - 8),
    },
  };
}

/** A laid-out graph's marks: links widest-first (underneath), then nodes. */
function sankeyMarks(
  surface: Surface,
  tokens: ThemeTokens,
  graph: Graph,
  sorted: readonly SLink[],
  frame: SankeyFrame,
  emphasis: RenderContext['emphasis'],
): SankeyMarks {
  // Pale hues get just enough extra opacity to stay identifiable on the backdrop.
  const backdrop = knownBackdrop(surface, tokens);
  const baseAlpha = tokens.dark ? LINK_ALPHA_DARK : LINK_ALPHA_LIGHT;
  const linkAlphas = new Map<string, number>();
  const linkAlpha = (color: string): number => {
    let a = linkAlphas.get(color);
    if (a === undefined) {
      a = alphaForContrast(color, baseAlpha, backdrop, LINK_CONTRAST_MIN);
      linkAlphas.set(color, a);
    }
    return a;
  };
  // A node is lit when a highlighted flow touches it, as hovering it would show.
  const lit = new Set<SNode>();
  const links = sorted.map((l): SankeyMorphLink => {
    const emph = rowAlpha(emphasis, l.row);
    if (emph === 1) lit.add(l.source).add(l.target);
    return {
      key: `${l.source.name}\u0000${l.target.name}`,
      source: { key: l.source.name, x1: l.source.x1, color: l.source.color },
      target: { key: l.target.name, x0: l.target.x0, color: l.target.color },
      sy: l.sy,
      ty: l.ty,
      width: l.width,
      sourceAlpha: linkAlpha(l.source.color),
      targetAlpha: linkAlpha(l.target.color),
      emph,
      alpha: 1,
    };
  });
  const nodes = graph.nodes.map((n): SankeyMorphNode => ({
    key: n.name,
    label: n.label,
    layer: n.layer,
    x0: n.x0,
    y0: n.y0,
    y1: n.y1,
    width: frame.nodeWidth,
    color: n.color,
    value: n.value,
    emph: emphasis && !lit.has(n) ? emphasis.dim : 1,
    alpha: 1,
  }));
  return { links, nodes };
}

function paintSankeyMarks(surface: Surface, spec: ChartSpec, marks: SankeyMarks): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.lineCap = 'butt';

  // Links first (widest underneath): a source→target gradient with no outline.
  const paints: LinkPaints = new Map();
  for (const l of marks.links) {
    const a = l.emph * l.alpha;
    ctx.globalAlpha = a;
    paintLink(ctx, l, l.sourceAlpha, l.targetAlpha, paints);
    surface.evidence?.mark('link', Math.min(l.source.x1, l.target.x0), Math.min(l.sy, l.ty) - l.width / 2,
      Math.abs(l.target.x0 - l.source.x1), Math.abs(l.ty - l.sy) + l.width,
      l.source.color, l.sourceAlpha * a, undefined, 1, undefined, a < 1);
  }

  // Nodes.
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  for (const n of marks.nodes) {
    const a = n.emph * n.alpha;
    ctx.globalAlpha = a;
    const h = Math.max(1, n.y1 - n.y0);
    if (pen) {
      pen.rect(n.x0, n.y0, n.width, h, { fill: n.color, fillStyle: 'solid' });
    } else {
      ctx.fillStyle = n.color;
      ctx.beginPath();
      roundedRect(ctx, n.x0, n.y0, n.width, h, nodeRadius(n.width, h));
      ctx.fill();
    }
    surface.evidence?.mark('node', n.x0, n.y0, n.width, h, n.color, a, undefined, 1, undefined, a < 1);
  }
  ctx.restore();
}

/**
 * The graph as a morph frame shows it — nodes at their interpolated place and
 * value — for labelling. A node keeps its label while at least half shown:
 * arrivals gain theirs halfway in, leavers hold theirs (in their old column,
 * clamped to the new ones) until half faded.
 */
function framedGraph(graph: Graph, moved: KeyedMorph<SankeyMorphNode>): Graph {
  const shown = new Map<SNode, SNode>();
  graph.nodes.forEach((n, i) => {
    const m = moved.items[i];
    shown.set(n, { ...n, x0: m.x0, x1: m.x0 + m.width, y0: m.y0, y1: m.y1, value: m.value });
  });
  const leaving = moved.exits.filter((m) => m.alpha >= 0.5).map((m, i): SNode => ({
    name: m.key,
    label: m.label,
    index: graph.nodes.length + i,
    layer: Math.min(m.layer, graph.maxLayer),
    value: m.value,
    x0: m.x0,
    x1: m.x0 + m.width,
    y0: m.y0,
    y1: m.y1,
    color: m.color,
    sourceLinks: [],
    targetLinks: [],
  }));
  return {
    ...graph,
    nodes: [...graph.nodes.filter((_n, i) => moved.items[i].alpha >= 0.5).map((n) => shown.get(n)!), ...leaving],
    // Arriving nodes still bound their neighbours' labels.
    columns: graph.columns.map((col) => col.map((n) => shown.get(n)!)),
  };
}

function buildSankeyLabelRows(graph: Graph, frame: SankeyFrame): SankeyLabelRow[] {
  const labelGap = 6;
  const mid = frame.area.x + frame.area.width / 2;
  const columnLeft = graph.columns.map((col) => col.reduce((x, node) => Math.min(x, node.x0), Infinity));
  const columnRight = graph.columns.map((col) => col.reduce((x, node) => Math.max(x, node.x1), -Infinity));
  // Labels: outermost columns sit outside the plot in their gutter; interior
  // nodes draw toward the chart center so text stays over the flows, not clipped.
  return graph.nodes.map((n) => {
    const outerLeft = n.layer === 0;
    const outerRight = n.layer === graph.maxLayer && graph.maxLayer > 0;
    const centered = !outerLeft && !outerRight;
    const labelRight = outerRight ? true : outerLeft ? false : n.x0 < mid;
    let left = labelRight ? n.x1 + labelGap : n.x0 - labelGap;
    const next = columnLeft[n.layer + 1] ?? Infinity;
    const previous = columnRight[n.layer - 1] ?? -Infinity;
    const rightLimit = Number.isFinite(next) ? next - labelGap : frame.content.x + frame.content.width;
    const leftLimit = Number.isFinite(previous) ? previous + labelGap : frame.content.x;
    let maxWidth = labelRight ? rightLimit - left : left - leftLimit;
    maxWidth = Math.max(0, Math.min(frame.content.width * 0.32, maxWidth));
    if (centered) {
      maxWidth = Math.max(0, Math.min(frame.content.width * 0.32, rightLimit - leftLimit - 12));
      left = (n.x0 + n.x1) / 2;
    }
    left = labelRight
      ? clamp(left, frame.content.x, frame.content.x + frame.content.width - 1)
      : clamp(left, frame.content.x + 1, frame.content.x + frame.content.width);
    return { node: n, key: `${n.layer}:${labelRight ? 'r' : 'l'}`, labelRight, centered, cy: center(n), left, maxWidth };
  });
}

type PrintValue = (value: number) => string;

interface SankeyLabelLayout {
  print: PrintValue;
  showValues: boolean;
  /** Rows whose name still reads in the room it has. */
  readable: SankeyLabelRow[];
  accepted: SankeyLabelRow[];
  adjustedY: Map<SNode, number>;
}

function showSankeyValues(graph: Graph, frame: SankeyFrame, print: PrintValue, tokens: ThemeTokens, rows: SankeyLabelRow[]): boolean {
  const rowGap = 2;
  const fullRowHeight = tokens.font.size.small * 1.2 + rowGap + tokens.font.size.tiny * 1.2;
  const densest = graph.columns.reduce((n, column) => Math.max(n, column.length), 0);
  return frame.valuesRequested && densest * fullRowHeight <= frame.content.height &&
    rows.every((row) => measureText(print(row.node.value), frame.valueFont).width <= row.maxWidth);
}

function chooseSankeyLabelRows(graph: Graph, frame: SankeyFrame, rows: SankeyLabelRow[], print: PrintValue, tokens: ThemeTokens): SankeyLabelLayout {
  const showValues = showSankeyValues(graph, frame, print, tokens, rows);
  const rowGap = 2;
  const rowHeight = showValues
    ? tokens.font.size.small * 1.2 + rowGap + tokens.font.size.tiny * 1.2
    : tokens.font.size.small * 1.2;
  const keep = new Set<SNode>();
  const adjustedY = new Map<SNode, number>();
  const groups = new Map<string, SankeyLabelRow[]>();
  for (const row of rows) {
    const group = groups.get(row.key);
    if (group) group.push(row);
    else groups.set(row.key, [row]);
  }
  for (const groupRows of groups.values()) {
    const capacity = Math.max(1, Math.floor(frame.content.height / rowHeight));
    const selected = groupRows.length <= capacity ? groupRows : [...groupRows]
      .sort((a, b) => b.node.value - a.node.value || a.node.index - b.node.index)
      .slice(0, capacity)
      .sort((a, b) => a.cy - b.cy);
    const centers = spreadCenters(selected.map((row) => row.cy), rowHeight,
      frame.content.y + rowHeight / 2, frame.content.y + frame.content.height - rowHeight / 2);
    selected.forEach((row, i) => {
      keep.add(row.node);
      adjustedY.set(row.node, centers[i]);
    });
  }
  const readable = rows.filter((row) => {
    if (!keep.has(row.node) || row.maxWidth < 8) return false;
    const fitted = fitLabel(row.node.label, row.maxWidth, frame.labelFont).text;
    return fitted !== '…' && fitted.length / Math.max(1, row.node.label.length) >= 0.5;
  });
  const accepted = nonCollidingSankeyLabels(readable, adjustedY, frame, graph, tokens, showValues ? print : undefined);
  return { print, showValues, readable, accepted, adjustedY };
}

function sankeyLabelBox(row: SankeyLabelRow, text: string, font: string, sizePx: number, top: number): Rect {
  const width = Math.min(measureText(text, font).width, row.maxWidth);
  return {
    x: row.centered ? row.left - width / 2 : row.labelRight ? row.left : row.left - width,
    y: top - (sizePx * 1.2) / 2,
    width,
    height: sizePx * 1.2,
  };
}

function nonCollidingSankeyLabels(
  drawableRows: SankeyLabelRow[],
  adjustedY: Map<SNode, number>,
  frame: SankeyFrame,
  graph: Graph,
  tokens: ThemeTokens,
  /** Writes the value under each name, when there is room for them. */
  print?: PrintValue,
): SankeyLabelRow[] {
  const accepted: SankeyLabelRow[] = [];
  const occupied: Rect[] = [];
  for (const row of [...drawableRows].sort((a, b) => {
    const aOuter = a.node.layer === 0 || a.node.layer === graph.maxLayer ? 1 : 0;
    const bOuter = b.node.layer === 0 || b.node.layer === graph.maxLayer ? 1 : 0;
    return bOuter - aOuter || b.node.value - a.node.value || a.node.index - b.node.index;
  })) {
    const cy = adjustedY.get(row.node) ?? row.cy;
    const boxes = [sankeyLabelBox(row, row.node.label, frame.labelFont, tokens.font.size.small, print ? cy - tokens.font.size.small * 0.62 : cy)];
    if (print) boxes.push(sankeyLabelBox(row, print(row.node.value), frame.valueFont, tokens.font.size.tiny, cy + tokens.font.size.small * 0.62));
    if (boxes.some((box) => occupied.some((other) => boxesOverlap(box, other, 1)))) continue;
    occupied.push(...boxes);
    accepted.push(row);
  }
  return accepted;
}

function drawAcceptedSankeyLabels(surface: Surface, tokens: ThemeTokens, { accepted, adjustedY, print, showValues }: SankeyLabelLayout): void {
  for (const row of accepted.sort((a, b) => a.node.index - b.node.index)) {
    const n = row.node;
    const cy = adjustedY.get(n) ?? row.cy;
    const transform = row.centered ? 'translate(-50%,-50%)' : row.labelRight ? 'translateY(-50%)' : 'translate(-100%,-50%)';
    const pill = row.centered ? { background: tokens.color.surface, border: tokens.color.border, padX: 5, padY: 1 } : undefined;
    addOverlayText(surface, tokens, {
      left: row.left,
      top: showValues ? cy - tokens.font.size.small * 0.62 : cy,
      text: n.label,
      color: tokens.color.text,
      size: tokens.font.size.small,
      weight: tokens.font.weight.medium,
      transform,
      maxWidth: row.maxWidth,
      pill,
    });
    if (showValues) {
      addOverlayText(surface, tokens, {
        left: row.left,
        top: cy + tokens.font.size.small * 0.62,
        text: print(n.value),
        color: tokens.color.textMuted,
        size: tokens.font.size.tiny,
        transform,
        maxWidth: row.maxWidth,
        pill,
      });
    }
  }
}

function drawSankeyLabels(surface: Surface, tokens: ThemeTokens, sankey: SankeySpec, graph: Graph, frame: SankeyFrame): void {
  const rows = buildSankeyLabelRows(graph, frame);
  const { format } = sankey.encoding.value;
  const layOut = (print: PrintValue): SankeyLabelLayout => chooseSankeyLabelRows(graph, frame, rows, print, tokens);
  let layout = layOut(nodePrinter(graph, sankey));
  // Long numbers may crowd out the names, or each other; 1.2M leaves both room.
  if (!format && frame.valuesRequested && (!layout.showValues || layout.accepted.length < layout.readable.length)) {
    const compact = layOut((value) => formatNumber(value, 's'));
    if (compact.showValues && compact.accepted.length >= layout.accepted.length) layout = compact;
  }
  const { accepted, readable, showValues } = layout;
  surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: true, count: rows.length - readable.length, path: '/encoding/source' });
  surface.labels?.omit({ role: 'data-label', reason: 'collision', required: true, count: readable.length - accepted.length, path: '/encoding/source' });
  if (frame.valuesRequested && !showValues) surface.labels?.omit({
    role: 'data-label', reason: 'space', required: false, count: accepted.length, path: '/nodeValues',
  });
  drawAcceptedSankeyLabels(surface, tokens, layout);
}

/** How far outside a thin ribbon the pointer still catches it, once no ribbon is directly under it. */
const LINK_HIT_SLOP = 4;
const LINK_BUCKET = 32;

/**
 * The curve parameter at fraction `u` of a ribbon's horizontal span. Both control
 * points sit at mid-span, so x(t)/span = 1.5·t·(1 − t) + t³ — far from linear, and
 * monotonic, so a bisection inverts it.
 */
function curveParameter(u: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i += 1) {
    const t = (lo + hi) / 2;
    if (1.5 * t * (1 - t) + t * t * t < u) lo = t;
    else hi = t;
  }
  return (lo + hi) / 2;
}

function sankeyHitIndex(graph: Graph, content: Rect, sorted: readonly SLink[]): {
  nodeAt: (px: number, py: number) => SNode | null;
  linkAt: (px: number, py: number) => SLink | null;
} {
  const buckets = new Map<number, SLink[]>();
  for (const link of sorted) {
    const first = Math.floor((link.source.x1 - content.x) / LINK_BUCKET);
    const last = Math.floor((link.target.x0 - content.x) / LINK_BUCKET);
    for (let c = first; c <= last; c += 1) {
      const bucket = buckets.get(c);
      if (bucket) bucket.push(link);
      else buckets.set(c, [link]);
    }
  }
  const nodeAt = (px: number, py: number): SNode | null => {
    const col = graph.columns.find(([node]) => node && px >= node.x0 - 1 && px <= node.x1 + 1);
    if (!col) return null;
    let lo = 0;
    let hi = col.length - 1;
    while (lo <= hi) {
      const midIdx = (lo + hi) >> 1;
      const node = col[midIdx];
      if (py < node.y0) hi = midIdx - 1;
      else if (py > node.y1) lo = midIdx + 1;
      else return node;
    }
    return null;
  };
  /** The ribbon painted topmost under the point, else the nearest one within reach. */
  const linkAt = (px: number, py: number): SLink | null => {
    const candidates = buckets.get(Math.floor((px - content.x) / LINK_BUCKET)) ?? [];
    let nearest: SLink | null = null;
    let nearestGap = LINK_HIT_SLOP;
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      const link = candidates[i];
      const x0 = link.source.x1;
      const span = link.target.x0 - x0;
      if (px < x0 || px > x0 + span) continue;
      const t = span > 0 ? curveParameter((px - x0) / span) : 0;
      const y = link.sy + (link.ty - link.sy) * t * t * (3 - 2 * t);
      const gap = Math.abs(py - y) - link.width / 2;
      if (gap <= 0) return link;
      if (gap < nearestGap) {
        nearest = link;
        nearestGap = gap;
      }
    }
    return nearest;
  };
  return { nodeAt, linkAt };
}

function buildSankeyInteraction(
  sankey: SankeySpec,
  graph: Graph,
  frame: SankeyFrame,
  sorted: readonly SLink[],
  tokens: ThemeTokens,
): InteractionModel {
  const fields = [sankey.encoding.source.field, sankey.encoding.target.field];
  const valueLabel = sankey.encoding.value.title ?? sankey.encoding.value.field;
  let index: ReturnType<typeof sankeyHitIndex> | undefined;
  const hits = () => (index ??= sankeyHitIndex(graph, frame.content, sorted));
  const focus: SankeyFocus | null = hoverFocusEnabled(sankey)
    ? { area: frame.content, veil: sankey.background ?? tokens.color.background }
    : null;
  const tupleOf = (l: SLink): unknown[] => [l.sourceValue, l.targetValue];
  return {
    region: frame.content,
    hitTest: (px, py) => {
      const n = hits().nodeAt(px, py);
      if (!n) return sankeyLinkTooltip(px, py, hits().linkAt(px, py), valueLabel, sankey, focus);
      return sankeyNodeTooltip(n, valueLabel, sankey, focus);
    },
    pick: (px, py) => {
      const n = hits().nodeAt(px, py);
      // A node stands for every flow through it, whichever column names it.
      if (n) return { kind: 'point', fields, tuples: distinctTuples([...n.sourceLinks, ...n.targetLinks]).map(tupleOf) };
      const l = hits().linkAt(px, py);
      return l ? { kind: 'point', fields, tuples: [tupleOf(l)] } : null;
    },
  };
}

/** One link per source/target pair: parallel links select the same rows. */
function distinctTuples(links: readonly SLink[]): SLink[] {
  return [...new Map(links.map((l) => [`${l.source.name}\u0000${l.target.name}`, l])).values()];
}

/** Where and with what color hover focus recedes the diagram (null when opted out). */
interface SankeyFocus {
  area: Rect;
  veil: string;
}

function paintSankeyNode(ictx: CanvasRenderingContext2D, n: SNode): void {
  const h = Math.max(1, n.y1 - n.y0);
  ictx.fillStyle = n.color;
  ictx.beginPath();
  roundedRect(ictx, n.x0, n.y0, n.x1 - n.x0, h, nodeRadius(n.x1 - n.x0, h));
  ictx.fill();
}

/**
 * Hover highlight for a set of flows: with focus, the diagram recedes behind a
 * veil and the flows (and the nodes they join) are repainted at full strength;
 * without it, the flows are simply re-stroked on top.
 */
function paintSankeyFlows(
  ictx: CanvasRenderingContext2D,
  links: readonly SLink[],
  nodes: readonly SNode[],
  focus: SankeyFocus | null,
  strength: number,
): void {
  ictx.save();
  if (focus) {
    paintFocusVeil(ictx, focus.area, focus.veil, FOCUS_VEIL * strength);
    const paints: LinkPaints = new Map();
    for (const l of links) paintLink(ictx, l, LINK_HOVER_ALPHA, LINK_HOVER_ALPHA, paints);
  } else {
    ictx.lineCap = 'butt';
    for (const l of links) strokeLink(ictx, l, LINK_HOVER_ALPHA);
  }
  for (const n of nodes) paintSankeyNode(ictx, n);
  ictx.restore();
}

function sankeyLinkTooltip(px: number, py: number, link: SLink | null, valueLabel: string, sankey: SankeySpec, focus: SankeyFocus | null) {
  if (!link) return null;
  const nodes = focus ? [link.source, link.target] : [];
  return {
    key: `link:${link.index}`,
    anchorX: px,
    anchorY: py,
    content: {
      title: `${link.source.label} → ${link.target.label}`,
      rows: [{ swatch: link.source.color, label: valueLabel, value: formatMeasure(link.value, sankey.encoding.value.format) }],
    },
    paint: (ictx: CanvasRenderingContext2D, state: HoverPaintState) => paintSankeyFlows(ictx, [link], nodes, focus, state.focus),
    draw: (ictx: CanvasRenderingContext2D) => paintSankeyFlows(ictx, [link], nodes, focus, 1),
  };
}

function sankeyNodeTooltip(n: SNode, valueLabel: string, sankey: SankeySpec, focus: SankeyFocus | null) {
  const out = n.sourceLinks.reduce((s, l) => s + l.value, 0);
  const inc = n.targetLinks.reduce((s, l) => s + l.value, 0);
  const rows: TooltipRow[] = [
    { swatch: n.color, label: valueLabel, value: formatMeasure(n.value, sankey.encoding.value.format) },
  ];
  if (inc > 0) rows.push({ label: word('In'), value: formatMeasure(inc, sankey.encoding.value.format), muted: true });
  if (out > 0) rows.push({ label: word('Out'), value: formatMeasure(out, sankey.encoding.value.format), muted: true });
  // Every flow through the node lights up, along with the nodes at their other ends.
  const links = [...n.sourceLinks, ...n.targetLinks];
  const nodes = focus ? [...new Set([n, ...n.sourceLinks.map((l) => l.target), ...n.targetLinks.map((l) => l.source)])] : [n];
  return {
    key: n.name,
    anchorX: (n.x0 + n.x1) / 2,
    anchorY: center(n),
    content: { title: n.label, rows },
    paint: (ictx: CanvasRenderingContext2D, state: HoverPaintState) => paintSankeyFlows(ictx, links, nodes, focus, state.focus),
    draw: (ictx: CanvasRenderingContext2D) => paintSankeyFlows(ictx, links, nodes, focus, 1),
  };
}

export function drawSankey(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const sankey = spec as SankeySpec;
  const graph = buildGraph(sankey, tokens, context?.sourceData);
  const frame = prepareSankeyFrame(surface, sankey, tokens, size, graph);
  const { content } = frame;
  if (graph.nodes.length === 0 || content.width <= 0 || content.height <= 0) {
    drawNoData(surface, tokens, content);
    // Flows an update removed still thin away over the empty message.
    const { shown } = sankeyMorph(context, { links: [], nodes: [] });
    if (shown.links.length + shown.nodes.length > 0) paintSankeyMarks(surface, spec, shown);
    stashMorphFrame(surface, 'sankey', shown);
    return;
  }

  layout(graph, frame.area, frame.nodeWidth, frame.pad);
  surface.evidence?.data(graph.representedRows);

  const sorted = [...graph.links].sort((a, b) => b.width - a.width);
  // Update morph: nodes and flows travel from the ones on screen to this
  // (statically relaxed) layout; new ones grow in, removed ones thin away.
  const finals = sankeyMarks(surface, tokens, graph, sorted, frame, context?.emphasis);
  const { shown, moved } = sankeyMorph(context, finals);
  paintSankeyMarks(surface, spec, shown);
  stashMorphFrame(surface, 'sankey', shown);
  drawSankeyLabels(surface, tokens, sankey, moved ? framedGraph(graph, moved) : graph, frame);
  return buildSankeyInteraction(sankey, graph, frame, sorted, tokens);
}
