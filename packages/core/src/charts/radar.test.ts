// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChartSpec, RadarSpec } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { starterSpec } from '../spec/templates';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { boxesOverlap, LabelLedger } from '../render/labelLedger';
import { EvidenceLedger } from '../render/evidence';
import { renderToContext } from '../runtime/headless';
import type { InteractionModel } from '../interaction/types';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawRadar, planRingLabels, RING_MARKER_CLEARANCE } from './radar';
import { morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Vertex {
  key: string;
  angle: number;
  r: number;
  present: number;
  mark: number;
  emph: number;
}

interface Shape {
  key: string;
  cx: number;
  cy: number;
  emph: number;
  alpha: number;
  vertices: Vertex[];
}

const tokens = resolveTheme('light');
const SIZE = { width: 640, height: 400 };

const radar = (data: Array<Record<string, unknown>>, over: Partial<RadarSpec> = {}): RadarSpec => ({
  type: 'radar',
  data,
  encoding: { category: { field: 'axis' }, value: { field: 'score' }, series: { field: 'team' } },
  ...over,
});

const AXES = ['Speed', 'Power', 'Range', 'Grip'];
const grid = (a: Array<number | null>, b: Array<number | null>): Array<Record<string, unknown>> =>
  AXES.flatMap((axis, i) => [{ axis, team: 'A', score: a[i] }, { axis, team: 'B', score: b[i] }]);
const BASE = grid([8, 5, 7, 6], [6, 9, 4, 7]);

function draw(spec: RadarSpec, context?: RenderContext, size = SIZE) {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const evidence = new EvidenceLedger();
  evidence.reset(size, spec.data?.length ?? 0, tokens.color.background);
  const surface = {
    marks: { ctx: stub.ctx }, overlay: document.createElement('div'), labels: new LabelLedger(),
    evidence, width: size.width, height: size.height,
  } as unknown as Surface;
  const model = (drawRadar(surface, spec, tokens, size, context) ?? null) as InteractionModel | null;
  return { stub, surface, model, evidence: evidence.snapshot(), shapes: morphFrameOf<Shape[]>(surface, 'radar') ?? [] };
}

const pointOf = (shape: Shape, v: Vertex) => ({ x: shape.cx + v.r * Math.sin(v.angle), y: shape.cy - v.r * Math.cos(v.angle) });
const texts = (surface: Surface): string[] => [...surface.overlay.querySelectorAll('div')].map((el) => el.textContent ?? '');
const categoryLabels = (surface: Surface) => surface.labels.records.filter((r) => r.path === '/encoding/category');

describe('validateSpec — radar', () => {
  it('accepts the starter and a fully configured radar', () => {
    expect(validateSpec(starterSpec('radar')).errors).toEqual([]);
    expect(validateSpec(radar(BASE, { min: 0, max: 10, levels: 5, grid: 'circle', fill: false, points: false, format: '.1f' })).errors).toEqual([]);
  });

  it('rejects invalid options', () => {
    const paths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);
    expect(paths(radar(BASE, { grid: 'hex' as never }))).toContain('grid');
    expect(paths(radar(BASE, { levels: 0 }))).toContain('levels');
    expect(paths(radar(BASE, { min: 5, max: 5 }))).toContain('max');
    expect(paths(radar(BASE, { format: 5 as never }))).toContain('format');
    expect(paths(radar(BASE, { format: {} as never }))).toContain('format');
  });
});

