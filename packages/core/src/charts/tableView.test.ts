// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { render } from '../runtime/render';
import { renderToContext } from '../runtime/headless';
import { validateSpec } from '../spec/validate';
import type { TableSpec } from '../spec/types';
import { buildColumnFormatter, formatDisplayValue, paintTableCanvas, resolveConditionalDomain } from './tableView';
import { drawTable } from './table';
import { resolveTheme } from '../theme';
import { parseColor, relativeLuminance } from '../color';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
});
afterAll(() => {
  restoreCanvasStub();
});

function fakeContext(): CanvasRenderingContext2D {
  return createCanvasStub({ measure: (text) => String(text).length * 6 }).ctx;
}

const rows = Array.from({ length: 40 }, (_, i) => ({
  name: `Item ${i + 1}`,
  group: i % 2 === 0 ? 'A' : 'B',
  score: i - 20,
  ratio: i / 40,
  note: i % 3 === 0 ? 'long text that can wrap' : 'short',
}));

const spec = (over: Partial<TableSpec> = {}): TableSpec => ({
  type: 'table',
  data: rows,
  dimensions: { width: 520, height: 170 },
  density: 'comfortable',
  columns: [
    { field: 'name', width: 160, wrap: true, sortable: false },
    { field: 'group', align: 'center', width: 80 },
    {
      field: 'score',
      type: 'quantitative',
      format: ',.0f',
      negativeStyle: 'red',
      conditionalFormat: { type: 'bar', domain: [-20, 20], baseline: 'zero', showValue: false },
    },
    {
      field: 'ratio',
      type: 'quantitative',
      format: '.0%',
      conditionalFormat: {
        type: 'rules',
        rules: [{ when: 'gte', value: 0.9, background: '#064e3b', color: '#ffffff', weight: 'bold' }],
      },
    },
    { field: 'note', wrap: true, width: 90 },
  ],
  ...over,
});

describe('tableView helpers', () => {
  it('formats prefixes, suffixes, and parenthesized negatives', () => {
    expect(formatDisplayValue(-12.3, { format: ',.1f', prefix: '$', suffix: ' USD', negativeStyle: 'parens' })).toBe(
      '$(12.3) USD',
    );
    expect(formatDisplayValue(0.25, { format: '.0%', suffix: ' done' })).toBe('25% done');
  });

  it('resolves explicit, inferred, and empty conditional domains', () => {
    expect(resolveConditionalDomain({ type: 'bar', domain: [-1, 1] }, [0, 2])).toEqual([-1, 1]);
    expect(resolveConditionalDomain({ type: 'colorScale' }, [null, -3, 5, undefined])).toEqual([-3, 5]);
    expect(resolveConditionalDomain({ type: 'icon' }, [null, undefined])).toBeNull();
  });

  it('anchors inferred data bars at zero unless baseline:min is requested', () => {
    const light = resolveTheme('light');
    const zeroBased = buildColumnFormatter({ type: 'bar' }, [50, 100], light, '#ffffff')!;
    expect(zeroBased({ value: 50, raw: 50 })?.bar).toMatchObject({ from: 0, to: 0.5 });
    const minBased = buildColumnFormatter({ type: 'bar', baseline: 'min' }, [50, 100], light, '#ffffff')!;
    expect(minBased({ value: 50, raw: 50 })?.bar).toMatchObject({ from: 0, to: 0 });
    const mixed = buildColumnFormatter({ type: 'bar' }, [-50, 150], light, '#ffffff')!;
    expect(mixed({ value: -50, raw: -50 })?.bar).toMatchObject({ from: 0, to: 0.25, zero: 0.25, color: light.color.negative });
  });

  it('keeps a sequential hue on diverging scales and sinks dark-theme ramps toward the background', () => {
    const teal = buildColumnFormatter({ type: 'colorScale', scheme: 'teal', diverging: true, midpoint: 0 }, [-1, 1], resolveTheme('light'), '#ffffff')!;
    const high = parseColor(teal({ value: 1, raw: 1 })!.background!)!;
    const low = parseColor(teal({ value: -1, raw: -1 })!.background!)!;
    expect(high.g).toBeGreaterThan(high.r);
    expect(high.b).toBeGreaterThan(high.r);
    expect(low.r).toBeGreaterThan(low.b);

    const dark = resolveTheme('dark');
    const blues = buildColumnFormatter({ type: 'colorScale', scheme: 'blues' }, [0, 1], dark, dark.color.background)!;
    const quiet = relativeLuminance(parseColor(blues({ value: 0, raw: 0 })!.background!)!);
    const loud = relativeLuminance(parseColor(blues({ value: 1, raw: 1 })!.background!)!);
    expect(quiet).toBeLessThan(0.08);
    expect(loud).toBeGreaterThan(quiet * 3);
  });
});

