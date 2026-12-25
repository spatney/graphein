/** Prices per period. */
import type { ChartSpec } from 'graphein';
import { select, toggle } from './controls';
import type { Story, StoryArgs } from './types';

type Bar = { date: string; open: number; high: number; low: number; close: number };
type TradedBar = Bar & { volume: number };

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

/** Two years of sessions with the shares traded, which jump when the price does. */
function tradedSessions(): TradedBar[] {
  const rand = lcg(31);
  return walk({
    count: 500,
    seed: 90210,
    start: 61,
    first: new Date(2023, 0, 3),
    stepDays: 1,
    tradingDays: true,
    volatility: 1.15,
    drift: (i) => (i < 140 ? 0.12 : i < 230 ? -0.16 : i < 400 ? 0.2 : 0.02),
  }).map((bar) => ({ ...bar, volume: Math.round((2.1 + rand() * 1.6 + (Math.abs(bar.close - bar.open) / bar.open) * 95) * 100_000) }));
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

export const candlestickStories: Story[] = [
  {
    id: 'candlestick-daily-price',
    type: 'candlestick',
    group: 'Candlestick',
    title: 'Daily prices with levels',
    blurb: '62 trading days with a resistance line, a support band and the earnings date marked.',
    asks: ['change'],
    tags: ['ohlc', 'stock', 'finance', 'trading'],
    controls: [
      select('style', 'Style', [['candle', 'Candles'], ['ohlc', 'Open and close ticks']]),
      toggle('levels', 'Support and resistance', true),
    ],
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
  },
  {
    id: 'candlestick-volume-averages',
    type: 'candlestick',
    group: 'Candlestick',
    title: 'Volume, averages and zoom',
    blurb: '500 sessions with the shares traded below them and two moving averages. Scroll or pinch to get down to single days.',
    asks: ['change'],
    tags: ['ohlc', 'stock', 'finance', 'trading', 'moving average', 'interactive', 'pan'],
    size: 'wide',
    controls: [toggle('averages', 'Averages of 20 and 50 days', true), toggle('volume', 'Volume', true)],
    spec: (a: StoryArgs = {}): ChartSpec => ({
      type: 'candlestick',
      data: tradedSessions(),
      encoding: {
        ...ohlcEncoding({ field: 'date', type: 'ordinal', format: '%b %e, %Y' }),
        ...(a.volume !== false && { volume: { field: 'volume', title: 'Shares traded', format: '.2s' } }),
      },
      movingAverages: a.averages !== false ? [20, 50] : undefined,
      zoom: true,
      format: '$,.2f',
      title: { text: 'Two years of one stock', subtitle: 'January 2023 to December 2024' },
    }),
  },
  {
    id: 'candlestick-trading-sessions',
    type: 'candlestick',
    group: 'Candlestick',
    title: 'No gaps at weekends',
    blurb: 'An ordinal axis gives every session its own slot, so weekends leave no holes. The colors are custom.',
    asks: ['change'],
    tags: ['ohlc', 'stock', 'finance', 'trading'],
    controls: [toggle('gapless', 'Leave out weekends', true)],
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
  },
  {
    id: 'candlestick-weekly-ohlc',
    type: 'candlestick',
    group: 'Candlestick',
    title: 'Open and close as ticks',
    blurb: "`ohlc` is the style that draws the week's range as a stem, with a tick for the open on the left and one for the close on the right.",
    asks: ['change'],
    tags: ['ohlc', 'stock', 'finance', 'bars'],
    spec: (): ChartSpec => ({
      type: 'candlestick',
      data: WEEKLY,
      encoding: ohlcEncoding({ field: 'date', type: 'temporal' }),
      style: 'ohlc',
      format: ',.0f',
      title: { text: 'Broad market index — weekly', subtitle: '2023 · one bar per week' },
    }),
  },
];
