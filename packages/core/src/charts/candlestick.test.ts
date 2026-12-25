// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CandlestickSpec } from '../spec/types';
import type { Datum } from '../types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { EvidenceLedger } from '../render/evidence';
import { validateSpec } from '../spec/validate';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { InteractionModel } from '../interaction/types';
import { buildCandlestickModel } from '../runtime/candlestick';
import type { RenderContext } from './index';
import { drawCandlestick, type CandleMark } from './candlestick';
import { morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

const tokens = resolveTheme('light');
const size = { width: 640, height: 400 };

const rows: Datum[] = [
  { date: '2024-01-02', open: 100, high: 106, low: 98, close: 104 },
  { date: '2024-01-03', open: 104, high: 108, low: 101, close: 102 },
  { date: '2024-01-04', open: 102, high: 103, low: 95, close: 96 },
  { date: '2024-01-05', open: 96, high: 101, low: 94, close: 100 },
];

const spec = (over: Partial<CandlestickSpec> = {}, data: Datum[] = rows): CandlestickSpec => ({
  type: 'candlestick',
  data,
  encoding: {
    x: { field: 'date', type: 'temporal' },
    open: { field: 'open' },
    high: { field: 'high' },
    low: { field: 'low' },
    close: { field: 'close' },
  },
  ...over,
});

interface Drawn {
  surface: Surface;
  stub: CanvasStub;
  interaction: InteractionModel | void;
}

function draw(s: CandlestickSpec, context?: RenderContext, headless = false): Drawn {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const evidence = new EvidenceLedger();
  evidence.reset(size, s.data?.length ?? 0, tokens.color.background);
  const surface = {
    marks: { ctx: stub.ctx },
    interaction: { ctx: stub.ctx },
    overlay: headless ? undefined : document.createElement('div'),
    width: size.width,
    height: size.height,
    dpr: 1,
    headless,
    labels: new LabelLedger(),
    evidence,
  } as unknown as Surface;
  const interaction = drawCandlestick(surface, s, tokens, size, context);
  return { surface, stub, interaction };
}

const calls = (stub: CanvasStub, name: string) => stub.calls.filter((call) => call.name === name);
const marksOf = (surface: Surface) => morphFrameOf<CandleMark[]>(surface, 'candlestick')!;
const model = (s: CandlestickSpec) => buildCandlestickModel(s, tokens, size);

describe('validateSpec — candlestick', () => {
  it('accepts the documented options', () => {
    const result = validateSpec(spec({
      style: 'ohlc', increaseColor: '#14b8a6', decreaseColor: '#f97316', format: '$,.2f',
      annotations: [{ type: 'band', axis: 'y', from: 98, to: 100, label: 'Support' }],
    }));
    expect(result.errors).toEqual([]);
  });

  it('requires every OHLC channel', () => {
    const paths = validateSpec({ ...spec(), encoding: { x: { field: 'date' } } } as unknown as CandlestickSpec).errors.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(['encoding.open', 'encoding.high', 'encoding.low', 'encoding.close']));
  });

  it('rejects a misspelled style with a repair and non-string colors / formats', () => {
    const style = validateSpec(spec({ style: 'candles' as never })).errors.find((e) => e.path === 'style');
    expect(style?.fix).toEqual([{ op: 'replace', path: '/style', value: 'candle' }]);
    const { errors, warnings } = validateSpec(spec({ increaseColor: 3 as never, decreaseColor: '' as never, format: 2 as never }));
    expect(errors.map((e) => e.path).sort()).toEqual(['format', 'increaseColor']);
    expect(warnings.map((w) => w.path)).toContain('decreaseColor');
  });
});

describe('validateSpec — moving averages', () => {
  it('rejects windows that are not whole periods, and warns about ones longer than the data', () => {
    for (const movingAverages of [20, [0], [2.5], ['20']]) {
      expect(validateSpec(spec({ movingAverages: movingAverages as never })).errors.map((e) => e.path)).toEqual(['movingAverages']);
    }
    const result = validateSpec(spec({ movingAverages: [2, 5] }));
    expect(result.errors).toEqual([]);
    expect(result.warnings.map((w) => w.message)).toEqual([expect.stringContaining('5-period average')]);
  });
});

