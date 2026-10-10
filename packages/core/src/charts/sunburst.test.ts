// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChartSpec, SunburstSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import type { Datum } from '../types';
import { LabelLedger } from '../render/labelLedger';
import { EvidenceLedger } from '../render/evidence';
import { contrastRatio, parseColor, relativeLuminance } from '../color';
import { resolveTheme } from '../theme';
import { validateSpec } from '../spec/validate';
import { starterSpec } from '../spec/templates';
import { renderToContext } from '../runtime/headless';
import { STRESS_MUTATORS } from '../runtime/stress.fixtures';
import { drawSunburst } from './sunburst';
import { morphFrameOf } from './morphFrame';
import type { RenderContext } from './index';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
});
afterAll(() => {
  restoreCanvasStub();
});

interface Arc { key: string; parentKey: string | null; depth: number; a0: number; a1: number; r0: number; r1: number; color: string; emph: number; alpha: number; value: number }
interface Frame { cx: number; cy: number; total: number; arcs: Arc[] }

const SIZE = { width: 640, height: 420 };
const light = resolveTheme('light');

const rows = [
  { region: 'Americas', country: 'United States', revenue: 120 },
  { region: 'Americas', country: 'Brazil', revenue: 40 },
  { region: 'Europe', country: 'Germany', revenue: 70 },
  { region: 'Europe', country: 'France', revenue: 50 },
  { region: 'Asia', country: 'Japan', revenue: 60 },
];

const spec = (over: Partial<SunburstSpec> = {}): SunburstSpec => ({
  type: 'sunburst',
  data: rows,
  levels: ['region', 'country'],
  encoding: { value: { field: 'revenue' } },
  ...over,
});

function draw(s: SunburstSpec, context?: RenderContext, size = SIZE, tokens = light) {
  const fills: Array<{ fill: string; alpha: number }> = [];
  const log: unknown[] = [];
  const stub = createCanvasStub({
    ...size,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      log.push([name, ...args]);
      if (name === 'fill') fills.push({ fill: String(state.fillStyle), alpha: Number(state.globalAlpha) });
    },
    onSet: (name, value) => log.push(['=', name, value]),
  });
  const labels = new LabelLedger();
  const evidence = new EvidenceLedger();
  evidence.reset(size, s.data?.length ?? 0, tokens.color.background);
  const overlay = document.createElement('div');
  const surface = { ...size, marks: { ctx: stub.ctx }, overlay, labels, evidence } as unknown as Surface;
  const model = drawSunburst(surface, s, tokens, size, context) ?? null;
  const texts = [...overlay.children].map((el) => el.textContent ?? '');
  return { fills, log, labels, evidence: evidence.snapshot(), texts, html: overlay.innerHTML, model, frame: morphFrameOf<Frame>(surface, 'sunburst') };
}

/** A point in the middle of an arc as drawn. */
function inside(frame: Frame, key: string): [number, number] {
  const arc = frame.arcs.find((a) => a.key === key)!;
  const angle = (arc.a0 + arc.a1) / 2;
  const r = (arc.r0 + arc.r1) / 2;
  return [frame.cx + r * Math.sin(angle), frame.cy - r * Math.cos(angle)];
}

describe('validateSpec — sunburst', () => {
  it('accepts the starter and checks levels and options', () => {
    expect(validateSpec(starterSpec('sunburst')).errors).toEqual([]);
    expect(validateSpec(spec()).errors).toEqual([]);
    const paths = (s: unknown) => validateSpec(s as ChartSpec).errors.map((e) => e.path);
    expect(paths({ ...spec(), levels: undefined })).toContain('levels');
    expect(paths({ ...spec(), levels: [] })).toContain('levels');
    expect(paths({ ...spec(), levels: ['region', 7] })).toContain('levels[1]');
    expect(paths({ ...spec(), innerRadius: 1.5 })).toContain('innerRadius');
    expect(paths({ ...spec(), sort: 'size' })).toContain('sort');
    expect(paths({ ...spec(), format: 5 })).toContain('format');
  });
});

