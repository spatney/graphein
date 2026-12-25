// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { placeViews, type DashboardCell, type WiredView } from './dashboard';
import { dashboardStressCases } from './dashboardStress.fixtures';
import { starterSpec } from '../spec/templates';
import { stripColumns } from './dashboardLayout';

function card(id: string, options: Partial<WiredView> = {}): WiredView {
  return { id, spec: { type: 'kpi', value: 1 }, ...options };
}

function expectDisjoint(cells: DashboardCell[], columns: number) {
  const visible = cells.filter((cell) => !cell.hidden);
  for (const [i, a] of visible.entries()) {
    expect(a.x, a.view.id).toBeGreaterThanOrEqual(1);
    expect(a.y, a.view.id).toBeGreaterThanOrEqual(1);
    expect(a.x! + a.w - 1, a.view.id).toBeLessThanOrEqual(columns);
    for (const b of visible.slice(i + 1)) {
      const overlap = a.x! < b.x! + b.w && b.x! < a.x! + a.w &&
        a.y! < b.y! + b.h && b.y! < a.y! + a.h;
      expect(overlap, `${a.view.id}/${b.view.id}`).toBe(false);
    }
  }
}

describe('navigator strip', () => {
  it.each([
    ['a few filters take a third each', 1, 1160, 3],
    ['one row while they fit', 4, 1160, 4],
    ['rows of about the same length', 6, 1160, 3],
    ['two and two rather than three and one', 4, 760, 2],
    ['two abreast on a tablet', 3, 600, 2],
    ['one below another on a phone', 3, 350, 1],
  ])('%s', (_, count, width, across) => {
    expect(stripColumns(count, width, 14)).toBe(across);
  });
});

