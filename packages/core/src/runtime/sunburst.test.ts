// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildSunburstHierarchy, SUNBURST_TAU, type SunburstNode } from './sunburst';

const rows = [
  { region: 'Europe', country: 'Germany', sales: 70 },
  { region: 'Americas', country: 'Brazil', sales: 40 },
  { region: 'Europe', country: 'France', sales: 50 },
  { region: 'Americas', country: 'United States', sales: 120 },
  { region: 'Asia', country: 'Japan', sales: 60 },
  { region: 'Americas', country: 'United States', sales: 30 },
];

const byKey = (nodes: readonly SunburstNode[]) => new Map(nodes.map((node) => [node.key, node]));

describe('buildSunburstHierarchy', () => {
  it('sums every level and orders siblings by descending value', () => {
    const h = buildSunburstHierarchy(rows, ['region', 'country'], 'sales');
    expect(h.total).toBe(370);
    expect(h.depth).toBe(2);
    expect(h.representedRows).toBe(6);
    expect(h.roots.map((root) => [root.label, root.value])).toEqual([['Americas', 190], ['Europe', 120], ['Asia', 60]]);
    expect(h.roots[0].children.map((child) => [child.label, child.value, child.rows])).toEqual([['United States', 150, 2], ['Brazil', 40, 1]]);
    // Ring by ring, each ring clockwise.
    expect(h.nodes.map((node) => node.label)).toEqual(['Americas', 'Europe', 'Asia', 'United States', 'Brazil', 'Germany', 'France', 'Japan']);
    expect(h.nodes.map((node) => node.depth)).toEqual([0, 0, 0, 1, 1, 1, 1, 1]);
    const us = byKey(h.nodes).get('Americas\u0000United States')!;
    expect(us).toMatchObject({ labels: ['Americas', 'United States'], path: ['Americas', 'United States'], depth: 1, rows: 2 });
    expect(us.parent?.key).toBe('Americas');
  });

  it('keeps first-seen order with sort: "data"', () => {
    const h = buildSunburstHierarchy(rows, ['region', 'country'], 'sales', { sort: 'data' });
    expect(h.roots.map((root) => root.label)).toEqual(['Europe', 'Americas', 'Asia']);
    expect(h.roots[1].children.map((child) => child.label)).toEqual(['Brazil', 'United States']);
  });

  it('partitions the circle from 12 o’clock clockwise, children within their parent', () => {
    const h = buildSunburstHierarchy(rows, ['region', 'country'], 'sales');
    expect(h.roots[0].start).toBe(0);
    expect(h.roots[h.roots.length - 1].end).toBe(SUNBURST_TAU);
    h.roots.forEach((root, i) => {
      if (i > 0) expect(root.start).toBe(h.roots[i - 1].end);
      expect(root.end - root.start).toBeCloseTo((root.value / h.total) * SUNBURST_TAU, 12);
      expect(root.share).toBeCloseTo(root.value / h.total, 12);
      expect(root.children[0].start).toBe(root.start);
      expect(root.children[root.children.length - 1].end).toBe(root.end);
      for (const child of root.children) {
        expect(child.end - child.start).toBeCloseTo((child.value / root.value) * (root.end - root.start), 12);
      }
    });
  });

  it('stops a row at its last present level instead of inventing parents', () => {
    const h = buildSunburstHierarchy([
      { region: 'Europe', country: 'Germany', sales: 60 },
      { region: 'Europe', country: null, sales: 40 },
      { region: ' ', country: 'Japan', sales: 25 },
      { country: 'Peru', sales: 10 },
    ], ['region', 'country'], 'sales');
    expect(h.representedRows).toBe(2);
    expect(h.total).toBe(100);
    const europe = h.roots[0];
    expect(europe).toMatchObject({ value: 100, rows: 2 });
    expect(europe.ownRows).toHaveLength(1);
    expect(europe.children.map((child) => child.label)).toEqual(['Germany']);
    // Germany fills only its 60% of Europe's span; the rest stays an honest gap.
    expect(europe.children[0].end).toBeCloseTo(SUNBURST_TAU * 0.6, 12);
    expect(h.nodes.some((node) => node.label === 'Japan' || node.label === 'Peru')).toBe(false);
  });

  it('counts only positive finite measures as represented', () => {
    const h = buildSunburstHierarchy([
      { g: 'A', v: 5 },
      { g: 'A', v: 0 },
      { g: 'B', v: -3 },
      { g: 'C', v: 'not-a-number' },
      { g: 'D', v: '1e309' },
      { g: 'E', v: null },
      { g: 'F', v: '7' },
    ], ['g'], 'v');
    expect(h.representedRows).toBe(2);
    expect(h.roots.map((root) => [root.label, root.value])).toEqual([['F', 7], ['A', 5]]);
  });

  it('returns an empty hierarchy when nothing is usable', () => {
    for (const h of [
      buildSunburstHierarchy([], ['g'], 'v'),
      buildSunburstHierarchy([{ g: 'A', v: -1 }, { g: 'B', v: 0 }], ['g'], 'v'),
      buildSunburstHierarchy([{ g: 'A', v: 1 }], [], 'v'),
      buildSunburstHierarchy([{ g: 'A', v: 1 }], [42 as unknown as string, ''], 'v'),
    ]) {
      expect(h).toMatchObject({ roots: [], nodes: [], total: 0, depth: 0, representedRows: 0 });
    }
  });

  it('assigns stable palette slots by first-seen innermost category, inherited outward', () => {
    const colorRows = [{ region: 'Asia' }, { region: 'Europe' }, { region: 'Americas' }];
    const h = buildSunburstHierarchy(rows, ['region', 'country'], 'sales', { colorRows });
    const nodes = byKey(h.nodes);
    expect(nodes.get('Asia')!.colorIndex).toBe(0);
    expect(nodes.get('Europe')!.colorIndex).toBe(1);
    expect(nodes.get('Americas')!.colorIndex).toBe(2);
    expect(nodes.get('Americas\u0000Brazil')!.colorIndex).toBe(2);
    // Without color rows the data's own first-seen order decides.
    expect(byKey(buildSunburstHierarchy(rows, ['region'], 'sales').nodes).get('Europe')!.colorIndex).toBe(0);
  });

  it('keeps extreme magnitudes finite', () => {
    const h = buildSunburstHierarchy([
      { g: 'A', v: 1e308 },
      { g: 'B', v: 1e308 },
      { g: 'C', v: 5e307 },
    ], ['g'], 'v');
    expect(h.roots.every((root) => Number.isFinite(root.start) && Number.isFinite(root.end))).toBe(true);
    expect(h.roots[0].end - h.roots[0].start).toBeCloseTo(SUNBURST_TAU * 0.4, 9);
    expect(h.roots[2].share).toBeCloseTo(0.2, 9);
  });

  it('labels blank-like but present values and keys structured values coercively', () => {
    const h = buildSunburstHierarchy([{ g: 0, v: 1 }, { g: false, v: 1 }, { g: 'x', h: 'y', v: 2 }], ['g', 'h'], 'v');
    expect(h.roots.map((root) => root.label).sort()).toEqual(['0', 'false', 'x']);
    expect(h.depth).toBe(2);
  });

  it('names Date levels as dates rather than epoch keys', () => {
    const month = (m: number) => new Date(2024, m, 1);
    const h = buildSunburstHierarchy([{ g: month(0), v: 2 }, { g: month(1), v: 1 }], ['g'], 'v');
    expect(h.roots.map((root) => root.label)).toEqual(['Jan 2024', 'Feb 2024']);
  });

  it('lays out hierarchies wider than the engine can spread into one call', () => {
    const leaves = Array.from({ length: 150_000 }, (_, i) => ({ g: 'all', h: i, v: 1 }));
    expect(buildSunburstHierarchy(leaves, ['g', 'h'], 'v').nodes).toHaveLength(150_001);
  });
});
