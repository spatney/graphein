import { ordinalColorScale, rgbaToCss, withAlpha } from '../color';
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
import type { InteractionModel, TooltipRow } from '../interaction/types';
import { boxesOverlap, fitLabel } from '../render/labelLedger';
import type { MarkBoundary } from '../render/evidence';
import { addOverlayText, drawTitleBlock } from './chrome';
import type { RenderContext } from './index';
import { rowAlpha } from './emphasis';
import { drawNoData } from './noData';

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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function spreadCenters(ideal: number[], minGap: number, top: number, bottom: number): number[] {
  const ordered = ideal.map((y, i) => ({ i, y })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i].y < ordered[i - 1].y + minGap) ordered[i].y = ordered[i - 1].y + minGap;
  }
  const last = ordered[ordered.length - 1];
  if (last && last.y > bottom) {
    const shift = last.y - bottom;
    for (const item of ordered) item.y -= shift;
  }
  if (ordered.length && ordered[0].y < top) {
    let prev = top - minGap;
    for (const item of ordered) {
      item.y = Math.max(item.y, prev + minGap);
      prev = item.y;
    }
  }
  const out = new Array<number>(ideal.length);
  for (const item of ordered) out[item.i] = item.y;
  return out;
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

function strokeLink(ctx: CanvasRenderingContext2D, l: SLink, color: string): void {
  const x0 = l.source.x1;
  const x1 = l.target.x0;
  const xm = (x0 + x1) / 2;
  ctx.lineWidth = l.width;
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(x0, l.sy);
  ctx.bezierCurveTo(xm, l.sy, xm, l.ty, x1, l.ty);
  ctx.stroke();
}

