/** Scatter plots. */
import type { TrendlineConfig } from 'graphein';
import { rng, scatter } from '../content/data';
import { range, select, toggle } from './controls';
import type { Story, StoryArgs } from './types';

const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;

const COUNTRIES = [
  { country: 'Norway', income: 106, happiness: 7.3, region: 'Europe' },
  { country: 'Switzerland', income: 92, happiness: 7.1, region: 'Europe' },
  { country: 'United States', income: 76, happiness: 6.7, region: 'Americas' },
  { country: 'Denmark', income: 68, happiness: 7.6, region: 'Europe' },
  { country: 'Finland', income: 51, happiness: 7.7, region: 'Europe' },
  { country: 'Canada', income: 55, happiness: 6.9, region: 'Americas' },
  { country: 'Japan', income: 34, happiness: 6.1, region: 'Asia' },
  { country: 'South Korea', income: 33, happiness: 6.0, region: 'Asia' },
  { country: 'Spain', income: 30, happiness: 6.4, region: 'Europe' },
  { country: 'Costa Rica', income: 13, happiness: 6.95, region: 'Americas' },
  { country: 'Brazil', income: 9, happiness: 6.3, region: 'Americas' },
  { country: 'India', income: 2.4, happiness: 4.05, region: 'Asia' },
  { country: 'Vietnam', income: 4.2, happiness: 6.0, region: 'Asia' },
];

/** Adoption that saturates: a shape a straight line describes badly. */
function adoption() {
  const r = rng(23);
  return Array.from({ length: 70 }, (_, i) => {
    const week = 1 + i * 0.75;
    return { week: round(week, 2), adoption: round(78 * (1 - Math.exp(-week / 14)) + (r() - 0.5) * 13) };
  });
}

/** 6,000 home sales: larger and closer to the center costs more, with plenty of exceptions. */
function homeSales() {
  const r = rng(71);
  return Array.from({ length: 6000 }, () => {
    const distance = 0.4 + r() ** 1.4 * 24;
    const size = 28 + (r() + r()) * 0.5 * (62 + distance * 5.5);
    const perSquareMeter = 9.4 * Math.exp(-distance / 19) * (0.76 + (r() + r()) * 0.26);
    return { size: Math.round(size), price: Math.round(size * perSquareMeter), distance: round(distance) };
  });
}

export const scatterStories: Story[] = [
  {
    id: 'scatter-named-points',
    type: 'scatter',
    group: 'Scatter',
    title: 'Named points',
    blurb: '`encoding.label` names each country, and labels move aside for each other. Income is on a log scale.',
    asks: ['relationship'],
    tags: ['annotated', 'countries', 'logarithmic'],
    spec: () => ({
      type: 'scatter',
      data: COUNTRIES,
      encoding: {
        x: { field: 'income', title: 'Income per person ($k)', scale: { type: 'log' } },
        y: { field: 'happiness', title: 'Life satisfaction', scale: { zero: false } },
        color: { field: 'region' },
        label: { field: 'country' },
      },
      title: { text: 'Income and life satisfaction', subtitle: 'Log scale: each doubling of income is the same distance' },
    }),
  },
  {
    id: 'scatter-bubbles',
    type: 'scatter',
    group: 'Scatter',
    title: 'Bubbles in groups',
    blurb: 'Each circle is a deal: position is spend and return, color is its portfolio, area is its size.',
    asks: ['relationship'],
    tags: ['correlation', 'size', 'color', 'regression'],
    controls: [toggle('trendline', 'Trend lines')],
    spec: (a: StoryArgs = {}) => ({
      type: 'scatter',
      data: scatter({ n: 90, groups: ['Alpha', 'Beta', 'Gamma'], seed: 11 }),
      encoding: { x: { field: 'x', title: 'Spend index' }, y: { field: 'y', title: 'Return index' }, color: { field: 'group' }, size: { field: 'size', title: 'Deal size' } },
      trendline: a.trendline ? { label: true } : undefined,
      title: 'Spend versus return by portfolio',
    }),
  },
  {
    id: 'scatter-fit-methods',
    type: 'scatter',
    group: 'Scatter',
    title: 'Seven ways to fit a trend',
    blurb: 'Pick the shape that suits the data: a straight line, a curve, or a smoother that assumes nothing.',
    asks: ['relationship'],
    tags: ['regression', 'loess', 'polynomial', 'moving average', 'forecast'],
    controls: [
      select('method', 'Method', ['logarithmic', 'linear', 'polynomial', 'exponential', 'power', 'loess', 'movingAverage']),
      toggle('confidence', '95% band', true),
      range('forecast', 'Steps ahead', 0, 20, 5, 10),
    ],
    spec: (a: StoryArgs = {}) => {
      const method = a.method as TrendlineConfig['method'];
      const regression = method !== 'loess' && method !== 'movingAverage';
      return {
        type: 'scatter',
        data: adoption(),
        encoding: { x: { field: 'week', title: 'Weeks since launch' }, y: { field: 'adoption', title: 'Adoption (%)' } },
        trendline: { method, label: true, ...(regression ? { confidence: Boolean(a.confidence), forecast: Number(a.forecast) } : {}) },
        title: 'Feature adoption after launch',
      };
    },
  },
  {
    id: 'scatter-home-prices',
    type: 'scatter',
    group: 'Scatter',
    title: '6,000 points, shaded by a third number',
    blurb: 'Every dot is a home sold: its size, its price, and in color how far it is from the center. Scroll to look closer.',
    asks: ['relationship', 'distribution'],
    tags: ['color scale', 'viridis', 'zoom', 'large data', 'density'],
    size: 'wide',
    controls: [select('scheme', 'Colors', [['viridis', 'Viridis'], ['teal', 'Teal'], ['blues', 'Blues']])],
    spec: (a: StoryArgs = {}) => ({
      type: 'scatter',
      data: homeSales(),
      encoding: {
        x: { field: 'size', title: 'Living space (m²)' },
        y: { field: 'price', title: 'Price ($k)', format: '$,.0f' },
        color: { field: 'distance', title: 'Kilometers to the center' },
      },
      scheme: a.scheme as string,
      zoom: true,
      title: 'Homes sold in one year',
    }),
  },
  {
    id: 'scatter-faceted-experiments',
    type: 'scatter',
    group: 'Scatter',
    title: 'One panel per cohort',
    blurb: 'Four experiment groups on shared axes, each with its own trend line.',
    asks: ['relationship', 'compare'],
    tags: ['small multiples', 'trellis', 'experiment'],
    size: 'wide',
    spec: () => ({
      type: 'scatter',
      data: scatter({ n: 55, groups: ['Control', 'Variant A', 'Variant B', 'Variant C'], seed: 19 }),
      encoding: { x: { field: 'x', title: 'Exposure' }, y: { field: 'y', title: 'Activation' }, color: { field: 'group' }, size: { field: 'size' } },
      facet: { field: 'group', columns: 2 },
      trendline: { label: true },
      title: 'Activation efficiency by experiment cohort',
    }),
  },
];
