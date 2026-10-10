// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CandlestickSpec } from '../spec/types';
import type { Datum } from '../types';
import { resolveTheme } from '../theme';
import { buildCandlestickModel, candleWidths, MAX_BODY_WIDTH, priceTickLabels } from './candlestick';

const light = resolveTheme('light');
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

const build = (s: CandlestickSpec, w = size.width, h = size.height) => buildCandlestickModel(s, light, { width: w, height: h });

function dailyRows(count: number, start = new Date(2024, 0, 1)): Datum[] {
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const open = 100 + Math.sin(i / 3) * 8;
    const close = open + Math.cos(i) * 3;
    return { date: day, open, high: Math.max(open, close) + 1.5, low: Math.min(open, close) - 1.5, close };
  });
}

describe('buildCandlestickModel — rows', () => {
  it('draws one candle per usable row, colored by direction', () => {
    const model = build(spec());
    expect(model.candles).toHaveLength(4);
    expect(model.unrepresented).toBe(0);
    expect(model.candles.map((c) => c.up)).toEqual([true, false, false, true]);
    expect(model.candles.map((c) => c.color)).toEqual([light.color.positive, light.color.negative, light.color.negative, light.color.positive]);
    expect(model.candles.map((c) => c.sourceIndex)).toEqual([0, 1, 2, 3]);
  });

  it('skips rows with a missing period or any unusable price, never inventing values', () => {
    const model = build(spec({}, [
      ...rows,
      { date: '2024-01-06', open: null, high: 5, low: 1, close: 2 },
      { date: '2024-01-07', open: 1, high: '1e309', low: 1, close: 1 },
      { date: 'not-a-date', open: 1, high: 2, low: 0, close: 1 },
      { date: '2024-01-08', open: ' ', high: 2, low: 0, close: 1 },
      { note: 'unrelated row' },
    ]));
    expect(model.candles).toHaveLength(4);
    expect(model.unrepresented).toBe(5);
  });

  it('accepts numeric strings and Date periods', () => {
    const model = build(spec({}, [
      { date: new Date(2024, 0, 2), open: '10', high: '12', low: '9', close: '11' },
      { date: new Date(2024, 0, 3), open: '11', high: '13', low: '10', close: '10.5' },
    ]));
    expect(model.candles.map((c) => [c.open, c.high, c.low, c.close])).toEqual([[10, 12, 9, 11], [11, 13, 10, 10.5]]);
  });

  it('draws an inconsistent range to its true extremes and keeps the raw prices', () => {
    // High below the open and close; low above the close.
    const model = build(spec({}, [
      { date: '2024-01-02', open: 100, high: 99, low: 101, close: 104 },
      { date: '2024-01-03', open: 102, high: 104, low: 98, close: 103 },
    ]));
    const [odd] = model.candles;
    expect([odd.open, odd.high, odd.low, odd.close]).toEqual([100, 99, 101, 104]);
    expect(odd.lo).toBe(99);
    expect(odd.hi).toBe(104);
    expect(odd.top).toBe(Math.round(model.yScale.map(104)));
    expect(odd.bottom).toBe(Math.round(model.yScale.map(99)));
    expect(odd.top).toBeLessThanOrEqual(Math.min(odd.openY, odd.closeY));
    expect(odd.bottom).toBeGreaterThanOrEqual(Math.max(odd.openY, odd.closeY));
  });

  it('keeps repeated periods as separate candles', () => {
    const model = build(spec({}, [...rows, { ...rows[0] }]));
    expect(model.candles).toHaveLength(5);
    expect(model.candles[4].key).toBe(model.candles[0].key);
    expect(model.candles[4].cx).toBe(model.candles[0].cx);
  });

  it('falls back to theme colors for unparseable custom colors', () => {
    expect(build(spec({ increaseColor: '#0ea5e9', decreaseColor: 'rgb(249, 115, 22)' })).candles.map((c) => c.color))
      .toEqual(['#0ea5e9', 'rgb(249, 115, 22)', 'rgb(249, 115, 22)', '#0ea5e9']);
    expect(build(spec({ increaseColor: 'not-a-color' })).increaseColor).toBe(light.color.positive);
  });
});