describe('drawCandlestick — static draw', () => {
  it('records one logical box mark per candle with complete row accounting', () => {
    const { surface } = draw(spec());
    const evidence = surface.evidence.snapshot();
    expect(evidence.coverage.marks).toBe('complete');
    expect(evidence.marks.byKind.box).toEqual({ drawn: 4, visible: 4 });
    expect(evidence.geometry.nonFinite).toBe(0);
    expect(evidence.data).toMatchObject({ representation: 'rows', inputRows: 4, representedRows: 4, omittedRows: 0 });
  });

  it('batches each color into one wick path and one body path', () => {
    const { stub } = draw(spec());
    // Two colors → two body fills (the axis chrome only strokes).
    expect(calls(stub, 'fill')).toHaveLength(2);
    const dense = Array.from({ length: 1000 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, 1) + i * 3_600_000).toISOString(),
      open: 100 + (i % 7), high: 109, low: 95, close: 100 + (i % 5),
    }));
    const big = draw(spec({}, dense));
    expect(calls(big.stub, 'fill').length).toBeLessThanOrEqual(2);
    expect(big.surface.evidence.snapshot().marks.byKind.box).toEqual({ drawn: 1000, visible: 1000 });
  });

  it('paints bodies from open to close and wicks out to the extremes, never through the body', () => {
    const { stub } = draw(spec());
    const m = model(spec());
    const rects = calls(stub, 'rect').map((call) => call.args as number[]);
    for (const candle of m.candles) {
      const top = Math.min(candle.openY, candle.closeY);
      const height = Math.max(1, Math.abs(candle.openY - candle.closeY));
      expect(rects).toContainEqual([candle.cx - candle.width / 2, top, candle.width, height]);
    }
    const moves = calls(stub, 'moveTo').map((call) => call.args as number[]);
    const first = m.candles[0];
    expect(moves).toContainEqual([first.cx, first.top]);
    expect(moves).toContainEqual([first.cx, Math.max(first.openY, first.closeY)]);
  });

  it('draws OHLC bars as strokes with an open tick left and a close tick right', () => {
    const { stub, surface } = draw(spec({ style: 'ohlc' }));
    expect(calls(stub, 'fill')).toHaveLength(0);
    const m = model(spec({ style: 'ohlc' }));
    const moves = calls(stub, 'moveTo').map((call) => call.args as number[]);
    const lines = calls(stub, 'lineTo').map((call) => call.args as number[]);
    for (const candle of m.candles) {
      const half = candle.stroke / 2;
      expect(lines).toContainEqual([candle.cx - half, candle.openY]);
      expect(moves).toContainEqual([candle.cx + half, candle.closeY]);
    }
    expect(surface.evidence.snapshot().marks.byKind.box?.visible).toBe(4);
  });

  it('dims candles outside a highlight and flags the dimming as intentional', () => {
    const emphasis = { match: (row: Datum) => row.date === '2024-01-03', dim: 0.25 };
    const { stub, surface } = draw(spec(), { emphasis });
    expect(stub.alphas()).toContain(0.25);
    expect(stub.alphas()).toContain(1);
    const samples = surface.evidence.snapshot().colors.samples;
    expect(samples.some((sample) => sample.intentionalDim && sample.opacity === 0.25)).toBe(true);
    expect(marksOf(surface).map((mark) => mark.emph)).toEqual([0.25, 1, 0.25, 0.25]);
  });

  it('draws hand-drawn candles in sketch mode', () => {
    const { stub, surface } = draw(spec({ sketch: true }));
    expect(calls(stub, 'bezierCurveTo').length).toBeGreaterThan(0);
    expect(surface.evidence.snapshot().marks.byKind.box).toEqual({ drawn: 4, visible: 4 });
  });

  it('draws annotations over the candles, with labels in the overlay', () => {
    const { stub, surface } = draw(spec({
      annotations: [
        { type: 'band', axis: 'y', from: 96, to: 98, label: 'Support zone' },
        { type: 'line', axis: 'x', value: '2024-01-04', label: 'Earnings' },
      ],
    }));
    expect(calls(stub, 'fillRect').length).toBeGreaterThan(0);
    expect(surface.overlay.textContent).toContain('Support zone');
    expect(surface.overlay.textContent).toContain('Earnings');
  });

  it('shows a no-data message and draws no marks for empty or unusable data', () => {
    const empty = draw(spec({}, []));
    expect(empty.surface.overlay.textContent).toContain('No data');
    expect(empty.surface.evidence.snapshot().marks.drawn).toBe(0);
    expect(empty.interaction).toBeUndefined();
    expect(marksOf(empty.surface)).toEqual([]);
    const unusable = draw(spec({}, rows.map((row) => ({ ...row, close: 'n/a' }))));
    expect(unusable.surface.overlay.textContent).toContain('No values');
    expect(unusable.surface.evidence.snapshot().data).toMatchObject({ representedRows: 0, omittedRows: 4 });
  });

  it('paints every label onto the canvas when headless', () => {
    const { stub, surface } = draw(spec({ title: 'Daily price' }), undefined, true);
    expect(stub.texts).toContain('Daily price');
    expect(stub.texts.length).toBeGreaterThan(4);
    expect(surface.labels.records.some((record) => record.role === 'axis-label')).toBe(true);
    const empty = draw(spec({}, []), undefined, true);
    expect(empty.stub.texts).toContain('No data');
  });
});

