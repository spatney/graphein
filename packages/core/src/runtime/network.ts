/**
 * Network model builder.
 *
 * Turns link rows into a graph — distinct nodes, one link per connected pair, node
 * groups and sizes — and places it in the plot. Pure: it depends only on the spec,
 * the theme and the area to fill.
 */

import type { NetworkSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect } from '../types';
import { fontString, widestText } from '../render/text';
import { accessor, toKey, toNumber } from '../util/data';
import { clamp } from '../util/math';
import { pointGrid } from '../util/pointGrid';
import { categoryColorOf, categoryLabel, resolvePalette } from './categories';
import { circularLayout, forceLayout, type LayoutGraph, type NodePositions } from './networkLayout';

export interface NetworkNode {
  key: string;
  /** The node as it appears in the data. */
  raw: unknown;
  label: string;
  /** Position of its group among the legend's, or -1 for none. */
  group: number;
  color: string;
  /** Links touching it; a self-link counts once. */
  degree: number;
  incoming: number;
  outgoing: number;
  /** Total value of those links. */
  value: number;
  /** Rows that name this node without linking it. */
  rows: Datum[];
  x: number;
  y: number;
  r: number;
}

export interface NetworkLink {
  key: string;
  /** Node indices, in the direction of its first row. */
  source: number;
  target: number;
  value: number;
  /** Every row merged into it. */
  rows: Datum[];
  width: number;
}

export interface NetworkGroup {
  label: string;
  color: string;
}

export interface NetworkGraph {
  nodes: NetworkNode[];
  links: NetworkLink[];
  groups: NetworkGroup[];
  /** Whether a group field left some nodes without one. */
  ungrouped: boolean;
  directed: boolean;
  /** Rows that became a link or a node. */
  represented: number;
}

/** Longest a link of average length may be drawn, so a handful of nodes stays together. */
const MAX_LINK_PX = 150;
/** How much more a layout may be stretched along one axis than the other to fill the plot. */
const MAX_STRETCH = 1.6;
/** Clear space kept between nodes. */
const NODE_GAP = 2;
const SEPARATION_STEPS = 24;
/** Beyond this many nodes they are too small for overlaps to be worth resolving. */
const MAX_SEPARATED = 4000;
/** Plot shapes the force layout is made for; others use the nearest, so small resizes don't redraw the graph. */
const ASPECTS = [0.5, 0.7, 1, 1.4, 2, 2.8];

export function buildNetworkGraph(spec: NetworkSpec, tokens: ThemeTokens, source?: readonly Datum[]): NetworkGraph {
  const enc = spec.encoding;
  const data = Array.isArray(spec.data) ? spec.data : [];
  const directed = spec.directed === true;
  const readSource = accessor(enc.source.field);
  const readTarget = accessor(enc.target.field);
  const readValue = enc.value ? accessor(enc.value.field) : undefined;
  const readGroup = enc.group ? accessor(enc.group.field) : undefined;

  const nodes: NetworkNode[] = [];
  const nodeIndex = new Map<string, number>();
  const groupRaw = new Map<string, unknown>();
  const nodeAt = (key: string, raw: unknown, format?: string): number => {
    let index = nodeIndex.get(key);
    if (index === undefined) {
      index = nodes.length;
      nodeIndex.set(key, index);
      nodes.push({
        key, raw, label: categoryLabel(raw, format), group: -1, color: '', degree: 0, incoming: 0, outgoing: 0, value: 0, rows: [], x: 0, y: 0, r: 0,
      });
    }
    return index;
  };

  const links = new Map<string, NetworkLink>();
  let represented = 0;
  for (const row of data) {
    const from = readSource(row);
    const to = readTarget(row);
    const fromKey = toKey(from);
    const targetKey = toKey(to);
    const linked = fromKey !== '' && targetKey !== '';
    if (readGroup && !groupRaw.has(fromKey)) {
      const group = readGroup(row);
      if (toKey(group) !== '') groupRaw.set(fromKey, group);
    }
    const value = linked && readValue ? toNumber(readValue(row)) : 1;
    if ((fromKey === '' && targetKey === '') || !(value > 0)) continue;
    represented += 1;
    const a = fromKey === '' ? -1 : nodeAt(fromKey, from, enc.source.format);
    const b = targetKey === '' ? -1 : nodeAt(targetKey, to, enc.target.format);
    if (!linked) {
      nodes[Math.max(a, b)].rows.push(row);
      continue;
    }
    const key = directed || a <= b ? `${fromKey}\u0000${targetKey}` : `${targetKey}\u0000${fromKey}`;
    const link = links.get(key);
    if (link) {
      link.value += value;
      link.rows.push(row);
    } else links.set(key, { key, source: a, target: b, value, rows: [row], width: 0 });
  }

  for (const { source: a, target: b, value } of links.values()) {
    nodes[a].outgoing += 1;
    nodes[b].incoming += 1;
    for (const node of a === b ? [nodes[a]] : [nodes[a], nodes[b]]) {
      node.degree += 1;
      node.value += value;
    }
  }
  const groups = colorNodes(spec, tokens, nodes, nodeIndex, groupRaw, source);
  return {
    nodes,
    links: [...links.values()],
    groups,
    directed,
    represented,
    ungrouped: groups.length > 0 && nodes.some((node) => node.group < 0),
  };
}

