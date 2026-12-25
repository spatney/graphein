// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RadialBarSpec } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { EvidenceLedger } from '../render/evidence';
import type { Hover, InteractionModel } from '../interaction/types';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import { renderToContext } from '../runtime/headless';
import { minArcSpan, polarRadius, TAU } from '../runtime/radialBar';
import type { RenderContext } from './index';
import { morphFrameOf } from './morphFrame';
import { drawRadialBar, type RadialBarMark } from './radialBar';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

const tokens = resolveTheme('light');
const size = { width: 600, height: 400 };

const goals = (rows: Array<[string, unknown]>, extra: Partial<RadialBarSpec> = {}): RadialBarSpec => ({
  type: 'radialBar',
  data: rows.map(([goal, pct]) => ({ goal, pct })),
  encoding: { category: { field: 'goal' }, value: { field: 'pct' } },
  max: 100,
  ...extra,
});

const GOALS = goals([['Revenue', 82], ['Pipeline', 64], ['Retention', 91], ['NPS', 47]]);

interface Drawn {
  surface: Surface;
  stub: CanvasStub;
  model?: InteractionModel;
  marks: RadialBarMark[];
}

function draw(spec: RadialBarSpec, context?: RenderContext, dims = size): Drawn {
  const stub = createCanvasStub({ width: dims.width, height: dims.height, measure: (text) => String(text).length * 6 });
  const evidence = new EvidenceLedger();
  evidence.reset(dims, spec.data?.length ?? 0, tokens.color.background);
  const surface = {
    marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: dims.width, height: dims.height,
    labels: new LabelLedger(), evidence,
  } as unknown as Surface;
  const model = drawRadialBar(surface, spec, tokens, dims, context) || undefined;
  return { surface, stub, model, marks: morphFrameOf<RadialBarMark[]>(surface, 'radialBar') ?? [] };
}

const mid = (mark: RadialBarMark) => (mark.track.inner + mark.track.outer) / 2;
/** A point at `radius` and clockwise angle `a` (from 12 o'clock) around a mark's center. */
const at = (mark: RadialBarMark, radius: number, a: number) => [mark.cx + radius * Math.sin(a), mark.cy - radius * Math.cos(a)] as const;
const dataLabels = (surface: Surface) => surface.labels.records.filter((record) => record.role === 'data-label');

