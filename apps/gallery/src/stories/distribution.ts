/** How values are spread: histograms, box plots and violins. */
import { boxDistributions, rng, salesTable } from '../content/data';
import { range, select, toggle } from './controls';
import type { Story, StoryArgs } from './types';

const money = '$,.0f';
const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

function latency(n = 320) {
  const r = rng(24);
  return Array.from({ length: n }, (_, i) => ({
    latency_ms: round(18 - Math.log(1 - r()) * 42 + (r() > 0.9 ? -Math.log(1 - r()) * 95 : 0) + (i % 7) * 1.8, 1),
  }));
}

/** Box–Muller, from a seeded source. */
function normal(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

/** Checkout times under two designs. The new one is faster, with a shorter tail. */
function checkoutTimes() {
  const r = rng(311);
  const sample = (design: string, n: number, center: number, spread: number) =>
    Array.from({ length: n }, () => ({ design, seconds: round(Math.exp(Math.log(center) + normal(r) * spread), 1) }));
  return [...sample('Current', 420, 58, 0.34), ...sample('New', 380, 41, 0.28)];
}

function deliveryTimes() {
  const r = rng(27);
  return Array.from({ length: 600 }, () => ({ hours: round(Math.min(96, 9 - Math.log(1 - r()) * 15 + Math.abs(normal(r)) * 5), 1) }));
}

/** Invoices fall into two groups, paid at once or after a reminder. The others have one. */
function paymentTimes() {
  const r = rng(88);
  const sample = (method: string, n: number, center: number, spread: number) =>
    Array.from({ length: n }, () => ({ method, days: round(Math.max(0.2, center + normal(r) * spread), 1) }));
  return [...sample('Card', 110, 4, 1.4), ...sample('Transfer', 110, 9, 2.6), ...sample('Invoice', 62, 7, 2), ...sample('Invoice', 58, 24, 2.8)];
}

function commutes() {
  const r = rng(140);
  const sample = (mode: string, day: string, center: number, spread: number) =>
    Array.from({ length: 90 }, () => ({ mode, day, minutes: round(Math.max(4, center + normal(r) * spread), 1) }));
  return [
    ...sample('Bike', 'Weekday', 24, 5), ...sample('Bike', 'Weekend', 27, 7),
    ...sample('Train', 'Weekday', 38, 6), ...sample('Train', 'Weekend', 46, 9),
    ...sample('Car', 'Weekday', 44, 13), ...sample('Car', 'Weekend', 27, 6),
  ];
}

export const distributionStories: Story[] = [
  {
    id: 'histogram-latency',
    type: 'histogram',
    group: 'Histogram',
    title: 'Counts per bin',
    blurb: '320 raw request times, sorted into bins by the chart. The slow requests are the long tail.',
    asks: ['distribution'],
    tags: ['bins', 'frequency', 'latency'],
    controls: [range('bins', 'Bins, at most', 8, 40, 2, 22), toggle('density', 'Density')],
    spec: (a: StoryArgs = {}) => ({
      type: 'histogram',
      data: latency(),
      encoding: { x: { field: 'latency_ms', title: 'Latency (ms)' } },
      bin: { maxbins: Number(a.bins ?? 22) },
      density: Boolean(a.density),
      cornerRadius: 2,
      title: 'API request latency distribution',
    }),
  },
  {
    id: 'histogram-overlaid-groups',
    type: 'histogram',
    group: 'Histogram',
    title: 'Two groups, one set of bins',
    blurb: 'Checkout times under two designs, see-through where they overlap. The new design is faster and has a shorter tail.',
    asks: ['distribution', 'compare'],
    tags: ['bins', 'overlay', 'ab test', 'series'],
    controls: [toggle('density', 'Density', true), toggle('stack', 'Stack')],
    spec: (a: StoryArgs = {}) => ({
      type: 'histogram',
      data: checkoutTimes(),
      encoding: { x: { field: 'seconds', title: 'Seconds to check out' }, series: { field: 'design' } },
      bin: { maxbins: 28 },
      density: Boolean(a.density),
      stack: Boolean(a.stack),
      title: 'Checkout time by design',
    }),
  },
  {
    id: 'histogram-cumulative',
    type: 'histogram',
    group: 'Histogram',
    title: 'Running share',
    blurb: 'Each bar counts everything up to its right edge, so the height at 48 hours is the share delivered by then.',
    asks: ['distribution'],
    tags: ['bins', 'cumulative', 'ecdf', 'percentile'],
    spec: () => ({
      type: 'histogram',
      data: deliveryTimes(),
      encoding: { x: { field: 'hours', title: 'Hours to deliver' } },
      bin: { step: 4 },
      cumulative: true,
      density: true,
      annotations: [{ type: 'line', axis: 'x', value: 48, label: 'Promised' }],
      title: 'Share of orders delivered in time',
    }),
  },
  {
    id: 'histogram-order-value',
    type: 'histogram',
    group: 'Histogram',
    title: 'Density instead of counts',
    blurb: '`density` scales the bars so their area adds up to 1, which makes samples of different sizes comparable.',
    asks: ['distribution'],
    tags: ['bins', 'probability'],
    spec: () => ({
      type: 'histogram',
      data: salesTable({ n: 320, seed: 44 }),
      encoding: { x: { field: 'sales', title: 'Order value', format: money } },
      bin: { maxbins: 18 },
      density: true,
      cornerRadius: 2,
      title: 'Order value density',
    }),
  },
  {
    id: 'box-latency-cohorts',
    type: 'box',
    group: 'Box',
    title: 'Quartiles and outliers',
    blurb: 'The box holds the middle half of 90 response times, the whiskers the usual range, and the dots are the exceptions.',
    asks: ['distribution', 'compare'],
    tags: ['box plot', 'whisker', 'median', 'tukey'],
    spec: () => ({
      type: 'box',
      data: boxDistributions({ categories: ['Free', 'Team', 'Business', 'Enterprise', 'Strategic'], n: 90, seed: 41, base: 64, spread: 13 }),
      encoding: { x: { field: 'category' }, y: { field: 'value', title: 'Latency (ms)' } },
      title: { text: 'Response time by plan', subtitle: 'Tukey whiskers · 1.5×IQR' },
    }),
  },
  {
    id: 'box-release-comparison',
    type: 'box',
    group: 'Box',
    title: 'Before and after, in pairs',
    blurb: '`series` puts two boxes next to each other in every customer tier.',
    asks: ['distribution', 'compare'],
    tags: ['box plot', 'grouped', 'release'],
    spec: () => ({
      type: 'box',
      data: boxDistributions({ categories: ['Self-serve', 'SMB', 'Mid-market', 'Enterprise'], series: ['Before', 'After'], n: 70, seed: 52, base: 72, spread: 11 }),
      encoding: { x: { field: 'category' }, y: { field: 'value', title: 'Task completion time (sec)' }, series: { field: 'series' } },
      title: 'Workflow speed before and after release',
    }),
  },
  {
    id: 'violin-payment-times',
    type: 'violin',
    group: 'Violin',
    title: 'The shape a box plot hides',
    blurb: 'Invoices are paid within a week or after a reminder, and hardly ever in between. A box plot would show one wide box.',
    asks: ['distribution', 'compare'],
    tags: ['violin plot', 'density', 'bimodal', 'kernel'],
    controls: [
      select('inner', 'Inside', [['box', 'Box'], ['quartiles', 'Quartile lines'], ['none', 'Nothing']]),
      toggle('points', 'Every observation'),
    ],
    spec: (a: StoryArgs = {}) => ({
      type: 'violin',
      data: paymentTimes(),
      encoding: { x: { field: 'method' }, y: { field: 'days', title: 'Days until paid' } },
      inner: a.inner as 'box' | 'quartiles' | 'none',
      points: Boolean(a.points),
      title: 'Days until an order is paid',
    }),
  },
  {
    id: 'violin-commute-groups',
    type: 'violin',
    group: 'Violin',
    title: 'Groups side by side',
    blurb: '`series` draws a shape per group in every category. All of them have the same area, so a wide one is concentrated, not large.',
    asks: ['distribution', 'compare'],
    tags: ['violin plot', 'density', 'grouped', 'kernel'],
    spec: () => ({
      type: 'violin',
      data: commutes(),
      encoding: { x: { field: 'mode' }, y: { field: 'minutes', title: 'Minutes' }, series: { field: 'day' } },
      inner: 'quartiles',
      title: 'Commuting time by day of the week',
    }),
  },
];