describe('drawCandlestick — interaction', () => {
  it('hovers the candle nearest the pointer with its raw OHLC and signed change', () => {
    const { interaction } = draw(spec());
    const m = model(spec());
    const candle = m.candles[1];
    const hover = interaction!.hitTest(candle.cx + 3, m.plot.y + 4);
    expect(hover?.content.title).toBe('Jan 3, 2024');
    expect(hover?.content.rows.map((row) => [row.label, row.value])).toEqual([
      ['Open', '104'], ['High', '108'], ['Low', '101'], ['Close', '102'], ['Change', '-2 (-1.92%)'],
    ]);
    expect(hover?.content.rows[4].swatch).toBe(tokens.color.negative);
    expect(hover?.anchorX).toBe(candle.cx);
    const up = interaction!.hitTest(m.candles[3].cx, m.plot.y + m.plot.height - 2);
    expect(up?.content.rows[4].value).toBe('+4 (+4.17%)');
    expect(interaction!.hitTest(m.plot.x - 40, m.plot.y + 10)).toBeNull();
  });

  it('reports volume and averages in the tooltip, and focuses the volume bar with its candle', () => {
    const data = rows.map((row, i) => ({ ...row, volume: [1200, 3400, null, 800][i] }));
    const full = spec({ movingAverages: [2], encoding: { ...spec().encoding, volume: { field: 'volume' } } }, data);
    const { interaction, surface } = draw(full);
    const m = model(full);
    const at = (i: number) => interaction!.hitTest(m.candles[i].cx, m.volume!.plot.y + 5)!;
    const extras = (i: number) => at(i).content.rows.slice(5).map((row) => `${row.label} ${row.value}`);
    expect([0, 1, 2].map(extras)).toEqual([['Volume 1,200'], ['Volume 3,400', 'MA 2 103.00'], ['MA 2 99.00']]);

    const painted = createCanvasStub();
    at(1).draw!(painted.ctx);
    const rects = painted.calls.filter((call) => call.name === 'rect').map((call) => call.args as number[]);
    const [, y, , height] = rects.at(-1)!;
    expect(y).toBe(m.volume!.plot.y + m.volume!.plot.height - m.candles[1].volumeHeight);
    expect(height).toBe(m.candles[1].volumeHeight);
    expect(painted.calls.filter((call) => call.name === 'arc').map((call) => call.args.slice(0, 2))).toEqual([[m.candles[1].cx, m.candles[1].averageYs[0]]]);

    expect(surface.evidence.snapshot().marks.byKind).toMatchObject({ box: { drawn: 4 }, bar: { drawn: 3, visible: 3 } });
    expect(surface.overlay.textContent).toContain('Volume');
  });

  it('uses the spec format and field titles in the tooltip', () => {
    const titled = spec({ format: '$,.2f', encoding: { ...spec().encoding, close: { field: 'close', title: 'Last' } } });
    const { interaction } = draw(titled);
    const hover = interaction!.hitTest(model(titled).candles[0].cx, 120);
    expect(hover?.content.rows[3]).toMatchObject({ label: 'Last', value: '$104.00' });
    expect(hover?.content.rows[4].value).toBe('+$4.00 (+4.00%)');
  });

  it('publishes a point selection on the period', () => {
    const { interaction } = draw(spec());
    const m = model(spec());
    expect(interaction!.pick!(m.candles[2].cx - 2, m.plot.y + 30)).toEqual({ kind: 'point', fields: ['date'], tuples: [['2024-01-04']] });
    expect(interaction!.pick!(m.plot.x + m.plot.width + 50, m.plot.y + 30)).toBeNull();
  });

  it('recedes every other candle behind a veil with a cutout around the hovered one', () => {
    const { interaction } = draw(spec());
    const m = model(spec());
    const hover = interaction!.hitTest(m.candles[0].cx, m.plot.y + 20)!;
    const veil = createCanvasStub();
    hover.draw!(veil.ctx);
    const fills = veil.calls.filter((call) => call.name === 'fill');
    expect(fills).toEqual([{ name: 'fill', args: ['evenodd'] }]);
    expect(veil.calls.some((call) => call.name === 'clip')).toBe(true);
    // The veil (and the clip that keeps it there) covers the plot; the last rect is the cutout.
    const rects = veil.calls.filter((call) => call.name === 'rect').map((call) => call.args as number[]);
    expect(rects[0]).toEqual([m.plot.x, m.plot.y, m.plot.width, m.plot.height]);
    const [x, y, w, h] = rects[rects.length - 1];
    expect(x).toBeLessThan(m.candles[0].cx - m.candles[0].width / 2);
    expect(x + w).toBeGreaterThan(m.candles[0].cx + m.candles[0].width / 2);
    expect(y).toBeLessThanOrEqual(m.candles[0].top);
    expect(y + h).toBeGreaterThanOrEqual(m.candles[0].bottom);

    // The cutout glides from the previous hover's candle.
    const next = interaction!.hitTest(m.candles[2].cx, m.plot.y + 20)!;
    const glide = createCanvasStub();
    next.paint!(glide.ctx, { focus: 1, glide: 0.5, from: hover });
    const mid = glide.calls.filter((call) => call.name === 'rect').at(-1)!.args as number[];
    expect(mid[0]).toBeGreaterThan(x);
    expect(mid[0]).toBeLessThan(m.candles[2].cx);
  });

  it('keeps sketch charts on their classic hover (no veil)', () => {
    const { interaction } = draw(spec({ sketch: true }));
    const m = model(spec({ sketch: true }));
    const hover = interaction!.hitTest(m.candles[0].cx, m.plot.y + 20)!;
    const veil = createCanvasStub();
    hover.draw!(veil.ctx);
    expect(veil.methodCalls('fill')).toBe(0);
  });
});