describe('drawSunburst', () => {
  it('draws one arc per hierarchy node, with logical-mark evidence and aggregate row accounting', () => {
    const run = draw(spec());
    expect(run.fills).toHaveLength(8);
    expect(run.evidence.marks.byKind.slice).toEqual({ drawn: 8, visible: 8 });
    expect(run.evidence.geometry.nonFinite).toBe(0);
    expect(run.evidence.data).toMatchObject({ inputRows: 5, representedRows: 5, omittedRows: 0, reducedRows: 0, representation: 'aggregate' });
    expect(run.frame!.arcs.map((a) => a.key)).toEqual([
      'Americas', 'Europe', 'Asia',
      'Americas\u0000United States', 'Americas\u0000Brazil', 'Europe\u0000Germany', 'Europe\u0000France', 'Asia\u0000Japan',
    ]);
    // Rings stack outward from the hole: 0.32 of the radius by default.
    const [americas, , , us] = run.frame!.arcs;
    expect(americas.r0 / us.r1).toBeCloseTo(0.32, 6);
    expect(us.r0).toBeGreaterThan(americas.r1);
  });

  it('colors each family by its innermost category, outer rings mixing toward the backdrop', () => {
    const run = draw(spec());
    const color = (key: string) => parseColor(run.frame!.arcs.find((a) => a.key === key)!.color)!;
    const white = parseColor('#ffffff')!;
    expect(new Set(['Americas', 'Europe', 'Asia'].map((key) => run.frame!.arcs.find((a) => a.key === key)!.color)).size).toBe(3);
    // Lighter than its family root on a light page, but still distinct from it.
    expect(relativeLuminance(color('Americas\u0000United States'))).toBeGreaterThan(relativeLuminance(color('Americas')));
    for (const arc of run.frame!.arcs) expect(contrastRatio(parseColor(arc.color)!, white)).toBeGreaterThanOrEqual(1.6);
    // Neighbouring siblings step apart.
    expect(run.frame!.arcs[3].color).not.toBe(run.frame!.arcs[4].color);
    // The dark theme recedes outer rings toward its backdrop instead.
    const dark = resolveTheme('dark');
    const night = draw(spec(), undefined, SIZE, dark).frame!;
    const nightColor = (key: string) => parseColor(night.arcs.find((a) => a.key === key)!.color)!;
    expect(relativeLuminance(nightColor('Americas\u0000United States'))).toBeLessThan(relativeLuminance(nightColor('Americas')));
  });

  it('honors an explicit palette for the innermost categories', () => {
    const run = draw(spec({ palette: ['#ff0000', '#00ff00', '#0000ff'] }));
    expect(run.frame!.arcs.slice(0, 3).map((a) => parseColor(a.color))).toEqual([
      { r: 255, g: 0, b: 0, a: 1 }, { r: 0, g: 255, b: 0, a: 1 }, { r: 0, g: 0, b: 255, a: 1 },
    ]);
    const named = draw(spec({ palette: 'muted' }));
    expect(parseColor(named.frame!.arcs[0].color)).toEqual(parseColor('#4f46e5'));
  });

  it('names arcs in place with contrast-aware ink and shows the formatted total in the hole', () => {
    const run = draw(spec({ format: '$,.0f', encoding: { value: { field: 'revenue', title: 'Revenue' } } }));
    expect(run.texts).toEqual(expect.arrayContaining(['Americas', 'Europe', 'Asia', 'United States', 'Germany', 'Japan', 'Revenue', '$340']));
    const arcLabels = run.labels.records.filter((r) => r.path === '/labels');
    expect(arcLabels.length).toBeGreaterThanOrEqual(8);
    for (const label of arcLabels) {
      expect(contrastRatio(parseColor(label.color!)!, parseColor(label.background!)!)).toBeGreaterThanOrEqual(4.5);
    }
    // Labels never collide: each sits inside its own arc.
    expect(run.labels.suppressed.filter((s) => s.required)).toEqual([]);
  });

  it('formats the total compactly when the full number cannot fit the hole', () => {
    const run = draw(spec({ data: rows.map((row) => ({ ...row, revenue: row.revenue * 1.2345e9 })) }), undefined, { width: 260, height: 220 });
    expect(run.texts.some((text) => /^[\d.]+B$/.test(text))).toBe(true);
  });

  it('hides arc names with labels: false and lets the legend name the families', () => {
    const run = draw(spec({ labels: false }));
    expect(run.texts).not.toContain('United States');
    expect(run.texts).toEqual(expect.arrayContaining(['Americas', 'Europe', 'Asia']));
    expect(run.labels.records.filter((r) => r.role === 'legend').map((r) => r.text)).toEqual(['Americas', 'Europe', 'Asia']);
    expect(run.labels.suppressed).toEqual([]);
  });

  it('shows the legend only when asked for while arcs are labelled', () => {
    expect(draw(spec()).labels.records.some((r) => r.role === 'legend')).toBe(false);
    const legend = draw(spec({ legend: { position: 'bottom' } }));
    expect(legend.labels.records.filter((r) => r.role === 'legend')).toHaveLength(3);
    expect(draw(spec({ labels: false, legend: false })).labels.records.some((r) => r.role === 'legend')).toBe(false);
    // With the legend naming the families, an unplaceable root name is no longer required.
    const crowded = draw(spec({ legend: true }), undefined, { width: 200, height: 120 });
    expect(crowded.labels.suppressed.every((s) => !s.required)).toBe(true);
  });

  it('draws pie-like wedges without a center total when innerRadius is 0', () => {
    const run = draw(spec({ innerRadius: 0 }));
    expect(run.frame!.arcs[0].r0).toBe(0);
    expect(run.texts).not.toContain('Total');
    expect(run.texts).not.toContain('340');
    expect(draw(spec()).texts).toEqual(expect.arrayContaining(['Total', '340']));
  });

  it('dims unmatched arcs, keeping a selected leaf’s ancestors lit', () => {
    const emphasis = { match: (row: Datum) => row.country === 'Germany', dim: 0.2 };
    const run = draw(spec(), { emphasis });
    const alphas = new Map(run.frame!.arcs.map((a) => [a.key, a.emph]));
    expect(alphas.get('Europe')).toBe(1);
    expect(alphas.get('Europe\u0000Germany')).toBe(1);
    expect(alphas.get('Europe\u0000France')).toBe(0.2);
    expect(alphas.get('Americas')).toBe(0.2);
    expect(run.fills.map((f) => f.alpha)).toEqual([0.2, 1, 0.2, 0.2, 0.2, 1, 0.2, 0.2]);
    const regionPick = draw(spec(), { emphasis: { match: (row: Datum) => row.region === 'Asia', dim: 0.25 } });
    expect(regionPick.frame!.arcs.filter((a) => a.emph === 1).map((a) => a.key)).toEqual(['Asia', 'Asia\u0000Japan']);
  });

  it('hit-tests arcs with path tooltips and picks the path as a point selection', () => {
    const run = draw(spec({ format: ',.0f' }));
    const [x, y] = inside(run.frame!, 'Americas\u0000United States');
    const hover = run.model!.hitTest(x, y)!;
    expect(hover.key).toBe('Americas\u0000United States');
    expect(hover.content.title).toBe('Americas › United States');
    expect(hover.content.rows.map((row) => [row.label, row.value])).toEqual([
      ['revenue', '120'], ['% of Americas', '75.0%'], ['% of total', '35.3%'],
    ]);
    expect(run.model!.pick!(x, y)).toEqual({ kind: 'point', fields: ['region', 'country'], tuples: [['Americas', 'United States']] });
    const [rx, ry] = inside(run.frame!, 'Asia');
    expect(run.model!.hitTest(rx, ry)!.content.rows.map((row) => row.label)).toEqual(['revenue', '% of total']);
    expect(run.model!.pick!(rx, ry)).toEqual({ kind: 'point', fields: ['region'], tuples: [['Asia']] });
    // The hole and the outside hit nothing.
    expect(run.model!.hitTest(run.frame!.cx, run.frame!.cy)).toBeNull();
    expect(run.model!.pick!(2, 2)).toBeNull();
  });

  it('veils everything but the hovered arc’s lineage, and outlines the arc', () => {
    const run = draw(spec());
    const [x, y] = inside(run.frame!, 'Europe');
    const hover = run.model!.hitTest(x, y)!;
    const focused = createCanvasStub();
    hover.paint!(focused.ctx, { focus: 1, glide: 1 });
    const fills = focused.calls.filter((c) => c.name === 'fill');
    expect(fills).toHaveLength(1);
    expect(fills[0].args).toEqual(['evenodd']);
    // The cutout traces Europe and its two countries; then halo + ink outline.
    expect(focused.calls.filter((c) => c.name === 'closePath').length).toBe(3 + 2);
    expect(focused.methodCalls('stroke')).toBe(2);
    const resting = createCanvasStub();
    hover.paint!(resting.ctx, { focus: 0, glide: 1 });
    expect(resting.calls).toHaveLength(0);
    const noFocus = draw(spec({ tooltip: { focus: false } }));
    const plain = createCanvasStub();
    noFocus.model!.hitTest(x, y)!.draw!(plain.ctx);
    expect(plain.methodCalls('fill')).toBe(0);
    expect(plain.methodCalls('stroke')).toBe(2);
  });

  it('turns hover off with tooltip: false while clicks still select', () => {
    const run = draw(spec({ tooltip: false }));
    const [x, y] = inside(run.frame!, 'Europe');
    expect(run.model!.hitTest(x, y)).toBeNull();
    expect(run.model!.pick!(x, y)).toEqual({ kind: 'point', fields: ['region'], tuples: [['Europe']] });
  });

  it('sweeps in clockwise from 12 o’clock with inner rings leading, labels and total last', () => {
    const settled = draw(spec());
    const early = draw(spec(), { sweepProgress: 0.3 });
    const reach = (frame: Frame, depth: number) => Math.max(0, ...frame.arcs.filter((a) => a.depth === depth && a.a1 > a.a0).map((a) => a.a1));
    expect(reach(early.frame!, 0)).toBeGreaterThan(reach(early.frame!, 1));
    expect(reach(early.frame!, 0)).toBeLessThan(Math.PI * 2);
    expect(early.fills.length).toBeLessThan(settled.fills.length);
    expect(early.texts).toEqual([]);
    expect(draw(spec(), { sweepProgress: 0 }).fills).toHaveLength(0);
    expect(draw(spec(), { sweepProgress: 1 }).log).toEqual(settled.log);
    expect(draw(spec(), { sweepProgress: 1 }).html).toEqual(settled.html);
  });

  it('draws hand-drawn arcs in sketch mode', () => {
    const run = draw(spec({ sketch: true }));
    // Rough wedges hachure their fills with strokes.
    expect(run.log.filter((call) => (call as unknown[])[0] === 'stroke').length).toBeGreaterThan(8);
    expect(run.evidence.marks.byKind.slice).toEqual({ drawn: 8, visible: 8 });
    expect(run.texts).toEqual(expect.arrayContaining(['Americas', '340']));
  });

  it('discloses empty and unusable data instead of drawing', () => {
    const empty = draw(spec({ data: [] }));
    expect(empty.texts).toEqual(['No data']);
    expect(empty.fills).toHaveLength(0);
    expect(empty.frame).toEqual({ cx: expect.any(Number), cy: expect.any(Number), total: 0, arcs: [] });
    const unusable = draw(spec({ data: rows.map((row) => ({ ...row, revenue: -row.revenue })) }));
    expect(unusable.texts).toEqual(['No positive values']);
    expect(unusable.evidence.marks.visible).toBe(0);
    expect(unusable.evidence.data).toMatchObject({ representedRows: 0, omittedRows: 5 });
    const partial = draw(spec({ data: [...rows, { region: 'Asia', country: 'India', revenue: null }, { country: 'Peru', revenue: 9 }] }));
    expect(partial.evidence.data).toMatchObject({ inputRows: 7, representedRows: 5, omittedRows: 2 });
  });

  it('never throws on hostile but valid input', () => {
    const hostile: SunburstSpec[] = [
      spec({ levels: ['missing', 'country'] }),
      spec({ data: [{ region: { nested: true }, country: ['a'], revenue: 1e12 }, { region: 'x'.repeat(200), country: '売上高の推移👩🏽‍💻', revenue: 1e-12 }] }),
      spec({ levels: ['region', 'region', 'country', 'region'] }),
      spec({ innerRadius: 0.9, sort: 'data', padding: { top: 500, left: 40 } }),
      spec({ data: Array.from({ length: 300 }, (_, i) => ({ region: `R${i % 40}`, country: `C${i}`, revenue: (i % 7) + 1 })) }),
    ];
    for (const s of hostile) {
      for (const size of [SIZE, { width: 1, height: 1 }, { width: 240, height: 160 }, { width: 980, height: 300 }]) {
        expect(() => draw(s, undefined, size)).not.toThrow();
        expect(() => draw(s, { sweepProgress: 0.4 }, size)).not.toThrow();
        expect(draw(s, undefined, size).evidence.geometry.nonFinite).toBe(0);
      }
    }
  });
});

