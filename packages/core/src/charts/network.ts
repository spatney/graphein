/**
 * Network renderer — a node-link diagram: circles for nodes, lines (or arrows) for
 * links, names for as many nodes as there is room for, largest first.
 *
 * The graph and its layout come from `runtime/network`; this module draws them,
 * carries nodes and links to their new places on updates, and answers the pointer.
 * Hovering a node recedes everything but the node, its links and its neighbours.
 */

import { formatMeasure, formatNumber, word } from '../format';
import { backOut } from '../animation/easing';
import { staggerProgress } from '../animation/stagger';
import type { Hover, HoverPaintState, InteractionModel, TooltipContent, TooltipRow } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintFocusVeil } from '../interaction/veil';
import type { Surface } from '../render/surface';
import { RoughPen } from '../rough';
import { buildNetworkGraph, placeNetwork, type NetworkGraph } from '../runtime/network';
import type { SelectionValue } from '../spec/selection';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, NetworkSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, toKey } from '../util/data';
import { clamp } from '../util/math';
import { pointGrid, type PointGrid } from '../util/pointGrid';
import { drawCategoricalLegend, drawTitleBlock, legendTitle, type LegendEntry } from './chrome';
import { drawCircleLabels, LABEL_SIDES, type LabelSide } from './circleLabels';
import { rowsAlpha } from './emphasis';
import type { RenderContext } from './index';
import { alphaForContrast, backdropColor, knownBackdrop } from './legibility';
import { legendVisible } from './mapLegend';
import { lerp, mixColor, morphInput, morphKeyed, stashHeavyFrame, stashMorphFrame, type MorphPlan } from './morphFrame';
import { drawNoData } from './noData';

const TAU = Math.PI * 2;
const LINK_ALPHA = 0.42;
/** Links stay at least this visible against the backdrop (the report's mark floor is 1.5). */
const LINK_CONTRAST = 1.6;
/** Marks beyond which updates cross-fade instead of repainting every frame. */
const MAX_ANIMATED_MARKS = 4000;
/** Most nodes to try to name. */
const MAX_LABELS = 250;
/** Plot area (px²) per hub that is named even in a crowd. */
const INSISTED_LABEL_AREA = 20_000;
const ENTRANCE_STAGGER = 0.5;
/** Pointer slop (px) around nodes and links. */
const NODE_SLOP = 5;
const LINK_SLOP = 4;
/** Neighbours listed in a node's tooltip. */
const LISTED_NEIGHBOURS = 4;

interface NodeMark {
  key: string;
  label: string;
  x: number;
  y: number;
  r: number;
  fill: string;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for nodes arriving or leaving mid-morph. */
  alpha: number;
}

/** A link as drawn: a curve between the edges of its nodes, or a loop beside one. */
interface LinkMark {
  key: string;
  x0: number;
  y0: number;
  /** Control point of the curve (its middle when straight), or the loop's center. */
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  /** Radius of a self-link's loop, else 0. */
  loop: number;
  width: number;
  /** Arrowhead length, 0 for none. */
  head: number;
  color: string;
  emph: number;
  alpha: number;
}

interface NetworkFrame {
  nodes: NodeMark[];
  links: LinkMark[];
}

