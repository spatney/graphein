// @vitest-environment node
// Node environment: there is no `document`, so every draw here also proves the
// renderer is headless-safe (all text goes through the canvas path).
import { describe, expect, it } from 'vitest';
import { parseColor, rgbaToCss, sequential } from '../color';
import { EvidenceLedger } from '../render/evidence';
import { LabelLedger } from '../render/labelLedger';
import type { Surface } from '../render/surface';
import { renderToContext } from '../runtime/headless';
import { starterSpec } from '../spec/templates';
import type { BubbleMapSpec, GeoFeature } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { resolveTheme } from '../theme';
import type { Datum } from '../types';
import { createCanvasStub } from '../test/canvasStub';
import { drawBubbleMap } from './bubbleMap';
import type { RenderContext } from './index';
import { morphFrameOf } from './morphFrame';

interface Arc {
  x: number;
  y: number;
  r: number;
  fill?: string;
  fillAlpha?: number;
  stroke?: string;
  alpha: number;
}

const light = resolveTheme('light');

function draw(spec: BubbleMapSpec, options: { context?: RenderContext; width?: number; height?: number; theme?: 'light' | 'dark' } = {}) {
  const width = options.width ?? 640;
  const height = options.height ?? 400;
  const tokens = resolveTheme(options.theme ?? 'light');
  const arcs: Arc[] = [];
  const log: unknown[] = [];
  let open: Arc | null = null;
  const stub = createCanvasStub({
    width,
    height,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      log.push([name, ...args]);
      if (name === 'arc') open = { x: Number(args[0]), y: Number(args[1]), r: Number(args[2]), alpha: 1 };
      if (name === 'fill' && open) {
        open.fill = String(state.fillStyle);
        open.fillAlpha = Number(state.globalAlpha);
      }
      if (name === 'stroke' && open) {
        open.stroke = String(state.strokeStyle);
        open.alpha = Number(state.globalAlpha);
        arcs.push(open);
        open = null;
      }
    },
    onSet: (name, value) => log.push(['=', name, value]),
  });
  const evidence = new EvidenceLedger();
  evidence.reset({ width, height }, spec.data?.length ?? 0, tokens.color.background);
  const labels = new LabelLedger();
  const surface = {
    headless: true,
    width,
    height,
    dpr: 1,
    marks: { ctx: stub.ctx },
    interaction: { ctx: stub.ctx },
    labels,
    evidence,
  } as unknown as Surface;
  const interaction = drawBubbleMap(surface, spec, tokens, { width, height }, options.context) ?? null;
  return { arcs, log, texts: stub.texts, interaction, evidence: evidence.snapshot(), labels, frame: morphFrameOf<Array<{ key: string }>>(surface, 'bubbleMap') };
}

const cities: Datum[] = [
  { city: 'Seattle', lon: -122.33, lat: 47.61, customers: 120, tier: 'B', score: 2 },
  { city: 'Chicago', lon: -87.63, lat: 41.88, customers: 260, tier: 'A', score: 5 },
  { city: 'New York', lon: -74.01, lat: 40.71, customers: 410, tier: 'A', score: 9 },
  { city: 'Austin', lon: -97.74, lat: 30.27, customers: 180, tier: 'B', score: 4 },
];

const spec = (overrides: Partial<BubbleMapSpec> = {}): BubbleMapSpec => ({
  type: 'bubbleMap',
  data: cities,
  encoding: {
    longitude: { field: 'lon' },
    latitude: { field: 'lat' },
    size: { field: 'customers' },
    label: { field: 'city' },
  },
  legend: false,
  ...overrides,
});

const box = (id: string, lon0: number, lat0: number, lon1: number, lat1: number): GeoFeature => ({
  type: 'Feature',
  properties: { id },
  geometry: { type: 'Polygon', coordinates: [[[lon0, lat0], [lon1, lat0], [lon1, lat1], [lon0, lat1], [lon0, lat0]]] },
});

const byLabel = (result: ReturnType<typeof draw>, title: string) => {
  const region = result.interaction!.region;
  for (let x = region.x; x <= region.x + region.width; x += 2) {
    for (let y = region.y; y <= region.y + region.height; y += 2) {
      const hit = result.interaction!.hitTest(x, y);
      if (hit?.content.title === title) return { x, y, hit };
    }
  }
  return null;
};

