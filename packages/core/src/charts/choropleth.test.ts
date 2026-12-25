// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { withAlpha } from '../color';
import type { Surface } from '../render/surface';
import { renderToContext } from '../runtime/headless';
import type { ChoroplethSpec, GeoFeatureCollection } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { resolveTheme } from '../theme';
import { drawChoropleth } from './choropleth';
import type { RenderContext } from './index';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number; alphas: number[] } {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length,
    alphas: stub.alphas()
  };
}

const geo: GeoFeatureCollection = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      id: 'matched-id',
      properties: { name: 'Matched', fips: '001' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [0, 0],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'fallback-id',
      properties: { name: 'Fallback' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [2, 0],
            [3, 0],
            [3, 1],
            [2, 1],
            [2, 0],
          ],
        ],
      },
    },
  ],
};

const choroSpec = (): ChoroplethSpec => ({
  type: 'choropleth',
  data: [
    { code: '001', metric: 10 },
    { code: 'fallback-id', metric: 99 },
  ],
  geo,
  featureId: 'fips',
  projection: 'identity',
  encoding: {
    key: { field: 'code' },
    color: { field: 'metric' },
  },
});

function draw(spec: ChoroplethSpec, context?: RenderContext) {
  const { ctx, calls, alphas } = fakeContext();
  const surface = {
    marks: { ctx },
    overlay: document.createElement('div'),
    width: 640,
    height: 400,
  } as unknown as Surface;
  const interaction = drawChoropleth(surface, spec, resolveTheme('light'), { width: 640, height: 400 }, context);
  return { interaction, calls, alphas };
}

function report(spec: ChoroplethSpec, width = 240, height = 160) {
  const { ctx } = fakeContext();
  return renderToContext({ marks: ctx, width, height }, spec);
}

function findFeature(
  interaction: NonNullable<ReturnType<typeof drawChoropleth>>,
  title: string,
) {
  for (let x = interaction.region.x; x <= interaction.region.x + interaction.region.width; x += 8) {
    for (let y = interaction.region.y; y <= interaction.region.y + interaction.region.height; y += 8) {
      const hit = interaction.hitTest(x, y);
      if (hit?.content.title === title) return hit;
    }
  }
  return null;
}

function findFeaturePoint(
  interaction: NonNullable<ReturnType<typeof drawChoropleth>>,
  title: string,
) {
  for (let x = interaction.region.x; x <= interaction.region.x + interaction.region.width; x += 8) {
    for (let y = interaction.region.y; y <= interaction.region.y + interaction.region.height; y += 8) {
      if (interaction.hitTest(x, y)?.content.title === title) return { x, y };
    }
  }
  return null;
}

describe('choropleth explicit featureId joins', () => {
  it('validates and draws a tiny identity-projected choropleth', () => {
    const spec = choroSpec();
    expect(validateSpec(spec).errors).toEqual([]);
    const { interaction, calls } = draw(spec);
    expect(calls()).toBeGreaterThan(0);
    expect(interaction).toBeTruthy();
  });

  it('does not fall back to feature id/name when an explicit featureId property is missing', () => {
    const { interaction } = draw(choroSpec());
    const matched = findFeature(interaction!, 'Matched');
    const missingFips = findFeature(interaction!, 'Fallback');
    const noDataFill = withAlpha(resolveTheme('light').color.textMuted, 0.14);

    expect(matched?.content.rows[0].value).toBe('10');
    expect(matched?.content.rows[0].swatch).not.toBe(noDataFill);
    expect(missingFips?.content.rows[0].value).toBe('No data');
    expect(missingFips?.content.rows[0].swatch).toBe(noDataFill);
    expect(missingFips?.content.rows[0].value).not.toBe('99');
  });

  it('dims non-matching regions under emphasis', () => {
    const { alphas } = draw(choroSpec(), {
      emphasis: { match: (row) => row.code === '001', dim: 0.3 },
    });

    expect(alphas).toContain(0.3);
    expect(alphas).toContain(1);
  });

  it('publishes region key selections', () => {
    const { interaction } = draw(choroSpec());
    const point = findFeaturePoint(interaction!, 'Matched')!;
    expect(interaction!.pick?.(point.x, point.y)).toEqual({
      kind: 'point',
      fields: ['code'],
      tuples: [['001']],
    });
  });

  it('keeps compact legend endpoints from colliding', () => {
    const spec = choroSpec();
    spec.data = [
      { code: '001', metric: 51851851380 },
      { code: 'fallback-id', metric: 108641974320 },
    ];
    const codes = report(spec).diagnostics.filter((d) => d.severity === 'warning').map((d) => d.code);
    expect(codes).not.toContain('label-collision');
  });
});

