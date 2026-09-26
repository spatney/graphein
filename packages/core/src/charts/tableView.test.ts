// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { render } from '../runtime/render';
import { renderToContext } from '../runtime/headless';
import { validateSpec } from '../spec/validate';
import type { TableSpec } from '../spec/types';
import { formatDisplayValue, resolveConditionalDomain } from './tableView';
import { drawTable } from './table';
import { resolveTheme } from '../theme';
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
    const { container } = mount(spec({ totals: true }));

    expect(container.querySelectorAll('tbody tr[aria-hidden="true"]').length).toBeGreaterThan(0);
    expect(container.querySelector('tfoot')?.textContent).toContain('Total');
    expect(container.querySelector('tbody td div + span')?.textContent).toBe('');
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
});
