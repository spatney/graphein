// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GanttSpec } from '../spec/types';
import type { InteractionModel } from '../interaction/types';
import type { Surface } from '../render/surface';
import { resolveTheme } from '../theme';
import { contrastRatio, parseColor } from '../color';
import { EvidenceLedger } from '../render/evidence';
import { LabelLedger } from '../render/labelLedger';
import { validateSpec } from '../spec/validate';
import { buildGanttModel } from '../runtime/gantt';
import { renderToContext } from '../runtime/headless';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawGantt } from './gantt';
import { morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

const tokens = resolveTheme('light');
const W = 640;
const H = 400;

const rows = [
  { task: 'Research', start: '2024-01-02', end: '2024-01-19', team: 'Product', done: 1 },
  { task: 'Design', start: '2024-01-15', end: '2024-02-09', team: 'Design', done: 0.5 },
  { task: 'Build', start: '2024-02-01', end: '2024-03-15', team: 'Engineering', done: 0.2 },
  { task: 'Launch', start: '2024-03-20', end: '2024-03-20', team: 'Product' },
];

const gantt = (over: Partial<GanttSpec> = {}): GanttSpec => ({
  type: 'gantt',
  title: 'Launch plan',
  data: rows,
  encoding: {
    task: { field: 'task' },
    start: { field: 'start', type: 'temporal' },
    end: { field: 'end', type: 'temporal' },
    group: { field: 'team' },
    progress: { field: 'done' },
  },
  ...over,
});

interface Call {
  name: string;
  args: unknown[];
  alpha: number;
  fill: string;
}

function draw(spec: GanttSpec, context?: RenderContext, options: { width?: number; height?: number; headless?: boolean } = {}) {
  const width = options.width ?? W;
  const height = options.height ?? H;
  const calls: Call[] = [];
  const stub = createCanvasStub({
    width,
    height,
    measure: (text) => String(text).length * 6,
    onCall: (name, args, state) => calls.push({ name, args, alpha: Number(state.globalAlpha), fill: String(state.fillStyle) }),
  });
  const hover = createCanvasStub({ width, height });
  const evidence = new EvidenceLedger();
  evidence.reset({ width, height }, spec.data?.length ?? 0, tokens.color.background);
  const labels = new LabelLedger();
  const surface = {
    headless: options.headless === true,
    marks: { ctx: stub.ctx },
    interaction: { ctx: hover.ctx },
    ...(options.headless ? {} : { overlay: document.createElement('div') }),
    width,
    height,
    labels,
    evidence,
  } as unknown as Surface;
  const interaction = drawGantt(surface, spec, tokens, { width, height }, context) as InteractionModel | undefined;
  const texts = options.headless ? stub.texts : [...surface.overlay.querySelectorAll('div')].map((el) => el.textContent ?? '');
  return { surface, calls, stub, hover, interaction, evidence: evidence.snapshot(), labels, texts };
}

const model = (spec: GanttSpec, width = W, height = H) => buildGanttModel(spec, tokens, { width, height });
const center = (rect: { x: number; y: number; width: number; height: number }) => [rect.x + rect.width / 2, rect.y + rect.height / 2] as const;
const dataLabels = (labels: LabelLedger) => labels.records.filter((record) => record.role === 'data-label');

describe('drawGantt — marks', () => {
  it('draws one bar per row and a diamond per milestone, accounting for every row', () => {
    const { evidence, calls } = draw(gantt());
    expect(evidence.marks.byKind.bar).toEqual({ drawn: 3, visible: 3 });
    expect(evidence.marks.byKind.point).toEqual({ drawn: 1, visible: 1 });
    expect(evidence.data).toMatchObject({ inputRows: 4, representedRows: 4, omittedRows: 0, representation: 'rows' });
    expect(evidence.geometry.nonFinite).toBe(0);
    expect(calls.some((call) => call.name === 'fill')).toBe(true);
  });

  it('shades the completed share in full color over a lighter track of the same hue', () => {
    const m = model(gantt());
    const design = m.tasks[1];
    const { calls } = draw(gantt());
    const done = calls.find((call) => call.name === 'fillRect' && Math.abs(Number(call.args[0]) - design.rect.x) < 1e-6 &&
      Math.abs(Number(call.args[1]) - design.rect.y) < 1e-6);
    expect(done).toBeDefined();
    expect(Number(done!.args[2])).toBeCloseTo(design.rect.width * 0.5);
    expect(done!.fill).toBe(design.color);
    // The track painted beneath is a lighter tint, still visible against the page.
    const track = calls.filter((call) => call.name === 'fill' && call.fill !== design.color && call.fill.startsWith('rgb('));
    expect(track.length).toBeGreaterThan(0);
    const tint = parseColor(track[0].fill)!;
    expect(contrastRatio(tint, parseColor(tokens.color.background)!)).toBeGreaterThanOrEqual(1.5);
  });

  it('records a dashed time rule and its label from annotations', () => {
    const { texts, calls } = draw(gantt({ annotations: [{ type: 'line', axis: 'x', value: '2024-02-20', label: 'Today' }] }));
    expect(texts).toContain('Today');
    expect(calls.some((call) => call.name === 'stroke')).toBe(true);
  });

  it('dims bars outside an active highlight', () => {
    const { stub, evidence } = draw(gantt(), { emphasis: { match: (row) => row.task === 'Design', dim: 0.25 } });
    expect(stub.alphas()).toContain(0.25);
    expect(stub.alphas()).toContain(1);
    expect(evidence.colors.samples.some((sample) => sample.intentionalDim)).toBe(true);
  });

  it('draws hand-drawn bars in sketch mode', () => {
    const { calls, evidence } = draw(gantt({ sketch: true }));
    expect(calls.some((call) => call.name === 'bezierCurveTo')).toBe(true);
    expect(evidence.marks.visible).toBe(4);
  });

  it('paints overlay text onto the canvas when headless, without touching the DOM overlay', () => {
    const { texts, evidence } = draw(gantt(), undefined, { headless: true });
    expect(texts).toEqual(expect.arrayContaining(['Research', 'Launch plan', 'Product']));
    expect(evidence.marks.visible).toBe(4);
  });
});

describe('drawGantt — empty states', () => {
  it('says so when there is no data, stashing nothing to morph from', () => {
    const { texts, evidence, surface } = draw(gantt({ data: [] }));
    expect(texts).toContain('No data');
    expect(evidence.marks.drawn).toBe(0);
    expect(evidence.coverage.marks).toBe('complete');
    expect(morphFrameOf(surface, 'gantt')).toEqual({ marks: [], bands: [] });
  });

  it('distinguishes rows that are all unusable', () => {
    const { texts, evidence } = draw(gantt({ data: [{ task: 'A', start: 'soon', end: 'later' }] }));
    expect(texts).toContain('No values');
    expect(evidence.data).toMatchObject({ inputRows: 1, representedRows: 0, omittedRows: 1 });
  });
});

describe('drawGantt — labels', () => {
  it('places detail inside a bar when it fits, inked for contrast against the paint beneath', () => {
    const m = model(gantt());
    const build = m.tasks[2];
    const { labels, texts } = draw(gantt());
    expect(texts).toEqual(expect.arrayContaining(['100%', '50%', '20%']));
    const label = dataLabels(labels).find((record) => record.text === '20%')!;
    expect(label.box.x).toBeGreaterThanOrEqual(build.rect.x);
    expect(label.box.x + label.box.width).toBeLessThanOrEqual(build.rect.x + build.rect.width);
    for (const record of dataLabels(labels)) {
      expect(record.background).toBeDefined();
      expect(contrastRatio(parseColor(record.color!)!, parseColor(record.background!)!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('puts a milestone date beside its diamond, and a short bar’s detail just past its end', () => {
    const spec = gantt({
      data: [
        { task: 'Plan', start: '2024-01-01', end: '2024-03-01', team: 'A' },
        { task: 'Kickoff', start: '2024-01-10', end: '2024-01-11', team: 'A' },
        { task: 'Gate', start: '2024-02-01', end: '2024-02-01', team: 'B' },
      ],
    });
    const m = model(spec);
    const { labels } = draw(spec);
    const kickoff = dataLabels(labels).find((record) => record.text === '1d')!;
    expect(kickoff.box.x).toBeGreaterThanOrEqual(m.tasks[1].rect.x + m.tasks[1].rect.width);
    const gate = dataLabels(labels).find((record) => record.text === 'Feb 1')!;
    expect(gate.box.x).toBeGreaterThan(m.tasks[2].rect.x + m.tasks[2].rect.width);
  });

  it('sets labels off from the gridlines and rules that cross them', () => {
    const data = rows.map((row) => (row.task === 'Build' ? { ...row, done: 0.05 } : row));
    const { stub } = draw(gantt({ data }), undefined, { headless: true });
    const outlined = stub.calls.filter((call) => call.name === 'strokeText').map((call) => call.args[0]);
    // "5%" straddles the end of its bar's completed share: no single paint could outline it.
    expect(outlined).toEqual(['100%', '50%', 'Mar 20']);
  });

  it('omits (and discloses) a label with no room rather than truncating or overlapping it', () => {
    const spec = gantt({
      data: [
        { task: 'Sprint', start: '2024-01-01', end: '2024-01-02', team: 'A' },
        { task: 'Sprint', start: '2024-01-02', end: '2024-03-30', team: 'A' },
      ],
    });
    const { labels } = draw(spec);
    expect(dataLabels(labels).map((record) => record.text)).toEqual(['88d']);
    expect(labels.suppressed).toContainEqual(expect.objectContaining({ role: 'data-label', reason: 'space', required: false }));
    expect(dataLabels(labels).every((record) => !record.truncated)).toBe(true);
  });

  it('names lanes on their bars when the task axis is hidden', () => {
    const { labels } = draw(gantt({ axes: { y: { show: false } } }));
    expect(dataLabels(labels).map((record) => record.text)).toEqual(expect.arrayContaining(['Research', 'Design', 'Build', 'Launch']));
    expect(labels.byRole('axis-label').some((record) => record.text === 'Research')).toBe(false);
  });

  it('draws no bar labels with labels:false', () => {
    expect(dataLabels(draw(gantt({ labels: false })).labels)).toEqual([]);
  });
});

describe('drawGantt — interaction', () => {
  it('hit-tests bars and milestones with a tooltip, focus veil and point pick', () => {
    const m = model(gantt());
    const { interaction, hover } = draw(gantt());
    const [dx, dy] = center(m.tasks[1].rect);
    const hit = interaction!.hitTest(dx, dy)!;
    expect(hit.content.title).toBe('Design');
    expect(hit.content.rows.map((row) => row.label)).toEqual(['team', 'Start', 'End', 'Duration', 'Progress']);
    expect(hit.content.rows.map((row) => row.value)).toEqual(['Design', 'Jan 15, 2024', 'Feb 9, 2024', '25 days', '50%']);
    hit.paint!(hover.ctx, { focus: 1, glide: 1 });
    expect(hover.calls.some((call) => call.name === 'fill' && call.args[0] === 'evenodd')).toBe(true);
    expect(interaction!.pick!(dx, dy)).toEqual({ kind: 'point', fields: ['task'], tuples: [['Design']] });

    const [mx, my] = center(m.tasks[3].rect);
    const milestone = interaction!.hitTest(mx, my)!;
    expect(milestone.content.title).toBe('Launch');
    expect(milestone.content.rows.map((row) => row.label)).toEqual(['team', 'Date']);
    expect(interaction!.hitTest(m.plot.x + 2, m.plot.y + m.plot.height - 2)).toBeNull();
    expect(interaction!.pick!(m.plot.x + 2, m.plot.y + m.plot.height - 2)).toBeNull();
  });

  it('skips the focus veil for sketches and tooltip.focus:false', () => {
    for (const spec of [gantt({ sketch: true }), gantt({ tooltip: { focus: false } })]) {
      const m = model(spec);
      const { interaction, hover } = draw(spec);
      const [x, y] = center(m.tasks[0].rect);
      interaction!.hitTest(x, y)!.paint!(hover.ctx, { focus: 1, glide: 1 });
      expect(hover.calls.some((call) => call.name === 'fill')).toBe(false);
    }
  });

  it('keeps the veil and tooltip inside the plot for a bar cut off by a fixed time window', () => {
    const spec = gantt({
      data: [
        { task: 'Design', start: '2025-01-06', end: '2025-01-20' },
        { task: 'Build', start: '2024-11-01', end: '2025-06-30' },
      ],
      encoding: { task: { field: 'task' }, start: { field: 'start', scale: { domain: ['2025-01-01', '2025-01-31'] as unknown as string[] } }, end: { field: 'end' } },
    });
    const m = model(spec);
    const build = m.tasks[1];
    expect(build.rect.x).toBeLessThan(m.plot.x);
    expect(build.rect.x + build.rect.width).toBeGreaterThan(m.plot.x + m.plot.width);
    const { interaction, hover } = draw(spec);
    const hit = interaction!.hitTest(m.plot.x + m.plot.width / 2, build.rect.y + build.rect.height / 2)!;
    expect(hit.content.title).toBe('Build');
    expect(hit.anchorX).toBeGreaterThanOrEqual(m.plot.x);
    expect(hit.anchorX).toBeLessThanOrEqual(m.plot.x + m.plot.width);
    hit.paint!(hover.ctx, { focus: 1, glide: 1 });
    // The veil is clipped to its own area, so the off-plot part of the cutout can't paint.
    const clip = hover.calls.findIndex((call) => call.name === 'clip');
    const fill = hover.calls.findIndex((call) => call.name === 'fill' && call.args[0] === 'evenodd');
    expect(clip).toBeGreaterThanOrEqual(0);
    expect(clip).toBeLessThan(fill);
  });
});

describe('drawGantt — entrance', () => {
  const widths = (calls: readonly Call[]) => calls.filter((call) => call.name === 'quadraticCurveTo').length;

  it('grows bars from their start edge, top lanes first, and holds text until the end', () => {
    const spec = gantt({ data: rows.slice(0, 3) });
    const m = model(spec);
    const half = draw(spec, { entranceProgress: 0.5 });
    const marks = morphFrameOf<{ marks: Array<{ key: string; rect: { x: number; width: number } }> }>(half.surface, 'gantt')!.marks;
    const share = marks.map((mark, i) => mark.rect.width / m.tasks[i].rect.width);
    marks.forEach((mark, i) => expect(mark.rect.x).toBeCloseTo(m.tasks[i].rect.x));
    expect(share[0]).toBeGreaterThan(share[2]);
    expect(share[2]).toBeLessThan(1);
    expect(dataLabels(half.labels)).toEqual([]);
    const start = draw(spec, { entranceProgress: 0 });
    expect(start.evidence.marks.drawn).toBe(0);
    expect(widths(start.calls)).toBe(0);
  });

  it('ends on exactly the static frame', () => {
    const still = draw(gantt()).calls;
    const done = draw(gantt(), { entranceProgress: 1 }).calls;
    expect(done.map((call) => [call.name, call.args])).toEqual(still.map((call) => [call.name, call.args]));
  });

  it('pops milestones in at the end of their lane’s wave', () => {
    const early = morphFrameOf<{ marks: Array<{ key: string; rect: { width: number } }> }>(draw(gantt(), { entranceProgress: 0.3 }).surface, 'gantt')!;
    expect(early.marks.find((mark) => mark.key === 'Launch')!.rect.width).toBe(0);
  });
});
describe('gantt documentation example', () => {
  it('validates and renders cleanly', () => {
    const file = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'docs', 'examples', 'gantt.json');
    const spec = JSON.parse(readFileSync(file, 'utf8')) as GanttSpec;
    expect(validateSpec(spec).errors).toEqual([]);
    const stub = createCanvasStub({ measure: (text) => String(text).length * 6 });
    const report = renderToContext({ marks: stub.ctx, width: 640, height: 400 }, spec);
    expect(report.diagnostics.filter((d) => d.severity !== 'info')).toEqual([]);
    expect(report.evidence?.marks.visible).toBe(7);
  });
});