describe('drawRadialBar — radial layout', () => {
  it('validates the starter shape and rejects malformed options', () => {
    expect(validateSpec(GOALS).errors).toEqual([]);
    const paths = (extra: Record<string, unknown>) => validateSpec({ ...GOALS, ...extra } as RadialBarSpec).errors.map((e) => e.path);
    expect(paths({ layout: 'spiral' })).toContain('layout');
    expect(paths({ max: 0 })).toContain('max');
    expect(paths({ sweep: 10 })).toContain('sweep');
    expect(paths({ sweep: 400 })).toContain('sweep');
    expect(paths({ innerRadius: 0.95 })).toContain('innerRadius');
    expect(paths({ labels: 'yes' })).toContain('labels');
    expect(paths({ track: 1 })).toContain('track');
    expect(paths({ format: 5 })).toContain('format');
    expect(paths({ layout: 'polar', sweep: 360, innerRadius: 0, labels: false, track: false, format: ',.1f' })).toEqual([]);
  });

  it('sweeps one arc per category from 12 o’clock, outermost first, in proportion to value / max', () => {
    const { marks } = draw(GOALS);
    expect(marks.map((mark) => mark.key)).toEqual(['Revenue', 'Pipeline', 'Retention', 'NPS']);
    const sweep = 1.5 * Math.PI;
    marks.forEach((mark, i) => {
      expect(mark.layout).toBe('radial');
      expect(mark.arc.start).toBe(0);
      expect(mark.track).toMatchObject({ start: 0, end: sweep });
      expect(mark.arc.end).toBeCloseTo(([82, 64, 91, 47][i] / 100) * sweep);
      // Round caps: the corner radius is half the track thickness.
      expect(mark.arc.corner).toBeCloseTo((mark.arc.outer - mark.arc.inner) / 2);
      if (i > 0) expect(mid(mark)).toBeLessThan(mid(marks[i - 1]));
    });
    // The outermost track reaches the rim; the innermost stays outside the hole.
    const rim = marks[0].track.outer;
    expect(marks[3].track.inner).toBeGreaterThanOrEqual(rim * 0.25 - 1e-9);
  });

  it('honors sweep and innerRadius', () => {
    const { marks } = draw({ ...GOALS, sweep: 180, innerRadius: 0.5 });
    const rim = marks[0].track.outer;
    expect(marks.every((mark) => mark.track.end === Math.PI)).toBe(true);
    expect(marks[3].track.inner).toBeGreaterThanOrEqual(rim * 0.5 - 1e-9);
    expect(marks[0].arc.end).toBeCloseTo(0.82 * Math.PI);
  });

  it('fills a value above max to the end of its track and flags the overflow', () => {
    const over = draw(goals([['Booked', 150], ['Target', 50]]));
    expect(over.marks[0]).toMatchObject({ over: 1, value: 150 });
    expect(over.marks[0].arc.end).toBeCloseTo(1.5 * Math.PI);
    expect(over.marks[1].over).toBe(0);
    // The chevron is the only stroked ink; a chart without overflow strokes nothing.
    expect(over.stub.methodCalls('stroke')).toBeGreaterThan(0);
    expect(draw(goals([['Booked', 90], ['Target', 50]])).stub.methodCalls('stroke')).toBe(0);
  });

  it('shows any positive value as at least a round dot and zero as an empty track', () => {
    const { marks, stub, surface } = draw(goals([['Tiny', 0.01], ['Zero', 0], ['Full', 100]]));
    const [tiny, zero, full] = marks;
    expect(tiny.arc.end).toBeCloseTo(minArcSpan(mid(tiny), tiny.track.outer - tiny.track.inner));
    expect(zero.arc.end).toBe(0);
    expect(full.arc.end).toBeCloseTo(1.5 * Math.PI);
    // Three tracks and two arcs are filled; the zero goal keeps its labelled track.
    expect(stub.methodCalls('fill')).toBe(5);
    expect(surface.overlay.textContent).toContain('Zero');
  });

  it('names each track with its category and value, right-aligned left of 12 o’clock', () => {
    const { surface, marks } = draw(GOALS);
    const text = surface.overlay.textContent ?? '';
    for (const word of ['Revenue', '82', 'Pipeline', '64', 'Retention', '91', 'NPS', '47']) expect(text).toContain(word);
    const labels = dataLabels(surface);
    expect(labels).toHaveLength(8);
    for (const label of labels) {
      expect(label.box.x + label.box.width).toBeLessThanOrEqual(marks[0].cx - 8 + 0.5);
      expect(label.background).toBe(tokens.color.background);
    }
    // Each row is centered on its own track.
    marks.forEach((mark) => {
      const row = labels.filter((label) => Math.abs(label.box.y + label.box.height / 2 - (mark.cy - mid(mark))) < 0.5);
      expect(row).toHaveLength(2);
    });
    expect(surface.labels.suppressed).toEqual([]);
  });

  it('formats values with `format`', () => {
    const { surface } = draw(goals([['Win rate', 0.61]], { max: 1, format: '.0%' }));
    expect(surface.overlay.textContent).toContain('61%');
  });

  it('shortens long names to the room left of the 12 o’clock line', () => {
    const long = 'Enterprise Customer Success Operations — Western Region Division';
    const { surface } = draw(goals([[long, 82], ['Pipeline', 64]]), undefined, { width: 360, height: 260 });
    const name = dataLabels(surface).find((label) => label.fullText === long)!;
    expect(name.truncated).toBe(true);
    expect(name.box.x).toBeGreaterThanOrEqual(-0.5);
  });

  it('falls back to a legend when tracks are too thin to label', () => {
    const rows = Array.from({ length: 30 }, (_, i): [string, number] => [`Goal ${i}`, 10 + i]);
    const { surface } = draw(goals(rows), undefined, { width: 400, height: 240 });
    expect(dataLabels(surface)).toEqual([]);
    expect(surface.labels.records.some((record) => record.role === 'legend')).toBe(true);
    expect(surface.labels.suppressed).toContainEqual(expect.objectContaining({ role: 'data-label', required: false, count: 30 }));
  });

  it('names arcs with a legend when labels are off, and discloses lost identification when both are off', () => {
    const legend = draw({ ...GOALS, labels: false });
    expect(dataLabels(legend.surface)).toEqual([]);
    expect(legend.surface.labels.records.filter((record) => record.role === 'legend')).toHaveLength(4);
    expect(legend.surface.labels.suppressed).toEqual([]);

    const rows = Array.from({ length: 30 }, (_, i): [string, number] => [`Goal ${i}`, 10 + i]);
    const bare = draw(goals(rows, { legend: false }), undefined, { width: 400, height: 240 });
    expect(bare.surface.labels.records.some((record) => record.role === 'legend')).toBe(false);
    expect(bare.surface.labels.suppressed).toContainEqual(expect.objectContaining({ role: 'data-label', required: true, count: 30 }));
  });

  it('keeps an explicit legend beside the labels', () => {
    const { surface } = draw({ ...GOALS, legend: { position: 'bottom' } });
    expect(surface.labels.records.filter((record) => record.role === 'legend')).toHaveLength(4);
    expect(dataLabels(surface)).toHaveLength(8);
  });

  it('keeps labels clear of arcs past a 270° sweep, and lets a legend name full rings', () => {
    const partial = draw({ ...GOALS, sweep: 300 });
    expect(dataLabels(partial.surface).length).toBeGreaterThanOrEqual(4);
    for (const label of dataLabels(partial.surface)) {
      const [x, y] = [label.box.x, label.box.y + label.box.height / 2];
      for (const mark of partial.marks) {
        // Where this label row crosses each track, the crossing lies outside the drawn sweep.
        const dx = x - mark.cx;
        const dy = y - mark.cy;
        const r = Math.hypot(dx, dy);
        if (Math.abs(r - mid(mark)) > (mark.track.outer - mark.track.inner) / 2) continue;
        let a = Math.atan2(dx, -dy);
        if (a < 0) a += TAU;
        expect(a).toBeGreaterThan(mark.track.end);
      }
    }
    const rings = draw({ ...GOALS, sweep: 360 });
    expect(dataLabels(rings.surface)).toEqual([]);
    expect(rings.surface.labels.records.filter((record) => record.role === 'legend')).toHaveLength(4);
    expect(rings.marks[0].track.end).toBeCloseTo(TAU);
  });

  it('traces full rings as half-turn arcs, so no backend drops an exact 2π sweep', () => {
    const { stub } = draw(goals([['Full', 120], ['Part', 50]], { sweep: 360 }));
    const arcs = stub.calls.filter((call) => call.name === 'arc');
    const fullTurns = arcs.filter((call) => Math.abs(Math.abs((call.args[4] as number) - (call.args[3] as number)) - TAU) < 1e-6);
    expect(arcs.length).toBeGreaterThan(0);
    expect(fullTurns).toEqual([]);
  });

  it('insets the rings by `padding`', () => {
    const base = draw(GOALS).marks[0];
    const padded = draw({ ...GOALS, padding: { left: 120, top: 20 } }).marks[0];
    expect(padded.cx).toBeGreaterThan(base.cx + 40);
    expect(padded.track.outer).toBeLessThan(base.track.outer);
  });
});

