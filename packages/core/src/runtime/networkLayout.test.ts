// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { circularLayout, forceLayout, type LayoutGraph, type NodePositions } from './networkLayout';

type Link = [number, number];

const graph = (nodeCount: number, links: Link[]): LayoutGraph => ({
  nodeCount, ends: Uint32Array.from(links.flat()), pull: new Float64Array(links.length).fill(1),
});

const apart = (xy: NodePositions, a: number, b: number): number => Math.hypot(xy[a * 2] - xy[b * 2], xy[a * 2 + 1] - xy[b * 2 + 1]);

const clique = (nodes: number[]): Link[] => nodes.flatMap((a, i) => nodes.slice(i + 1).map((b): Link => [a, b]));

/** A `columns` × `rows` lattice. */
const lattice = (columns: number, rows: number): Link[] =>
  Array.from({ length: columns * rows }, (_, i) => i).flatMap((i): Link[] => [
    ...((i + 1) % columns ? [[i, i + 1] as Link] : []),
    ...(i + columns < columns * rows ? [[i, i + columns] as Link] : []),
  ]);

function crossings(xy: NodePositions, links: Link[]): number {
  const side = (a: number, b: number, c: number): number =>
    Math.sign((xy[b * 2] - xy[a * 2]) * (xy[c * 2 + 1] - xy[a * 2 + 1]) - (xy[b * 2 + 1] - xy[a * 2 + 1]) * (xy[c * 2] - xy[a * 2]));
  let count = 0;
  links.forEach(([a, b], i) => links.slice(i + 1).forEach(([c, d]) => {
    if (new Set([a, b, c, d]).size === 4 && side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b)) count += 1;
  }));
  return count;
}

describe('forceLayout', () => {
  it('gives the same graph the same picture, without randomness', () => {
    const random = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('the layout must not be random');
    });
    const links = [...clique([0, 1, 2, 3]), ...clique([4, 5, 6]), [3, 4] as Link];
    const first = forceLayout(graph(9, links), 1.6);
    forceLayout(graph(30, lattice(6, 5)), 1);
    expect([...forceLayout(graph(9, links), 1.6)]).toEqual([...first]);
    expect([...first].every(Number.isFinite)).toBe(true);
    random.mockRestore();
  });

  it('unfolds a lattice without a single crossing', () => {
    const links = lattice(9, 6);
    expect(crossings(forceLayout(graph(54, links), 1.4), links)).toBe(0);
  });

  it('keeps clusters together and apart from each other', () => {
    const [left, right] = [[0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10, 11]];
    const xy = forceLayout(graph(12, [...clique(left), ...clique(right), [5, 6]]), 1);
    const inside = clique(left).concat(clique(right)).map(([a, b]) => apart(xy, a, b));
    const between = left.flatMap((a) => right.map((b) => apart(xy, a, b)));
    const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
    expect(mean(between)).toBeGreaterThan(mean(inside) * 2);
  });

  it('spreads leaves that look alike around their hub', () => {
    const leaves = Array.from({ length: 24 }, (_, i) => i + 1);
    const xy = forceLayout(graph(25, leaves.map((leaf): Link => [0, leaf])), 1);
    for (const [a, b] of clique(leaves)) expect(apart(xy, a, b)).toBeGreaterThan(0.2);
  });

  it('sets unconnected parts and single nodes beside each other', () => {
    const parts = [[0, 1, 2, 3, 4], [5, 6, 7], [8, 9], [10], [11]];
    const xy = forceLayout(graph(12, parts.flatMap(clique)), 2);
    const boxes = parts.map((part) => {
      const xs = part.map((node) => xy[node * 2]);
      const ys = part.map((node) => xy[node * 2 + 1]);
      return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    });
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
      const gap = Math.max(b.x0 - a.x1, a.x0 - b.x1, b.y0 - a.y1, a.y0 - b.y1);
      expect(gap).toBeGreaterThan(0.4);
    }));
  });
});

describe('circularLayout', () => {
  it('rings the nodes group by group, with linked ones next to each other', () => {
    // Two rings of six, listed alternately: even nodes are one group, odd ones the other.
    const ring = (first: number): Link[] => Array.from({ length: 6 }, (_, i) => [first + i * 2, first + ((i + 1) % 6) * 2]);
    const xy = circularLayout(graph(12, [...ring(0), ...ring(1)]), (node) => node % 2);
    const turn = (node: number): number => (Math.atan2(xy[node * 2], -xy[node * 2 + 1]) + 2 * Math.PI) % (2 * Math.PI);
    const order = Array.from({ length: 12 }, (_, i) => i).sort((a, b) => turn(a) - turn(b));
    expect(order.map((node) => node % 2)).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
    const place = new Map(order.map((node, i) => [node, i]));
    const steps = ring(0).map(([a, b]) => Math.abs(place.get(a)! - place.get(b)!));
    expect(steps.filter((step) => step === 1)).toHaveLength(5);
  });
});