describe('shared dashboard placement', () => {
  it.each(['auto', 'kpi-first', 'sidebar'] as const)('%s keeps varied span-only views disjoint without mutating them', (preset) => {
    const views = Array.from({ length: 48 }, (_, i) => card(`view-${i}`, {
      w: 1 + (i * 7) % 12, h: 1 + (i * 3) % 5,
      spec: i % 4 === 0 ? starterSpec('list') : { type: 'kpi', value: i },
    }));
    const before = JSON.stringify(views);
    views.forEach(Object.freeze);
    Object.freeze(views);
    const placed = placeViews(views, 12, preset);
    expectDisjoint(placed, 12);
    expect(placed.map((cell) => cell.view.id)).toEqual(views.map((view) => view.id));
    expect(placed.map((cell) => [cell.w, cell.h])).toEqual(views.map((view) => [view.w, view.h]));
    expect(JSON.stringify(views)).toBe(before);
  });

  it('does not skip free cells beneath short neighbors of tall cards', () => {
    const placed = placeViews([
      card('tall', { w: 2, h: 4 }),
      card('short', { w: 2, h: 1 }),
      card('next', { w: 2, h: 2 }),
    ], 4, 'auto');
    expect(placed.map(({ x, y }) => [x, y])).toEqual([[1, 1], [3, 1], [3, 2]]);
    expectDisjoint(placed, 4);
  });

  it('reserves explicit coordinates before earlier automatic views', () => {
    const views = [
      card('auto', { w: 3, h: 2 }),
      card('other', { w: 6, h: 3 }),
      card('fixed', { x: 1, y: 1, w: 6, h: 4 }),
    ];
    const placed = placeViews(views, 12, 'auto');
    expect(placed[0]).toMatchObject({ x: 7, y: 1, w: 3, h: 2 });
    expect(placed[2]).toMatchObject({ x: 1, y: 1, w: 6, h: 4 });
    expectDisjoint(placed, 12);
  });

  it('resolves the free dimension of column-only and row-only positions', () => {
    const placed = placeViews([
      card('automatic', { w: 4, h: 1 }),
      card('column', { x: 2, w: 2, h: 1 }),
      card('row', { y: 2, w: 1, h: 1 }),
      card('fixed', { x: 2, y: 2, w: 2, h: 2 }),
    ], 4, 'auto');
    expect(placed[1]).toMatchObject({ x: 2, y: 1 });
    expect(placed[2]).toMatchObject({ x: 1, y: 2 });
    expect(placed[0]).toMatchObject({ x: 1, y: 4 });
    expectDisjoint(placed, 4);
  });

  it('moves a row-pinned card to the next free slot instead of escaping the grid', () => {
    const placed = placeViews([
      card('left', { x: 1, y: 1, w: 2, h: 1 }),
      card('right', { x: 3, y: 1, w: 2, h: 1 }),
      card('row-pinned', { y: 1, w: 2, h: 1 }),
    ], 4, 'auto');
    expect(placed[2]).toMatchObject({ x: 1, y: 2 });
    expect(placed[2].placement?.code).toBe('dashboard-placement-adjusted');
    expectDisjoint(placed, 4);
  });

  it('preserves intentional coordinate overlaps while keeping automatic views away', () => {
    const placed = placeViews([
      card('first', { x: 1, y: 1, w: 2, h: 2 }),
      card('second', { x: 1, y: 1, w: 2, h: 2 }),
      card('auto', { w: 2, h: 1 }),
    ], 4, 'auto');
    expect(placed[0]).toMatchObject({ x: 1, y: 1 });
    expect(placed[1]).toMatchObject({ x: 1, y: 1 });
    expect(placed[2]).toMatchObject({ x: 3, y: 1 });
  });

  it('reserves a fixed row before choosing the free row of a column-pinned card', () => {
    const placed = placeViews([
      card('column', { x: 1, w: 2, h: 2 }),
      card('row', { y: 1, w: 2, h: 2 }),
    ], 2, 'auto');
    expect(placed[0]).toMatchObject({ x: 1, y: 3 });
    expect(placed[1]).toMatchObject({ x: 1, y: 1 });
    expectDisjoint(placed, 2);
  });

  it('jumps over large reserved row spans rather than scanning every row', () => {
    const placed = placeViews([
      card('auto', { w: 4, h: 1 }),
      card('fixed', { x: 1, y: 1, w: 4, h: 1_000_000_000 }),
    ], 4, 'auto');
    expect(placed[0]).toMatchObject({ x: 1, y: 1_000_000_001 });
  });

  it('rejects unrepresentable reserved bounds rather than searching forever', () => {
    expect(() => placeViews([
      card('auto'),
      card('fixed', { x: 1, y: Number.MAX_VALUE, w: 1, h: Number.MAX_VALUE }),
    ], 4, 'auto')).toThrow('finite grid bounds');
  });

  it('puts all automatic KPIs first, including those with explicit spans', () => {
    const views = [
      card('chart', { spec: starterSpec('bar'), w: 6, h: 4 }),
      card('kpi', { w: 3, h: 2 }),
    ];
    const placed = placeViews(views, 12, 'kpi-first');
    expect(placed[1]).toMatchObject({ x: 1, y: 1, w: 3, h: 2 });
    expect(placed[0]).toMatchObject({ x: 4, y: 1, w: 6, h: 4 });
  });

  it('keeps the sidebar lanes disjoint and preserves requested row/column spans', () => {
    const fixture = dashboardStressCases().find((value) => value.id === 'six-view-sidebar-empty')!;
    const placed = placeViews(fixture.spec.views, 12, 'sidebar');
    expectDisjoint(placed, 12);
    expect(placed.find((cell) => cell.view.id === 'search')).toMatchObject({ x: 1, y: 1, w: 3, h: 2 });
    expect(placed.find((cell) => cell.view.id === 'empty-bar')).toMatchObject({ x: 4, y: 3, w: 6, h: 4 });
    expect(placed.find((cell) => cell.view.id === 'empty-line')).toMatchObject({ x: 4, y: 7, w: 6, h: 4 });
  });

  it('keeps a one-column sidebar inside its only column', () => {
    const placed = placeViews([
      card('filter', { spec: starterSpec('search'), h: 1 }),
      card('value', { h: 2 }),
    ], 1, 'sidebar');
    expect(placed.map(({ x, y, w, h }) => [x, y, w, h])).toEqual([[1, 1, 1, 1], [1, 2, 1, 2]]);
    expectDisjoint(placed, 1);
  });

  it('shares responsive rules, hidden views, scaling, and coordinate restoration', () => {
    const views = [
      card('fixed', {
        x: 10, y: 9, w: 3, h: 2,
        responsive: [{ maxWidth: 600, w: 6, h: 3 }, { maxWidth: 400, w: 12, h: 1 }],
      }),
      card('auto', { w: 6, h: 2 }),
      card('hidden', { responsive: [{ maxWidth: 600, hidden: true }] }),
    ];
    const medium = placeViews(views, 12, 'kpi-first', { columns: 6, width: 500 });
    expect(medium[0]).toMatchObject({ x: 1, y: 1, w: 3, h: 3 });
    expect(medium[1]).toMatchObject({ x: 4, y: 1, w: 3, h: 2 });
    expect(medium[2].hidden).toBe(true);
    expectDisjoint(medium, 6);
    const narrow = placeViews(views, 12, 'kpi-first', { columns: 1, width: 350 });
    expect(narrow[0]).toMatchObject({ x: 1, y: 1, w: 1, h: 1 });
    expect(narrow[1]).toMatchObject({ x: 1, y: 2, w: 1, h: 2 });
    const wide = placeViews(views, 12, 'kpi-first', { columns: 12, width: 1200 });
    expect(wide[0]).toMatchObject({ x: 10, y: 9, w: 3, h: 2 });
    expect(wide[2].hidden).toBeUndefined();
    expectDisjoint(wide, 12);
  });
});