describe('drawRadialBar — polar layout', () => {
  const ROSE: RadialBarSpec = { ...GOALS, layout: 'polar' };

  it('draws equal-angle wedges from 12 o’clock whose area tracks value / max', () => {
    const { marks } = draw(ROSE);
    const span = TAU / 4;
    marks.forEach((mark, i) => {
      expect(mark.layout).toBe('polar');
      expect(mark.track.start).toBeCloseTo(i * span);
      expect(mark.track.end).toBeCloseTo((i + 1) * span);
      expect(mark.arc.inner).toBeCloseTo(mark.track.inner);
      expect(mark.arc.outer).toBeCloseTo(polarRadius([82, 64, 91, 47][i], 100, mark.track.inner, mark.track.outer));
      expect(mark.arc.pad).toBeGreaterThan(0);
    });
  });

  it('names wedges around the rim and prints values inside the wedges', () => {
    const { surface, marks } = draw(ROSE);
    const labels = dataLabels(surface);
    const rim = marks[0].track.outer;
    for (const name of ['Revenue', 'Pipeline', 'Retention', 'NPS']) {
      const label = labels.find((record) => record.text === name)!;
      const cx = label.box.x + label.box.width / 2;
      const cy = label.box.y + label.box.height / 2;
      expect(Math.hypot(cx - marks[0].cx, cy - marks[0].cy)).toBeGreaterThan(rim);
    }
    expect(labels.filter((record) => ['82', '64', '91', '47'].includes(record.text))).toHaveLength(4);
  });

  it('clamps an overflowing wedge to the rim and flags it', () => {
    const { marks, stub } = draw({ ...ROSE, data: [{ goal: 'A', pct: 180 }, { goal: 'B', pct: 40 }] });
    expect(marks[0].arc.outer).toBeCloseTo(marks[0].track.outer);
    expect(marks[0].over).toBe(1);
    expect(stub.methodCalls('stroke')).toBeGreaterThan(0);
  });

  it('prints an overflowing wedge’s value clear of its chevron', () => {
    const rose = goals([['A', 920000], ['B', 1080000], ['C', 740000], ['D', 610000], ['E', 470000]], { layout: 'polar', max: 1000000, format: ',' });
    const { surface, stub } = draw(rose, undefined, { width: 380, height: 260 });
    const { box } = dataLabels(surface).find((record) => record.text === '1,080,000')!;
    const chevrons = stub.calls.filter((call) => call.name === 'moveTo' || call.name === 'lineTo').slice(-6).map((call) => call.args as number[]);
    for (const [x, y] of chevrons) expect(x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height).toBe(true);
  });

  it('prints only values that fit inside their wedge', () => {
    const { surface, marks } = draw(goals([['A', 1000000], ['B', 150000], ['C', 1000000], ['D', 1000000]], { layout: 'polar', max: 1000000, format: ',' }));
    const values = dataLabels(surface).filter((record) => /^[\d,]+$/.test(record.text));
    expect(values.map((record) => record.text)).toEqual(['1,000,000', '1,000,000', '1,000,000']);
    for (const { box } of values) {
      const x = Math.max(Math.abs(box.x - marks[0].cx), Math.abs(box.x + box.width - marks[0].cx));
      const y = Math.max(Math.abs(box.y - marks[0].cy), Math.abs(box.y + box.height - marks[0].cy));
      expect(Math.hypot(x, y)).toBeLessThan(marks[0].arc.outer);
    }
  });
});