describe('drawRadar — marks', () => {
  it('draws one closed polygon per series with a marker at every vertex', () => {
    const { evidence, shapes } = draw(radar(BASE));
    expect(evidence.marks.byKind['area-region']).toEqual({ drawn: 2, visible: 2 });
    expect(evidence.marks.byKind.point).toEqual({ drawn: 8, visible: 8 });
    expect(evidence.marks.segments).toBe(8);
    expect(evidence.data).toMatchObject({ representedRows: 8, omittedRows: 0, representation: 'rows' });
    expect(shapes.map((s) => s.key)).toEqual(['A', 'B']);
    expect(shapes[0].vertices.map((v) => v.key)).toEqual(AXES);
    expect(shapes[0].vertices.map((v) => v.angle)).toEqual([0, Math.PI / 2, Math.PI, Math.PI * 1.5]);
  });

  it('scales radius from the center value to the rim', () => {
    const { shapes } = draw(radar(BASE, { min: 0, max: 10 }));
    const rim = shapes[0].vertices[0].r / 0.8;
    expect(shapes[0].vertices.map((v) => v.r / rim)).toEqual([0.8, 0.5, 0.7, 0.6].map((f) => expect.closeTo(f, 6)));
    const clamped = draw(radar(grid([20, -5, 7, 6], [6, 9, 4, 7]), { min: 0, max: 10 })).shapes[0];
    expect(clamped.vertices[0].r).toBeCloseTo(rim);
    expect(clamped.vertices[1].r).toBe(0);
  });

  it('draws outlines alone when fill is off and no markers when points are off', () => {
    const { evidence } = draw(radar(BASE, { fill: false, points: false }));
    expect(evidence.marks.byKind['area-region']).toBeUndefined();
    expect(evidence.marks.byKind['line-run']).toEqual({ drawn: 2, visible: 2 });
    expect(evidence.marks.byKind.point).toBeUndefined();
  });

  it('breaks the outline at a missing spoke and drops that series wash', () => {
    const { evidence, shapes } = draw(radar(grid([8, 5, 7, 6], [6, null, 4, 7])));
    expect(evidence.marks.byKind['area-region']?.drawn).toBe(1);
    expect(evidence.marks.byKind['line-run']?.drawn).toBe(1);
    expect(evidence.marks.segments).toBe(4 + 2);
    expect(evidence.marks.byKind.point?.drawn).toBe(7);
    expect(evidence.data).toMatchObject({ representedRows: 7, omittedRows: 1 });
    expect(shapes[1].vertices.map((v) => v.present)).toEqual([1, 0, 1, 1]);
  });

  it('keeps an isolated value visible as a marker even without points', () => {
    const { evidence } = draw(radar(grid([8, 5, 7, 6], [6, null, 4, null]), { points: false }));
    expect(evidence.marks.byKind.point?.drawn).toBe(2);
    expect(evidence.marks.byKind['line-run']).toBeUndefined();
  });

  it('degrades to a dot for one spoke and a line for two', () => {
    const one = draw(radar([{ axis: 'Only', team: 'A', score: 3 }]));
    expect(one.evidence.marks.byKind.point?.drawn).toBe(1);
    expect(one.evidence.marks.segments).toBe(0);
    const two = draw(radar(BASE.filter((r) => r.axis === 'Speed' || r.axis === 'Power')));
    expect(two.evidence.marks.byKind['line-run']?.drawn).toBe(2);
    expect(two.evidence.marks.byKind['area-region']).toBeUndefined();
    expect(two.evidence.marks.segments).toBe(2);
  });

  it('draws circular rings on request', () => {
    const arcs = (spec: RadarSpec) => draw(spec).stub.methodCalls('arc');
    expect(arcs(radar(BASE, { grid: 'circle', points: false }))).toBeGreaterThan(arcs(radar(BASE, { points: false })));
  });

  it('draws hand-drawn marks when sketched', () => {
    const { stub, evidence } = draw(radar(BASE, { sketch: true }));
    expect(stub.methodCalls('bezierCurveTo')).toBeGreaterThan(0);
    expect(evidence.marks.byKind['area-region']?.drawn).toBe(2);
  });

  it('says so, and draws no marks, without data or usable values', () => {
    const empty = draw(radar([]));
    expect(texts(empty.surface)).toContain('No data');
    expect(empty.evidence.marks.drawn).toBe(0);
    expect(empty.shapes).toEqual([]);
    const unusable = draw(radar(grid(['x', 'y', null, 'z'] as never, [null, null, null, null])));
    expect(texts(unusable.surface)).toContain('No values');
    expect(unusable.evidence.marks.visible).toBe(0);
  });
});

