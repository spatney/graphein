import { interpolateOklab, ordinalColorScale, parseColor, rgbaToCss } from '../color';
import { formatValue } from '../format';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, SankeySpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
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
  name: string;
  sourceValue?: unknown;
  targetValue?: unknown;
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

function buildGraph(spec: SankeySpec, palette: string[]): Graph {
  const readS = accessor(spec.encoding.source.field);
  const readT = accessor(spec.encoding.target.field);
  const readV = accessor(spec.encoding.value.field);
  const nodeByName = new Map<string, SNode>();
  const order: SNode[] = [];
  const scale = ordinalColorScale({ palette });

  const ensure = (name: string): SNode => {
    let n = nodeByName.get(name);
    if (!n) {
      n = {
        name,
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
    }
    return n;
  };

  const links: SLink[] = [];
  for (const row of spec.data ?? []) {
    const rawSource = readS(row);
    const rawTarget = readT(row);
    const sName = toKey(rawSource);
    const tName = toKey(rawTarget);
    const value = toNumber(readV(row));
    if (sName === '' || tName === '' || sName === tName || !Number.isFinite(value) || value <= 0) {
      continue;
    }
    const source = ensure(sName);
    const target = ensure(tName);
    source.sourceValue ??= rawSource;
    target.targetValue ??= rawTarget;
    const link: SLink = { source, target, value, width: 0, sy: 0, ty: 0, sourceValue: rawSource, targetValue: rawTarget };
    source.sourceLinks.push(link);
    target.targetLinks.push(link);
    links.push(link);
  }

  const feedback = removeFeedbackLinks(order);
  if (feedback.size > 0) {
    for (let i = links.length - 1; i >= 0; i -= 1) {
      if (feedback.has(links[i])) links.splice(i, 1);
    }
  }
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
  while (queue.length) {
    const n = queue.shift()!;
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

function removeFeedbackLinks(nodes: SNode[]): Set<SLink> {
  const visiting = new Set<SNode>();
  const visited = new Set<SNode>();
  const feedback = new Set<SLink>();

  const visit = (n: SNode) => {
    visiting.add(n);
    for (const link of n.sourceLinks) {
      const target = link.target;
      if (visiting.has(target)) {
        feedback.add(link);
        continue;
      }
      if (!visited.has(target)) visit(target);
    }
    visiting.delete(n);
    visited.add(n);
  };

  for (const n of nodes) {
    if (!visited.has(n)) visit(n);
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
  palette: string[],
  area: Rect,
  options: { nodeWidth?: number; nodePadding?: number } = {},
): Graph {
  const graph = buildGraph(spec, palette);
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

/**
 * A link's paint: a horizontal gradient from the source node's color to the
 * target's, each stop at its own legibility-checked opacity. Falls back to the
 * flat source color when a gradient cannot be built (degenerate span).
 */
function linkPaint(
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

function paintLink(ctx: CanvasRenderingContext2D, link: LinkShape, sourceAlpha: number, targetAlpha: number, alpha = 1): void {
  const x0 = link.source.x1;
  const x1 = link.target.x0;
  const middle = (x0 + x1) / 2;
  const half = link.width / 2;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x0, link.sy - half);
  ctx.bezierCurveTo(middle, link.sy - half, middle, link.ty - half, x1, link.ty - half);
  ctx.lineTo(x1, link.ty + half);
  ctx.bezierCurveTo(middle, link.ty + half, middle, link.sy + half, x0, link.sy + half);
  ctx.closePath();
  ctx.fillStyle = linkPaint(ctx, link, sourceAlpha, targetAlpha);
  ctx.globalAlpha = alpha;
  ctx.fill();
  ctx.restore();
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

function prepareSankeyFrame(surface: Surface, sankey: SankeySpec, tokens: ThemeTokens, size: Size, graph: Graph): SankeyFrame {
  const content = drawTitleBlock(surface, tokens, size, sankey.title);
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
  const labelExtent = (n: SNode): number => {
    const nameW = measureText(n.name, labelFont).width;
    const valW = valuesRequested ? measureText(formatValue(n.value, sankey.encoding.value.format), valueFont).width : 0;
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

function sankeyProbes(sankey: SankeySpec): {
  node: (n: SNode) => Datum;
  link: (l: SLink) => Datum;
} {
  const sourceField = sankey.encoding.source.field;
  const targetField = sankey.encoding.target.field;
  return {
    node: (n) => ({ [sourceField]: n.sourceValue ?? n.name, [targetField]: n.targetValue ?? n.name }),
    link: (l) => ({ [sourceField]: l.sourceValue, [targetField]: l.targetValue }),
  };
}

/** A laid-out graph's marks: links widest-first (underneath), then nodes. */
function sankeyMarks(
  surface: Surface,
  tokens: ThemeTokens,
  graph: Graph,
  sorted: readonly SLink[],
  frame: SankeyFrame,
  alpha: { node: (n: SNode) => number; link: (l: SLink) => number },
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
  return {
    links: sorted.map((l) => ({
      key: `${l.source.name}\u0000${l.target.name}`,
      source: { key: l.source.name, x1: l.source.x1, color: l.source.color },
      target: { key: l.target.name, x0: l.target.x0, color: l.target.color },
      sy: l.sy,
      ty: l.ty,
      width: l.width,
      sourceAlpha: linkAlpha(l.source.color),
      targetAlpha: linkAlpha(l.target.color),
      emph: alpha.link(l),
      alpha: 1,
    })),
    nodes: graph.nodes.map((n) => ({
      key: n.name,
      layer: n.layer,
      x0: n.x0,
      y0: n.y0,
      y1: n.y1,
      width: frame.nodeWidth,
      color: n.color,
      value: n.value,
      emph: alpha.node(n),
      alpha: 1,
    })),
  };
}

function paintSankeyMarks(surface: Surface, spec: ChartSpec, marks: SankeyMarks): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.lineCap = 'butt';

  // Links first (widest underneath): a source→target gradient with no outline.
  for (const l of marks.links) {
    const a = l.emph * l.alpha;
    paintLink(ctx, l, l.sourceAlpha, l.targetAlpha, a);
    surface.evidence?.mark('link', Math.min(l.source.x1, l.target.x0), Math.min(l.sy, l.ty) - l.width / 2,
      Math.abs(l.target.x0 - l.source.x1), Math.abs(l.ty - l.sy) + l.width,
      l.source.color, l.sourceAlpha * a, undefined, 1, undefined, a < 1);
  }

  // Nodes.
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  for (const n of marks.nodes) {
    const a = n.emph * n.alpha;
    const prev = ctx.globalAlpha;
    if (a !== 1) ctx.globalAlpha = a;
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
    if (a !== 1) ctx.globalAlpha = prev;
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
  // Labels: outermost columns sit outside the plot in their gutter; interior
  // nodes draw toward the chart center so text stays over the flows, not clipped.
  return graph.nodes.map((n) => {
    const outerLeft = n.layer === 0;
    const outerRight = n.layer === graph.maxLayer && graph.maxLayer > 0;
    const centered = !outerLeft && !outerRight;
    const labelRight = outerRight ? true : outerLeft ? false : n.x0 < mid;
    let left = labelRight ? n.x1 + labelGap : n.x0 - labelGap;
    const nextCol = graph.columns[n.layer + 1] ?? [];
    const prevCol = graph.columns[n.layer - 1] ?? [];
    const rightLimit =
      outerRight || nextCol.length === 0
        ? frame.content.x + frame.content.width
        : Math.min(...nextCol.map((node) => node.x0)) - labelGap;
    const leftLimit =
      outerLeft || prevCol.length === 0 ? frame.content.x : Math.max(...prevCol.map((node) => node.x1)) + labelGap;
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

function showSankeyValues(graph: Graph, frame: SankeyFrame, sankey: SankeySpec, tokens: ThemeTokens, rows: SankeyLabelRow[]): boolean {
  const rowGap = 2;
  const fullRowHeight = tokens.font.size.small * 1.2 + rowGap + tokens.font.size.tiny * 1.2;
  const densest = graph.columns.reduce((n, column) => Math.max(n, column.length), 0);
  return frame.valuesRequested && densest * fullRowHeight <= frame.content.height &&
    rows.every((row) => measureText(formatValue(row.node.value, sankey.encoding.value.format), frame.valueFont).width <= row.maxWidth);
}

function chooseSankeyLabelRows(
  surface: Surface,
  sankey: SankeySpec,
  graph: Graph,
  frame: SankeyFrame,
  rows: SankeyLabelRow[],
  showValues: boolean,
  tokens: ThemeTokens,
): { accepted: SankeyLabelRow[]; adjustedY: Map<SNode, number> } {
  const rowGap = 2;
  const rowHeight = showValues
    ? tokens.font.size.small * 1.2 + rowGap + tokens.font.size.tiny * 1.2
    : tokens.font.size.small * 1.2;
  const keep = new Set<SNode>();
  const adjustedY = new Map<SNode, number>();
  const groups = new Map<string, SankeyLabelRow[]>();
  for (const row of rows) groups.set(row.key, [...(groups.get(row.key) ?? []), row]);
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
  const drawableRows = rows.filter((row) => {
    const fitted = fitLabel(row.node.name, row.maxWidth, frame.labelFont).text;
    return keep.has(row.node) && row.maxWidth >= 8 && fitted !== '…' &&
      fitted.length / Math.max(1, row.node.name.length) >= 0.5;
  });
  const accepted = nonCollidingSankeyLabels(drawableRows, adjustedY, showValues, frame, graph, tokens, sankey.encoding.value.format);
  surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: true,
    count: rows.length - drawableRows.length, path: '/encoding/source' });
  surface.labels?.omit({ role: 'data-label', reason: 'collision', required: true,
    count: drawableRows.length - accepted.length, path: '/encoding/source' });
  return { accepted, adjustedY };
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
  showValues: boolean,
  frame: SankeyFrame,
  graph: Graph,
  tokens: ThemeTokens,
  valueFormat?: string,
): SankeyLabelRow[] {
  const accepted: SankeyLabelRow[] = [];
  const occupied: Rect[] = [];
  for (const row of [...drawableRows].sort((a, b) => {
    const aOuter = a.node.layer === 0 || a.node.layer === graph.maxLayer ? 1 : 0;
    const bOuter = b.node.layer === 0 || b.node.layer === graph.maxLayer ? 1 : 0;
    return bOuter - aOuter || b.node.value - a.node.value || a.node.index - b.node.index;
  })) {
    const cy = adjustedY.get(row.node) ?? row.cy;
    const boxes = [sankeyLabelBox(row, row.node.name, frame.labelFont, tokens.font.size.small, showValues ? cy - tokens.font.size.small * 0.62 : cy)];
    if (showValues) boxes.push(sankeyLabelBox(row, formatValue(row.node.value, valueFormat), frame.valueFont, tokens.font.size.tiny, cy + tokens.font.size.small * 0.62));
    if (boxes.some((box) => occupied.some((other) => boxesOverlap(box, other, 1)))) continue;
    occupied.push(...boxes);
    accepted.push(row);
  }
  return accepted;
}

function drawAcceptedSankeyLabels(
  surface: Surface,
  tokens: ThemeTokens,
  sankey: SankeySpec,
  frame: SankeyFrame,
  accepted: SankeyLabelRow[],
  adjustedY: Map<SNode, number>,
  showValues: boolean,
): void {
  for (const row of accepted.sort((a, b) => a.node.index - b.node.index)) {
    const n = row.node;
    const cy = adjustedY.get(n) ?? row.cy;
    const transform = row.centered ? 'translate(-50%,-50%)' : row.labelRight ? 'translateY(-50%)' : 'translate(-100%,-50%)';
    const pill = row.centered ? { background: tokens.color.surface, border: tokens.color.border, padX: 5, padY: 1 } : undefined;
    addOverlayText(surface, tokens, {
      left: row.left,
      top: showValues ? cy - tokens.font.size.small * 0.62 : cy,
      text: n.name,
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
        text: formatValue(n.value, sankey.encoding.value.format),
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
  const showValues = showSankeyValues(graph, frame, sankey, tokens, rows);
  const { accepted, adjustedY } = chooseSankeyLabelRows(surface, sankey, graph, frame, rows, showValues, tokens);
  if (frame.valuesRequested && !showValues) surface.labels?.omit({
    role: 'data-label', reason: 'space', required: false, count: accepted.length, path: '/nodeValues',
  });
  drawAcceptedSankeyLabels(surface, tokens, sankey, frame, accepted, adjustedY, showValues);
}

function sankeyHitIndex(graph: Graph, content: Rect, sorted: readonly SLink[]): {
  nodeAt: (px: number, py: number) => SNode | null;
  linkAt: (px: number, py: number) => SLink | null;
} {
  const linkBucketSize = 32;
  const maxHitBuckets = 4096;
  const linkBuckets = new Map<number, SLink[]>();
  const minBucket = Math.floor((content.x - content.x) / linkBucketSize);
  const maxBucket = Math.min(maxHitBuckets, Math.ceil((content.x + content.width - content.x) / linkBucketSize));
  for (const link of sorted) {
    const c0 = Math.floor((Math.min(link.source.x1, link.target.x0) - content.x) / linkBucketSize);
    const c1 = Math.floor((Math.max(link.source.x1, link.target.x0) - content.x) / linkBucketSize);
    if (!Number.isFinite(c0) || !Number.isFinite(c1)) continue;
    for (let c = Math.max(minBucket, c0); c <= Math.min(maxBucket, c1); c += 1) {
      const bucket = linkBuckets.get(c);
      if (bucket) bucket.push(link);
      else linkBuckets.set(c, [link]);
    }
  }
  const nodeAt = (px: number, py: number): SNode | null => {
    const col = graph.columns.find((nodes) => nodes.some((node) => px >= node.x0 - 1 && px <= node.x1 + 1));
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
  const linkAt = (px: number, py: number): SLink | null => {
    const candidates = linkBuckets.get(Math.floor((px - content.x) / linkBucketSize)) ?? [];
    for (const l of candidates) {
      const x0 = l.source.x1;
      const x1 = l.target.x0;
      if (px < x0 || px > x1) continue;
      const t = x1 === x0 ? 0 : (px - x0) / (x1 - x0);
      const omt = 1 - t;
      const y = omt * omt * omt * l.sy + 3 * omt * omt * t * l.sy + 3 * omt * t * t * l.ty + t * t * t * l.ty;
      if (Math.abs(py - y) <= Math.max(4, l.width / 2)) return l;
    }
    return null;
  };
  return { nodeAt, linkAt };
}

function buildSankeyInteraction(
  sankey: SankeySpec,
  graph: Graph,
  frame: SankeyFrame,
  sorted: readonly SLink[],
  tokens: ThemeTokens,
): InteractionModel | void {
  const tt = sankey.tooltip;
  if (tt === false || (tt && typeof tt === 'object' && tt.show === false)) return;

  const sourceField = sankey.encoding.source.field;
  const targetField = sankey.encoding.target.field;
  const valueLabel = sankey.encoding.value.title ?? sankey.encoding.value.field;
  const { nodeAt, linkAt } = sankeyHitIndex(graph, frame.content, sorted);
  const focus: SankeyFocus | null = hoverFocusEnabled(sankey)
    ? { area: frame.content, veil: sankey.background ?? tokens.color.background }
    : null;
  return {
    region: frame.content,
    hitTest: (px, py) => {
      const n = nodeAt(px, py);
      if (!n) return sankeyLinkTooltip(px, py, linkAt(px, py), valueLabel, sankey, focus);
      return sankeyNodeTooltip(n, valueLabel, sankey, focus);
    },
    pick: (px, py) => {
      const n = nodeAt(px, py);
      if (n) {
        const field = n.sourceLinks.length > 0 || n.sourceValue !== undefined ? sourceField : targetField;
        const value = field === sourceField ? n.sourceValue ?? n.name : n.targetValue ?? n.name;
        return { kind: 'point', fields: [field], tuples: [[value]] };
      }
      const l = linkAt(px, py);
      return l
        ? { kind: 'point', fields: [sourceField, targetField], tuples: [[l.sourceValue, l.targetValue]] }
        : null;
    },
  };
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
    for (const l of links) paintLink(ictx, l, LINK_HOVER_ALPHA, LINK_HOVER_ALPHA);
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
    key: `${link.source.name}\u0000${link.target.name}`,
    anchorX: px,
    anchorY: py,
    content: {
      title: `${link.source.name} → ${link.target.name}`,
      rows: [{ swatch: link.source.color, label: valueLabel, value: formatValue(link.value, sankey.encoding.value.format) }],
    },
    paint: (ictx: CanvasRenderingContext2D, state: HoverPaintState) => paintSankeyFlows(ictx, [link], nodes, focus, state.focus),
    draw: (ictx: CanvasRenderingContext2D) => paintSankeyFlows(ictx, [link], nodes, focus, 1),
  };
}

function sankeyNodeTooltip(n: SNode, valueLabel: string, sankey: SankeySpec, focus: SankeyFocus | null) {
  const out = n.sourceLinks.reduce((s, l) => s + l.value, 0);
  const inc = n.targetLinks.reduce((s, l) => s + l.value, 0);
  const rows: TooltipRow[] = [
    { swatch: n.color, label: valueLabel, value: formatValue(n.value, sankey.encoding.value.format) },
  ];
  if (inc > 0) rows.push({ label: 'In', value: formatValue(inc, sankey.encoding.value.format), muted: true });
  if (out > 0) rows.push({ label: 'Out', value: formatValue(out, sankey.encoding.value.format), muted: true });
  // Every flow through the node lights up, along with the nodes at their other ends.
  const links = [...n.sourceLinks, ...n.targetLinks];
  const nodes = focus ? [...new Set([n, ...n.sourceLinks.map((l) => l.target), ...n.targetLinks.map((l) => l.source)])] : [n];
  return {
    key: n.name,
    anchorX: (n.x0 + n.x1) / 2,
    anchorY: center(n),
    content: { title: n.name, rows },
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
  const emphasis = context?.emphasis ?? null;
  const graph = buildGraph(sankey, tokens.color.palette);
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

  const probes = sankeyProbes(sankey);
  const nodeAlpha = (n: SNode): number => rowAlpha(emphasis, probes.node(n));
  const linkAlpha = (l: SLink): number => rowAlpha(emphasis, probes.link(l));
  const sorted = [...graph.links].sort((a, b) => b.width - a.width);
  // Update morph: nodes and flows travel from the ones on screen to this
  // (statically relaxed) layout; new ones grow in, removed ones thin away.
  const finals = sankeyMarks(surface, tokens, graph, sorted, frame, { node: nodeAlpha, link: linkAlpha });
  const { shown, moved } = sankeyMorph(context, finals);
  paintSankeyMarks(surface, spec, shown);
  stashMorphFrame(surface, 'sankey', shown);
  drawSankeyLabels(surface, tokens, sankey, moved ? framedGraph(graph, moved) : graph, frame);
  return buildSankeyInteraction(sankey, graph, frame, sorted, tokens);
}