describe('drawRadialBar — evidence and empty states', () => {
  const headless = (spec: RadialBarSpec) => {
    const stub = createCanvasStub({ measure: (text) => String(text).length * 6 });
    return renderToContext({ marks: stub.ctx, width: 600, height: 400 }, spec);
  };

  it('records one logical mark per drawn arc and accounts for every source row', () => {
    const report = headless({ ...GOALS, data: [...GOALS.data!, { goal: 'Revenue', pct: 5 }] });
    expect(report.evidence?.marks.byKind.bar).toEqual({ drawn: 4, visible: 4 });
    expect(report.evidence?.data).toMatchObject({ representation: 'aggregate', inputRows: 5, representedRows: 5, omittedRows: 0 });
    expect(report.ok).toBe(true);
    expect(headless({ ...GOALS, layout: 'polar' }).evidence?.marks.byKind.slice).toEqual({ drawn: 4, visible: 4 });
  });

  it('discloses negative and unusable rows instead of drawing them', () => {
    const report = headless(goals([['A', 50], ['B', -20], ['C', 'n/a']]));
    expect(report.evidence?.marks.byKind.bar).toEqual({ drawn: 1, visible: 1 });
    expect(report.evidence?.data).toMatchObject({ representedRows: 1, omittedRows: 2 });
    expect(report.diagnostics.map((d) => d.code)).toContain('unrepresented-data');
  });

  it('draws empty tracks but no marks when every value is zero', () => {
    const report = headless(goals([['A', 0], ['B', 0]]));
    expect(report.evidence?.marks.visible).toBe(0);
    expect(report.evidence?.data.representedRows).toBe(0);
    expect(report.diagnostics.map((d) => d.code)).toContain('no-visible-marks');
  });

  it('shows a message and stashes no marks without usable rows', () => {
    const empty = draw(goals([]));
    expect(empty.surface.overlay.textContent).toContain('No data');
    expect(empty.marks).toEqual([]);
    expect(empty.model).toBeUndefined();
    const unusable = draw(goals([['A', -1], ['B', 'x']]));
    expect(unusable.surface.overlay.textContent).toContain('No values');
    expect(unusable.stub.methodCalls('fill')).toBe(0);
  });

  it('never submits non-finite geometry for degenerate sizes and values', () => {
    for (const dims of [{ width: 1, height: 1 }, { width: 40, height: 30 }, { width: 980, height: 120 }]) {
      for (const spec of [GOALS, { ...GOALS, layout: 'polar' as const, innerRadius: 0 }, goals([['A', 1e300], ['B', 1e-300]], { max: undefined })]) {
        const { stub } = draw(spec, undefined, dims);
        const bad = stub.calls.filter((call) => call.args.some((arg) => typeof arg === 'number' && !Number.isFinite(arg)));
        expect(bad).toEqual([]);
      }
    }
  });
});