describe('buildCandlestickModel — period axis', () => {
  it('pads a time axis by half a period so the first and last bodies stay whole', () => {
    const model = build(spec());
    const domain = model.base.x.continuous!.domain;
    expect(domain[0]).toBe(new Date(2024, 0, 2).getTime() - 43_200_000);
    expect(domain[1]).toBe(new Date(2024, 0, 5).getTime() + 43_200_000);
    for (const candle of model.candles) {
      expect(candle.cx - candle.width / 2).toBeGreaterThanOrEqual(model.plot.x);
      expect(candle.cx + candle.width / 2).toBeLessThanOrEqual(model.plot.x + model.plot.width);
    }
    expect(model.base.x.kind).toBe('time');
    expect(Math.abs(model.base.x.pixel('2024-01-03')! - model.candles[1].cx)).toBeLessThanOrEqual(1);
  });

  it('never subdivides daily candles into hours, even when narrow', () => {
    for (const width of [240, 380, 640, 980]) {
      const labels = build(spec(), width, 300).base.xTicks.map((tick) => tick.label);
      expect(labels.length, `${width}px`).toBeGreaterThan(0);
      expect(labels.some((label) => /\d\d:\d\d/.test(label)), `${width}px: ${labels.join(', ')}`).toBe(false);
    }
  });

  it('refines a sparse calendar interval (two month starts across a quarter) to fit the width', () => {
    const model = build(spec({}, dailyRows(90)), 820, 460);
    expect(model.base.xTicks.length).toBeGreaterThanOrEqual(4);
    const positions = model.base.xTicks.map((tick) => tick.pos);
    for (const pos of positions) {
      expect(pos).toBeGreaterThanOrEqual(model.plot.x - 0.5);
      expect(pos).toBeLessThanOrEqual(model.plot.x + model.plot.width + 0.5);
    }
  });

  it('labels a single period instead of splitting its slot into hours', () => {
    const model = build(spec({}, [rows[0]]));
    expect(model.base.xTicks.map((tick) => tick.label)).toEqual(['Jan 2, 2024']);
    expect(model.candles[0].cx).toBeCloseTo(model.plot.x + model.plot.width / 2, 0);
    expect(model.candles[0].width).toBe(MAX_BODY_WIDTH);
  });

  it('lays an ordinal period out on an evenly spaced index axis (no calendar gaps)', () => {
    const weekdays = [
      { date: '2024-01-04', open: 1, high: 3, low: 0, close: 2 },
      { date: '2024-01-05', open: 2, high: 3, low: 1, close: 1.5 },
      { date: '2024-01-08', open: 1.5, high: 4, low: 1, close: 3.5 },
    ];
    const model = build(spec({ encoding: { ...spec().encoding, x: { field: 'date', type: 'ordinal', format: '%b %e' } } }, weekdays));
    expect(model.axis).toBe('band');
    const [a, b, c] = model.candles.map((candle) => candle.cx);
    expect(Math.abs((c - b) - (b - a))).toBeLessThanOrEqual(1);
    expect(model.base.xTicks.map((tick) => tick.label)).toEqual(['Jan 4', 'Jan 5', 'Jan 8']);
    expect(Math.abs(model.base.x.pixel('2024-01-05')! - model.candles[1].cx)).toBeLessThanOrEqual(1);
    expect(model.candles[0].label).toBe('Jan 4');
  });

  it('thins a crowded index axis evenly so its labels never collide', () => {
    const many = dailyRows(120).map((row) => ({ ...row, date: (row.date as Date).toISOString().slice(0, 10) }));
    const model = build(spec({ encoding: { ...spec().encoding, x: { field: 'date', type: 'ordinal' } } }, many), 640, 360);
    expect(model.thinnedTicks).toBeGreaterThan(0);
    const ticks = model.base.xTicks;
    expect(ticks.length + model.thinnedTicks).toBe(120);
    const gaps = ticks.slice(1).map((tick, i) => tick.pos - ticks[i].pos);
    expect(Math.min(...gaps)).toBeGreaterThan(30);
  });

  it('uses a linear axis for quantitative periods', () => {
    const indexed = rows.map((row, i) => ({ ...row, date: i + 1 }));
    const model = build(spec({ encoding: { ...spec().encoding, x: { field: 'date', type: 'quantitative' } } }, indexed));
    expect(model.axis).toBe('linear');
    expect(model.base.x.continuous!.domain).toEqual([0.5, 4.5]);
    expect(model.candles[0].label).toBe('1');
  });

  it('honors an explicit temporal domain', () => {
    const model = build(spec({ encoding: { ...spec().encoding, x: { field: 'date', type: 'temporal', scale: { domain: ['2024-01-01', '2024-01-10'] } } } }));
    expect(model.base.x.continuous!.domain).toEqual([new Date(2024, 0, 1).getTime(), new Date(2024, 0, 10).getTime()]);
  });
});