describe('choropleth map and legend', () => {
  /** Unit squares side by side, joined by name. */
  const squares = (names: string[], over: Partial<ChoroplethSpec> = {}, color: Partial<ChoroplethSpec['encoding']['color']> = {}): ChoroplethSpec => ({
    type: 'choropleth',
    geo: {
      type: 'FeatureCollection',
      features: names.map((name, i) => ({
        type: 'Feature', properties: { name },
        geometry: { type: 'Polygon', coordinates: [[[i, 0], [i + 1, 0], [i + 1, 1], [i, 1]]] },
      })),
    },
    data: names.map((name, i) => ({ name, v: i * 10 })),
    encoding: { key: { field: 'name' }, color: { field: 'v', ...color } },
    projection: 'identity',
    ...over,
  });
  const texts = (spec: ChoroplethSpec): string[] => {
    const surface = { marks: { ctx: fakeContext().ctx }, overlay: document.createElement('div'), width: 640, height: 400 } as unknown as Surface;
    drawChoropleth(surface, spec, resolveTheme('light'), { width: 640, height: 400 });
    return [...surface.overlay.children].map((el) => el.textContent ?? '');
  };

  it('explains regions without data, and only when there are some', () => {
    expect(texts(squares(['A', 'B', 'C']))).toEqual(['0', '20']);
    const partial = squares(['A', 'B', 'C']);
    expect(texts({ ...partial, data: partial.data!.slice(1) })).toEqual(['10', '20', 'No data']);
    expect(texts({ ...partial, legend: false })).toEqual([]);
    expect(texts({ ...partial, bins: [5, 15], legend: { title: 'Index' } })).toEqual(['Index', '5', '15']);
  });

  it('colors a text field by category with a legend naming each', () => {
    const parties = squares(['A', 'B', 'C'], { data: [{ name: 'A', v: 'Left' }, { name: 'B', v: 'Right' }] });
    expect(texts(parties)).toEqual(['Left', 'Right', 'No data']);
    const hit = findFeature(draw(parties).interaction!, 'B')!;
    expect(hit.content.rows[0]).toMatchObject({ label: 'v', value: 'Right' });
  });

  it('picks the region painted on top, even with the tooltip off', () => {
    const spec = squares(['Country', 'Enclave'], { tooltip: false });
    spec.geo.features[1].geometry = { type: 'Polygon', coordinates: [[[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]]] };
    const { interaction } = draw(spec);
    const { x, y, width, height } = interaction!.region;
    expect(interaction!.pick!(x + width / 2, y + height / 2)).toEqual({ kind: 'point', fields: ['name'], tuples: [['Enclave']] });
  });

  it('draws the usable features of a collection with malformed ones', () => {
    const spec = squares(['A', 'B']);
    (spec.geo.features as unknown[]).push(null, { type: 'Feature', geometry: { type: 'Polygon', coordinates: null } }, { type: 'Feature', geometry: { type: 'Polygon', coordinates: [null, [null, [1, 1]]] } });
    expect(report(spec).evidence?.data).toMatchObject({ representedRows: 2 });
  });

  it('insets the map and its title by the padding', () => {
    const { interaction } = draw(squares(['A', 'B'], { padding: { left: 100, right: 40, top: 30, bottom: 50 }, legend: false }));
    expect(interaction!.region).toEqual({ x: 100, y: 30, width: 500, height: 320 });
  });

  it('validates steps and the midpoint', () => {
    const paths = (over: object) => validateSpec({ ...squares(['A']), ...over } as ChoroplethSpec);
    expect(paths({ bins: 4, scheme: 'redblue', midpoint: 0 }).errors).toEqual([]);
    for (const bins of [1, 2.5, [], [5, 5], [3, 'x']]) expect(paths({ bins }).errors.map((e) => e.path)).toEqual(['bins']);
    expect(paths({ midpoint: 0 }).warnings.map((w) => w.path)).toContain('midpoint');
  });
});