describe('drawRadialBar — interaction', () => {
  it('hit-tests the whole track band, so short arcs are easy to hover, and picks the category', () => {
    const { model, marks } = draw(GOALS);
    const nps = marks[3];
    // Past the end of NPS's 47% arc, but still on its track.
    const [x, y] = at(nps, mid(nps), 1.4 * Math.PI);
    expect(model!.hitTest(x, y)?.key).toBe('NPS');
    expect(model!.pick!(x, y)).toEqual({ kind: 'point', fields: ['goal'], tuples: [['NPS']] });
    // The empty quarter beyond the sweep and the hole answer nothing.
    expect(model!.hitTest(...at(nps, mid(nps), 1.8 * Math.PI))).toBeNull();
    expect(model!.hitTest(nps.cx, nps.cy)).toBeNull();
  });

  it('answers on a label row too', () => {
    const { model, surface } = draw(GOALS);
    const label = dataLabels(surface).find((record) => record.text === 'Pipeline')!;
    expect(model!.hitTest(label.box.x + 2, label.box.y + label.box.height / 2)?.key).toBe('Pipeline');
  });

  it('shows the value and its share of max in the tooltip', () => {
    const { model, marks } = draw(goals([['Booked', 150]], { format: ',.0f' }));
    const hover = model!.hitTest(...at(marks[0], mid(marks[0]), 1))!;
    expect(hover.content.title).toBe('Booked');
    expect(hover.content.rows).toEqual([
      expect.objectContaining({ label: 'pct', value: '150' }),
      expect.objectContaining({ label: '% of max', value: '150.0%' }),
    ]);
  });

  it('hit-tests polar wedges by angle across their whole slot', () => {
    const { model, marks } = draw({ ...GOALS, layout: 'polar' });
    const retention = marks[2];
    const [x, y] = at(retention, retention.track.outer - 2, (retention.track.start + retention.track.end) / 2);
    expect(model!.hitTest(x, y)?.key).toBe('Retention');
    expect(model!.hitTest(...at(retention, retention.track.outer + 10, 0.2))).toBeNull();
  });

  it('focuses the hovered category with a cutout veil, gliding between tracks', () => {
    const { model, marks } = draw(GOALS);
    const first = model!.hitTest(...at(marks[0], mid(marks[0]), 1))!;
    const second = model!.hitTest(...at(marks[1], mid(marks[1]), 1))!;
    const veil = createCanvasStub();
    second.paint!(veil.ctx, { focus: 1, glide: 1 });
    expect(veil.calls).toContainEqual({ name: 'fill', args: ['evenodd'] });
    const radii = (calls: CanvasStub['calls']) => calls.filter((call) => call.name === 'arc').map((call) => call.args[2] as number);
    const settled = Math.max(...radii(veil.calls));
    const gliding = createCanvasStub();
    second.paint!(gliding.ctx, { focus: 1, glide: 0.5, from: first as Hover });
    const between = Math.max(...radii(gliding.calls));
    expect(between).toBeGreaterThan(settled);
    expect(between).toBeLessThan(marks[0].track.outer + 1e-6);
  });

  it('outlines instead of veiling for hand-drawn charts', () => {
    const sketch = draw({ ...GOALS, sketch: true });
    const hover = sketch.model!.hitTest(...at(sketch.marks[0], mid(sketch.marks[0]), 1))!;
    const ink = createCanvasStub();
    hover.paint!(ink.ctx, { focus: 1, glide: 1 });
    expect(ink.methodCalls('stroke')).toBe(1);
    expect(ink.calls).not.toContainEqual({ name: 'fill', args: ['evenodd'] });
  });

  it('dims the arcs a highlight does not match', () => {
    const { marks, stub } = draw(GOALS, { emphasis: { match: (row) => row.goal === 'Retention', dim: 0.25 } });
    expect(marks.map((mark) => mark.emph)).toEqual([0.25, 0.25, 1, 0.25]);
    expect(stub.alphas()).toContain(0.25);
  });

  it('matches a highlight against the summed rows, so any column can light a category', () => {
    const data = [{ goal: 'A', q: 1, v: 3 }, { goal: 'A', q: 2, v: 2 }, { goal: 'B', q: 1, v: 4 }];
    const { marks } = draw(
      { type: 'radialBar', data, encoding: { category: { field: 'goal' }, value: { field: 'v' } } },
      { emphasis: { match: (row) => row.q === 2, dim: 0.25 } },
    );
    expect(marks.map((mark) => [mark.key, mark.emph])).toEqual([['A', 1], ['B', 0.25]]);
  });
});