const NODE_MORPH: MorphPlan<NodeMark> = {
  lerp: (a, b, t) => ({
    key: b.key,
    label: b.label,
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    r: lerp(a.r, b.r, t),
    fill: mixColor(a.fill, b.fill, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => ({ ...b, r: b.r * t, alpha: t }),
  exit: (a, t) => ({ ...a, r: a.r * (1 - t), alpha: a.alpha * (1 - t) }),
};

const LINK_MORPH: MorphPlan<LinkMark> = {
  lerp: (a, b, t) => ({
    key: b.key,
    x0: lerp(a.x0, b.x0, t),
    y0: lerp(a.y0, b.y0, t),
    cx: lerp(a.cx, b.cx, t),
    cy: lerp(a.cy, b.cy, t),
    x1: lerp(a.x1, b.x1, t),
    y1: lerp(a.y1, b.y1, t),
    loop: lerp(a.loop, b.loop, t),
    width: lerp(a.width, b.width, t),
    head: lerp(a.head, b.head, t),
    color: mixColor(a.color, b.color, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => ({ ...b, alpha: t }),
  exit: (a, t) => ({ ...a, alpha: a.alpha * (1 - t) }),
};

/** The point `distance` from (x, y) toward (tx, ty), at most halfway. */
function toward(x: number, y: number, tx: number, ty: number, distance: number): [number, number] {
  const length = Math.hypot(tx - x, ty - y);
  const share = length > 0 ? Math.min(0.5, distance / length) : 0;
  return [x + (tx - x) * share, y + (ty - y) * share];
}

function linkMarks(graph: NetworkGraph, spec: NetworkSpec, area: Rect, color: string): LinkMark[] {
  const { nodes, links, directed } = graph;
  const middleX = area.x + area.width / 2;
  const middleY = area.y + area.height / 2;
  const circular = spec.layout === 'circular';
  const keys = directed ? new Set(links.map((link) => link.key)) : null;
  return links.map((link): LinkMark => {
    const a = nodes[link.source];
    const b = nodes[link.target];
    const base = { key: link.key, width: link.width, color, emph: 1, alpha: 1 };
    if (link.source === link.target) {
      // Loops lean away from the middle of the chart, where the other links are.
      const loop = clamp(a.r * 0.8, 4, 10);
      const out = Math.hypot(a.x - middleX, a.y - middleY);
      const reach = a.r + loop * 0.6;
      const cx = a.x + (out > 1 ? (a.x - middleX) / out : 0) * reach;
      const cy = a.y + (out > 1 ? (a.y - middleY) / out : -1) * reach;
      return { ...base, x0: a.x, y0: a.y, cx, cy, x1: a.x, y1: a.y, loop, head: 0 };
    }
    let cx = (a.x + b.x) / 2;
    let cy = (a.y + b.y) / 2;
    if (circular) {
      cx = lerp(cx, middleX, 0.55);
      cy = lerp(cy, middleY, 0.55);
    }
    // Links in both directions bow to their own sides.
    if (keys?.has(`${b.key}\u0000${a.key}`)) {
      cx += (a.y - b.y) * 0.18;
      cy += (b.x - a.x) * 0.18;
    }
    const [x0, y0] = toward(a.x, a.y, cx, cy, a.r);
    const [x1, y1] = toward(b.x, b.y, cx, cy, b.r + (directed ? 1.5 : 0));
    const head = directed ? Math.min(clamp(4 + link.width * 1.9, 6, 18), Math.hypot(x1 - x0, y1 - y0) * 0.5) : 0;
    return { ...base, x0, y0, cx, cy, x1, y1, loop: 0, head };
  });
}

/** Where a link's line stops: at its end, or just inside its arrowhead. */
function lineEnd({ x1, y1, cx, cy, head }: LinkMark): [number, number] {
  return head > 0 ? toward(x1, y1, cx, cy, head - 0.5) : [x1, y1];
}

function traceLink(ctx: CanvasRenderingContext2D, link: LinkMark): void {
  if (link.loop > 0) {
    ctx.moveTo(link.cx + link.loop, link.cy);
    ctx.arc(link.cx, link.cy, link.loop, 0, TAU);
    return;
  }
  const [x, y] = lineEnd(link);
  ctx.moveTo(link.x0, link.y0);
  ctx.quadraticCurveTo(link.cx, link.cy, x, y);
}

function traceHead(ctx: CanvasRenderingContext2D, { x1, y1, cx, cy, head }: LinkMark): void {
  const [bx, by] = toward(x1, y1, cx, cy, head);
  const length = Math.hypot(x1 - bx, y1 - by) || 1;
  const nx = (-(y1 - by) / length) * head * 0.42;
  const ny = ((x1 - bx) / length) * head * 0.42;
  ctx.moveTo(x1, y1);
  ctx.lineTo(bx + nx, by + ny);
  ctx.lineTo(bx - nx, by - ny);
  ctx.closePath();
}

/** Paint links, one path per look, so thousands take a handful of strokes. */
function paintLinks(ctx: CanvasRenderingContext2D, links: readonly LinkMark[], opacity: number, pen: RoughPen | null): void {
  const looks = new Map<string, { color: string; alpha: number; width: number; links: LinkMark[] }>();
  for (const link of links) {
    const alpha = link.emph * link.alpha;
    if (!(alpha > 0)) continue;
    const width = Math.max(0.5, Math.round(link.width * 4) / 4);
    const key = `${link.color}\u0001${alpha}\u0001${width}`;
    let look = looks.get(key);
    if (!look) looks.set(key, (look = { color: link.color, alpha, width, links: [] }));
    look.links.push(link);
  }
  ctx.save();
  ctx.lineCap = 'butt';
  for (const { color, alpha, width, links: alike } of looks.values()) {
    ctx.globalAlpha = opacity * alpha;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    if (pen) for (const link of alike) sketchLink(pen, link, { stroke: color, strokeWidth: width });
    else {
      ctx.beginPath();
      for (const link of alike) traceLink(ctx, link);
      ctx.stroke();
    }
    const heads = alike.filter((link) => link.head > 0);
    if (heads.length === 0) continue;
    ctx.beginPath();
    for (const link of heads) traceHead(ctx, link);
    ctx.fill();
  }
  ctx.restore();
}

function sketchLink(pen: RoughPen, link: LinkMark, style: { stroke: string; strokeWidth: number }): void {
  if (link.loop > 0) {
    pen.circle(link.cx, link.cy, link.loop, style);
    return;
  }
  const [x, y] = lineEnd(link);
  pen.polyline([{ x: link.x0, y: link.y0 }, { x: (link.x0 + 2 * link.cx + x) / 4, y: (link.y0 + 2 * link.cy + y) / 4 }, { x, y }], style);
}

function paintNodes(ctx: CanvasRenderingContext2D, nodes: readonly NodeMark[], ring: string, pen: RoughPen | null, opacity = 1): void {
  ctx.save();
  ctx.strokeStyle = ring;
  for (const { x, y, r, fill, emph, alpha } of nodes) {
    const shown = opacity * emph * alpha;
    if (!(r > 0) || !(shown > 0)) continue;
    ctx.globalAlpha = shown;
    if (pen) {
      pen.circle(x, y, r, { fill, stroke: fill, strokeWidth: 1 });
      continue;
    }
    // A ring in the backdrop lifts the node off the links that pass behind it.
    ctx.lineWidth = r >= 5 ? 3 : 2;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.restore();
}

function recordEvidence(surface: Surface, frame: NetworkFrame, linkAlpha: number, area: Rect): void {
  const { evidence } = surface;
  if (!evidence) return;
  for (const link of frame.links) {
    const { cx, cy, loop, width, emph } = link;
    const xs = loop > 0 ? [cx - loop, cx + loop] : [link.x0, link.x1];
    const ys = loop > 0 ? [cy - loop, cy + loop] : [link.y0, link.y1];
    evidence.mark(
      'link', Math.min(...xs) - width / 2, Math.min(...ys) - width / 2, Math.abs(xs[1] - xs[0]) + width, Math.abs(ys[1] - ys[0]) + width,
      link.color, linkAlpha * emph * link.alpha, area, 1, undefined, emph < 1,
    );
  }
  for (const { x, y, r, fill, emph, alpha } of frame.nodes) {
    evidence.mark('node', x - r, y - r, r * 2, r * 2, fill, emph * alpha, area, 1, undefined, emph < 1);
  }
}

/** Nodes pop in, hubs first, while the links between them fade up. */
function enteringFrame({ nodes, links }: NetworkFrame, t: number): NetworkFrame {
  const rank = new Array<number>(nodes.length);
  nodes.map((_, i) => i).sort((a, b) => nodes[b].r - nodes[a].r || a - b).forEach((index, order) => (rank[index] = order));
  const stagger = nodes.length >= 3 ? ENTRANCE_STAGGER : 0;
  return {
    nodes: nodes.map((node, i) => ({ ...node, r: node.r * Math.max(0, staggerProgress(t, rank[i], nodes.length, stagger, backOut)) })),
    links: links.map((link) => ({ ...link, alpha: clamp((t - 0.35) / 0.65, 0, 1) })),
  };
}

export function drawNetwork(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  const network = spec as NetworkSpec;
  const content = drawTitleBlock(surface, tokens, size, network.title, network.padding);
  const graph = buildNetworkGraph(network, tokens, context?.sourceData);
  surface.evidence?.data(graph.represented, 'aggregate');
  if (graph.nodes.length === 0) {
    stashMorphFrame<NetworkFrame>(surface, 'network', { nodes: [], links: [] });
    drawNoData(surface, tokens, content);
    return;
  }

  const area = drawGroupLegend(surface, tokens, network, graph, content);
  placeNetwork(graph, network, tokens, area);
  const backdrop = knownBackdrop(surface, tokens);
  const ring = backdropColor(surface, tokens);
  const linkColor = tokens.color.textMuted;
  const linkAlpha = alphaForContrast(linkColor, LINK_ALPHA, backdrop, LINK_CONTRAST);
  const finals: NetworkFrame = {
    nodes: graph.nodes.map(({ key, label, x, y, r, color }): NodeMark => ({ key, label, x, y, r, fill: color, emph: 1, alpha: 1 })),
    links: linkMarks(graph, network, area, linkColor),
  };
  const emphasis = context?.emphasis;
  if (emphasis) {
    // A node is lit when a highlighted link touches it, as hovering it would show.
    graph.nodes.forEach((node, i) => (finals.nodes[i].emph = node.rows.length ? rowsAlpha(emphasis, node.rows) : emphasis.dim));
    graph.links.forEach((link, i) => {
      finals.links[i].emph = rowsAlpha(emphasis, link.rows);
      if (finals.links[i].emph === 1) for (const end of [link.source, link.target]) finals.nodes[end].emph = 1;
    });
  }

  const morph = morphInput<NetworkFrame>(context);
  const movedNodes = morph && morphKeyed(morph.from.nodes, finals.nodes, morph.t, NODE_MORPH);
  const movedLinks = morph && morphKeyed(morph.from.links, finals.links, morph.t, LINK_MORPH);
  const progress = movedNodes ? 1 : (context?.entranceProgress ?? 1);
  const frame: NetworkFrame = movedNodes && movedLinks
    ? { nodes: [...movedNodes.exits, ...movedNodes.items], links: [...movedLinks.exits, ...movedLinks.items] }
    : progress < 1 ? enteringFrame(finals, Math.max(0, progress)) : finals;
  if (frame.nodes.length + frame.links.length > MAX_ANIMATED_MARKS) stashHeavyFrame(surface, 'network');
  else stashMorphFrame(surface, 'network', frame);

  const sketch = resolveSketch(network);
  const pen = sketch ? new RoughPen(surface.marks.ctx, sketch) : null;
  paintLinks(surface.marks.ctx, frame.links, linkAlpha, pen);
  // Hubs go on top, should a crowded chart leave nodes overlapping.
  paintNodes(surface.marks.ctx, [...frame.nodes].sort((a, b) => a.r - b.r), ring, pen);
  recordEvidence(surface, frame, linkAlpha, area);

  const labelOpacity = clamp((progress - 0.8) / 0.2, 0, 1);
  if (network.labels !== false && labelOpacity > 0) {
    const named = movedNodes?.items ?? finals.nodes;
    drawCircleLabels(surface, tokens, named, {
      area,
      budget: MAX_LABELS,
      insist: Math.round((area.width * area.height) / INSISTED_LABEL_AREA),
      maxWidth: 220,
      opacity: labelOpacity,
      halo: ring,
      backdrop,
      fillAlpha: 1,
      path: '/encoding/source',
      sidesOf: network.layout === 'circular' ? (i) => outward(named[i], area) : quietSides(graph, finals.links),
    });
  }
  return buildInteraction({ spec: network, tokens, graph, marks: finals, area, ring });
}

/** Around a ring names belong on the outside: beside its nodes, but over or under those at the top and bottom. */
function outward({ x, y }: NodeMark, area: Rect): LabelSide[] {
  const dx = x - area.x - area.width / 2;
  const dy = y - area.y - area.height / 2;
  const side = dx < 0 ? 'left' : 'right';
  return Math.abs(dx) < Math.abs(dy) * 0.4 ? [dy < 0 ? 'above' : 'below', side] : [side];
}

/** Names read best clear of links: the sides that fewest of a node's own links leave through come first. */
function quietSides({ nodes, links }: NetworkGraph, marks: readonly LinkMark[]): (index: number) => LabelSide[] {
  const leaving = nodes.map(() => ({ right: 0, left: 0, above: 0, below: 0 }));
  links.forEach(({ source, target }, i) => {
    for (const end of source === target ? [source] : [source, target]) {
      const dx = marks[i].cx - nodes[end].x;
      const dy = marks[i].cy - nodes[end].y;
      if (Math.abs(dy) < Math.abs(dx) * 0.6) leaving[end][dx > 0 ? 'right' : 'left']++;
      // A name is wide, so over or under its node it meets most links on that half.
      if (Math.abs(dx) < Math.abs(dy) * 2) leaving[end][dy < 0 ? 'above' : 'below']++;
    }
  });
  return (index) => [...LABEL_SIDES].sort((a, b) => leaving[index][a] - leaving[index][b]);
}

function drawGroupLegend(surface: Surface, tokens: ThemeTokens, spec: NetworkSpec, graph: NetworkGraph, content: Rect): Rect {
  const entries = graph.groups.map(({ label, color }): LegendEntry => ({ label, color, symbol: 'circle' }));
  if (graph.ungrouped) entries.push({ label: word('Ungrouped'), color: tokens.color.textMuted, symbol: 'circle' });
  if (entries.length === 0 || !legendVisible(spec.legend)) return content;
  const position = typeof spec.legend === 'object' ? spec.legend.position : undefined;
  return drawCategoricalLegend(surface, tokens, content, entries, position ?? 'top', legendTitle(spec.legend));
}

interface Drawn {
  spec: NetworkSpec;
  tokens: ThemeTokens;
  graph: NetworkGraph;
  marks: NetworkFrame;
  area: Rect;
  ring: string;
}

/** What a hover keeps at full strength. */
interface Focus {
  nodes: NodeMark[];
  links: LinkMark[];
  /** The nodes to ring: the hovered one, or both ends of a hovered link. */
  ringed: NodeMark[];
}

const FOCI = new WeakMap<Hover, Focus>();

type Target = { node: number } | { link: number };

function buildInteraction(drawn: Drawn): InteractionModel {
  const { spec, tokens, graph, marks, area, ring } = drawn;
  const { nodes, links } = graph;
  const focusOn = hoverFocusEnabled(spec);
  const rMax = nodes.reduce((r, node) => Math.max(r, node.r), 0);
  let grid: PointGrid | undefined;
  let touching: number[][] | undefined;
  /** Indices of the links at a node. */
  const linksAt = (node: number): number[] => {
    if (!touching) {
      const lists: number[][] = nodes.map(() => []);
      links.forEach(({ source, target }, i) => {
        lists[source].push(i);
        if (target !== source) lists[target].push(i);
      });
      touching = lists;
    }
    return touching[node];
  };

  const hit = (px: number, py: number): Target | null => {
    if (px < area.x || px > area.x + area.width || py < area.y || py > area.y + area.height) return null;
    grid ??= pointGrid(nodes.map((node) => node.x), nodes.map((node) => node.y), area, 32);
    const reach = rMax + NODE_SLOP;
    let nearest = -1;
    let gap = NODE_SLOP;
    grid.some(px - reach, py - reach, px + reach, py + reach, (i) => {
      const distance = Math.hypot(px - nodes[i].x, py - nodes[i].y) - nodes[i].r;
      if (distance > gap) return;
      nearest = i;
      gap = distance;
    });
    if (nearest >= 0) return { node: nearest };
    gap = LINK_SLOP;
    marks.links.forEach((link, i) => {
      const distance = linkDistance(link, px, py) - link.width / 2;
      if (distance >= gap) return;
      nearest = i;
      gap = distance;
    });
    return nearest >= 0 ? { link: nearest } : null;
  };

  const focusOf = (target: Target): Focus => {
    if ('link' in target) {
      const { source, target: end } = links[target.link];
      const ends = [marks.nodes[source], marks.nodes[end]].map((node) => ({ ...node, emph: 1 }));
      return { nodes: ends, links: [{ ...marks.links[target.link], color: tokens.color.text, emph: 1 }], ringed: ends };
    }
    const near = linksAt(target.node);
    const lit = new Set([target.node, ...near.flatMap((i) => [links[i].source, links[i].target])]);
    const { color } = nodes[target.node];
    return {
      nodes: [...lit].map((i) => ({ ...marks.nodes[i], emph: 1 })),
      links: near.map((i) => ({ ...marks.links[i], color, emph: 1 })),
      ringed: [marks.nodes[target.node]],
    };
  };
  const paintFocus = (ctx: CanvasRenderingContext2D, focus: Focus, strength: number): void => {
    if (focusOn) {
      paintLinks(ctx, focus.links, 0.85 * strength, null);
      paintNodes(ctx, focus.nodes, ring, null, strength);
    }
    ctx.save();
    ctx.globalAlpha = strength;
    ctx.strokeStyle = tokens.color.text;
    ctx.lineWidth = 2;
    for (const { x, y, r } of focus.ringed) {
      ctx.beginPath();
      ctx.arc(x, y, r + 2, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  };
  const paint = (ctx: CanvasRenderingContext2D, focus: Focus, state: HoverPaintState): void => {
    const from = state.from && state.glide < 1 ? FOCI.get(state.from) : undefined;
    if (focusOn) paintFocusVeil(ctx, area, ring, FOCUS_VEIL * state.focus);
    if (from) paintFocus(ctx, from, state.focus * (1 - state.glide));
    paintFocus(ctx, focus, from ? state.focus * state.glide : state.focus);
  };

  return {
    region: area,
    hitTest(px, py) {
      const target = hit(px, py);
      if (!target) return null;
      const focus = focusOf(target);
      const hover: Hover = {
        ...('node' in target ? nodeHover(drawn, target.node, linksAt(target.node)) : { ...linkHover(drawn, target.link), anchorX: px, anchorY: py }),
        paint: (ctx, state) => paint(ctx, focus, state),
        draw: (ctx) => paint(ctx, focus, { focus: 1, glide: 1 }),
      };
      FOCI.set(hover, focus);
      return hover;
    },
    pick(px, py) {
      const target = hit(px, py);
      if (!target) return null;
      const near = 'link' in target ? [target.link] : linksAt(target.node);
      return pickRows(spec, [...near.flatMap((i) => links[i].rows), ...('node' in target ? nodes[target.node].rows : [])]);
    },
  };
}

/** The endpoints of `rows`, each pair once, so a click on a node selects all its links. */
function pickRows({ encoding: { source, target } }: NetworkSpec, rows: readonly Datum[]): SelectionValue {
  const readSource = accessor(source.field);
  const readTarget = accessor(target.field);
  const pairs = new Map<string, unknown[]>();
  for (const row of rows) {
    const pair = [readSource(row), readTarget(row)];
    const key = pair.map(toKey).join('\u0000');
    if (!pairs.has(key)) pairs.set(key, pair);
  }
  return { kind: 'point', fields: [source.field, target.field], tuples: [...pairs.values()] };
}

function nodeHover({ spec, graph }: Drawn, index: number, near: readonly number[]): Pick<Hover, 'key' | 'anchorX' | 'anchorY' | 'content'> {
  const { value, group } = spec.encoding;
  const node = graph.nodes[index];
  const rows: TooltipRow[] = [];
  if (group && node.group >= 0) rows.push({ swatch: node.color, label: group.title ?? group.field, value: graph.groups[node.group].label });
  const ways = graph.directed && node.degree > 0 ? ` (${word('{in} in, {out} out', { in: node.incoming, out: node.outgoing })})` : '';
  rows.push({ swatch: rows.length ? undefined : node.color, label: word('Links'), value: `${node.degree}${ways}` });
  if (value && node.degree > 0) rows.push({ label: value.title ?? value.field, value: formatMeasure(node.value, value.format) });
  const neighbours = near
    .map((i) => graph.links[i])
    .filter((link) => link.source !== link.target)
    .sort((a, b) => b.value - a.value)
    .map((link) => graph.nodes[link.source === index ? link.target : link.source].label);
  if (neighbours.length) rows.push({ label: word('Linked to'), value: shortList([...new Set(neighbours)]), muted: true });
  return { key: `node:${node.key}`, anchorX: node.x, anchorY: node.y - node.r, content: { title: node.label, rows } };
}

function shortList(names: readonly string[]): string {
  const more = names.length - LISTED_NEIGHBOURS;
  return more > 0 ? `${names.slice(0, LISTED_NEIGHBOURS).join(', ')} ${word('+{n} more', { n: more })}` : names.join(', ');
}

function linkHover({ spec, graph }: Drawn, index: number): { key: string; content: TooltipContent } {
  const { value } = spec.encoding;
  const link = graph.links[index];
  const rows: TooltipRow[] = [];
  if (value) rows.push({ label: value.title ?? value.field, value: formatMeasure(link.value, value.format) });
  if (link.rows.length > 1) rows.push({ label: word('Rows'), value: formatNumber(link.rows.length, ','), muted: true });
  const title = `${graph.nodes[link.source].label} ${graph.directed ? '→' : '–'} ${graph.nodes[link.target].label}`;
  return { key: `link:${link.key}`, content: { title, rows } };
}

/** Distance from a point to a link's line; far-off links only get a bound check. */
function linkDistance(link: LinkMark, px: number, py: number): number {
  const { x0, y0, cx, cy, x1, y1, loop } = link;
  if (loop > 0) return Math.abs(Math.hypot(px - cx, py - cy) - loop);
  // A curve stays inside the triangle of its ends and control point.
  const pad = LINK_SLOP + link.width;
  if (px < Math.min(x0, cx, x1) - pad || px > Math.max(x0, cx, x1) + pad || py < Math.min(y0, cy, y1) - pad || py > Math.max(y0, cy, y1) + pad) return Infinity;
  const steps = 8;
  let nearest = Infinity;
  let x = x0;
  let y = y0;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const dx = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * cx + t * t * x1 - x;
    const dy = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy + t * t * y1 - y;
    const along = clamp(((px - x) * dx + (py - y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    nearest = Math.min(nearest, Math.hypot(px - x - along * dx, py - y - along * dy));
    x += dx;
    y += dy;
  }
  return nearest;
}