describe('choropleth albers projection', () => {
  /** A lon/lat band with finely sampled edges, so curved parallels show. */
  const band = (id: string, lat0: number, lat1: number): GeoFeatureCollection['features'][number] => {
    const west = -125;
    const east = -67;
    const steps = 24;
    const south = Array.from({ length: steps + 1 }, (_, i): [number, number] => [west + ((east - west) * i) / steps, lat0]);
    const north = Array.from({ length: steps + 1 }, (_, i): [number, number] => [east - ((east - west) * i) / steps, lat1]);
    return { type: 'Feature', properties: { id }, geometry: { type: 'Polygon', coordinates: [[...south, ...north, south[0]]] } };
  };
  const bands: ChoroplethSpec = {
    type: 'choropleth',
    geo: { type: 'FeatureCollection', features: [band('north', 45, 49), band('south', 25, 29)] },
    data: [{ id: 'north', v: 1 }, { id: 'south', v: 2 }],
    encoding: { key: { field: 'id' }, color: { field: 'v' } },
    featureId: 'id',
    projection: 'albers',
  };

  /** Each filled region's screen x-extent and the y of its western and middle southern-edge vertices. */
  function regions(spec: ChoroplethSpec) {
    const out: Array<{ x0: number; x1: number; points: number[][] }> = [];
    let points: number[][] = [];
    const stub = createCanvasStub({
      width: 640,
      height: 400,
      measure: (text) => String(text).length * 6,
      onCall(name, args) {
        if (name === 'beginPath') points = [];
        if (name === 'moveTo' || name === 'lineTo') points.push([Number(args[0]), Number(args[1])]);
        if (name === 'fill' && points.length > 3) {
          const xs = points.map(([x]) => x);
          out.push({ x0: Math.min(...xs), x1: Math.max(...xs), points });
        }
      },
    });
    const surface = { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: 640, height: 400 } as unknown as Surface;
    drawChoropleth(surface, spec, resolveTheme('light'), { width: 640, height: 400 });
    return out;
  }

  it('validates and draws lon/lat features on an equal-area cone that narrows northward', () => {
    expect(validateSpec(bands).errors).toEqual([]);
    const [north, south] = regions(bands);
    expect(north.x1 - north.x0).toBeLessThan(south.x1 - south.x0);
    // Parallels are arcs around the cone's apex: the middle of the southern edge
    // sits lower on screen than its ends.
    const edge = south.points.slice(0, 25);
    expect(edge[12][1]).toBeGreaterThan(edge[0][1]);
    expect(edge[12][1]).toBeGreaterThan(edge[24][1]);
    // Equal area: the two bands' screen areas keep the ratio of their areas on the sphere.
    const area = (pts: number[][]) => Math.abs(pts.reduce((sum, [x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length];
      return sum + x * ny - nx * y;
    }, 0)) / 2;
    const rad = Math.PI / 180;
    const sphere = (lat0: number, lat1: number) => Math.sin(lat1 * rad) - Math.sin(lat0 * rad);
    expect(area(north.points) / area(south.points)).toBeCloseTo(sphere(45, 49) / sphere(25, 29), 2);
  });

  it('differs from the cylindrical projections, which keep every band the same width', () => {
    for (const projection of ['mercator', 'equirectangular'] as const) {
      const [north, south] = regions({ ...bands, projection });
      expect(north.x1 - north.x0).toBeCloseTo(south.x1 - south.x0, 6);
    }
  });
});