describe('drawRadialBar — entrance and sketch', () => {
  it('sweeps arcs in from 12 o’clock, outer rings leading, with labels on the final frame', () => {
    const final = draw(GOALS).marks;
    const { marks, surface } = draw(GOALS, { sweepProgress: 0.4 });
    const share = marks.map((mark, i) => mark.arc.end / final[i].arc.end);
    expect(share[0]).toBeGreaterThan(0);
    expect(share[0]).toBeLessThan(1);
    for (let i = 1; i < share.length; i++) expect(share[i]).toBeLessThan(share[i - 1]);
    expect(surface.overlay.textContent).not.toContain('Revenue');
    expect(draw(GOALS, { sweepProgress: 0 }).marks.every((mark) => mark.arc.end === 0)).toBe(true);
  });

  it('paints the last entrance frame exactly like the static draw', () => {
    const still = draw(GOALS).stub;
    expect(draw(GOALS, { sweepProgress: 1 }).stub.calls).toEqual(still.calls);
    const rose: RadialBarSpec = { ...GOALS, layout: 'polar' };
    expect(draw(rose, { sweepProgress: 1 }).stub.calls).toEqual(draw(rose).stub.calls);
  });

  it('grows polar wedges out of the hole', () => {
    const rose: RadialBarSpec = { ...GOALS, layout: 'polar' };
    const final = draw(rose).marks;
    const growing = draw(rose, { sweepProgress: 0.5 }).marks;
    growing.forEach((mark, i) => {
      expect(mark.arc.inner).toBeCloseTo(final[i].arc.inner);
      expect(mark.arc.outer).toBeLessThan(final[i].arc.outer);
    });
  });

  it('draws hand-drawn arcs and tracks in sketch mode', () => {
    const { stub, marks } = draw({ ...goals([['A', 150], ['B', 40]]), sketch: true });
    expect(stub.methodCalls('arc')).toBe(0);
    expect(stub.methodCalls('bezierCurveTo')).toBeGreaterThan(0);
    expect(marks).toHaveLength(2);
  });
});
