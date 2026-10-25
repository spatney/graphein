import { describe, it, expect } from 'vitest';
import { wireViews, specFields, keyFields, isSlicerType } from './wire';
import type { DashboardView, InteractionLink } from '../spec/dashboard';
import type { ChartSpec } from '../spec/types';

const barByRegion: ChartSpec = {
  type: 'bar',
  data: [],
  encoding: { x: { field: 'region' }, y: { field: 'sales' } },
};
const lineByRegion: ChartSpec = {
  type: 'line',
  data: [],
  encoding: { x: { field: 'region' }, y: { field: 'sales' } },
};
const scatterByCategory: ChartSpec = {
  type: 'scatter',
  data: [],
  encoding: { x: { field: 'price' }, y: { field: 'sales' }, series: { field: 'category' } },
};
const regionSlicer: ChartSpec = { type: 'dropdown', data: [], field: 'region' };

function views(...specs: ChartSpec[]): DashboardView[] {
  return specs.map((spec, i) => ({ id: `v${i}`, spec }));
}

describe('specFields', () => {
  it('collects every encoded field of a chart', () => {
    expect([...specFields(scatterByCategory)].sort()).toEqual(['category', 'price', 'sales']);
  });
  it('collects value refs, facets, table columns, and matrix fields', () => {
    expect([...specFields({
      type: 'kpi',
      data: [],
      value: { field: 'sales' },
      delta: { field: 'prior' },
      sparkline: { field: 'month' },
    })].sort()).toEqual(['month', 'prior', 'sales']);
    expect([...specFields({ type: 'table', data: [], columns: [{ field: 'region' }, { field: 'sales' }] })].sort())
      .toEqual(['region', 'sales']);
    expect([...specFields({ type: 'matrix', data: [], rows: ['region'], columns: ['month'], values: [{ field: 'sales', op: 'sum' }] })].sort())
      .toEqual(['month', 'region', 'sales']);
    expect([...specFields({ ...barByRegion, facet: { field: 'channel' } })].sort()).toEqual(['channel', 'region', 'sales']);
  });
  it('returns a slicer field', () => {
    expect([...specFields(regionSlicer)]).toEqual(['region']);
  });
});

describe('keyFields', () => {
  it('uses x and split fields for bar/line/area/box', () => {
    expect(keyFields(barByRegion)).toEqual(['region']);
    expect(keyFields({
      ...lineByRegion,
      encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'region' } },
    })).toEqual(['month', 'region']);
  });
  it('prefers a scatter series/color field over x+y', () => {
    expect(keyFields(scatterByCategory)).toEqual(['category']);
    expect(
      keyFields({ type: 'scatter', data: [], encoding: { x: { field: 'a' }, y: { field: 'b' } } }),
    ).toEqual(['a', 'b']);
  });
  it('uses color for pie and x+y for heatmap', () => {
    expect(
      keyFields({ type: 'pie', data: [], encoding: { theta: { field: 't' }, color: { field: 'c' } } }),
    ).toEqual(['c']);
    expect(
      keyFields({
        type: 'heatmap',
        data: [],
        encoding: { x: { field: 'x' }, y: { field: 'y' }, color: { field: 'c' } },
      }),
    ).toEqual(['x', 'y']);
  });
  it('uses the row hierarchy of a matrix, which cross-filters its peers', () => {
    const matrix = { type: 'matrix', rows: ['region', 'segment'], values: [{ field: 'sales', op: 'sum' }] } as ChartSpec;
    expect(keyFields(matrix)).toEqual(['region', 'segment']);
    const shared = { type: 'bar', encoding: { x: { field: 'month' }, y: { field: 'sales' } } } as ChartSpec;
    const [source, target] = wireViews(views(matrix, shared), 'auto').map((v) => v.spec);
    expect(source.params?.[0].select).toMatchObject({ type: 'point', fields: ['region', 'segment'] });
    expect(source.highlight).toEqual([{ param: '__sel__v0' }]);
    expect(target.filter).toContainEqual({ param: '__sel__v0' });
  });
});

describe('isSlicerType', () => {
  it('recognizes slicer types', () => {
    expect(isSlicerType('dropdown')).toBe(true);
    expect(isSlicerType('bar')).toBe(false);
  });
});

