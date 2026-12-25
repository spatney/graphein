// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChartSpec, TableSpec } from '../spec/types';
import { render } from '../runtime/render';
import { installCanvasStub, mount } from '../runtime/contract/helpers';

let prevAnim: boolean | undefined;
beforeAll(() => {
  installCanvasStub();
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
});

const rows = [
  { name: 'B', score: 2, rank: 20 },
  { name: 'A', score: 3, rank: 10 },
  { name: 'C', score: 1, rank: 30 },
];

function spec(sort: TableSpec['sort'], columns = ['name', 'score', 'rank']): ChartSpec {
  return {
    type: 'table',
    dimensions: { width: 520, height: 300 },
    data: rows,
    columns: columns.map((field) => ({ field })),
    sort,
  } as ChartSpec;
}

function names(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll('tbody tr'))
    .filter((row) => row.getAttribute('aria-hidden') !== 'true')
    .map((row) => row.querySelector('td')?.textContent?.trim() ?? '');
}

function clickHeader(host: HTMLElement, label: string): void {
  const button = Array.from(host.querySelectorAll('th button')).find((item) => item.textContent?.includes(label));
  expect(button).toBeDefined();
  button!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

describe('table interactive sort state', () => {
  it('lets a changed spec sort reset persisted interactive sort', () => {
    const host = mount();
    const chart = render(host, spec({ field: 'name', order: 'asc' }), { synchronous: true, inspect: false });
    try {
      expect(names(host)).toEqual(['A', 'B', 'C']);
      clickHeader(host, 'score');
      expect(names(host)).toEqual(['C', 'B', 'A']);

      chart.update(spec({ field: 'score', order: 'desc' }));
      expect(names(host)).toEqual(['A', 'B', 'C']);
      expect(host.querySelector('th[aria-sort="descending"]')?.textContent).toContain('score');
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('keeps interactive sort bound to the column key across column reorders', () => {
    const host = mount();
    const chart = render(host, spec({ field: 'name', order: 'asc' }), { synchronous: true, inspect: false });
    try {
      clickHeader(host, 'score');
      expect(names(host)).toEqual(['C', 'B', 'A']);

      chart.update(spec({ field: 'name', order: 'asc' }, ['rank', 'score', 'name']));
      expect(Array.from(host.querySelectorAll('tbody tr')).map((row) => row.cells[2]?.textContent?.trim())).toEqual(['C', 'B', 'A']);
      expect(host.querySelector('th[aria-sort="ascending"]')?.textContent).toContain('score');
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('sorts by a column that is hidden or not listed', () => {
    const host = mount();
    const chart = render(host, { ...spec({ field: 'rank' }), columns: [{ field: 'name' }, { field: 'rank', hidden: true }] } as ChartSpec,
      { synchronous: true, inspect: false });
    try {
      expect(names(host)).toEqual(['A', 'B', 'C']);
      chart.update({ ...spec({ field: 'score', order: 'desc' }), columns: [{ field: 'name' }] } as ChartSpec);
      expect(names(host)).toEqual(['A', 'B', 'C']);
      chart.update({ ...spec({ field: 'score' }), columns: [{ field: 'name' }] } as ChartSpec);
      expect(names(host)).toEqual(['C', 'B', 'A']);
      expect(host.querySelector('th[aria-sort]')).toBeNull();
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('sorts duplicate-field columns independently, naturally, with missing values last', () => {
    const host = mount();
    const data = [{ name: 'Item 10', v: 3 }, { name: 'Item 9', v: null }, { name: 'Item 1', v: 1 }, { name: null, v: 2 }];
    const chart = render(host, {
      type: 'table', dimensions: { width: 520, height: 300 }, data,
      columns: [{ field: 'name' }, { field: 'v', title: 'First' }, { field: 'v', title: 'Second' }],
    } as ChartSpec, { synchronous: true, inspect: false });
    try {
      clickHeader(host, 'name');
      expect(names(host)).toEqual(['Item 1', 'Item 9', 'Item 10', '']);
      clickHeader(host, 'name');
      expect(names(host)).toEqual(['Item 10', 'Item 9', 'Item 1', '']);
      clickHeader(host, 'Second');
      clickHeader(host, 'Second');
      expect(names(host)).toEqual(['Item 10', '', 'Item 1', 'Item 9']);
      expect(host.querySelector('th[aria-sort]')?.textContent).toContain('Second');
    } finally {
      chart.destroy();
      host.remove();
    }
  });
});