describe('sunburst — legend fallback', () => {
  const ordinary = (): SunburstSpec => STRESS_MUTATORS.find(({ id }) => id === 'ordinary')!.apply(starterSpec('sunburst')) as SunburstSpec;
  const CARD = { width: 380, height: 260 };
  const legendLabels = (run: ReturnType<typeof draw>) => run.labels.records.filter((r) => r.role === 'legend');
  const requiredNames = (run: ReturnType<typeof draw>) =>
    run.labels.suppressed.filter((s) => s.role === 'data-label' && s.required).reduce((n, s) => n + s.count, 0);

  it('names the families in a legend when innermost names cannot be placed', () => {
    const fixture = ordinary();
    const regions = new Set(fixture.data!.map((row) => String(row.region)));
    expect(regions.size).toBe(12);
    const run = draw(fixture, undefined, CARD);
    const entries = legendLabels(run);
    expect(new Set(entries.map((r) => r.text))).toEqual(regions);
    // The legend now identifies the roots, so their dropped names are optional.
    expect(requiredNames(run)).toBe(0);
    expect(run.labels.suppressed.some((s) => s.role === 'data-label' && !s.required)).toBe(true);
    // The rings were laid out again around the legend's reserved space.
    const ring = run.frame!.arcs.find((arc) => arc.depth === 1)!;
    const left = Math.min(...entries.map((r) => r.box.x));
    expect(run.frame!.cx + ring.r1).toBeLessThanOrEqual(left);
    const bare = draw({ ...fixture, legend: false }, undefined, CARD);
    expect(run.frame!.cx).toBeLessThan(bare.frame!.cx);
    // Deterministic: the decision comes from one probe, so redraws and end frames match.
    expect(draw(fixture, undefined, CARD).log).toEqual(run.log);
    expect(draw(fixture, { sweepProgress: 1 }, CARD).log).toEqual(run.log);
    expect(draw(fixture, { morphProgress: 1, morphFrom: bare.frame }, CARD).log).toEqual(run.log);
    // The report agrees: no identifying-label warning remains.
    const stub = createCanvasStub({ ...CARD, measure: (text) => String(text).length * 6 });
    const report = renderToContext({ marks: stub.ctx, ...CARD }, fixture);
    expect(report.diagnostics.filter((d) => d.code === 'labels-suppressed' && d.severity === 'warning' && d.details?.role === 'data-label')).toEqual([]);
  });

  it('keeps dropped innermost names required with legend: false', () => {
    for (const legend of [false, { show: false }] as const) {
      const run = draw({ ...ordinary(), legend }, undefined, CARD);
      expect(legendLabels(run)).toEqual([]);
      expect(requiredNames(run)).toBeGreaterThan(0);
    }
  });

  it('honors an explicit legend setting', () => {
    const bottom = draw({ ...ordinary(), legend: { position: 'bottom' } }, undefined, CARD);
    const entries = legendLabels(bottom);
    expect(entries.length).toBeGreaterThan(0);
    expect(Math.min(...entries.map((r) => r.box.y))).toBeGreaterThanOrEqual(bottom.frame!.cy + bottom.frame!.arcs.find((a) => a.depth === 1)!.r1);
    // Names that fit never summon a legend unasked, but an explicit one always shows.
    expect(legendLabels(draw(spec()))).toEqual([]);
    expect(legendLabels(draw(spec({ legend: true }))).map((r) => r.text)).toEqual(['Americas', 'Europe', 'Asia']);
    expect(legendLabels(draw(spec({ legend: { position: 'left' } }))).every((r) => r.box.x < SIZE.width / 2)).toBe(true);
  });
});

describe('sunburst — headless', () => {
  it('paints its text onto the canvas and reports a clean render of the starter', () => {
    const stub = createCanvasStub({ width: 820, height: 460, measure: (text) => String(text).length * 6 });
    const report = renderToContext({ marks: stub.ctx, width: 820, height: 460 }, starterSpec('sunburst'));
    expect(stub.texts).toEqual(expect.arrayContaining(['Revenue by region', 'Americas', 'United States', 'Total', '340']));
    expect(report.ok).toBe(true);
    expect(report.evidence?.marks.byKind.slice).toEqual({ drawn: 8, visible: 8 });
    expect(report.evidence?.data).toMatchObject({ inputRows: 5, representedRows: 5, omittedRows: 0 });
  });
});