describe('wireViews — auto', () => {
  it('makes a slicer cross-filter the whole page, but not itself or other slicers', () => {
    const wired = wireViews(views(regionSlicer, barByRegion, scatterByCategory), 'auto');
    const [slicer, bar, scatter] = wired.map((v) => v.spec);
    // Slicer is untouched as a target.
    expect(slicer.filter).toBeUndefined();
    expect(slicer.highlight).toBeUndefined();
    // Separate datasets only react when the target references the selected field.
    expect(bar.filter).toContainEqual({ param: 'region' });
    expect(scatter.filter).toBeUndefined();
  });

  it('auto-filters all non-slicer peers that inherit the same dashboard dataset', () => {
    const sharedBar = { type: 'bar', encoding: { x: { field: 'region' }, y: { field: 'sales' } } } as ChartSpec;
    const sharedScatter = { type: 'scatter', encoding: { x: { field: 'price' }, y: { field: 'sales' }, series: { field: 'category' } } } as ChartSpec;
    const wired = wireViews(views({ type: 'dropdown', field: 'region' } as ChartSpec, sharedBar, sharedScatter), 'auto');
    expect(wired[1].spec.filter).toContainEqual({ param: 'region' });
    expect(wired[2].spec.filter).toContainEqual({ param: 'region' });
  });

  it('does not auto-filter a separate dataset that merely has the selected field unused', () => {
    const wired = wireViews([
      { id: 'source', spec: { type: 'dropdown', data: [{ region: 'West' }], field: 'region' } },
      { id: 'target', spec: { type: 'kpi', data: [{ region: 'West', sales: 1 }], value: { field: 'sales' } } },
    ], 'auto');
    expect(wired[1].spec.filter).toBeUndefined();
  });

  it('injects a publish param, self-highlights, and cross-filters every other view', () => {
    const wired = wireViews(views(barByRegion, lineByRegion, scatterByCategory), 'auto');
    const [bar, line, scatter] = wired.map((v) => v.spec);
    // Bar source param injected.
    expect(bar.params?.[0].name).toBe('__sel__v0');
    expect(bar.params?.[0].select).toMatchObject({ type: 'point', on: 'click', fields: ['region'] });
    // Source emphasizes itself (dims unpicked marks) — never filters itself.
    expect(bar.highlight).toEqual([{ param: '__sel__v0' }]);
    expect(bar.filter ?? []).not.toContainEqual({ param: '__sel__v0' });
    // Separate datasets only react when they use the source identity fields.
    expect(line.filter).toContainEqual({ param: '__sel__v0' });
    expect(scatter.filter ?? []).not.toContainEqual({ param: '__sel__v0' });
    // Each chart self-highlights and filters peers, regardless of shared fields.
    expect(line.highlight).toEqual([{ param: '__sel__v1' }]);
    expect(scatter.highlight).toEqual([{ param: '__sel__v2' }]);
    expect(bar.filter).toContainEqual({ param: '__sel__v1' });
    expect(bar.filter ?? []).not.toContainEqual({ param: '__sel__v2' });
  });

  it('treats interactive legends as visible-series filter sources', () => {
    const legendSource: ChartSpec = {
      type: 'scatter',
      encoding: { x: { field: 'price' }, y: { field: 'sales' }, series: { field: 'category' } },
      legend: { interactive: true, param: 'visibleCategory' },
    };
    const wired = wireViews(views(legendSource, { type: 'bar', encoding: { x: { field: 'region' }, y: { field: 'sales' } } } as ChartSpec), 'auto');
    const [scatter, bar] = wired.map((v) => v.spec);
    expect(scatter.filter ?? []).not.toContainEqual({ param: 'visibleCategory' });
    expect(bar.filter).toContainEqual({ param: 'visibleCategory' });
  });

  it('does not mutate the input specs', () => {
    const input = views(regionSlicer, barByRegion);
    const snapshot = JSON.stringify(input);
    wireViews(input, 'auto');
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});

describe('wireViews — none', () => {
  it('lays out views without linking them', () => {
    const wired = wireViews(views(regionSlicer, barByRegion), 'none');
    for (const v of wired) {
      expect(v.spec.params).toBeUndefined();
      expect(v.spec.highlight).toBeUndefined();
      expect(v.spec.filter).toBeUndefined();
    }
  });
});

describe('wireViews — explicit links', () => {
  it('wires a source to named targets with the requested mode', () => {
    const links: InteractionLink[] = [{ source: 'v0', target: 'v1', as: 'filter' }];
    const wired = wireViews(views(barByRegion, lineByRegion), links);
    const [bar, line] = wired.map((v) => v.spec);
    expect(bar.params?.[0].name).toBe('__sel__v0');
    expect(line.filter).toEqual([{ param: '__sel__v0' }]);
    // Without an auto pass, bar shouldn't be highlighted by itself.
    expect(bar.highlight).toBeUndefined();
  });

  it('supports "*" targets and skips as:"none"', () => {
    const all: InteractionLink[] = [{ source: 'v0', target: '*' }];
    const wired = wireViews(views(barByRegion, lineByRegion, scatterByCategory), all);
    expect(wired[1].spec.highlight).toContainEqual({ param: '__sel__v0' });
    expect(wired[2].spec.highlight).toContainEqual({ param: '__sel__v0' });

    const none: InteractionLink[] = [{ source: 'v0', target: 'v1', as: 'none' }];
    const wired2 = wireViews(views(barByRegion, lineByRegion), none);
    expect(wired2[1].spec.highlight).toBeUndefined();
    expect(wired2[1].spec.filter).toBeUndefined();
  });

  it('honors a slicer source with a custom field set', () => {
    const links: InteractionLink[] = [{ source: 'v0', target: 'v1', fields: ['region'] }];
    const wired = wireViews(views(regionSlicer, barByRegion), links);
    // Slicer default consumption is 'filter'.
    expect(wired[1].spec.filter).toEqual([{ param: 'region' }]);
  });
});
