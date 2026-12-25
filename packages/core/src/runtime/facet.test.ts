// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resolveTheme, type ThemeTokens } from '../theme';
import { validateSpec } from '../spec/validate';
import type { BarSpec, ChartSpec, LineSpec } from '../spec/types';
import { layoutScatter } from '../charts/scatter';
import { renderToSVG } from './export';
import { isFaceted, buildFacetModels, FACETABLE_TYPES } from './facet';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

// Stub canvas so measureText uses the deterministic SSR heuristic.
beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const tokens = (): ThemeTokens => resolveTheme();
const SIZE = { width: 800, height: 500 };

const rows = [
  { region: 'West', month: 'Jan', sales: 10 },
  { region: 'West', month: 'Feb', sales: 14 },
  { region: 'West', month: 'Mar', sales: 9 },
  { region: 'East', month: 'Jan', sales: 6 },
  { region: 'East', month: 'Feb', sales: 8 },
  { region: 'East', month: 'Mar', sales: 12 },
  { region: 'South', month: 'Jan', sales: 4 },
  { region: 'South', month: 'Feb', sales: 7 },
  { region: 'South', month: 'Mar', sales: 5 },
];

const lineSpec = (extra: Partial<LineSpec> = {}): LineSpec => ({
  type: 'line',
  data: rows,
  encoding: { x: { field: 'month' }, y: { field: 'sales' } },
  facet: { field: 'region' },
  ...extra,
});

describe('validateSpec — facet', () => {
  it('accepts a valid facet on a line chart', () => {
    expect(validateSpec(lineSpec()).errors).toEqual([]);
  });

  it('requires a non-empty field', () => {
    const res = validateSpec({ ...lineSpec(), facet: {} } as unknown as ChartSpec);
    expect(res.errors.map((e) => e.path)).toContain('facet.field');
  });

  it('rejects a non-positive / non-integer column count', () => {
    expect(
      validateSpec({ ...lineSpec(), facet: { field: 'region', columns: 0 } }).errors.map(
        (e) => e.path,
      ),
    ).toContain('facet.columns');
    expect(
      validateSpec({ ...lineSpec(), facet: { field: 'region', columns: 2.5 } }).errors.map(
        (e) => e.path,
      ),
    ).toContain('facet.columns');
  });

  it('repairs a misspelled sort with a JSON Patch fix', () => {
    const res = validateSpec({
      ...lineSpec(),
      facet: { field: 'region', sort: 'ascendng' },
    } as unknown as ChartSpec);
    const e = res.errors.find((x) => x.path === 'facet.sort');
    expect(e?.fix).toEqual([{ op: 'replace', path: '/facet/sort', value: 'ascending' }]);
  });

  it('warns when faceting a non-facetable chart type', () => {
    const res = validateSpec({
      type: 'pie',
      data: rows,
      encoding: { theta: { field: 'sales' }, color: { field: 'region' } },
      facet: { field: 'region' },
    } as unknown as ChartSpec);
    expect(res.warnings.some((w) => w.path === 'facet')).toBe(true);
  });
});

describe('isFaceted', () => {
  it('is true for a facet-eligible cartesian spec with a field', () => {
    expect(isFaceted(lineSpec())).toBe(true);
  });
  it('is false without a facet', () => {
    expect(isFaceted({ ...lineSpec(), facet: undefined } as LineSpec)).toBe(false);
  });
  it('is false for a non-facetable type', () => {
    expect(FACETABLE_TYPES.has('pie')).toBe(false);
  });
});