describe('drawRadar — labels', () => {
  it('places every category label outside the rim, inside the canvas, without collisions', () => {
    const { surface, shapes } = draw(radar(BASE));
    const labels = categoryLabels(surface);
    expect(labels.map((l) => l.text)).toEqual(AXES);
    const { cx, cy } = shapes[0];
    const rim = Math.max(...shapes.flatMap((s) => s.vertices.map((v) => v.r)));
    for (const l of labels) {
      expect(l.box.x).toBeGreaterThanOrEqual(0);
      expect(l.box.y).toBeGreaterThanOrEqual(0);
      expect(l.box.x + l.box.width).toBeLessThanOrEqual(SIZE.width);
      expect(l.box.y + l.box.height).toBeLessThanOrEqual(SIZE.height);
      const nx = Math.max(l.box.x, Math.min(cx, l.box.x + l.box.width));
      const ny = Math.max(l.box.y, Math.min(cy, l.box.y + l.box.height));
      expect(Math.hypot(nx - cx, ny - cy)).toBeGreaterThan(rim);
    }
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) expect(boxesOverlap(labels[i].box, labels[j].box)).toBe(false);
    }
  });

  it('thins crowded labels in a small card and discloses each omission', () => {
    const data = Array.from({ length: 30 }, (_, i) => ({ axis: `Category ${i}`, team: 'A', score: (i % 7) + 1 }));
    const size = { width: 240, height: 160 };
    const { surface } = draw(radar(data), undefined, size);
    const labels = categoryLabels(surface);
    const omitted = surface.labels.suppressed.find((s) => s.path === '/encoding/category');
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.length + (omitted?.count ?? 0)).toBe(30);
    expect(omitted).toMatchObject({ role: 'axis-label', required: true });
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) expect(boxesOverlap(labels[i].box, labels[j].box)).toBe(false);
    }
  });

  it('ellipsizes long names to the room beside the radar', () => {
    const long = BASE.map((r) => ({ ...r, axis: `${r.axis} — an exceptionally long attribute name for a spoke` }));
    const { surface } = draw(radar(long));
    const labels = categoryLabels(surface);
    expect(labels.some((l) => l.truncated)).toBe(true);
    for (const l of labels) expect(l.box.x + l.box.width).toBeLessThanOrEqual(SIZE.width + 0.5);
  });

  it('labels the rings along the 12 o’clock spoke with the value format', () => {
    const { surface } = draw(radar(BASE, { min: 0, max: 10, format: '.1f' }));
    expect(texts(surface)).toEqual(expect.arrayContaining(['2.5', '5.0', '7.5', '10.0']));
    const tiny = draw(radar(BASE, { format: '.1f' }), undefined, { width: 200, height: 140 });
    expect(texts(tiny.surface)).not.toContain('10.0');
    expect(tiny.surface.labels.suppressed.some((s) => s.path === '/levels' && !s.required)).toBe(true);
  });

  it('shows a legend for multiple series only, honoring legend: false', () => {
    const legend = (spec: RadarSpec) => draw(spec).surface.labels.records.filter((r) => r.role === 'legend').map((r) => r.text);
    expect(legend(radar(BASE))).toEqual(['A', 'B']);
    expect(legend(radar(BASE, { legend: false }))).toEqual([]);
    expect(legend(radar(BASE.filter((r) => r.team === 'A')))).toEqual([]);
  });
});

