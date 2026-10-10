import type { ChartSpec } from 'graphein';
import type { Story, StoryArgs, StoryControl } from './types';

type Bar = { date: string; open: number; high: number; low: number; close: number };

/** Numerical Recipes LCG — deterministic, so canonical screenshots never drift. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Standard normal draw (Box–Muller) from a seeded uniform source. */
function gaussian(rand: () => number): number {
  const u = Math.max(1e-9, rand());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

const cents = (value: number): number => Math.round(value * 100) / 100;

/** A local calendar date as `YYYY-MM-DD` (never via UTC, so no timezone can shift the day). */
function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * A seeded random walk of OHLC bars. `drift(i)` steers the session's expected
 * move (a rally, a pullback, a base), so the story has real support/resistance.
 */
function walk(opts: {
  count: number;
  seed: number;
  start: number;
  first: Date;
  /** Calendar days between bars (1 = daily, 7 = weekly). */
  stepDays: number;
  /** Skip Saturdays and Sundays (daily equities). */
  tradingDays?: boolean;
  volatility: number;
  drift: (i: number) => number;
}): Bar[] {
  const rand = lcg(opts.seed);
  const rows: Bar[] = [];
  let close = opts.start;
  let day = new Date(opts.first.getFullYear(), opts.first.getMonth(), opts.first.getDate());
  while (rows.length < opts.count) {
    const weekend = day.getDay() === 0 || day.getDay() === 6;
    if (!opts.tradingDays || !weekend) {
      const i = rows.length;
      const open = close + gaussian(rand) * opts.volatility * 0.35;
      const next = open + opts.drift(i) + gaussian(rand) * opts.volatility;
      const high = Math.max(open, next) + Math.abs(gaussian(rand)) * opts.volatility * 0.55;
      const low = Math.min(open, next) - Math.abs(gaussian(rand)) * opts.volatility * 0.55;
      rows.push({ date: isoDate(day), open: cents(open), high: cents(high), low: cents(low), close: cents(next) });
      close = next;
    }
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + opts.stepDays);
  }
  return rows;
}

/** ~Three months of daily sessions: a rally into resistance, a pullback to support, a recovery. */
function dailySessions(): Bar[] {
  return walk({
    count: 62,
    seed: 20240102,
    start: 142,
    first: new Date(2024, 0, 2),
    stepDays: 1,
    tradingDays: true,
    volatility: 1.35,
    drift: (i) => (i < 22 ? 0.95 : i < 38 ? -0.85 : i < 52 ? 0.6 : 0.05),
  });
}

/** A year of weekly bars for a broad index. */
function weeklyIndex(): Bar[] {
  return walk({
    count: 52,
    seed: 52,
    start: 4710,
    first: new Date(2023, 0, 2),
    stepDays: 7,
    volatility: 42,
    drift: (i) => 9 + Math.sin(i / 6.5) * 26,
  });
}

/** Six weeks of sessions for a volatile name, listed gap-free by session. */
function sessionBars(): Bar[] {
  return walk({
    count: 30,
    seed: 777,
    start: 38.5,
    first: new Date(2024, 2, 4),
    stepDays: 1,
    tradingDays: true,
    volatility: 0.95,
    drift: (i) => (i < 12 ? -0.35 : 0.42),
  });
}

const DAILY = dailySessions();
const WEEKLY = weeklyIndex();
const SESSIONS = sessionBars();

const ohlcEncoding = (x: { field: string; type: 'temporal' | 'ordinal'; format?: string; title?: string }) => ({
  x,
  open: { field: 'open' },
  high: { field: 'high' },
  low: { field: 'low' },
  close: { field: 'close' },
});

const styleControl: StoryControl = {
  id: 'style',
  kind: 'select',
  label: 'Style',
  options: [{ value: 'candle', label: 'Candles' }, { value: 'ohlc', label: 'OHLC bars' }],
  default: 'candle',
};

const story = (s: Story) => s;

/** Candlestick stories. */
export const candlestickStories: Story[] = [
  story({
    id: 'candlestick-daily-price',
    group: 'Candlestick',
    title: 'Candlestick — Daily price action',
    blurb: 'Sixty-two daily sessions on a time axis: wicks span each low → high, bodies open → close in the up/down color, with a resistance line, a support band and an earnings marker. Weekends stay as real calendar gaps.',
    tags: ['temporal', 'ohlc', 'annotations'],
    wide: true,
    controls: [styleControl, { id: 'levels', kind: 'toggle', label: 'Support & resistance', default: true }],
    spec: (a: StoryArgs = {}): ChartSpec => {
      const peak = Math.max(...DAILY.slice(0, 30).map((row) => row.high));
      const trough = Math.min(...DAILY.slice(20, 45).map((row) => row.low));
      const levels = a.levels ?? true;
      return {
        type: 'candlestick',
        data: DAILY,
        encoding: ohlcEncoding({ field: 'date', type: 'temporal' }),
        style: a.style === 'ohlc' ? 'ohlc' : 'candle',
        format: '$,.2f',
        axes: { y: { format: '$,.0f' } },
        title: { text: 'ACME Corp. — daily price', subtitle: 'Jan – Mar 2024 · NASDAQ: ACME' },
        annotations: levels
          ? [
              { type: 'line', axis: 'y', value: Math.round(peak), label: `Resistance $${Math.round(peak)}` },
              { type: 'band', axis: 'y', from: Math.floor(trough), to: Math.floor(trough) + 2, label: 'Support zone', labelPosition: 'start' },
              { type: 'line', axis: 'x', value: DAILY[33].date, label: 'Q4 earnings', labelPosition: 'start', strokeDash: [2, 3] },
            ]
          : undefined,
      };
    },
  }),
  story({
    id: 'candlestick-weekly-ohlc',
    group: 'Candlestick',
    title: 'Candlestick — Weekly OHLC bars',
    blurb: 'A year of weekly bars in the classic OHLC style: the stem spans the week’s range, the left tick marks the open and the right tick the close.',
    tags: ['temporal', 'ohlc-style', 'weekly'],
    spec: (): ChartSpec => ({
      type: 'candlestick',
      data: WEEKLY,
      encoding: ohlcEncoding({ field: 'date', type: 'temporal' }),
      style: 'ohlc',
      format: ',.0f',
      title: { text: 'Broad market index — weekly', subtitle: '2023 · one bar per week' },
    }),
  }),
  story({
    id: 'candlestick-trading-sessions',
    group: 'Candlestick',
    title: 'Candlestick — Gap-free trading sessions',
    blurb: 'An ordinal x lists sessions edge to edge — no weekend gaps — with custom up/down colors and an Up/Down legend. Hover a session for its open, high, low, close and change.',
    tags: ['ordinal', 'custom-colors', 'legend'],
    controls: [{ id: 'gapless', kind: 'toggle', label: 'Gap-free sessions', default: true }],
    spec: (a: StoryArgs = {}): ChartSpec => ({
      type: 'candlestick',
      data: SESSIONS,
      encoding: ohlcEncoding(
        (a.gapless ?? true)
          ? { field: 'date', type: 'ordinal', format: '%b %e', title: 'Session' }
          : { field: 'date', type: 'temporal', title: 'Session' },
      ),
      increaseColor: '#14b8a6',
      decreaseColor: '#f97316',
      format: '$,.2f',
      legend: { position: 'top' },
      title: { text: 'Volatile name — 30 sessions', subtitle: 'Mar – Apr 2024 · teal closes up, orange closes down' },
    }),
  }),
];