describe('drawCandlestick — entrance', () => {
  it('draws nothing at the very start of the entrance', () => {
    const { stub, surface } = draw(spec(), { entranceProgress: 0 });
    expect(calls(stub, 'fill')).toHaveLength(0);
    expect(surface.evidence.snapshot().marks.visible).toBe(0);
  });

  it('opens bodies from the open price and sweeps left to right', () => {
    const data = Array.from({ length: 12 }, (_, i) => ({
      date: new Date(2024, 0, 2 + i), open: 100, high: 112, low: 88, close: i % 2 ? 94 : 106,
    }));
    const half = marksOf(draw(spec({}, data), { entranceProgress: 0.45 }).surface);
    const final = marksOf(draw(spec({}, data)).surface);
    const grown = (i: number) => Math.abs(half[i].closeY - half[i].openY) / Math.abs(final[i].closeY - final[i].openY);
    expect(grown(0)).toBeGreaterThan(grown(11));
    for (let i = 0; i < data.length; i++) {
      // Every body grows out of its own open price.
      expect(half[i].openY).toBe(final[i].openY);
      expect(half[i].top).toBeGreaterThanOrEqual(final[i].top);
      expect(half[i].bottom).toBeLessThanOrEqual(final[i].bottom);
    }
  });

  it('ends exactly on the static frame', () => {
    const still = draw(spec()).stub;
    const done = draw(spec(), { entranceProgress: 1 }).stub;
    expect(done.calls).toEqual(still.calls);
    expect(done.alphas()).toEqual(still.alphas());
  });
});