describe('drawBubbleMap', () => {
  it('renders the starter: one visible point per city, every row represented', () => {
    const starter = starterSpec('bubbleMap') as BubbleMapSpec;
    expect(validateSpec(starter).valid).toBe(true);
    const { arcs, evidence } = draw({ ...starter, legend: false });
    expect(arcs).toHaveLength(4);
    expect(evidence.coverage.marks).toBe('complete');
    expect(evidence.marks.byKind.point).toEqual({ drawn: 4, visible: 4 });
    expect(evidence.data).toMatchObject({ inputRows: 4, representedRows: 4, omittedRows: 0 });
  });

  it('scales bubble area with size: the largest gets maxRadius, zero is a small dot', () => {
    const { arcs } = draw(spec({
      data: [{ lon: 0, lat: 0, v: 100 }, { lon: 10, lat: 10, v: 25 }, { lon: 20, lat: 5, v: 0 }],
      encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' }, size: { field: 'v' } },
      maxRadius: 20,
    }));
    // Painted largest first so smaller bubbles stay on top.
    expect(arcs.map((a) => a.r)).toEqual([20, 10, 2]);
  });

  it('defaults the largest radius to ~6% of the map, clamped, and draws equal dots without size', () => {
    expect(Math.max(...draw(spec()).arcs.map((a) => a.r))).toBeCloseTo(24, 6);
    expect(Math.max(...draw(spec(), { width: 2000, height: 1600 }).arcs.map((a) => a.r))).toBe(40);
    expect(Math.max(...draw(spec(), { width: 120, height: 50 }).arcs.map((a) => a.r))).toBe(4);
    const dots = draw(spec({ encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' } } })).arcs;
    expect(new Set(dots.map((a) => a.r))).toEqual(new Set([4.8]));
    expect(new Set(draw(spec({ encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' } }, maxRadius: 9 })).arcs.map((a) => a.r))).toEqual(new Set([9]));
  });

  it('skips and counts rows it cannot place, and marks negative sizes with a hollow ring', () => {
    const data: Datum[] = [
      { lon: 10, lat: 10, v: 5 },
      { lon: 200, lat: 10, v: 5 },
      { lon: 10, lat: -95, v: 5 },
      { lon: Number.NaN, lat: 0, v: 5 },
      { lon: 'abc', lat: 0, v: 5 },
      { lon: null, lat: 0, v: 5 },
      { lon: true, lat: 0, v: 5 },
      { lon: 0, lat: 0, v: 'n/a' },
      { lon: 0, lat: 0, v: null },
      { lon: 0, lat: 0, v: '1e309' },
      { lon: '20', lat: '5', v: '2' },
      { lon: 30, lat: -10, v: -4 },
    ];
    const result = draw(spec({ data, encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' }, size: { field: 'v' } } }));
    expect(result.evidence.data).toMatchObject({ inputRows: 12, representedRows: 3, omittedRows: 9 });
    expect(result.evidence.marks.byKind.point).toEqual({ drawn: 3, visible: 3 });
    const ring = result.arcs.find((a) => a.fill === undefined)!;
    expect(ring.r).toBe(3);
    expect(result.arcs.filter((a) => a.fill !== undefined)).toHaveLength(2);
    // 'identity' coordinates are planar, so any finite pair is placeable.
    const planar = draw(spec({ data: [{ lon: 500, lat: -900, v: 1 }, { lon: 10, lat: 10, v: 1 }], projection: 'identity', encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' }, size: { field: 'v' } } }));
    expect(planar.evidence.data).toMatchObject({ representedRows: 2, omittedRows: 0 });
  });

  it('fits the bubbles themselves when there is no basemap, inset so the largest stays whole', () => {
    const { arcs } = draw(spec({
      projection: 'equirectangular',
      data: [{ lon: -50, lat: 0, v: 1 }, { lon: 50, lat: 0, v: 1 }],
      encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' }, size: { field: 'v' } },
    }));
    const xs = arcs.map((a) => a.x).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(25, 6);
    expect(xs[1]).toBeCloseTo(615, 6);
    expect(arcs[0].y).toBeCloseTo(200, 6);
    for (const a of arcs) expect(a.x - a.r).toBeGreaterThanOrEqual(0);
    const lone = draw(spec({ data: [cities[0]] })).arcs;
    expect(lone).toHaveLength(1);
    expect(lone[0].x).toBeCloseTo(320, 6);
    expect(lone[0].y).toBeCloseTo(200, 6);
  });

  it('fits the basemap so the map stays put as data changes, and omits bubbles off the map', () => {
    const geo = { type: 'FeatureCollection' as const, features: [box('land', -10, -10, 10, 10)] };
    const enc = { longitude: { field: 'lon' }, latitude: { field: 'lat' } };
    const a = draw(spec({ geo, projection: 'equirectangular', encoding: enc, data: [{ lon: 10, lat: 10 }, { lon: 0, lat: 0 }] }));
    const b = draw(spec({ geo, projection: 'equirectangular', encoding: enc, data: [{ lon: 10, lat: 10 }, { lon: 5, lat: -5 }, { lon: 120, lat: 0 }] }));
    const corner = (r: ReturnType<typeof draw>) => r.arcs.reduce((best, arc) => (arc.x + -arc.y > best.x - best.y ? arc : best));
    expect(corner(b).x).toBeCloseTo(corner(a).x, 9);
    expect(corner(b).y).toBeCloseTo(corner(a).y, 9);
    expect(b.evidence.data).toMatchObject({ inputRows: 3, representedRows: 2, omittedRows: 1 });
    // The land is painted (soft fill) beneath the bubbles.
    expect(b.log.findIndex((call) => (call as unknown[])[0] === 'fill')).toBeLessThan(b.log.findIndex((call) => (call as unknown[])[0] === 'arc'));
  });

  it('projects with an Albers cone: parallels sag into a smile and the map narrows northward', () => {
    const geo = { type: 'FeatureCollection' as const, features: [box('us', -125, 25, -67, 49)] };
    const corners = [[-125, 49], [-67, 49], [-125, 25], [-67, 25], [-96, 49]].map(([lon, lat]) => ({ lon, lat }));
    const { frame } = draw(spec({ geo, projection: 'albers', data: corners, encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' } } }), { width: 800, height: 500 });
    const at = (lon: number, lat: number) => (frame as unknown as Array<{ key: string; x: number; y: number }>).find((m) => m.key === `p\u0000${lon},${lat}`)!;
    const nw = at(-125, 49);
    const ne = at(-67, 49);
    const sw = at(-125, 25);
    const se = at(-67, 25);
    const top = at(-96, 49);
    expect(ne.x - nw.x).toBeLessThan(se.x - sw.x);
    // Screen y grows downward: the middle of the 49th parallel sits lower than its ends.
    expect(top.y).toBeGreaterThan(nw.y);
    expect(top.y).toBeGreaterThan(ne.y);
    // Symmetric about the central meridian.
    expect(nw.y).toBeCloseTo(ne.y, 6);
    expect(top.x).toBeCloseTo((nw.x + ne.x) / 2, 6);
  });

  it('colors numeric fields along the scheme and categorical fields from the palette', () => {
    const numeric = draw(spec({ encoding: { ...spec().encoding, color: { field: 'score' } }, scheme: 'blues', legend: true }));
    const ramp = sequential('blues');
    const fills = new Set(numeric.arcs.map((a) => a.fill));
    expect(fills.has(rgbaToCss(ramp(0)))).toBe(true);
    expect(fills.has(rgbaToCss(ramp(1)))).toBe(true);
    expect(numeric.texts).toEqual(expect.arrayContaining(['2', '9']));
    const categorical = draw(spec({ encoding: { ...spec().encoding, color: { field: 'tier' } }, palette: ['#ff0000', '#0000ff'], legend: true }));
    // The first four arcs are the bubbles (the size key's circles follow them).
    expect(new Set(categorical.arcs.slice(0, 4).map((a) => a.fill))).toEqual(new Set([rgbaToCss(parseColor('#ff0000')!), rgbaToCss(parseColor('#0000ff')!)]));
    expect(categorical.texts).toEqual(expect.arrayContaining(['B', 'A']));
  });

  it('outlines pale bubbles in their own deepened hue so the report can identify them', () => {
    const paleSpec = spec({ encoding: { ...spec().encoding, color: { field: 'score' } }, scheme: 'teal' });
    const { arcs } = draw(paleSpec);
    const palest = arcs.find((a) => a.fill === rgbaToCss(sequential('teal')(0)))!;
    expect(palest.stroke).not.toBe(light.color.background);
    const report = renderToContext({ marks: createCanvasStub({ measure: (t) => String(t).length * 6 }).ctx, width: 640, height: 400 }, paleSpec);
    expect(report.diagnostics.map((d) => d.code)).not.toContain('low-contrast-mark');
    expect(report.evidence?.colors.samples.some((s) => s.boundary != null)).toBe(true);
  });

  it('dims bubbles outside the highlight', () => {
    const { arcs, evidence } = draw(spec(), { context: { emphasis: { match: (row) => row.city === 'Chicago', dim: 0.25 } } });
    expect(arcs.filter((a) => a.alpha === 1)).toHaveLength(1);
    expect(arcs.filter((a) => a.alpha === 0.25)).toHaveLength(3);
    expect(arcs.find((a) => a.alpha === 1)!.fillAlpha).toBeCloseTo(0.7, 9);
    expect(evidence.colors.samples.filter((s) => s.intentionalDim).length).toBeGreaterThan(0);
  });

  it('hovers the topmost (smallest) bubble, then the nearest within a few pixels', () => {
    const data = [
      { city: 'Big', lon: 0, lat: 0, customers: 400 },
      { city: 'Small', lon: 0, lat: 0, customers: 4 },
      { city: 'Far', lon: 40, lat: 20, customers: 100 },
    ];
    const result = draw(spec({ data, projection: 'equirectangular', maxRadius: 30 }));
    const big = result.arcs.find((a) => a.r === 30)!;
    const top = result.interaction!.hitTest(big.x, big.y)!;
    expect(top.content.title).toBe('Small');
    expect(result.interaction!.hitTest(big.x + 20, big.y)!.content.title).toBe('Big');
    expect(result.interaction!.hitTest(big.x + 34, big.y)!.content.title).toBe('Big');
    expect(result.interaction!.hitTest(big.x + 45, big.y)).toBeNull();
    expect(top.content.rows).toEqual([
      { swatch: expect.any(String), label: 'customers', value: '4' },
      { label: 'Location', value: '0°, 0°', muted: true },
    ]);
  });

  it('finds the same bubble as a search over every one, however many there are', () => {
    let seed = 7;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const data = Array.from({ length: 600 }, (_, i) => ({ city: `c${i}`, lon: random() * 300 - 150, lat: random() * 120 - 60, customers: random() ** 6 * 500 }));
    const { arcs, interaction } = draw(spec({ data, projection: 'equirectangular' }));
    const { x: x0, y: y0, width, height } = interaction!.region;
    let hits = 0;
    for (let i = 0; i < 400; i += 1) {
      const [x, y] = [x0 + random() * width, y0 + random() * height];
      const gaps = arcs.map((a) => Math.hypot(x - a.x, y - a.y) - a.r);
      const nearest = Math.min(...gaps);
      const expected = gaps.some((gap) => gap <= 0) ? gaps.map((gap) => gap <= 0).lastIndexOf(true) : nearest <= 6 ? gaps.indexOf(nearest) : -1;
      const hover = interaction!.hitTest(x, y);
      expect(hover && [hover.anchorX, hover.anchorY]).toEqual(expected < 0 ? null : [arcs[expected].x, arcs[expected].y]);
      if (expected >= 0) hits += 1;
    }
    expect(hits).toBeGreaterThan(100);
  });

  it('pins the color ramp and the bubble scale to their channel domains', () => {
    const teal = sequential('teal');
    const base = spec({ encoding: { ...spec().encoding, color: { field: 'score', scale: { domain: [0, 18] } }, size: { field: 'customers', scale: { domain: [0, 1640] } } }, maxRadius: 20 });
    const { arcs } = draw(base);
    // New York: 410 of 1640 customers is a quarter of the area, and 9 of 18 the middle of the ramp.
    expect(arcs[0].r).toBeCloseTo(10, 9);
    expect(arcs[0].fill).toBe(rgbaToCss(teal(0.5)));
  });

  it('keeps category colors when a cross-filter removes the first ones', () => {
    const tiers = spec({ encoding: { ...spec().encoding, color: { field: 'tier' } }, palette: ['#ff0000', '#0000ff'] });
    const onlyA = { ...tiers, data: cities.filter((row) => row.tier === 'A') };
    expect(new Set(draw(onlyA, { context: { sourceData: cities } }).arcs.map((a) => a.fill))).toEqual(new Set(['rgb(0, 0, 255)']));
  });

  it('builds tooltips from the encoded fields, with coordinates as degrees', () => {
    const result = draw(spec({ encoding: { ...spec().encoding, color: { field: 'tier', title: 'Tier' }, size: { field: 'customers', title: 'Customers', format: ',' } } }));
    const hit = byLabel(result, 'Seattle')!.hit;
    expect(hit.content.rows).toEqual([
      { swatch: expect.any(String), label: 'Customers', value: '120' },
      { label: 'Tier', value: 'B' },
      { label: 'Location', value: '47.61°N, 122.33°W', muted: true },
    ]);
    const unnamed = draw(spec({ encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' } } }));
    const center = unnamed.arcs[0];
    expect(unnamed.interaction!.hitTest(center.x, center.y)!.content).toEqual({
      rows: [{ swatch: expect.any(String), label: 'Location', value: expect.stringMatching(/°N, .*°W$/) }],
    });
  });

  it('publishes point selections on the label field, else on the coordinates', () => {
    const named = draw(spec());
    const seattle = byLabel(named, 'Seattle')!;
    expect(named.interaction!.pick!(seattle.x, seattle.y)).toEqual({ kind: 'point', fields: ['city'], tuples: [['Seattle']] });
    const unnamed = draw(spec({ data: [{ lon: '-122.33', lat: 47.61 }], encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' } } }));
    const arc = unnamed.arcs[0];
    expect(unnamed.interaction!.pick!(arc.x, arc.y)).toEqual({ kind: 'point', fields: ['lon', 'lat'], tuples: [['-122.33', 47.61]] });
    expect(unnamed.interaction!.pick!(0, 0)).toBeNull();
  });

  it('focuses the hovered bubble: a veil with it cut out, then a halo and ink ring', () => {
    const result = draw(spec());
    const hit = byLabel(result, 'Chicago')!.hit;
    const calls: string[] = [];
    const ictx = createCanvasStub({ onCall: (name, args) => calls.push(name === 'fill' ? `fill:${String(args[0])}` : name) }).ctx;
    hit.paint!(ictx, { focus: 1, glide: 1 });
    expect(calls).toContain('fill:evenodd');
    expect(calls.filter((name) => name === 'stroke')).toHaveLength(2);
    const sketchCalls: string[] = [];
    byLabel(draw(spec({ sketch: true })), 'Chicago')!.hit.paint!(createCanvasStub({ onCall: (name) => sketchCalls.push(name) }).ctx, { focus: 1, glide: 1 });
    expect(sketchCalls).not.toContain('fill');
  });

  it('pops bubbles in on entrance, west to east, and lands exactly on the static frame', () => {
    const still = draw(spec());
    expect(draw(spec(), { context: { entranceProgress: 0 } }).arcs).toHaveLength(0);
    const mid = draw(spec(), { context: { entranceProgress: 0.5 } });
    const radius = (r: ReturnType<typeof draw>, city: string) => {
      const target = still.arcs[still.frame!.findIndex((m) => m.key === `l\u0000${city}`)];
      return r.arcs.find((a) => Math.abs(a.x - target.x) < 1e-9 && Math.abs(a.y - target.y) < 1e-9)?.r ?? 0;
    };
    const full = (city: string) => radius(still, city);
    expect(radius(mid, 'Seattle') / full('Seattle')).toBeGreaterThan(radius(mid, 'New York') / full('New York'));
    expect(draw(spec(), { context: { entranceProgress: 1 } }).log).toEqual(still.log);
    expect(draw(spec(), { context: {} }).log).toEqual(still.log);
  });

  it('labels the largest bubbles where they fit, and records the ones left out', () => {
    const unlabeled = draw(spec());
    expect(unlabeled.texts).not.toContain('New York');
    const labeled = draw(spec({ labels: true }));
    expect(labeled.texts).toEqual(expect.arrayContaining(['New York', 'Chicago', 'Seattle', 'Austin']));
    expect(labeled.labels.byRole('data-label').map((l) => l.text).sort()).toEqual(['Austin', 'Chicago', 'New York', 'Seattle']);
    const crowded = draw(spec({
      labels: true,
      data: Array.from({ length: 30 }, (_, i) => ({ city: `City ${i}`, lon: (i % 6) * 0.2, lat: Math.floor(i / 6) * 0.2, customers: 10 + i })),
    }), { width: 320, height: 220 });
    const omitted = crowded.labels.suppressed.reduce((n, s) => n + s.count, 0);
    expect(omitted).toBeGreaterThan(0);
    expect(crowded.labels.suppressed.every((s) => s.role === 'data-label' && !s.required)).toBe(true);
    expect(crowded.labels.byRole('data-label').length + omitted).toBe(30);
  });

  it('keys a size legend to the map scale when there is room', () => {
    const big = draw(spec({ legend: true, data: cities.map((c) => ({ ...c, customers: Number(c.customers) * 1000 })) }), { width: 820, height: 460 });
    expect(big.texts).toEqual(expect.arrayContaining(['customers', '400k', '100k']));
    const small = draw(spec({ legend: true }), { width: 240, height: 160 });
    expect(small.texts).not.toContain('customers');
  });

  it('draws hand-drawn bubbles and basemap in sketch mode', () => {
    const geo = { type: 'FeatureCollection' as const, features: [box('land', -130, 20, -60, 55)] };
    const { log, arcs, evidence } = draw(spec({ geo, sketch: true }));
    const names = log.map((call) => (call as unknown[])[0]);
    expect(names).toContain('quadraticCurveTo');
    expect(names).toContain('bezierCurveTo');
    expect(arcs).toHaveLength(0);
    expect(evidence.marks.byKind.point).toEqual({ drawn: 4, visible: 4 });
  });

  it('says so when there is no data, still drawing a basemap, and stashes nothing to morph from', () => {
    const empty = draw(spec({ data: [] }));
    expect(empty.texts).toContain('No data');
    expect(empty.frame).toEqual([]);
    expect(empty.evidence.marks.drawn).toBe(0);
    const geo = { type: 'FeatureCollection' as const, features: [box('land', -10, -10, 10, 10)] };
    const unusable = draw(spec({ geo, data: [{ city: 'X', lon: 'a', lat: 'b', customers: 1 }] }));
    expect(unusable.texts).toContain('No data');
    expect(unusable.log.some((call) => (call as unknown[])[0] === 'fill')).toBe(true);
    expect(unusable.evidence.data).toMatchObject({ inputRows: 1, representedRows: 0, omittedRows: 1 });
  });

  it('insets the map by spec.padding', () => {
    const plain = draw(spec());
    const padded = draw(spec({ padding: { left: 200 } }));
    expect(Math.min(...padded.arcs.map((a) => a.x - a.r))).toBeGreaterThanOrEqual(200);
    expect(Math.min(...plain.arcs.map((a) => a.x - a.r))).toBeLessThan(200);
  });

  it('raises no warnings for ordinary maps in either theme', () => {
    for (const theme of ['light', 'dark'] as const) {
      for (const extra of [{}, { labels: true }, { encoding: { ...spec().encoding, color: { field: 'score' } } }, { encoding: { ...spec().encoding, color: { field: 'tier' } } }]) {
        const report = renderToContext({ marks: createCanvasStub({ measure: (t) => String(t).length * 6 }).ctx, width: 640, height: 400 }, { ...spec(extra), legend: true, theme, title: 'Customers' } as BubbleMapSpec);
        expect(report.diagnostics.filter((d) => d.severity !== 'info'), `${theme} ${JSON.stringify(extra)}`).toEqual([]);
      }
    }
  });

  it('ignores a corrupt basemap vertex instead of hanging or dragging the fit', () => {
    const corrupt: BubbleMapSpec = {
      type: 'bubbleMap',
      geo: {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1e20, 0], [10, 10], [0, 10], [0, 0]]] } }],
      },
      data: [{ lon: 5, lat: 5, s: 1 }],
      encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' }, size: { field: 's' } },
    };
    expect(validateSpec(corrupt).errors).toEqual([]);
    const started = Date.now();
    const report = renderToContext({ marks: createCanvasStub().ctx, width: 640, height: 400 }, corrupt);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(report.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(report.evidence?.data).toMatchObject({ representedRows: 1, omittedRows: 0 });
    // The rest of the ring still draws as the basemap (rather than collapsing the fit).
    const { log } = draw(corrupt);
    expect(log.some((call) => Array.isArray(call) && call[0] === 'fill' && call[1] === 'evenodd')).toBe(true);
  });
});