describe('drawRadar — highlight and interaction', () => {
  it('dims series outside a highlight', () => {
    const { stub, shapes } = draw(radar(BASE), { emphasis: { match: (row) => row.team === 'A', dim: 0.2 } });
    expect(shapes.map((s) => s.emph)).toEqual([1, 0.2]);
    expect(stub.alphas()).toContain(0.2);
  });

  it('keeps the matching vertices of a partial highlight vivid on a receded outline', () => {
    const { shapes } = draw(radar(BASE, { points: false }), { emphasis: { match: (row) => row.axis === 'Power', dim: 0.25 } });
    for (const shape of shapes) {
      expect(shape.emph).toBe(0.25);
      expect(shape.vertices.map((v) => [v.emph, v.mark])).toEqual([[0.25, 0], [1, 1], [0.25, 0], [0.25, 0]]);
    }
  });

  it('hit-tests the nearest polygon and spoke, listing every series at that spoke', () => {
    const { model, shapes } = draw(radar(BASE));
    const target = pointOf(shapes[1], shapes[1].vertices[1]);
    const hover = model!.hitTest(target.x + 2, target.y + 1)!;
    expect(hover.content.title).toBe('Power');
    expect(hover.content.rows).toEqual([
      { swatch: expect.any(String), label: 'A', value: '5' },
      { swatch: expect.any(String), label: 'B', value: '9', strong: true },
    ]);
    expect(hover.anchorX).toBeCloseTo(target.x);
    expect(model!.hitTest(1, 1)).toBeNull();
    expect(model!.pick!(target.x, target.y)).toEqual({ kind: 'point', fields: ['team'], tuples: [['B']] });
    expect(model!.pick!(1, 1)).toBeNull();
  });

  it('shows a missing value as a dash and picks the spoke when there is no series channel', () => {
    const spec = radar(grid([8, null, 7, 6], [6, 9, 4, 7]));
    const { model, shapes } = draw(spec);
    const p = pointOf(shapes[1], shapes[1].vertices[1]);
    expect(model!.hitTest(p.x, p.y)!.content.rows[0]).toMatchObject({ label: 'A', value: '—', muted: true });
    const single = draw({ ...radar(BASE.filter((r) => r.team === 'A')), encoding: { category: { field: 'axis' }, value: { field: 'score', title: 'Score' } } });
    const q = pointOf(single.shapes[0], single.shapes[0].vertices[2]);
    expect(single.model!.hitTest(q.x, q.y)!.content.rows).toEqual([{ swatch: expect.any(String), label: 'Score', value: '7' }]);
    expect(single.model!.pick!(q.x, q.y)).toEqual({ kind: 'point', fields: ['axis'], tuples: [['Range']] });
  });

  it('turns hover off with tooltip: false but keeps picking', () => {
    const { model, shapes } = draw(radar(BASE, { tooltip: false }));
    const p = pointOf(shapes[0], shapes[0].vertices[0]);
    expect(model!.hitTest(p.x, p.y)).toBeNull();
    expect(model!.pick!(p.x, p.y)).toEqual({ kind: 'point', fields: ['team'], tuples: [['A']] });
  });

  it('focuses the hovered polygon behind a veil, or only marks the spoke when sketched', () => {
    const focusCalls = (spec: RadarSpec) => {
      const { model, shapes } = draw(spec);
      const p = pointOf(shapes[0], shapes[0].vertices[0]);
      const hover = model!.hitTest(p.x, p.y)!;
      const ictx = createCanvasStub();
      hover.paint!(ictx.ctx, { focus: 1, glide: 1 });
      return ictx;
    };
    const focused = focusCalls(radar(BASE));
    expect(focused.methodCalls('fillRect')).toBe(1);
    expect(focused.methodCalls('stroke')).toBeGreaterThan(1);
    const sketched = focusCalls(radar(BASE, { sketch: true }));
    expect(sketched.methodCalls('fillRect')).toBe(0);
    expect(sketched.methodCalls('stroke')).toBeGreaterThan(0);
    const optedOut = focusCalls(radar(BASE, { tooltip: { focus: false } }));
    expect(optedOut.methodCalls('fillRect')).toBe(0);
  });
});

describe('drawRadar — entrance', () => {
  it('unfolds polygons from the center, lightly staggered per series', () => {
    const still = draw(radar(BASE)).shapes;
    const half = draw(radar(BASE), { entranceProgress: 0.5 }).shapes;
    const ratio = (i: number) => half[i].vertices[0].r / still[i].vertices[0].r;
    expect(ratio(0)).toBeGreaterThan(ratio(1));
    expect(ratio(0)).toBeLessThan(1);
    expect(ratio(1)).toBeGreaterThan(0);
    expect(draw(radar(BASE), { entranceProgress: 0 }).shapes.every((s) => s.vertices.every((v) => v.r === 0))).toBe(true);
  });

  it('lands exactly on the static frame', () => {
    expect(draw(radar(BASE), { entranceProgress: 1 }).stub.calls).toEqual(draw(radar(BASE)).stub.calls);
  });
});