/** Color nodes by group and list the groups in first-seen order. */
function colorNodes(
  spec: NetworkSpec,
  tokens: ThemeTokens,
  nodes: readonly NetworkNode[],
  nodeIndex: ReadonlyMap<string, number>,
  groupRaw: ReadonlyMap<string, unknown>,
  source: readonly Datum[] | undefined,
): NetworkGroup[] {
  const def = spec.encoding.group;
  if (!def) {
    const [color] = resolvePalette(spec.palette, tokens);
    for (const node of nodes) node.color = color;
    return [];
  }
  // Rows without a group must not use up a color.
  const readGroup = accessor(def.field);
  const grouped = (rows: readonly Datum[]): Datum[] => rows.filter((row) => toKey(readGroup(row)) !== '');
  const colorOf = categoryColorOf(spec.palette, tokens, def.field, grouped(spec.data ?? []), source && grouped(source));
  const groups: NetworkGroup[] = [];
  const indexOf = new Map<string, number>();
  for (const node of nodes) node.color = tokens.color.textMuted;
  for (const [nodeKey, raw] of groupRaw) {
    const index = nodeIndex.get(nodeKey);
    if (index === undefined) continue;
    const key = toKey(raw);
    let group = indexOf.get(key);
    if (group === undefined) {
      group = groups.length;
      indexOf.set(key, group);
      groups.push({ label: categoryLabel(raw, def.format), color: colorOf(key) });
    }
    nodes[index].group = group;
    nodes[index].color = groups[group].color;
  }
  return groups;
}

/** Layouts of recently drawn graphs: every resize, highlight and animation frame asks again. */
const RECENT: Array<{ graph: LayoutGraph; aspect: number; groups: Int32Array | null; xy: NodePositions }> = [];
const MAX_RECENT = 8;