describe('buildCandlestickModel — price axis', () => {
  it('fits the price range with a little air, never forcing zero', () => {
    const model = build(spec());
    const [d0, d1] = model.yScale.domain;
    expect(d0).toBeGreaterThan(80);
    expect(d0).toBeLessThan(94);
    expect(d1).toBeGreaterThan(108);
    expect(d1).toBeLessThan(115);
    for (const candle of model.candles) {
      expect(candle.top).toBeGreaterThanOrEqual(model.plot.y);
      expect(candle.bottom).toBeLessThanOrEqual(model.plot.y + model.plot.height);
    }
    const ticks = model.base.yTicks.map((tick) => tick.value as number);
    expect(ticks.every((value) => value >= d0 && value <= d1)).toBe(true);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
  });

  it('formats price ticks with the spec format', () => {
    const labels = build(spec({ format: '$,.2f' })).base.yTicks.map((tick) => tick.label);
    expect(labels.every((label) => /^\$\d+\.\d\d$/.test(label))).toBe(true);
    const axisFormat = build(spec({ format: '$,.2f', axes: { y: { format: '$,.0f' } } })).base.yTicks.map((tick) => tick.label);
    expect(axisFormat.every((label) => /^\$\d+$/.test(label))).toBe(true);
  });

  it('keeps price tick labels distinct at any magnitude', () => {
    expect(priceTickLabels([100, 100.5, 101])).toEqual(['100.0', '100.5', '101.0']);
    expect(priceTickLabels([95, 100, 105])).toEqual(['95', '100', '105']);
    const huge = priceTickLabels([1.232e11, 1.234e11, 1.236e11]);
    expect(new Set(huge).size).toBe(3);
    const tiny = priceTickLabels([0.0000095, 0.00001, 0.0000105]);
    expect(new Set(tiny).size).toBe(3);
  });

  it('gives a flat or zero price series a usable scale', () => {
    const flat = build(spec({}, rows.map((row) => ({ ...row, open: 42, high: 42, low: 42, close: 42 }))));
    expect(flat.yScale.domain[0]).toBeLessThan(42);
    expect(flat.yScale.domain[1]).toBeGreaterThan(42);
    const zero = build(spec({}, rows.map((row) => ({ ...row, open: 0, high: 0, low: 0, close: 0 }))));
    expect(zero.yScale.domain).toEqual([-1, 1]);
    for (const candle of [...flat.candles, ...zero.candles]) expect(candle.openY).toBe(candle.closeY);
  });

  it('infers a tooltip price precision from the data', () => {
    expect(build(spec()).priceFormat).toBe(',.0f');
    expect(build(spec({}, [{ date: '2024-01-02', open: 10.5, high: 11.25, low: 10, close: 11 }])).priceFormat).toBe(',.2f');
    expect(build(spec({ format: '$,.2f' })).priceFormat).toBe('$,.2f');
  });
});