function paintLink(ctx: CanvasRenderingContext2D, link: SLink, boundary: MarkBoundary, alpha = 1): void {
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
  ctx.fillStyle = link.source.color;
  ctx.globalAlpha = 0.4 * alpha;
  ctx.fill();
  ctx.strokeStyle = boundary.color;
  ctx.globalAlpha = boundary.opacity * alpha;
  ctx.lineWidth = boundary.width;
  ctx.stroke();
  ctx.restore();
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
  const sourceField = sankey.encoding.source.field;
  const targetField = sankey.encoding.target.field;
  const content = drawTitleBlock(surface, tokens, size, sankey.title);
  const f = tokens.font;
  const graph = buildGraph(sankey, tokens.color.palette);
  if (graph.nodes.length === 0 || content.width <= 0 || content.height <= 0) {
    drawNoData(surface, tokens, content);
    return;
  }

  const labelFont = fontString(f.size.small, f.family, f.weight.medium);
  const valueFont = fontString(f.size.tiny, f.family, f.weight.normal);
  const valuesRequested = sankey.nodeValues !== false;
  const LABEL_GAP = 6;
  const capGutter = content.width * 0.3;
  // Only the outermost columns render labels *outward* (into a gutter); interior
  // labels draw inward over the flows. So reserve horizontal room for the first
  // and last columns' labels only — not a symmetric gutter on both edges, which
  // previously left the whole opposite side empty.
  const labelExtent = (n: SNode): number => {
    const nameW = measureText(n.name, labelFont).width;
    const valW = valuesRequested ? measureText(formatValue(n.value, sankey.encoding.value.format), valueFont).width : 0;
    return Math.max(nameW, valW <= capGutter - LABEL_GAP - 4 ? valW : 0);
  };
  const colExtent = (col: SNode[]): number => col.reduce((m, n) => Math.max(m, labelExtent(n)), 0);
  const leftGutter = Math.min(colExtent(graph.columns[0] ?? []) + LABEL_GAP + 4, capGutter);
  const rightGutter =
    graph.maxLayer > 0 ? Math.min(colExtent(graph.columns[graph.maxLayer] ?? []) + LABEL_GAP + 4, capGutter) : 0;
  const nodeWidth = sankey.nodeWidth ?? 16;
  const pad = sankey.nodePadding ?? 14;
  const area: Rect = {
    x: content.x + leftGutter,
    y: content.y + 4,
    width: Math.max(10, content.width - leftGutter - rightGutter),
    height: Math.max(10, content.height - 8),
  };

  layout(graph, area, nodeWidth, pad);
  surface.evidence?.data(graph.representedRows);

  const ctx = surface.marks.ctx;
  const nodeProbe = (n: SNode): Datum => ({
    [sourceField]: n.sourceValue ?? n.name,
    [targetField]: n.targetValue ?? n.name,
  });
  const linkProbe = (l: SLink): Datum => ({ [sourceField]: l.sourceValue, [targetField]: l.targetValue });
  const nodeAlpha = (n: SNode): number => rowAlpha(emphasis, nodeProbe(n));
  const linkAlpha = (l: SLink): number => rowAlpha(emphasis, linkProbe(l));
  ctx.save();
  ctx.lineCap = 'butt';

  // Links first (widest underneath), colored by source node.
  const sorted = [...graph.links].sort((a, b) => b.width - a.width);
  const boundary: MarkBoundary = { color: tokens.color.textMuted, opacity: 0.7, width: 1 };
  for (const l of sorted) {
    const alpha = linkAlpha(l);
    paintLink(ctx, l, boundary, alpha);
    surface.evidence?.mark('link', Math.min(l.source.x1, l.target.x0) - 0.5, Math.min(l.sy, l.ty) - l.width / 2 - 0.5,
      Math.abs(l.target.x0 - l.source.x1) + 1, Math.abs(l.ty - l.sy) + l.width + 1,
      l.source.color, 0.4 * alpha, undefined, 1, undefined, alpha < 1, boundary);
  }

  // Nodes.
  const radius = Math.min(3, tokens.radius.sm);
  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;
  for (const n of graph.nodes) {
    const alpha = nodeAlpha(n);
    const prev = ctx.globalAlpha;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    const h = Math.max(1, n.y1 - n.y0);
    if (pen) {
      pen.rect(n.x0, n.y0, nodeWidth, h, { fill: n.color, fillStyle: 'solid' });
    } else {
      ctx.fillStyle = n.color;
      ctx.beginPath();
      roundedRect(ctx, n.x0, n.y0, nodeWidth, h, Math.min(radius, h / 2));
      ctx.fill();
    }
    surface.evidence?.mark('node', n.x0, n.y0, nodeWidth, h, n.color, alpha, undefined, 1, undefined, alpha < 1);
    if (alpha !== 1) ctx.globalAlpha = prev;
  }
  ctx.restore();

  // Labels: outermost columns sit outside the plot in their gutter; interior
  // nodes draw toward the chart center so text stays over the flows, not clipped.
  const mid = area.x + area.width / 2;
  const labelRows = graph.nodes.map((n) => {
    const outerLeft = n.layer === 0;
    const outerRight = n.layer === graph.maxLayer && graph.maxLayer > 0;
    const centered = !outerLeft && !outerRight;
    const labelRight = outerRight ? true : outerLeft ? false : n.x0 < mid;
    let left = labelRight ? n.x1 + LABEL_GAP : n.x0 - LABEL_GAP;
    const nextCol = graph.columns[n.layer + 1] ?? [];
    const prevCol = graph.columns[n.layer - 1] ?? [];
    const rightLimit =
      outerRight || nextCol.length === 0
        ? content.x + content.width
        : Math.min(...nextCol.map((node) => node.x0)) - LABEL_GAP;
    const leftLimit =
      outerLeft || prevCol.length === 0 ? content.x : Math.max(...prevCol.map((node) => node.x1)) + LABEL_GAP;
    let maxWidth = labelRight ? rightLimit - left : left - leftLimit;
    maxWidth = Math.max(0, Math.min(content.width * 0.32, maxWidth));
    if (centered) {
      maxWidth = Math.max(0, Math.min(content.width * 0.32, rightLimit - leftLimit - 12));
      left = (n.x0 + n.x1) / 2;
    }
    if (labelRight) {
      left = clamp(left, content.x, content.x + content.width - 1);
    } else {
      left = clamp(left, content.x + 1, content.x + content.width);
    }
    return {
      node: n,
      key: `${n.layer}:${labelRight ? 'r' : 'l'}`,
      labelRight,
      centered,
      cy: center(n),
      left,
      maxWidth,
    };
  });
  const rowGap = 2;
  const fullRowHeight = f.size.small * 1.2 + rowGap + f.size.tiny * 1.2;
  const densest = graph.columns.reduce((n, column) => Math.max(n, column.length), 0);
  const showValues = valuesRequested && densest * fullRowHeight <= content.height &&
    labelRows.every((row) => measureText(formatValue(row.node.value, sankey.encoding.value.format), valueFont).width <= row.maxWidth);
  const rowHeight = showValues
    ? f.size.small * 1.2 + rowGap + f.size.tiny * 1.2
    : f.size.small * 1.2;
  const keep = new Set<SNode>();
  const adjustedY = new Map<SNode, number>();
  const groups = new Map<string, typeof labelRows>();
  for (const row of labelRows) groups.set(row.key, [...(groups.get(row.key) ?? []), row]);
  for (const rows of groups.values()) {
    const capacity = Math.max(1, Math.floor(content.height / rowHeight));
    const selected =
      rows.length <= capacity
        ? rows
        : [...rows]
            .sort((a, b) => b.node.value - a.node.value || a.node.index - b.node.index)
            .slice(0, capacity)
            .sort((a, b) => a.cy - b.cy);
    const centers = spreadCenters(
      selected.map((row) => row.cy),
      rowHeight,
      content.y + rowHeight / 2,
      content.y + content.height - rowHeight / 2,
    );
    selected.forEach((row, i) => {
      keep.add(row.node);
      adjustedY.set(row.node, centers[i]);
    });
  }
  const drawableRows = labelRows.filter(
    (row) => {
      const fitted = fitLabel(row.node.name, row.maxWidth, labelFont).text;
      return keep.has(row.node) && row.maxWidth >= 8 && fitted !== '…' &&
        fitted.length / Math.max(1, row.node.name.length) >= 0.5;
    },
  );
  const accepted: typeof drawableRows = [];
  const occupied: Rect[] = [];
  const labelBoxFor = (row: (typeof drawableRows)[number], text: string, font: string, sizePx: number, top: number): Rect => {
    const width = Math.min(measureText(text, font).width, row.maxWidth);
    return {
      x: row.centered ? row.left - width / 2 : row.labelRight ? row.left : row.left - width,
      y: top - (sizePx * 1.2) / 2,
      width,
      height: sizePx * 1.2,
    };
  };
  for (const row of [...drawableRows].sort((a, b) => {
    const aOuter = a.node.layer === 0 || a.node.layer === graph.maxLayer ? 1 : 0;
    const bOuter = b.node.layer === 0 || b.node.layer === graph.maxLayer ? 1 : 0;
    return bOuter - aOuter || b.node.value - a.node.value || a.node.index - b.node.index;
  })) {
    const cy = adjustedY.get(row.node) ?? row.cy;
    const boxes = [
      labelBoxFor(row, row.node.name, labelFont, f.size.small, showValues ? cy - f.size.small * 0.62 : cy),
    ];
    if (showValues) {
      boxes.push(
        labelBoxFor(
          row,
          formatValue(row.node.value, sankey.encoding.value.format),
          valueFont,
          f.size.tiny,
          cy + f.size.small * 0.62,
        ),
      );
    }
    if (boxes.some((box) => occupied.some((other) => boxesOverlap(box, other, 1)))) continue;
    occupied.push(...boxes);
    accepted.push(row);
  }
  surface.labels?.omit({ role: 'data-label', reason: 'unreadable', required: true,
    count: labelRows.length - drawableRows.length, path: '/encoding/source' });
  surface.labels?.omit({ role: 'data-label', reason: 'collision', required: true,
    count: drawableRows.length - accepted.length, path: '/encoding/source' });
  if (valuesRequested && !showValues) surface.labels?.omit({
    role: 'data-label', reason: 'space', required: false, count: accepted.length, path: '/nodeValues',
  });
  for (const row of accepted.sort((a, b) => a.node.index - b.node.index)) {
    const n = row.node;
    const cy = adjustedY.get(n) ?? row.cy;
    const transform = row.centered ? 'translate(-50%,-50%)' : row.labelRight ? 'translateY(-50%)' : 'translate(-100%,-50%)';
    const pill = row.centered ? { background: tokens.color.surface, border: tokens.color.border, padX: 5, padY: 1 } : undefined;
    addOverlayText(surface, tokens, {
      left: row.left,
      top: showValues ? cy - f.size.small * 0.62 : cy,
      text: n.name,
      color: tokens.color.text,
      size: f.size.small,
      weight: f.weight.medium,
      transform,
      maxWidth: row.maxWidth,
      pill,
    });
    if (showValues) {
      addOverlayText(surface, tokens, {
        left: row.left,
        top: cy + f.size.small * 0.62,
        text: formatValue(n.value, sankey.encoding.value.format),
        color: tokens.color.textMuted,
        size: f.size.tiny,
        transform,
        maxWidth: row.maxWidth,
        pill,
      });
    }
  }

  const tt = sankey.tooltip;
  if (tt === false || (tt && typeof tt === 'object' && tt.show === false)) return;

  const valueLabel = sankey.encoding.value.title ?? sankey.encoding.value.field;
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
  return {
    region: content,
    hitTest: (px, py) => {
      const n = nodeAt(px, py);
      if (!n) {
        const l = linkAt(px, py);
        if (!l) return null;
        return {
          key: `${l.source.name}\u0000${l.target.name}`,
          anchorX: px,
          anchorY: py,
          content: {
            title: `${l.source.name} → ${l.target.name}`,
            rows: [{ swatch: l.source.color, label: valueLabel, value: formatValue(l.value, sankey.encoding.value.format) }],
          },
          draw: (ictx) => {
            ictx.save();
            ictx.lineCap = 'butt';
            strokeLink(ictx, l, withAlpha(l.source.color, 0.72));
            ictx.restore();
          },
        };
      }
      const out = n.sourceLinks.reduce((s, l) => s + l.value, 0);
      const inc = n.targetLinks.reduce((s, l) => s + l.value, 0);
      const rows: TooltipRow[] = [
        { swatch: n.color, label: valueLabel, value: formatValue(n.value, sankey.encoding.value.format) },
      ];
      if (inc > 0) rows.push({ label: 'In', value: formatValue(inc, sankey.encoding.value.format), muted: true });
      if (out > 0) rows.push({ label: 'Out', value: formatValue(out, sankey.encoding.value.format), muted: true });
      return {
        key: n.name,
        anchorX: (n.x0 + n.x1) / 2,
        anchorY: center(n),
        content: { title: n.name, rows },
        draw: (ictx) => {
          ictx.save();
          ictx.lineCap = 'butt';
          for (const l of [...n.sourceLinks, ...n.targetLinks]) {
            strokeLink(ictx, l, withAlpha(l.source.color, 0.72));
          }
          const h = Math.max(1, n.y1 - n.y0);
          ictx.fillStyle = n.color;
          ictx.beginPath();
          roundedRect(ictx, n.x0, n.y0, n.x1 - n.x0, h, Math.min(3, h / 2));
          ictx.fill();
          ictx.restore();
        },
      };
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