function sameNumbers(a: ArrayLike<number> | null, b: ArrayLike<number> | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** The layout of `graph`: around a ring when `groups` are given, else by forces. */
function layoutOf(graph: LayoutGraph, aspect: number, groups: Int32Array | null): NodePositions {
  const at = RECENT.findIndex((entry) =>
    entry.graph.nodeCount === graph.nodeCount && entry.aspect === aspect && sameNumbers(entry.groups, groups) &&
    sameNumbers(entry.graph.ends, graph.ends) && sameNumbers(entry.graph.pull, graph.pull));
  const entry = at >= 0
    ? RECENT.splice(at, 1)[0]
    : { graph, aspect, groups, xy: groups ? circularLayout(graph, (node) => groups[node]) : forceLayout(graph, aspect) };
  RECENT.unshift(entry);
  if (RECENT.length > MAX_RECENT) RECENT.pop();
  return entry.xy;
}

function layoutGraph({ nodes, links }: NetworkGraph): LayoutGraph {
  const mean = links.reduce((sum, link) => sum + link.value, 0) / (links.length || 1);
  return {
    nodeCount: nodes.length,
    ends: Uint32Array.from(links.flatMap((link) => [link.source, link.target])),
    pull: Float64Array.from(links, (link) => clamp(Math.sqrt(link.value / mean), 0.5, 2)),
  };
}

/** Size every node and link for `area` and put each in its place there. */
export function placeNetwork(graph: NetworkGraph, spec: NetworkSpec, tokens: ThemeTokens, area: Rect): void {
  const { nodes, groups } = graph;
  if (nodes.length === 0) return;
  // Side of the square each node would have to itself.
  const spacing = Math.sqrt((area.width * area.height) / nodes.length);
  if (spec.layout === 'circular') {
    // Nodes without a group come last around the ring.
    const order = Int32Array.from(nodes, (node) => (node.group < 0 ? groups.length : node.group));
    const slot = (Math.min(area.width, area.height) * Math.PI * 0.8) / nodes.length;
    sizeMarks(graph, spec, spacing, slot * 0.45);
    placeRing(nodes, layoutOf(layoutGraph(graph), 1, order), spec.labels !== false, tokens, area);
  } else {
    const aspect = area.width / Math.max(1, area.height);
    const nearest = ASPECTS.reduce((best, a) => (Math.max(a / aspect, aspect / a) < Math.max(best / aspect, aspect / best) ? a : best));
    const xy = layoutOf(layoutGraph(graph), nearest, null);
    // A graph that can't fill its plot has shorter links than its share of the
    // space suggests, and nodes must leave them visible.
    fitInto(nodes, xy, area, spacing * 0.15);
    sizeMarks(graph, spec, Math.min(spacing, meanLinkLength(graph) * 0.9), Infinity);
    fitInto(nodes, xy, area, largestRadius(nodes) + 3);
    separate(nodes, area);
  }
  for (const node of nodes) {
    node.x = Math.round(node.x * 100) / 100;
    node.y = Math.round(node.y * 100) / 100;
  }
}

function largestRadius(nodes: readonly NetworkNode[]): number {
  return nodes.reduce((r, node) => Math.max(r, node.r), 0);
}

function meanLinkLength({ nodes, links }: NetworkGraph): number {
  let total = 0;
  let count = 0;
  for (const { source, target } of links) {
    if (source === target) continue;
    total += Math.hypot(nodes[source].x - nodes[target].x, nodes[source].y - nodes[target].y);
    count += 1;
  }
  return count ? total / count : Infinity;
}

function sizeMarks({ nodes, links }: NetworkGraph, spec: NetworkSpec, spacing: number, maxRadius: number): void {
  sizeNodes(nodes, spec, spacing, maxRadius);
  sizeLinks(links, spacing);
}

/** Node areas in proportion to what `nodeSize` asks for, within what the plot has room for. */
function sizeNodes(nodes: readonly NetworkNode[], { nodeSize = 'degree' }: NetworkSpec, spacing: number, maxRadius: number): void {
  const largest = Math.min(clamp(spacing * 0.3, 4, 24), Math.max(1.5, maxRadius));
  const smallest = Math.min(clamp(spacing * 0.09, 2, 5), largest);
  const fixed = Math.min(clamp(spacing * 0.14, 2.5, 9), largest);
  const measure = (node: NetworkNode): number => (nodeSize === 'value' ? node.value : node.degree);
  const top = nodes.reduce((max, node) => Math.max(max, measure(node)), 0);
  for (const node of nodes) {
    node.r = nodeSize === 'fixed' || top === 0 ? fixed : Math.max(smallest, largest * Math.sqrt(measure(node) / top));
  }
}

function sizeLinks(links: readonly NetworkLink[], spacing: number): void {
  let lo = Infinity;
  let hi = 0;
  for (const { value } of links) {
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  }
  const plain = links.length > 1500 ? 0.75 : 1.25;
  const widest = clamp(spacing * 0.07, 1.5, 7);
  for (const link of links) link.width = lo === hi ? plain : Math.max(0.75, (widest * link.value) / hi);
}

/** Set the unit ring as large as `area` allows, leaving room beside it for names. */
function placeRing(nodes: readonly NetworkNode[], xy: NodePositions, named: boolean, tokens: ThemeTokens, area: Rect): void {
  const { family, size, weight } = tokens.font;
  const names = named ? Math.min(area.width * 0.28, widestText(nodes.map((node) => node.label), fontString(size.small, family, weight.medium)) + 6) : 0;
  const room = Math.min(area.width / 2 - names, area.height / 2 - (named ? size.small * 1.2 + 4 : 0)) - largestRadius(nodes) - 2;
  const radius = nodes.length > 1 ? Math.max(1, room) : 0;
  nodes.forEach((node, i) => {
    node.x = area.x + area.width / 2 + xy[i * 2] * radius;
    node.y = area.y + area.height / 2 + xy[i * 2 + 1] * radius;
  });
}

/** Scale the layout into `area`, keeping `margin` clear for the nodes at its edge. */
function fitInto(nodes: readonly NetworkNode[], xy: NodePositions, area: Rect, margin: number): void {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    minX = Math.min(minX, xy[i * 2]);
    maxX = Math.max(maxX, xy[i * 2]);
    minY = Math.min(minY, xy[i * 2 + 1]);
    maxY = Math.max(maxY, xy[i * 2 + 1]);
  }
  const roomX = Math.max(1, area.width - margin * 2) / Math.max(maxX - minX, 1e-9);
  const roomY = Math.max(1, area.height - margin * 2) / Math.max(maxY - minY, 1e-9);
  const scale = Math.min(roomX, roomY, MAX_LINK_PX);
  const scaleX = Math.min(roomX, scale * MAX_STRETCH, MAX_LINK_PX);
  const scaleY = Math.min(roomY, scale * MAX_STRETCH, MAX_LINK_PX);
  nodes.forEach((node, i) => {
    node.x = area.x + area.width / 2 + (xy[i * 2] - (minX + maxX) / 2) * scaleX;
    node.y = area.y + area.height / 2 + (xy[i * 2 + 1] - (minY + maxY) / 2) * scaleY;
  });
}