describe('candle geometry', () => {
  it('bounds body widths and keeps them centered on the wick', () => {
    expect(candleWidths(0.2)).toEqual({ width: 1, stroke: 1 });
    expect(candleWidths(6.3)).toEqual({ width: 5, stroke: 1 });
    expect(candleWidths(200)).toEqual({ width: MAX_BODY_WIDTH, stroke: 2 });
    for (let room = 0; room < 40; room += 0.7) {
      const { width, stroke } = candleWidths(room);
      expect(width).toBeGreaterThanOrEqual(1);
      expect(width).toBeLessThanOrEqual(MAX_BODY_WIDTH);
      expect((width - stroke) % 2).toBe(0);
    }
  });

  it('snaps wicks and body edges to whole pixels', () => {
    const model = build(spec({}, dailyRows(30)));
    for (const candle of model.candles) {
      expect(candle.stroke).toBe(1);
      expect(candle.cx % 1).toBe(0.5);
      expect(Number.isInteger(candle.cx - candle.width / 2)).toBe(true);
      expect([candle.top, candle.bottom, candle.openY, candle.closeY].every(Number.isInteger)).toBe(true);
    }
  });

  it('places OHLC ticks on half pixels for a crisp 1px stroke', () => {
    const model = build(spec({ style: 'ohlc' }, dailyRows(60)));
    for (const candle of model.candles) {
      expect(candle.stroke).toBe(1);
      expect(candle.openY % 1).toBe(0.5);
      expect(candle.closeY % 1).toBe(0.5);
    }
  });

  it('narrows to 1px candles for a thousand periods and stays finite', () => {
    const dense = Array.from({ length: 1000 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, 1) + i * 3_600_000).toISOString(),
      open: 100 + (i % 7), high: 108 + (i % 7), low: 96 + (i % 5), close: 101 + (i % 9),
    }));
    const model = build(spec({}, dense), 820, 460);
    expect(model.candles).toHaveLength(1000);
    expect(model.bodyWidth).toBe(1);
    for (const candle of model.candles) {
      expect([candle.cx, candle.top, candle.bottom, candle.openY, candle.closeY].every(Number.isFinite)).toBe(true);
    }
  });

  it('stays finite for huge, tiny and negative prices', () => {
    for (const factor of [1.23456789e9, 1e-7, -1]) {
      const model = build(spec({}, rows.map((row) => ({
        ...row, open: Number(row.open) * factor, high: Number(row.high) * factor, low: Number(row.low) * factor, close: Number(row.close) * factor,
      }))));
      expect(model.candles).toHaveLength(4);
      for (const candle of model.candles) {
        expect([candle.cx, candle.top, candle.bottom, candle.openY, candle.closeY].every(Number.isFinite)).toBe(true);
        expect(candle.top).toBeLessThanOrEqual(candle.bottom);
      }
    }
  });
});

describe('base model chrome', () => {
  it('hides axes when nothing is drawable', () => {
    const model = build(spec({}, []));
    expect(model.candles).toEqual([]);
    expect(model.base.spec.axes?.x?.show).toBe(false);
    expect(model.base.spec.axes?.y?.show).toBe(false);
    expect(model.base.xTicks).toEqual([]);
    expect(model.base.yTicks).toEqual([]);
  });

  it('carries annotations, titles and axis config to the shared chrome', () => {
    const annotations = [{ type: 'line' as const, axis: 'y' as const, value: 100, label: 'Support' }];
    const model = build(spec({ annotations, title: 'Price', axes: { x: { title: 'Session' }, y: { title: 'USD', grid: false } } }));
    expect((model.base.spec as { annotations?: unknown }).annotations).toBe(annotations);
    expect(model.base.spec.title).toBe('Price');
    expect(model.base.spec.axes?.x?.title).toBe('Session');
    expect(model.base.spec.axes?.y?.grid).toBe(false);
    expect(model.base.y.pixel(100)).toBeCloseTo(model.yScale.map(100));
  });

  it('shows an Up / Down legend only when asked', () => {
    expect(build(spec()).frame.legendItems).toBeUndefined();
    const shown = build(spec({ legend: true }));
    expect(shown.frame.legendItems?.map((item) => item.label)).toEqual(['Up', 'Down']);
    expect(shown.base.series.map((series) => series.color)).toEqual([light.color.positive, light.color.negative]);
    expect(build(spec({ legend: { show: false } })).frame.legendItems).toBeUndefined();
  });
});
