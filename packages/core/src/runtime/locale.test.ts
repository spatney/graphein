// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AnySpec } from '../spec/dashboard';
import type { ChartSpec } from '../spec/types';
import { repairSpec, validateSpec } from '../index';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { renderDashboard } from './dashboard';
import { renderToContext } from './headless';
import { render, type ChartInstance } from './render';

beforeAll(() => { installCanvasStub({ measure: (text) => text.length * 6 }); });
afterAll(() => { restoreCanvasStub(); });

const mounted: Array<{ destroy(): void }> = [];
afterEach(() => { mounted.splice(0).forEach((chart) => chart.destroy()); });

const size = { dimensions: { width: 600, height: 300 }, animation: false } as const;
const sales = ['2024-01', '2024-02', '2024-03'].map((month, i) => ({ month, amount: 1500.5 * (i + 1) }));
const bars = (extra: object = {}): ChartSpec => ({
  type: 'bar', data: sales, encoding: { x: { field: 'month', format: '%b %Y' }, y: { field: 'amount', format: ',.1f' } }, labels: true, ...size, ...extra,
}) as ChartSpec;

function mount(spec: ChartSpec): ChartInstance {
  const chart = render(document.createElement('div'), spec, { synchronous: true });
  mounted.push(chart);
  return chart;
}

const plain = (text: string | null | undefined): string => (text ?? '').replace(/[\u00a0\u202f]/g, ' ');

function drawn(spec: AnySpec): string[] {
  const { ctx, texts } = createCanvasStub({ width: 600, height: 300, measure: (text) => text.length * 6 });
  renderToContext({ marks: ctx, width: 600, height: 300 }, spec);
  return texts.map(plain);
}

describe('a chart with a locale', () => {
  it('formats labels, axes and names in its language, in the browser and headlessly', () => {
    expect(drawn(bars({ locale: 'de-DE' }))).toEqual(expect.arrayContaining(['1.500,5', 'Jan. 2024', 'März 2024']));
    expect(plain(mount(bars({ locale: 'de-DE' })).surface.root.textContent)).toContain('März 2024');
    expect(drawn(bars())).toEqual(expect.arrayContaining(['1,500.5', 'Mar 2024']));
  });

  it('keeps it for the tooltip, whatever other charts draw in between', async () => {
    const german = mount(bars({ locale: 'de-DE' }));
    mount(bars());
    german.surface.root.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 200 }));
    await new Promise(requestAnimationFrame);
    expect(plain(german.surface.root.querySelector('.graphein-tooltip')?.textContent)).toMatch(/Feb\. 2024.*3\.001,0/);
  });

  it('describes itself in English, numbers included', () => {
    expect(mount(bars({ locale: 'de-DE' })).report().summary).toContain('4,501.5');
  });

  it('names and orders the periods a transform makes in that language', () => {
    const days = Array.from({ length: 14 }, (_, i) => ({ day: `2024-05-${String(i + 1).padStart(2, '0')}`, visits: i }));
    const texts = drawn({
      type: 'line', data: days, transform: [{ timeUnit: 'weekday', field: 'day', as: 'weekday' }], locale: 'de-DE',
      encoding: { x: { field: 'day', type: 'temporal' }, y: { field: 'visits' } }, facet: { field: 'weekday' },
    });
    expect(texts.filter((text) => /^(Mo|Di|Mi|Do|Fr|Sa|So)$/.test(text))).toEqual(['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']);
  });

  it('uses the given translations for the words it adds', () => {
    const pie = { type: 'pie', donut: true, data: sales, encoding: { theta: { field: 'amount' }, color: { field: 'month' } } } as ChartSpec;
    expect(drawn({ ...pie, locale: { tag: 'de-DE', words: { Total: 'Gesamt' } } } as ChartSpec)).toContain('Gesamt');
    expect(drawn(pie)).toContain('Total');
  });
});

describe('controls that redraw on their own', () => {
  it('sorts a table in its language', () => {
    const chart = mount({ type: 'table', data: [{ city: 'Örebro', people: 1234.5 }, { city: 'Oslo', people: 2 }, { city: 'Zürich', people: 3 }], locale: 'sv-SE', ...size } as ChartSpec);
    const cells = (): string[] => [...chart.surface.root.querySelectorAll('tbody tr')].map((row) => plain(row.textContent)).filter(Boolean);
    chart.surface.root.querySelector<HTMLElement>('.gtv-sort')!.click();
    // Swedish sorts Ö after Z.
    expect(cells()).toEqual(['Oslo2,0', 'Zürich3,0', 'Örebro1 234,5']);
  });

  it('keeps a slicer translated after a pick', () => {
    const chart = mount({
      type: 'dropdown', field: 'month', multiple: true, data: sales, locale: { words: { Any: 'Alle', '{n} selected': '{n} gewählt' } }, ...size,
    } as ChartSpec);
    const trigger = chart.surface.root.querySelector<HTMLElement>('[role=combobox]')!;
    expect(trigger.textContent).toContain('Alle');
    trigger.click();
    [...document.querySelectorAll<HTMLElement>('[role=option]')].slice(0, 2).forEach((option) => option.click());
    expect(trigger.textContent).toContain('2 gewählt');
  });
});

describe('a dashboard with a locale', () => {
  it('passes it to its views and its filter bar', () => {
    const host = document.createElement('div');
    const page = renderDashboard(host, {
      type: 'dashboard', data: sales, locale: { tag: 'de-DE', words: { 'Clear all': 'Alles löschen' } }, filterBar: true,
      params: [{ name: 'amount', select: { type: 'interval' }, value: { kind: 'range', field: 'amount', min: 1000.5 } }],
      views: [
        { id: 'total', spec: { type: 'kpi', value: { field: 'amount', aggregate: 'sum' }, format: ',.1f', animation: false } },
        { id: 'english', spec: { type: 'kpi', value: { field: 'amount', aggregate: 'sum' }, format: ',.1f', animation: false, locale: 'en-US' } },
      ],
    });
    mounted.push(page);
    const text = plain(host.textContent);
    expect(text).toContain('9.003,0');
    expect(text).toContain('9,003.0');
    expect(text).toContain('1000,5');
    expect(text).toContain('Alles löschen');
  });
});

describe('validating a locale', () => {
  const warnings = (locale: unknown): Array<string | undefined> => validateSpec(bars({ locale })).warnings.filter(({ path }) => path.startsWith('locale')).map(({ path }) => path);

  it.each([['en_GB', 'en-GB'], ['German', 'de'], ['Deutsch', 'de'], ['fr', 'fr']])('repairs %j to %j', (given, tag) => {
    expect(validateSpec(bars({ locale: given })).valid).toBe(true);
    expect((repairSpec(bars({ locale: given })).spec as ChartSpec).locale).toBe(tag);
  });

  it('points out translations that can never be used or lose their number', () => {
    expect(warnings({ tag: 'de-DE', words: { Total: 'Gesamt', '+{n} more': '+{n} weitere' } })).toEqual([]);
    expect(warnings({ tag: 'xx-YY', words: { Revenue: 'Umsatz', '+{n} more': 'weitere' } })).toEqual(['locale.tag', 'locale.words["Revenue"]', 'locale.words["+{n} more"]']);
    expect((repairSpec(bars({ locale: { words: { total: 'Gesamt' } } })).spec as ChartSpec).locale).toEqual({ words: { Total: 'Gesamt' } });
  });
});
