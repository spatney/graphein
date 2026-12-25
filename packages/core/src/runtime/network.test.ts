// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { NetworkSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Datum } from '../types';
import { buildNetworkGraph, placeNetwork, type NetworkGraph } from './network';

const tokens = resolveTheme('light');
const area = { x: 10, y: 30, width: 600, height: 340 };

const network = (data: Datum[], over: Partial<NetworkSpec> = {}): NetworkSpec => ({
  type: 'network',
  data,
  encoding: { source: { field: 'from' }, target: { field: 'to' }, value: { field: 'n' }, group: { field: 'team' } },
  ...over,
});

const linkNames = ({ nodes, links }: NetworkGraph): string[] =>
  links.map((link) => `${nodes[link.source].label}>${nodes[link.target].label} ${link.value}`);

describe('buildNetworkGraph', () => {
  const calls = [
    { from: 'A', to: 'B', n: 2 }, { from: 'B', to: 'A', n: 3 }, { from: 'A', to: 'B', n: 4 }, { from: 'B', to: 'C', n: 1 }, { from: 'C', to: 'C', n: 5 },
  ];

  it('merges rows for the same pair, keeping directions apart only when they matter', () => {
    const plain = buildNetworkGraph(network(calls), tokens);
    expect(linkNames(plain)).toEqual(['A>B 9', 'B>C 1', 'C>C 5']);
    expect(plain.nodes.map((node) => [node.label, node.degree, node.value])).toEqual([['A', 1, 9], ['B', 2, 10], ['C', 2, 6]]);
    expect(plain.links[0].rows).toEqual([calls[0], calls[1], calls[2]]);

    const directed = buildNetworkGraph(network(calls, { directed: true }), tokens);
    expect(linkNames(directed)).toEqual(['A>B 6', 'B>A 3', 'B>C 1', 'C>C 5']);
    expect(directed.nodes.map((node) => [node.incoming, node.outgoing])).toEqual([[1, 1], [1, 2], [2, 1]]);
  });

  it('counts rows it cannot draw and keeps nodes that have no links', () => {
    const graph = buildNetworkGraph(network([
      { from: 'A', to: 'B', n: 1 }, { from: 'A', to: 'C', n: 0 }, { from: 'A', to: 'C', n: -2 }, { from: 'A', to: 'C', n: 'x' },
      { from: null, to: '', n: 1 }, { from: 'Solo' }, { to: 'Last' },
    ]), tokens);
    expect(graph.nodes.map((node) => node.label)).toEqual(['A', 'B', 'Solo', 'Last']);
    expect(graph.links).toHaveLength(1);
    expect(graph.represented).toBe(3);
  });

  it('counts every row as 1 without a value channel', () => {
    const { source, target } = network([]).encoding;
    const graph = buildNetworkGraph(network(calls, { encoding: { source, target } }), tokens);
    expect(linkNames(graph)).toEqual(['A>B 3', 'B>C 1', 'C>C 1']);
  });

  it('groups a node by the first row that has it as source, and colors groups in data order', () => {
    const rows = [
      { from: 'A', to: 'B', n: 1, team: null }, { from: 'A', to: 'C', n: 1, team: 'Red' }, { from: 'A', to: 'C', n: 1, team: 'Blue' },
      { from: 'C', to: 'D', n: null, team: 'Blue' }, { from: 'B', team: 'Red' },
    ];
    const graph = buildNetworkGraph(network(rows), tokens);
    const [first, second] = tokens.color.palette;
    expect(graph.groups.map((group) => group.label)).toEqual(['Red', 'Blue']);
    expect(graph.nodes.map((node) => [node.label, graph.groups[node.group]?.label])).toEqual([['A', 'Red'], ['B', 'Red'], ['C', 'Blue']]);
    expect(graph.nodes.map((node) => node.color)).toEqual([first, first, second].map(asRgb));
    expect(graph.ungrouped).toBe(false);

    // Filtering the first group away must not recolor the second.
    const filtered = buildNetworkGraph(network(rows.slice(3, 4).map((row) => ({ ...row, n: 1 }))), tokens, rows);
    expect(filtered.nodes.map((node) => node.color)).toEqual([asRgb(second), tokens.color.textMuted]);
    expect(filtered.ungrouped).toBe(true);
  });
});

function asRgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

describe('placeNetwork', () => {
  const people = Array.from({ length: 70 }, (_, i) => i).flatMap((i) => [
    { from: `P${i}`, to: `P${(i * 7 + 3) % 70}`, n: 1 + (i % 5), team: `T${i % 4}` },
    { from: `P${i}`, to: `P${Math.floor(i / 3)}`, n: 1, team: `T${i % 4}` },
  ]).filter((row) => row.from !== row.to);

  it.each(['force', 'circular'] as const)('keeps every node of a %s layout inside the plot, clear of the others', (layout) => {
    for (const size of [area, { x: 0, y: 0, width: 300, height: 200 }, { x: 0, y: 0, width: 900, height: 160 }]) {
      const spec = network(people, { layout });
      const { nodes } = place(spec, size);
      for (const node of nodes) {
        expect(node.x - node.r).toBeGreaterThanOrEqual(size.x);
        expect(node.x + node.r).toBeLessThanOrEqual(size.x + size.width);
        expect(node.y - node.r).toBeGreaterThanOrEqual(size.y);
        expect(node.y + node.r).toBeLessThanOrEqual(size.y + size.height);
      }
      const overlaps = nodes.flatMap((a, i) => nodes.slice(i + 1).filter((b) => Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r - 0.5));
      expect(overlaps).toHaveLength(0);
    }
  });

  it('gives nodes areas in proportion to their links, or to the value of those links', () => {
    // A hub with 16 links of value 1; one of its neighbours has 4 links worth 16 in all.
    const rows = [
      ...Array.from({ length: 16 }, (_, i) => ({ from: 'Hub', to: `L${i}`, n: 1 })),
      ...Array.from({ length: 3 }, (_, i) => ({ from: 'L0', to: `M${i}`, n: 5 })),
    ];
    const radii = (nodeSize?: NetworkSpec['nodeSize']): number[] => {
      const { nodes } = place(network(rows, { nodeSize }), { x: 0, y: 0, width: 800, height: 600 });
      return ['Hub', 'L0'].map((name) => nodes.find((node) => node.key === name)!.r);
    };
    const [hub, other] = radii();
    expect((other / hub) ** 2).toBeCloseTo(4 / 16);
    const [hubValue, otherValue] = radii('value');
    expect(otherValue).toBe(hubValue);
    const fixed = radii('fixed');
    expect(fixed[0]).toBe(fixed[1]);
    expect(fixed[0]).toBeLessThan(hub);
  });

  it('draws the same rows the same way at every size of one shape', () => {
    const at = (scale: number) => place(network(people), { x: 0, y: 0, width: 700 * scale, height: 500 * scale }).nodes;
    const [small, large] = [at(1), at(1.02)];
    // A resize scales the picture; it must not shuffle it.
    small.forEach((node, i) => {
      expect(Math.hypot(large[i].x / 1.02 - node.x, large[i].y / 1.02 - node.y)).toBeLessThan(12);
    });
  });

  function place(spec: NetworkSpec, size: typeof area): NetworkGraph {
    const graph = buildNetworkGraph(spec, tokens);
    placeNetwork(graph, spec, tokens, size);
    return graph;
  }
});