describe('render — tableView branches through table specs', () => {
  function mount(tableSpec: TableSpec) {
    expect(validateSpec(tableSpec).errors).toEqual([]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const inst = render(container, tableSpec);
    return { container, inst };
  }

  it('virtualizes long tables with spacer rows and preserves footer totals', () => {
    const many = Array.from({ length: 400 }, (_, i) => ({ ...rows[i % rows.length], name: `Item ${i + 1}` }));
    const { container } = mount(spec({ totals: true, data: many }));

    expect(container.querySelectorAll('tbody tr[aria-hidden="true"]').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('tbody tr').length).toBeLessThan(80);
    expect(container.querySelector('tfoot')?.textContent).toContain('Total');
    expect(container.querySelector('tbody td div + span')?.textContent).toBe('');
  });

  it('renders every row of a small table so wrapped text keeps natural heights', () => {
    const { container } = mount(spec());
    expect(container.querySelectorAll('tbody tr[aria-hidden="true"]')).toHaveLength(0);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(rows.length);
    expect(container.querySelector('tbody td.wrap')).not.toBeNull();
  });

  it('honors non-sortable headers and toggles sortable headers', () => {
    const { container } = mount(spec({ sort: { field: 'group', order: 'asc' } }));
    const headerButtons = [...container.querySelectorAll('th button')];

    expect(headerButtons.some((button) => button.textContent?.includes('name'))).toBe(false);
    const groupHeader = headerButtons.find((button) => button.textContent?.includes('group'));
    expect(groupHeader?.closest('th')?.getAttribute('aria-sort')).toBe('ascending');

    groupHeader?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const toggledGroupHeader = [...container.querySelectorAll('th button')].find((button) =>
      button.textContent?.includes('group'),
    );
    expect(toggledGroupHeader?.closest('th')?.getAttribute('aria-sort')).toBe('descending');
  });

  it('preserves interactive sort state across runtime updates', () => {
    const { container, inst } = mount(spec());
    const groupHeader = [...container.querySelectorAll('th button')].find((button) =>
      button.textContent?.includes('group'),
    )!;
    groupHeader.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const sorted = [...container.querySelectorAll('th button')].find((button) =>
      button.textContent?.includes('group'),
    )!;
    expect(sorted.closest('th')?.getAttribute('aria-sort')).toBe('ascending');

    inst.update(spec({ dimensions: { width: 540, height: 180 } }));
    const updated = [...container.querySelectorAll('th button')].find((button) =>
      button.textContent?.includes('group'),
    )!;
    expect(updated.closest('th')?.getAttribute('aria-sort')).toBe('ascending');
  });

  it('renders sketch chrome, divergent color scales, right-side icons, and compact density', () => {
    const { container } = mount(
      spec({
        sketch: true,
        density: 'compact',
        columns: [
          { field: 'name' },
          {
            field: 'score',
            type: 'quantitative',
            conditionalFormat: { type: 'colorScale', diverging: true, midpoint: 0, scheme: 'redblue' },
          },
          {
            field: 'ratio',
            type: 'quantitative',
            format: '.0%',
            conditionalFormat: {
              type: 'icon',
              position: 'right',
              rules: [
                { when: 'gte', value: 0.75, icon: '✓', color: '#15803d' },
                { when: 'lt', value: 0.25, icon: '×', color: '#b91c1c' },
              ],
            },
          },
        ],
      }),
    );

    const host = container.querySelector('.graphein-layer-overlay > div') as HTMLElement;
    expect(host.style.borderRadius).toContain('/');
    expect(container.textContent).toMatch(/[✓×]/);
  });

  it('renders hand-drawn data bars and a viewport grid overlay in sketch mode', () => {
    const { container } = mount(spec({ sketch: true }));

    // A viewport-pinned grid/frame overlay canvas is a sibling of the scroll host.
    expect(container.querySelector('.graphein-layer-overlay > canvas')).not.toBeNull();
    // Data bars render as embedded hand-drawn canvases behind the value text.
    expect(container.querySelectorAll('tbody td canvas').length).toBeGreaterThan(0);
  });

  it('uses report-safe semantic colors for icon conditional formatting', () => {
    const tableSpec = spec({
      data: [
        { trend: 0.1 },
        { trend: 0.5 },
        { trend: 0.9 },
      ],
      columns: [
        {
          field: 'trend',
          format: '.0%',
          conditionalFormat: { type: 'icon', set: 'arrows', position: 'left' },
        },
      ],
      dimensions: { width: 320, height: 200 },
    });

    const report = renderToContext({ marks: fakeContext(), width: 320, height: 200 }, tableSpec);

    expect(report.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain('low-contrast-text');
  });

  it('applies string equality rule formatting in both DOM and headless canvas paths', () => {
    const tableSpec = spec({
      data: [{ status: 'bad' }, { status: 'ok' }],
      columns: [
        {
          field: 'status',
          conditionalFormat: { type: 'rules', rules: [{ when: 'eq', value: 'bad', background: '#fee2e2' }] },
        },
      ],
    });
    const { container } = mount(tableSpec);
    expect((container.querySelector('tbody td') as HTMLElement).style.background).toBe('rgb(254, 226, 226)');

    const fills: string[] = [];
    let fillStyle = '';
    const ctx = new Proxy({ ...fakeContext(), canvas: { width: 640, height: 400 } } as Record<string, unknown>, {
      get(t, prop: string) {
        if (prop === 'fillRect') return () => fills.push(fillStyle);
        if (prop in t) return t[prop];
        return () => undefined;
      },
      set(_t, prop: string, value) {
        if (prop === 'fillStyle') fillStyle = String(value);
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    drawTable(
      { headless: true, marks: { ctx }, overlay: document.createElement('div') } as any,
      tableSpec,
      resolveTheme('light'),
      { width: 520, height: 170 },
    );
    expect(fills).toContain('#fee2e2');
  });

  it('lays data bars beside their values instead of under them', () => {
    const { container } = mount(spec({
      data: [{ name: 'a', amount: 1234 }, { name: 'b', amount: 99 }],
      columns: [{ field: 'name' }, { field: 'amount', format: ',.0f', conditionalFormat: { type: 'bar' } }],
      dimensions: { width: 520, height: 170 },
    }));
    const width = parseFloat((container.querySelectorAll('col')[1] as HTMLElement).style.width);
    const bar = container.querySelector<HTMLElement>('tbody .gtv-bar')!;
    const valueWidth = '1,234'.length * 6;
    expect(parseFloat(bar.style.left) + parseFloat(bar.style.width)).toBeLessThanOrEqual(width - 14 - valueWidth);
  });

  it('pins frozen columns and totals only additive measures by default', () => {
    const { container } = mount(spec({
      data: [{ name: 'a', amount: 10, margin: 0.2 }, { name: 'b', amount: 30, margin: 0.4 }],
      columns: [
        { field: 'name' }, { field: 'amount', type: 'quantitative' },
        { field: 'margin', type: 'quantitative', format: '.0%' },
        { field: 'margin', title: 'Avg margin', type: 'quantitative', format: '.0%', total: 'mean' },
      ],
      frozenColumns: 1,
      totals: true,
    }));
    expect(container.querySelector('tbody td.fz.fz0')).not.toBeNull();
    expect(container.querySelector('style')?.textContent).toContain('.fz0{left:0px}');
    expect([...container.querySelectorAll('tfoot td')].map((td) => td.textContent)).toEqual(['Total', '40', '', '30%']);
  });

  it('draws numeric arrays as sparklines in the DOM and on canvas', () => {
    const sparkSpec = spec({
      data: [{ name: 'a', trend: [1, 3, 2, 5] }, { name: 'b', trend: [4, null, 2, 1] }],
      columns: [{ field: 'name' }, { field: 'trend', sparkline: { type: 'area' } }],
    });
    const { container } = mount(sparkSpec);
    const paths = [...container.querySelectorAll('tbody svg.gtv-spark path')].map((p) => p.getAttribute('d') ?? '');
    expect(paths.filter((d) => d.startsWith('M'))).toHaveLength(4);
    expect(container.querySelector('tbody td[aria-label]')?.getAttribute('aria-label')).toContain('from 1 to 5');

    const stub = createCanvasStub({ measure: (text) => String(text).length * 6 });
    renderToContext({ marks: stub.ctx, width: 520, height: 170 }, sparkSpec);
    expect(stub.methodCalls('lineTo')).toBeGreaterThan(6);
  });

  it('publishes a clicked or keyed row as a selection and tints selected rows', () => {
    const { container, inst } = mount(spec({
      data: [{ name: 'a', region: 'North', sales: 1 }, { name: 'b', region: 'South', sales: 2 }],
      columns: [{ field: 'name' }, { field: 'region' }, { field: 'sales', type: 'quantitative' }],
      params: [{ name: 'picked', select: { type: 'point' } }],
    }));
    const rowsOf = () => [...container.querySelectorAll<HTMLTableRowElement>('tbody tr')];
    rowsOf()[1].cells[2].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(inst.getSelection('picked')).toEqual({ kind: 'point', fields: ['name', 'region'], tuples: [['b', 'South']] });
    expect(rowsOf()[1].className).toContain('hl');
    expect(rowsOf().map((row) => row.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    // One Tab stop for all rows; arrow keys move it.
    expect(rowsOf().map((row) => row.tabIndex)).toEqual([-1, 0]);
    rowsOf()[1].focus();
    rowsOf()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(document.activeElement).toBe(rowsOf()[0]);
    rowsOf()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(inst.getSelection('picked')).toMatchObject({ tuples: [['b', 'South'], ['a', 'North']] });
    // Cleared from elsewhere, the table follows.
    inst.clearSelection('picked');
    inst.getSelection();
    expect(container.querySelector('tbody tr.hl, tbody tr[aria-selected="true"]')).toBeNull();
  });

  it('publishes the selectBy columns, displayed or not', () => {
    const { container, inst } = mount(spec({
      data: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }], columns: [{ field: 'name' }], selectBy: 'id',
      params: [{ name: 'picked', select: { type: 'point' } }],
    }));
    container.querySelectorAll('tbody td')[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(inst.getSelection('picked')).toEqual({ kind: 'point', fields: ['id'], tuples: [[2]] });
  });

  it('keeps the element, header focus and dragged widths through sorting and updates', () => {
    const table = spec({ data: [{ name: 'a', sales: 1 }, { name: 'b', sales: 2 }], columns: [{ field: 'name' }, { field: 'sales' }] });
    const { container, inst } = mount(table);
    const host = container.querySelector('.graphein-table');
    const widths = () => [...container.querySelectorAll('col')].map((col) => parseInt(col.style.width, 10));
    const [name, sales] = widths();
    const handle = (col: number) => container.querySelector<HTMLElement>(`th[data-col="${col}"] .gtv-rz`)!;
    handle(1).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 130 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 130 }));
    handle(0).focus();
    handle(0).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(widths()).toEqual([name - 10, sales + 30]);
    container.querySelectorAll<HTMLElement>('button.gtv-sort')[1].focus();
    container.querySelectorAll<HTMLElement>('button.gtv-sort')[1].click();
    expect(document.activeElement).toBe(container.querySelectorAll('button.gtv-sort')[1]);
    inst.update({ ...table, data: [...table.data!, { name: 'c', sales: 3 }] });
    expect(document.activeElement).toBe(container.querySelectorAll('button.gtv-sort')[1]);
    expect(container.querySelector('.graphein-table')).toBe(host);
    expect(widths()).toEqual([name - 10, sales + 30]);
    // A width the spec newly declares wins over a dragged one.
    inst.update({ ...table, columns: [{ field: 'name', width: 150 }, { field: 'sales' }] });
    expect(widths()).toEqual([150, sales + 30]);
  });

  it('keeps drawing rows when a scrolled table shrinks', () => {
    const big = Array.from({ length: 3000 }, (_, id) => ({ id }));
    const { container, inst } = mount(spec({ data: big, columns: [{ field: 'id' }] }));
    const host = container.querySelector<HTMLElement>('.graphein-table')!;
    host.scrollTop = 80000;
    host.dispatchEvent(new Event('scroll'));
    inst.update(spec({ data: big.slice(0, 300), columns: [{ field: 'id' }] }));
    const shown = [...container.querySelectorAll('tbody tr.gtv-r')].map((row) => row.textContent);
    expect(shown.length).toBeGreaterThan(5);
    expect(shown.at(-1)).toBe('299');
  });

  it('notices rows edited in place, and does not re-total them for a click', () => {
    const reads = { count: 0 };
    const data = Array.from({ length: 50 }, (_, i) => {
      const row: Record<string, unknown> = { name: `n${i}` };
      Object.defineProperty(row, 'sales', { enumerable: true, configurable: true, get: () => { reads.count++; return 1; } });
      return row;
    });
    const table = spec({ data, columns: [{ field: 'name' }, { field: 'sales', type: 'quantitative' }], totals: true,
      params: [{ name: 'picked', select: { type: 'point' } }] });
    const { container, inst } = mount(table);
    expect(container.querySelector('tfoot')?.textContent).toBe('Total50');
    reads.count = 0;
    container.querySelector('tbody td')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    inst.getSelection();
    // Only the displayed cells are read again, not every row once more for the total.
    expect(reads.count).toBeLessThanOrEqual(50);
    data.push({ name: 'new', sales: 10 });
    inst.update(table);
    expect(container.querySelector('tfoot')?.textContent).toBe('Total60');
  });

  it('never cuts numbers in static exports: whole values, fewer columns, and a cue', () => {
    const stub = createCanvasStub({ measure: (text) => String(text).length * 6 });
    paintTableCanvas({
      ctx: stub.ctx, tokens: resolveTheme('light'), rect: { x: 0, y: 0, width: 240, height: 160 },
      rowCount: 2, columns: Array.from({ length: 4 }, (_, i) => ({ key: `c${i}`, title: `C${i}`, align: 'right' as const, isMeasure: true })),
      getCell: (row, col) => ({ value: 123456789 + row + col, raw: 123456789 + row + col }),
    });
    const numbers = stub.texts.filter((t) => /\d{3}/.test(t));
    expect(numbers.length).toBeGreaterThan(0);
    expect(numbers.every((t) => !t.includes('…') && t.replace(/\D/g, '').length === 9)).toBe(true);
    expect(stub.texts.some((t) => t.includes('more columns'))).toBe(true);
  });
});