/** Push overlapping nodes apart, a little at a time, inside `area`. */
function separate(nodes: readonly NetworkNode[], area: Rect): void {
  if (nodes.length < 2 || nodes.length > MAX_SEPARATED) return;
  const rMax = largestRadius(nodes);
  const xs = Float64Array.from(nodes, (node) => node.x);
  const ys = Float64Array.from(nodes, (node) => node.y);
  for (let step = 0; step < SEPARATION_STEPS; step += 1) {
    const grid = pointGrid(xs, ys, area, Math.max(8, rMax * 2 + NODE_GAP));
    let moved = false;
    for (let i = 0; i < nodes.length; i += 1) {
      const reach = nodes[i].r + rMax + NODE_GAP;
      grid.some(xs[i] - reach, ys[i] - reach, xs[i] + reach, ys[i] + reach, (j) => {
        if (j <= i) return;
        const apart = nodes[i].r + nodes[j].r + NODE_GAP;
        const dx = xs[j] - xs[i];
        const dy = ys[j] - ys[i];
        const distance = Math.sqrt(dx * dx + dy * dy);
        if (distance >= apart) return;
        moved = true;
        // The larger node holds its ground; nodes on one spot part sideways.
        const push = (apart - distance) * 0.6;
        const share = nodes[i].r / (nodes[i].r + nodes[j].r);
        const ux = distance > 0 ? dx / distance : 1;
        const uy = distance > 0 ? dy / distance : 0;
        xs[i] -= ux * push * (1 - share);
        ys[i] -= uy * push * (1 - share);
        xs[j] += ux * push * share;
        ys[j] += uy * push * share;
      });
    }
    nodes.forEach(({ r }, i) => {
      xs[i] = clamp(xs[i], area.x + r + 1, Math.max(area.x + r + 1, area.x + area.width - r - 1));
      ys[i] = clamp(ys[i], area.y + r + 1, Math.max(area.y + r + 1, area.y + area.height - r - 1));
    });
    if (!moved) break;
  }
  nodes.forEach((node, i) => {
    node.x = xs[i];
    node.y = ys[i];
  });
}
