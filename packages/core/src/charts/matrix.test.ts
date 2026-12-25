// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { render } from '../runtime/render';
import { renderToContext } from '../runtime/headless';
import { validateSpec } from '../spec/validate';
import type { MatrixSpec } from '../spec/types';
import { createSelectionStore } from '../interaction/store';
import { computeShowAsValue } from './matrix';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
});
afterAll(() => {
  restoreCanvasStub();
});

const salesRows = [
  { region: 'East', segment: 'Consumer', year: '2024', quarter: 'Q1', sales: 100, profit: 25 },
  { region: 'East', segment: 'Consumer', year: '2024', quarter: 'Q2', sales: 50, profit: 5 },
  { region: 'East', segment: 'Corporate', year: '2024', quarter: 'Q1', sales: 75, profit: -10 },
  { region: 'West', segment: 'Consumer', year: '2024', quarter: 'Q1', sales: 25, profit: 8 },
  { region: 'West', segment: 'Corporate', year: '2025', quarter: 'Q1', sales: 40, profit: 12 },
];

const matrixSpec = (over: Partial<MatrixSpec> = {}): MatrixSpec => ({
  type: 'matrix',
  data: salesRows,
  rows: ['region', 'segment'],
  columns: ['year', 'quarter'],
  values: [{ field: 'sales', op: 'sum', label: 'Sales', format: ',.0f' }],
  dimensions: { width: 760, height: 360 },
  ...over,
});

describe('matrix showAs values', () => {
  it('keeps raw values for value mode', () => {
    expect(computeShowAsValue(42, 'value', 100)).toBe(42);
    expect(computeShowAsValue(42, undefined, 100)).toBe(42);
  });

  it('computes percentages against supplied denominators', () => {
    expect(computeShowAsValue(25, 'percentOfRow', 100)).toBe(0.25);
    expect(computeShowAsValue(3, 'percentOfColumn', 12)).toBe(0.25);
    expect(computeShowAsValue(9, 'percentOfTotal', 36)).toBe(0.25);
  });

  it('returns null for null values or zero denominators', () => {
    expect(computeShowAsValue(null, 'percentOfTotal', 10)).toBeNull();
    expect(computeShowAsValue(10, 'percentOfTotal', 0)).toBeNull();
  });

  it('never turns an overflowed denominator into a false zero percentage', () => {
    expect(computeShowAsValue(10, 'percentOfTotal', Infinity)).toBeNull();
    expect(computeShowAsValue(NaN, 'percentOfRow', 10)).toBeNull();
    expect(computeShowAsValue(Infinity, 'value', 10)).toBeNull();
    expect(computeShowAsValue(10, 'percentOfRow', Number.MIN_VALUE)).toBeNull();
  });
});