describe('drawRadar — robustness', () => {
  it('renders the starter cleanly headless', () => {
    const stub = createCanvasStub({ width: 640, height: 400 });
    const report = renderToContext({ marks: stub.ctx, width: 640, height: 400 }, starterSpec('radar'));
    expect(report.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
    expect(report.evidence?.coverage.marks).toBe('complete');
    expect(report.evidence?.marks.byKind['area-region']?.visible).toBe(2);
  });

  it('never throws on hostile input', () => {
    const hostile = radar([
      { axis: ['array'], team: { nested: true }, score: Infinity },
      { axis: { nested: true }, team: null, score: '1e12' },
      { axis: '', team: 'A', score: 1 },
      { axis: 'x'.repeat(300), team: 'A', score: -1e12 },
      { axis: 'y', team: 'A', score: 1e-12 },
    ], { title: 'z'.repeat(500), palette: ['not-a-color'] });
    for (const size of [{ width: 1, height: 1 }, { width: 30, height: 900 }, { width: 2000, height: 40 }, SIZE]) {
      expect(() => draw(hostile, undefined, size)).not.toThrow();
    }
  });
});

describe('planRingLabels — ring values stay clear of vertex markers', () => {
  const base = {
    widths: [16, 16, 16, 22],
    cx: 300,
    cy: 220,
    R: 160,
    lineH: 12,
    markerR: 3.5,
    nextSpoke: Math.PI / 3,
    avoid: [],
    markers: [],
  };
  const gap = (box: { x: number; y: number; width: number; height: number }, disc: { x: number; y: number; r: number }) =>
    Math.hypot(disc.x - Math.min(Math.max(disc.x, box.x), box.x + box.width), disc.y - Math.min(Math.max(disc.y, box.y), box.y + box.height)) - disc.r;

  it('places each ring value beside the 12 o’clock spoke when nothing is in the way', () => {
    const plan = planRingLabels(base);
    expect(plan.placed.map(({ index }) => index)).toEqual([3, 2, 1, 0]);
    expect(plan.omitted).toBe(0);
    for (const { box } of plan.placed) expect(box.x).toBeGreaterThan(base.cx);
    // Tighter rings keep a blank line between shown values instead of crowding them.
    const tight = planRingLabels({ ...base, R: 80 });
    expect(tight.placed.map(({ index }) => index)).toEqual([3, 1]);
    expect(tight.omitted).toBe(2);
  });

  it('drops (and counts) a value whose box would touch a vertex marker, never drawing over it', () => {
    const free = planRingLabels(base);
    const rim = free.placed.find(({ index }) => index === 3)!.box;
    // A vertex sitting on the rim value's column, like a series scoring just under the rim.
    const marker = { x: rim.x + 4, y: rim.y + rim.height / 2, r: 5 };
    const plan = planRingLabels({ ...base, markers: [marker] });
    expect(plan.placed.some(({ index }) => index === 3)).toBe(false);
    expect(plan.omitted).toBe(1);
    for (const { box } of plan.placed) expect(gap(box, marker)).toBeGreaterThanOrEqual(RING_MARKER_CLEARANCE);
  });

  it('keeps the drawn ring values clear of every vertex marker', () => {
    // Battery scores just under the rim sit where the rim value would otherwise be drawn.
    const spec = radar(grid([9.4, 8, 7, 6], [8.2, 9, 4, 7]), { max: 10, levels: 5, format: '.1f' });
    const { surface, shapes } = draw(spec, undefined, { width: 820, height: 460 });
    const values = surface.labels.records.filter((r) => r.path === '/levels');
    expect(values.length).toBeGreaterThan(0);
    let checked = 0;
    for (const shape of shapes as Array<Shape & { markerR: number }>) {
      for (const v of shape.vertices) {
        if (!(v.present > 0.5 && v.mark > 0.001)) continue;
        // The visible disc is the dot plus at most 1px of its separating ring.
        const disc = { ...pointOf(shape, v), r: shape.markerR + 1 };
        for (const { box } of values) expect(gap(box, disc)).toBeGreaterThanOrEqual(RING_MARKER_CLEARANCE - 1e-9);
        checked++;
      }
    }
    expect(checked).toBe(8);
  });
});