describe('buildFacetModels', () => {
  it('builds one panel per distinct facet value', () => {
    const layout = buildFacetModels(lineSpec(), tokens(), SIZE)!;
    expect(layout).not.toBeNull();
    expect(layout.panels.map((p) => p.value)).toEqual(['East', 'South', 'West']);
    expect(layout.field).toBe('region');
  });

  it('orders panels by sort direction', () => {
    const asc = buildFacetModels(
      lineSpec({ facet: { field: 'region', sort: 'ascending' } }),
      tokens(),
      SIZE,
    )!;
    const desc = buildFacetModels(
      lineSpec({ facet: { field: 'region', sort: 'descending' } }),
      tokens(),
      SIZE,
    )!;
    expect(asc.panels.map((p) => p.value)).toEqual(['East', 'South', 'West']);
    expect(desc.panels.map((p) => p.value)).toEqual(['West', 'South', 'East']);
  });

  it('shares an identical y-domain across all panels', () => {
    const layout = buildFacetModels(lineSpec(), tokens(), SIZE)!;
    const domains = layout.panels.map((p) => p.model.y.scale.domain);
    for (const d of domains) {
      expect(d[0]).toBe(domains[0][0]);
      expect(d[1]).toBe(domains[0][1]);
    }
    // The shared y-domain spans the GLOBAL extent (max 14 across all regions),
    // not just one panel's local max — that is the whole comparability point.
    expect(domains[0][1]).toBeGreaterThanOrEqual(14);
  });

  it('shares an identical x category list across all panels', () => {
    const layout = buildFacetModels(lineSpec(), tokens(), SIZE)!;
    for (const p of layout.panels) {
      expect(p.model.x.categories).toEqual(['Jan', 'Feb', 'Mar']);
    }
  });

  it('honors an explicit column count and lays panels on a grid', () => {
    const layout = buildFacetModels(
      lineSpec({ facet: { field: 'region', columns: 1 } }),
      tokens(),
      SIZE,
    )!;
    expect(layout.columns).toBe(1);
    expect(layout.rows).toBe(3);
    // One column → every panel shares the same left edge, stacked top to bottom.
    const xs = layout.panels.map((p) => p.model.plot.x);
    expect(new Set(xs).size).toBe(1);
    const ys = layout.panels.map((p) => p.model.plot.y);
    expect(ys[0]).toBeLessThan(ys[1]);
    expect(ys[1]).toBeLessThan(ys[2]);
  });

  it('offsets panels into distinct grid cells (2 columns)', () => {
    const layout = buildFacetModels(
      lineSpec({ facet: { field: 'region', columns: 2 } }),
      tokens(),
      SIZE,
    )!;
    expect(layout.columns).toBe(2);
    // Panel 0 (col 0) is left of panel 1 (col 1); panel 2 wraps back to col 0.
    expect(layout.panels[0].model.plot.x).toBeLessThan(layout.panels[1].model.plot.x);
    expect(layout.panels[2].model.plot.x).toBeCloseTo(layout.panels[0].model.plot.x, 1);
    expect(layout.panels[2].model.plot.y).toBeGreaterThan(layout.panels[0].model.plot.y);
  });

  it('keeps a stable shared color per series across panels (multi-series)', () => {
    const spec: LineSpec = {
      type: 'line',
      data: rows.flatMap((r) => [
        { ...r, channel: 'web' },
        { ...r, channel: 'store', sales: r.sales / 2 },
      ]),
      encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'channel' } },
      facet: { field: 'region' },
    };
    const layout = buildFacetModels(spec, tokens(), SIZE)!;
    const colorFor = (m: { series: { key: string; color: string }[] }, key: string) =>
      m.series.find((s) => s.key === key)?.color;
    const web0 = colorFor(layout.panels[0].model, 'web');
    for (const p of layout.panels) {
      expect(colorFor(p.model, 'web')).toBe(web0);
    }
    // A shared legend is exposed for the multi-series facet.
    expect(layout.legendItems && layout.legendItems.length).toBeGreaterThan(1);
  });

  it('scales stacked panels to the tallest panel, not to all of them piled up', () => {
    const spec: BarSpec = {
      type: 'bar',
      stack: true,
      data: ['West', 'East', 'South', 'North'].flatMap((region) => [
        { region, month: 'Jan', sales: region === 'West' ? 60 : 20, channel: 'web' },
        { region, month: 'Jan', sales: 40, channel: 'store' },
      ]),
      encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'channel' } },
      facet: { field: 'region' },
    };
    const domains = buildFacetModels(spec, tokens(), SIZE)!.panels.map((p) => p.model.y.scale.domain);
    expect(domains).toEqual(Array(4).fill([0, 100]));
  });

  it('orders and captions date facets in time, with rows missing a value last', () => {
    const at = (year: number, month: number): Date => new Date(year, month, 1);
    const data = [at(2024, 9), null, at(2024, 1), at(2023, 11)].map((quarter) => ({ quarter, month: 'Jan', sales: 1 }));
    const captions = (facet: NonNullable<LineSpec['facet']>) =>
      buildFacetModels(lineSpec({ data, facet }), tokens(), SIZE)!.panels.map((p) => p.model.spec.title);
    expect(captions({ field: 'quarter' })).toEqual(['Dec 2023', 'Feb 2024', 'Oct 2024', '(blank)']);
    expect(captions({ field: 'quarter', sort: 'descending', format: '%m/%y' })).toEqual(['10/24', '02/24', '12/23', '(blank)']);
  });

  it('labels date categories on the shared x-axis as dates', () => {
    const spec: BarSpec = {
      type: 'bar',
      data: ['A', 'B'].flatMap((site) => [0, 2, 4].map((month) => ({ site, start: new Date(2024, month, 1), n: month + 1 }))),
      encoding: { x: { field: 'start' }, y: { field: 'n' } },
      facet: { field: 'site' },
    };
    for (const { model } of buildFacetModels(spec, tokens(), SIZE)!.panels) {
      expect(model.xTicks.map((tick) => tick.label)).toEqual(['Jan 2024', 'Mar 2024', 'May 2024']);
      expect(model.x.pixel(new Date(2024, 2, 1))).toBeDefined();
    }
  });

  it('draws equal sizes as equal bubbles in every scatter panel', () => {
    const spec: ChartSpec = {
      type: 'scatter',
      data: [
        { site: 'small', x: 1, y: 1, load: 10 }, { site: 'small', x: 2, y: 2, load: 20 },
        { site: 'large', x: 1, y: 1, load: 20 }, { site: 'large', x: 2, y: 2, load: 500 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y' }, size: { field: 'load' } },
      facet: { field: 'site', sort: 'none' },
    };
    const [small, large] = buildFacetModels(spec, tokens(), SIZE)!.panels.map((p) => layoutScatter(p.model).points);
    expect(small[1].r).toBe(large[0].r);
    expect(small[1].r).toBeLessThan(large[1].r / 3);
  });

  it('returns null when there are no rows to facet', () => {
    const layout = buildFacetModels({ ...lineSpec(), data: [] } as LineSpec, tokens(), SIZE);
    expect(layout).toBeNull();
  });

  it('facets a bar chart too', () => {
    const spec: BarSpec = {
      type: 'bar',
      data: rows,
      encoding: { x: { field: 'month' }, y: { field: 'sales' } },
      facet: { field: 'region' },
    };
    const layout = buildFacetModels(spec, tokens(), SIZE)!;
    expect(layout.panels).toHaveLength(3);
  });

  it.each(['line', 'area', 'bar', 'scatter', 'box'] as const)(
    'keeps compact %s panels and their captions instead of collapsing the plot',
    (type) => {
      const spec = {
        ...lineSpec(),
        type,
        data: ['North', 'South', 'East', 'West'].flatMap((region) => [
          { region, month: 'Jan', sales: 5 },
          { region, month: 'Feb', sales: 10 },
        ]),
        facet: { field: 'region', columns: 1 },
        title: 'Sales',
      };
      const layout = buildFacetModels(spec, tokens(), { width: 240, height: 160 })!;
      expect(layout.columns).toBe(1);
      expect(layout.panels.map((panel) => panel.compactAxes)).toEqual([['y'], ['y'], ['y'], ['x', 'y']]);
      for (const panel of layout.panels) {
        expect(panel.model.plot.height).toBeGreaterThanOrEqual(8);
        expect(panel.model.plot.width).toBeGreaterThanOrEqual(24);
        expect(panel.model.frame.titleRect).toBeDefined();
        expect(panel.model.tokens.font.size.title).toBe(tokens().font.size.base);
      }
    },
  );

  it('gives up its axes before a caption or the plot itself', () => {
    const teams = ['Engineering', 'Operations', 'Marketing'];
    const spec = {
      type: 'box',
      data: ['Berlin', 'Lisbon', 'Oslo', 'Porto', 'Turin', 'Vienna'].flatMap((city) =>
        teams.flatMap((team) => [10, 20, 30, 95].map((pay) => ({ city, team, pay })))),
      encoding: { x: { field: 'team' }, y: { field: 'pay' } },
      facet: { field: 'city', columns: 3 },
      title: 'Pay',
    } as ChartSpec;
    const hidden = [900, 300, 200].map((height) => {
      const { panels } = buildFacetModels(spec, tokens(), { width: 380, height })!;
      for (const { model } of panels) {
        expect(model.frame.titleRect).toBeDefined();
        expect(model.plot.height).toBeGreaterThanOrEqual(30);
        // Every tick keeps room for its label, so gridlines never crowd into a band.
        const [a, b] = model.yTicks;
        expect(Math.abs(a.pos - b.pos)).toBeGreaterThan(model.tokens.font.size.small);
      }
      return panels[3].compactAxes;
    });
    expect(hidden).toEqual([[], [], ['x', 'y']]);
  });

  /** Which panels label an axis. */
  const labelled = (spec: ChartSpec, axis: 'x' | 'y'): number[] =>
    buildFacetModels(spec, tokens(), SIZE)!.panels.flatMap(({ model }, i) => (model.spec.axes?.[axis]?.labels === false ? [] : [i]));

  it('labels only the outer axes and lines its equal plots up, unless every panel should have its own', () => {
    const five = ['a', 'b', 'c', 'd', 'e'].flatMap((g) => ['Jan', 'Feb'].map((month, i) => ({ g, month, sales: i + 2 })));
    const spec = { ...lineSpec(), data: five, facet: { field: 'g', columns: 3 } } as LineSpec;
    const { panels } = buildFacetModels(spec, tokens(), SIZE)!;
    const round = (values: number[]): number[] => [...new Set(values.map(Math.round))];
    expect(round(panels.map(({ model }) => model.plot.width))).toHaveLength(1);
    expect(round(panels.map(({ model }) => model.plot.x))).toHaveLength(3);
    expect(round(panels.map(({ model }) => model.plot.y))).toHaveLength(2);
    expect(labelled(spec, 'y')).toEqual([0, 3]);
    // The last row is short: the panel above its empty end labels its own axis.
    expect(labelled(spec, 'x')).toEqual([2, 3, 4]);
    expect(labelled({ ...spec, facet: { ...spec.facet!, axes: 'all' } }, 'y')).toEqual([0, 1, 2, 3, 4]);
  });

  it('gives each panel its own labelled y-domain when asked', () => {
    const data = rows.map((row) => ({ ...row, sales: row.region === 'West' ? row.sales * 1000 : row.sales }));
    const spec = { ...lineSpec(), data, facet: { field: 'region', columns: 3, yScale: 'independent' } } as LineSpec;
    const highest = buildFacetModels(spec, tokens(), SIZE)!.panels.map(({ value, model }) => [value, model.y.scale.domain[1]]);
    expect(highest).toEqual([['East', 12], ['South', 7], ['West', 14000]]);
    expect(labelled(spec, 'y')).toEqual([0, 1, 2]);
  });

  it('orders panels the way a reader counts', () => {
    const order = (values: string[]): string[] => {
      const data = values.map((g, i) => ({ g, month: 'Jan', sales: i + 1 }));
      return buildFacetModels({ ...lineSpec(), data, facet: { field: 'g' } } as LineSpec, tokens(), SIZE)!.panels.map(({ value }) => value);
    };
    expect(order(['Store 10', 'Store 2', 'Store 1'])).toEqual(['Store 1', 'Store 2', 'Store 10']);
    expect(order(['Mar', 'Jan', 'Feb'])).toEqual(['Jan', 'Feb', 'Mar']);
  });

  it('shades panels along one ramp and shows it, with the axis titles, once', () => {
    const data = ['a', 'b'].flatMap((g, k) => [1, 2, 3].map((x) => ({ g, x, y: x, heat: x * (k ? 100 : 1) })));
    const spec: ChartSpec = {
      type: 'scatter', data, facet: { field: 'g' },
      encoding: { x: { field: 'x', title: 'Distance' }, y: { field: 'y', title: 'Speed' }, color: { field: 'heat' } },
    };
    const [a, b] = buildFacetModels(spec, tokens(), SIZE)!.panels.map(({ model }) => model.measureColors!);
    expect(a.colorOf({ heat: 50 })).toBe(b.colorOf({ heat: 50 }));
    expect(a.ramp.domain).toEqual([1, 300]);
    const { svg } = renderToSVG(spec, SIZE);
    for (const text of ['Distance', 'Speed', 'heat', '300']) expect(svg.split(`>${text}<`)).toHaveLength(2);
  });

  it('honors explicit hidden legends and explicit panel axes', () => {
    const spec: LineSpec = {
      ...lineSpec(),
      legend: false,
      axes: { x: { show: true, labels: true } },
      encoding: { ...lineSpec().encoding, series: { field: 'region' } },
    };
    const layout = buildFacetModels(spec, tokens(), { width: 240, height: 160 })!;
    expect(layout.legendItems).toBeUndefined();
    expect(layout.panels.every((panel) => panel.model.spec.axes?.x?.show)).toBe(true);
    expect(layout.panels.every((panel) => !panel.compactAxes?.includes('x'))).toBe(true);
  });

  it('uses the shared nested-field accessor for facet values', () => {
    const spec: LineSpec = {
      ...lineSpec(),
      data: rows.map((row) => ({ ...row, location: { region: row.region } })),
      facet: { field: 'location.region' },
    };
    expect(buildFacetModels(spec, tokens(), SIZE)?.panels.map((panel) => panel.value)).toEqual([
      'East',
      'South',
      'West',
    ]);
  });
});