describe('render — matrix DOM', () => {
  function mount(spec: MatrixSpec) {
    expect(validateSpec(spec).errors).toEqual([]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const inst = render(container, spec);
    return { container, inst };
  }

  it('renders nested row and column headers with stepped group rows and grand totals', () => {
    const { container, inst } = mount(matrixSpec({ subtotals: true, grandTotals: true }));

    const text = container.textContent ?? '';
    expect(text).toContain('region / segment');
    expect(text).toContain('2024');
    expect(text).toContain('Q1');
    expect(text).toContain('East');
    expect(text).toContain('Consumer');
    expect(text).not.toContain('East Total');
    expect(text).toContain('Grand Total');
    expect(text).toContain('175');
    expect(text).toContain('290');
    const groupRow = [...container.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('th')?.textContent === 'East')!;
    expect(groupRow.className).toContain('k-group');
    expect(groupRow.querySelector('button.gtv-tog')?.getAttribute('aria-expanded')).toBe('true');
    expect(inst.report().ok).toBe(true);
  });

  it('labels every parent group even without subtotals, and supports closing subtotal rows', () => {
    const plain = mount(matrixSpec());
    const labels = [...plain.container.querySelectorAll('tbody th')].map((th) => th.textContent);
    expect(labels).toEqual(['East', 'Consumer', 'Corporate', 'West', 'Consumer', 'Corporate']);

    const bottom = mount(matrixSpec({ subtotals: true, subtotalPosition: 'bottom' }));
    expect([...bottom.container.querySelectorAll('tbody th')].map((th) => th.textContent)).toEqual(
      ['East', 'Consumer', 'Corporate', 'East Total', 'West', 'Consumer', 'Corporate', 'West Total'],
    );
  });

  it('collapses and expands groups, showing aggregates on collapsed rows', () => {
    const { container } = mount(matrixSpec({ expandDepth: 0, columns: [] }));
    const rowLabels = () => [...container.querySelectorAll('tbody th')].map((th) => th.textContent);
    expect(rowLabels()).toEqual(['East', 'West']);
    expect(container.querySelector('tbody tr')?.textContent).toContain('225');

    container.querySelector<HTMLButtonElement>('button.gtv-tog')!.click();
    expect(rowLabels()).toEqual(['East', 'Consumer', 'Corporate', 'West']);
    expect(container.querySelector('button.gtv-tog')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('sorts row groups by an aggregated value and keeps the grand-total column last', () => {
    const { container } = mount(matrixSpec({
      rows: ['region'],
      columns: ['quarter'],
      grandTotals: true,
      rowSort: { by: 'value', order: 'desc' },
      columnSort: { by: 'value', order: 'desc' },
    }));
    expect([...container.querySelectorAll('tbody th')].map((th) => th.textContent)).toEqual(['East', 'West']);
    const headers = [...container.querySelectorAll('thead th')].map((th) => th.textContent ?? '');
    expect(headers.slice(1)).toEqual(['Q1', 'Q2', 'Grand Total']);
  });

  it('computes showAs shares against leaf cells, not the grand-total column', () => {
    const { container } = mount(matrixSpec({
      rows: ['region'],
      columns: ['quarter'],
      grandTotals: true,
      values: [{ field: 'sales', op: 'sum', label: 'Row %', showAs: 'percentOfRow' }],
    }));
    const east = [...container.querySelectorAll('tbody tr')].find((tr) => tr.textContent?.startsWith('East'))!;
    expect([...east.querySelectorAll('td')].map((td) => td.textContent)).toEqual(['77.8%', '22.2%', '100.0%']);
  });

  it('formats the visible detail level, leaving expanded groups and total columns plain', () => {
    const { container } = mount(matrixSpec({
      columns: ['year'],
      subtotals: true,
      grandTotals: true,
      values: [{ field: 'sales', op: 'sum', label: 'Sales', conditionalFormat: { type: 'colorScale', scheme: 'teal' } }],
    }));
    const byLabel = (label: string) => [...container.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('th')?.textContent === label)!;
    const consumer = [...byLabel('Consumer').querySelectorAll('td')];
    expect(consumer[0].style.background).not.toBe('');
    expect(consumer.at(-1)!.style.background).toBe('');
    expect([...byLabel('East').querySelectorAll('td')].every((td) => td.style.background === '')).toBe(true);
    expect([...container.querySelectorAll('tfoot td')].every((td) => td.style.background === '')).toBe(true);

    const collapsed = mount(matrixSpec({
      columns: [], expandDepth: 0,
      values: [{ field: 'sales', op: 'sum', label: 'Sales', conditionalFormat: { type: 'colorScale', scheme: 'teal' } }],
    }));
    const cells = [...collapsed.container.querySelectorAll('tbody td')] as HTMLElement[];
    expect(cells).toHaveLength(2);
    expect(cells[0].style.background).not.toBe(cells[1].style.background);
  });

  const groups = (container: HTMLElement) => [...container.querySelectorAll('tbody th')].map((th) => th.textContent);
  const columnsOf = (container: HTMLElement) => [...container.querySelectorAll('thead th')].slice(1).map((th) => th.textContent);
  const grouped = (values: unknown[], over: Partial<MatrixSpec> = {}): MatrixSpec => matrixSpec({
    data: values.map((g, i) => ({ g, other: values[values.length - 1 - i], sales: i + 1 })), rows: ['g'], columns: [], ...over,
  });

  it('orders groups as numbers, dates and calendar names, not as text', () => {
    expect(groups(mount(grouped([10, -2, 9.5, 9.25])).container)).toEqual(['-2', '9.25', '9.5', '10']);
    const days = [new Date(2024, 1, 1), new Date(1965, 5, 1), new Date(2023, 11, 1)];
    expect(groups(mount(grouped(days)).container)).toEqual(['Jun 1, 1965', 'Dec 1, 2023', 'Feb 1, 2024']);
    expect(groups(mount(grouped(['Mar', 'Jan', 'Dec', 'Feb'])).container)).toEqual(['Jan', 'Feb', 'Mar', 'Dec']);
    expect(groups(mount(grouped(['Jan 2024', 'Dec 2023'])).container)).toEqual(['Dec 2023', 'Jan 2024']);
    expect(groups(mount(grouped(['Tuesday', 'Sunday', 'Friday'])).container)).toEqual(['Sunday', 'Tuesday', 'Friday']);
    // One value that isn't a month makes the whole level plain text.
    expect(groups(mount(grouped(['Mar', 'Jan', 'Other'])).container)).toEqual(['Jan', 'Mar', 'Other']);
  });

  it('orders groups by first appearance, or by an explicit list with the rest after it', () => {
    const values = ['Low', 'High', 'None', 'Medium'];
    expect(groups(mount(grouped(values, { rowSort: { by: 'data' } })).container)).toEqual(values);
    const listed = mount(grouped(values, { rowSort: { values: ['High', 'Medium', 'Low'], order: 'desc' }, columns: ['other'], columnSort: { values: ['None'] } }));
    expect(groups(listed.container)).toEqual(['High', 'Medium', 'Low', 'None']);
    expect(columnsOf(listed.container)).toEqual(['None', 'High', 'Low', 'Medium']);
    // The header sorts by that same order, then its reverse.
    const header = () => listed.container.querySelector<HTMLElement>('thead button.gtv-sort')!;
    header().click();
    header().click();
    expect(groups(listed.container)).toEqual(['None', 'Low', 'Medium', 'High']);
  });

  it('tints what a highlight selects among its row and column fields', () => {
    const spec = matrixSpec({ columns: ['year'], highlight: [{ param: 'region' }, { param: 'year' }] });
    const { container, inst } = mount(spec);
    const tinted = () => [...container.querySelectorAll('tbody tr.hl th')].map((th) => th.textContent);
    inst.setSelection({ region: ['East'] });
    inst.getSelection();
    expect(tinted()).toEqual(['East', 'Consumer', 'Corporate']);
    inst.setSelection({ region: null, year: ['2025'] });
    inst.getSelection();
    expect(tinted()).toEqual([]);
    expect(container.querySelectorAll('tbody td.hl')).toHaveLength(6);

    const store = createSelectionStore({ region: { kind: 'set', field: 'region', values: ['East'] } });
    const paints = (over: Partial<MatrixSpec>) => {
      const fills: string[] = [];
      const stub = createCanvasStub({ measure: (text) => String(text).length * 6, onSet: (name, value) => name === 'fillStyle' && fills.push(String(value)) });
      renderToContext({ marks: stub.ctx, width: 760, height: 360, store }, { ...spec, ...over });
      return new Set(fills).size;
    };
    expect(paints({})).toBe(paints({ highlight: undefined }) + 1);
  });

  it('keeps the focus on the toggled group, and totals rows edited in place', () => {
    const spec = matrixSpec({ columns: [], expandDepth: 0, data: salesRows.map((row) => ({ ...row })) });
    const { container, inst } = mount(spec);
    const toggle = () => container.querySelectorAll<HTMLElement>('button.gtv-tog');
    toggle()[1].focus();
    toggle()[1].click();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Collapse West');
    // A new group sorts before the focused one, which moves down a row.
    spec.data!.push({ region: 'North', segment: 'Consumer', sales: 1000 });
    inst.update(spec);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Collapse West');
    expect(container.querySelectorAll('tbody tr')[1].textContent).toBe('North1,000');
  });

  it('honors expandDepth in static exports', () => {
    const stub = createCanvasStub({ measure: (text) => String(text).length * 6 });
    renderToContext({ marks: stub.ctx, width: 760, height: 360 }, matrixSpec({ expandDepth: 0, grandTotals: true }));
    expect(stub.texts).toEqual(expect.arrayContaining(['East', 'West', 'Grand Total']));
    expect(stub.texts).not.toContain('Consumer');
  });

  it('publishes the clicked group path, plus the column path for value cells', () => {
    const { container, inst } = mount(matrixSpec({
      columns: ['year'],
      params: [{ name: 'cell', select: { type: 'point', toggle: false } }],
    }));
    const east = [...container.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('th')?.textContent === 'East')!;
    east.querySelector('th')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(inst.getSelection('cell')).toEqual({ kind: 'point', fields: ['region'], tuples: [['East']] });
    const tinted = [...container.querySelectorAll('tbody tr.hl th')].map((th) => th.textContent);
    expect(tinted).toEqual(['East', 'Consumer', 'Corporate']);

    const consumer = [...container.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('th')?.textContent === 'Consumer')!;
    consumer.querySelector('td')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(inst.getSelection('cell')).toEqual({ kind: 'point', fields: ['region', 'segment', 'year'], tuples: [['East', 'Consumer', '2024']] });
  });

  it('renders multiple value aggregations and conditional formatting spans', () => {
    const { container } = mount(
      matrixSpec({
        values: [
          { field: 'sales', op: 'sum', label: 'Sales', prefix: '$', format: ',.0f' },
          {
            field: 'profit',
            op: 'sum',
            label: 'Profit',
            format: ',.0f',
            negativeStyle: 'parens-red',
            conditionalFormat: { type: 'icon', set: 'triangles', position: 'right' },
          },
        ],
      }),
    );

    expect([...container.querySelectorAll('th')].map((th) => th.textContent)).toEqual(
      expect.arrayContaining(['Sales', 'Profit']),
    );
    expect(container.textContent).toContain('$100');
    expect(container.textContent).toContain('(10)');
    expect(container.querySelector('td span[aria-hidden="true"]')).not.toBeNull();
  });

  it('computes showAs percentages for row, column, and total denominators', () => {
    const { container } = mount(
      matrixSpec({
        rows: ['region'],
        columns: ['quarter'],
        values: [
          { field: 'sales', op: 'sum', label: 'Row %', showAs: 'percentOfRow' },
          { field: 'sales', op: 'sum', label: 'Column %', showAs: 'percentOfColumn' },
          { field: 'sales', op: 'sum', label: 'Total %', showAs: 'percentOfTotal' },
        ],
      }),
    );

    const text = container.textContent ?? '';
    expect(text).toContain('77.8%');
    expect(text).toContain('72.9%');
    expect(text).toContain('60.3%');
  });

  it('sorts columns by label or by aggregate value and uses flat headers after sorting', () => {
    const { container } = mount(
      matrixSpec({
        rows: ['region'],
        columns: ['quarter'],
        values: [{ field: 'sales', op: 'sum', label: 'Sales' }],
        columnSort: { by: 'value', order: 'asc' },
      }),
    );

    const headers = [...container.querySelectorAll('th')].map((th) => th.textContent ?? '');
    expect(headers.indexOf('Q2')).toBeLessThan(headers.indexOf('Q1'));
  });

  it('renders a viewport grid overlay in sketch mode', () => {
    const { container } = mount(matrixSpec({ sketch: true, subtotals: true }));

    expect(container.querySelector('.graphein-layer-overlay > canvas')).not.toBeNull();
  });

  it('retains all wide browser columns through scrolling rather than using the static export window', () => {
    const data = Array.from({ length: 12 }, (_, i) => ({ region: 'North', segment: `Segment ${i}`, sales: i + 1 }));
    const { container } = mount(matrixSpec({
      data, rows: ['region'], columns: ['segment'], dimensions: { width: 240, height: 160 },
    }));
    expect(container.querySelectorAll('tbody td, tbody th')).toHaveLength(13);
    expect(container.textContent).toContain('Segment 11');
    const host = container.querySelector('.graphein-layer-overlay > div') as HTMLElement;
    expect(host.style.overflow).toBe('auto');
  });

  it('windows high-row-count browser matrices and reports deferred rows', () => {
    const data = Array.from({ length: 1000 }, (_, i) => ({ region: `Region ${i}`, sales: i + 1 }));
    const { container, inst } = mount(matrixSpec({
      data,
      rows: ['region'],
      columns: [],
      values: [{ field: 'sales', op: 'sum', label: 'Sales' }],
      dimensions: { width: 360, height: 180 },
    }));

    expect(container.querySelectorAll('tbody tr').length).toBeLessThan(1000);
    expect(container.querySelectorAll('tbody tr[aria-hidden="true"]').length).toBeGreaterThan(0);
    expect(inst.report().evidence.data.deferredRows).toBeGreaterThan(0);
  });
});
