/** Line and area charts. */
import { rng, timeSeries } from '../content/data';
import { range, select, toggle } from './controls';
import type { Story, StoryArgs } from './types';

const REGIONS = ['West', 'East', 'North', 'South'];
const money = '$,.0f';
const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
const isoDay = (year: number, month: number, day = 1) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/** 50,000 samples of a signal that wanders, with a spike the reduction has to keep. */
function signal(points = 50_000) {
  const r = rng(12);
  let level = 100;
  return Array.from({ length: points }, (_, sample) => {
    level += (r() - 0.5) * 1.2 + (100 - level) * 0.0008;
    const spike = sample > 31_400 && sample < 31_460 ? 46 : 0;
    return { sample, value: round(level + Math.sin(sample / 2600) * 14 + (r() - 0.5) * 6 + spike, 2) };
  });
}

/** Two years of actuals, then a forecast whose interval widens as it looks further ahead. */
function forecast() {
  const r = rng(41);
  const rows: Record<string, unknown>[] = [];
  let level = 42;
  for (let i = 0; i < 32; i++) {
    const month = isoDay(2024, i);
    const planned = i >= 23;
    level += planned ? 1.35 : 1.1 + (r() - 0.45) * 4;
    const spread = 1.6 * Math.sqrt(Math.max(0, i - 23)) + (i > 23 ? 1.2 : 0);
    if (i <= 23) rows.push({ month, revenue: round(level), kind: 'Actual' });
    if (planned) rows.push({ month, revenue: round(level), low: round(level - spread), high: round(level + spread), kind: 'Forecast' });
  }
  return rows;
}

/** A sensor read every 15 minutes for 60 days, with a daily rhythm and one incident. */
function sensor() {
  const r = rng(77);
  return Array.from({ length: 60 * 96 }, (_, i) => {
    const incident = i > 3390 && i < 3450 ? 26 * Math.sin(((i - 3390) / 60) * Math.PI) : 0;
    return {
      time: new Date(Date.UTC(2025, 2, 1) + i * 900_000).toISOString().slice(0, 19),
      load: round(48 + Math.sin((i / 96) * Math.PI * 2) * 9 + Math.sin(i / 700) * 7 + (r() - 0.5) * 5 + incident),
    };
  });
}

function temperatures() {
  const r = rng(9);
  return Array.from({ length: 90 }, (_, i) => {
    const mean = 9 + Math.sin(((i - 12) / 90) * Math.PI) * 9 + (r() - 0.5) * 3;
    const swing = 3.5 + r() * 3.5;
    return { day: isoDay(2025, 2, 1 + i), low: round(mean - swing), high: round(mean + swing) };
  });
}

/** One day of response times, every 15 minutes, with a release in the afternoon that slows them. */
function releaseDay() {
  const r = rng(18);
  return Array.from({ length: 96 }, (_, i) => {
    const hour = i / 4;
    const slow = hour >= 14 && hour < 17.5 ? 96 * Math.sin(((hour - 14) / 3.5) * Math.PI) : 0;
    return {
      time: new Date(Date.UTC(2025, 5, 3) + i * 900_000).toISOString().slice(0, 16),
      latency: Math.round(178 + Math.sin(((hour - 8) / 24) * Math.PI * 2) * 12 + slow + (r() - 0.5) * 16),
    };
  });
}

/** Half a year of daily sign-ups: a weekly rhythm that hides a slow climb. */
function dailySignups() {
  const r = rng(63);
  return Array.from({ length: 182 }, (_, i) => {
    const weekend = [5, 6].includes(i % 7);
    return { day: isoDay(2025, 0, 1 + i), signups: Math.round(210 + i * 0.75 + Math.sin(i / 26) * 24 - (weekend ? 88 : 0) + (r() - 0.5) * 70) };
  });
}

/** One row per hour and one column per measure, as a monitoring export has them. */
function serverMetrics() {
  const r = rng(29);
  return Array.from({ length: 48 }, (_, hour) => {
    const day = Math.sin(((hour - 8) / 24) * Math.PI * 2);
    const requests = 5200 + day * 3100 + (r() - 0.5) * 700;
    return {
      time: new Date(Date.UTC(2025, 4, 6, hour)).toISOString().slice(0, 16),
      'Requests per minute': Math.round(requests),
      'Response time (ms)': Math.round(118 + requests / 90 + (hour === 33 ? 96 : 0) + (r() - 0.5) * 22),
      'Errors per thousand': round(3.1 + (hour === 33 ? 21.4 : hour === 34 ? 10.2 : 0) + r() * 2.2),
      'Memory (GB)': round(41 + hour * 0.19 + (r() - 0.5) * 0.8),
    };
  });
}

/** What a report says in each language, and the currency its readers use. */
const LANGUAGES: Record<string, { name: string; title: string; subtitle: string; axis: string; series: [string, string]; money: string; scale: number }> = {
  'de-DE': { name: 'Deutsch', title: 'Umsatz nach Vertriebsweg', subtitle: 'Januar 2024 bis Dezember 2025', axis: 'Umsatz', series: ['Onlineshop', 'Filialen'], money: '€,.0f', scale: 1 },
  'fr-FR': { name: 'Français', title: 'Chiffre d’affaires par canal', subtitle: 'De janvier 2024 à décembre 2025', axis: 'Chiffre d’affaires', series: ['En ligne', 'Magasins'], money: '€,.0f', scale: 1 },
  'pt-BR': { name: 'Português', title: 'Receita por canal', subtitle: 'De janeiro de 2024 a dezembro de 2025', axis: 'Receita', series: ['Loja virtual', 'Lojas físicas'], money: 'R$,.0f', scale: 6 },
  'hi-IN': { name: 'हिन्दी', title: 'चैनल के अनुसार बिक्री', subtitle: 'जनवरी 2024 से दिसंबर 2025', axis: 'बिक्री', series: ['ऑनलाइन', 'दुकानें'], money: '₹,.0f', scale: 95 },
  'ja-JP': { name: '日本語', title: 'チャネル別売上高', subtitle: '2024年1月〜2025年12月', axis: '売上高', series: ['オンライン', '店舗'], money: '¥,.0f', scale: 165 },
  'en-US': { name: 'English', title: 'Revenue by channel', subtitle: 'January 2024 to December 2025', axis: 'Revenue', series: ['Online', 'Stores'], money: '$,.0f', scale: 1.1 },
};

function monthlyRevenue([online, stores]: [string, string], scale: number) {
  const r = rng(88);
  return Array.from({ length: 24 }, (_, m) => {
    const season = 1 + 0.16 * Math.sin(((m - 7) / 12) * Math.PI * 2) + (m % 12 === 11 ? 0.18 : 0);
    const month = isoDay(2024, m);
    return [
      { month, channel: online, revenue: Math.round(((46_000 + m * 1650) * season + r() * 4200) * scale) },
      { month, channel: stores, revenue: Math.round(((81_000 - m * 520) * season + r() * 4200) * scale) },
    ];
  }).flat();
}

export const lineStories: Story[] = [
  {
    id: 'line-single',
    type: 'line',
    group: 'Line',
    title: 'Weekly trend, extremes marked',
    blurb: 'A year of weekly users. `insights` finds the highest and lowest week and labels both.',
    asks: ['change'],
    tags: ['time series', 'peak'],
    controls: [range('points', 'Weeks', 8, 120, 4, 52), toggle('area', 'Fill the area'), toggle('curve', 'Smooth the line'), toggle('insights', 'Mark high and low', true)],
    spec: (a: StoryArgs = {}) => ({
      type: 'line',
      data: timeSeries({ points: Number(a.points ?? 52), seed: 3, base: 4200, trend: 42, seasonAmp: 380, noise: 110 }),
      encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'value', title: 'Active users', format: ',.0f' } },
      area: Boolean(a.area),
      curve: a.curve ? 'monotone' : undefined,
      insights: Boolean(a.insights),
      title: { text: 'Weekly active users', subtitle: 'The best and the worst week are marked' },
    }),
  },
  {
    id: 'line-regional-revenue',
    type: 'line',
    group: 'Line',
    title: 'Four series, four trend lines',
    blurb: 'Four regions share one time axis. `trendline` fits a line to each and prints how well it fits (R²).',
    asks: ['change', 'compare'],
    tags: ['multi-series', 'regression', 'legend'],
    controls: [toggle('trendline', 'Trend lines', true)],
    spec: (a: StoryArgs = {}) => ({
      type: 'line',
      data: timeSeries({ series: REGIONS, points: 48, seed: 5, base: 180, trend: 2.8, seasonAmp: 24, noise: 12 }),
      encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'value', title: 'Revenue ($k)', format: money }, series: { field: 'series' } },
      trendline: a.trendline ? { label: true } : undefined,
      title: { text: 'Revenue by region', subtitle: 'One regression per region when split by series' },
    }),
  },
  {
    id: 'line-direct-labels',
    type: 'line',
    group: 'Line',
    title: 'Named at the end',
    blurb: 'Each line carries its name and latest value where it ends, so no legend is needed.',
    asks: ['change', 'compare'],
    tags: ['direct labels', 'series'],
    controls: [select('points', 'Label', [['last', 'The last point'], ['ends', 'Both ends'], ['extremes', 'High and low']])],
    spec: (a: StoryArgs = {}) => ({
      type: 'line',
      data: timeSeries({ series: ['Search', 'Referral', 'Social', 'Email'], points: 40, seed: 31, base: 320, trend: 5, seasonAmp: 40, noise: 14 }),
      encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'value', title: 'Sign-ups', format: ',.0f' }, series: { field: 'series' } },
      labels: {
        points: a.points as 'last' | 'ends' | 'extremes',
        content: a.points === 'last' ? 'series-value' : 'value',
      },
      title: 'Weekly sign-ups by channel',
    }),
  },
  {
    id: 'line-thresholds',
    type: 'line',
    group: 'Line',
    title: 'Limits and events',
    blurb: 'A band for the usual range, a line for the limit, and a rule at the release that broke it.',
    asks: ['change', 'goal'],
    tags: ['threshold', 'reference line', 'sla', 'target'],
    controls: [toggle('annotations', 'Annotations', true)],
    spec: (a: StoryArgs = {}) => ({
      type: 'line',
      data: releaseDay(),
      encoding: { x: { field: 'time', type: 'temporal' }, y: { field: 'latency', title: 'Response time (ms)', scale: { zero: false } } },
      annotations: a.annotations
        ? [
            { type: 'band', from: 160, to: 200, label: 'Usual range' },
            { type: 'line', value: 240, label: 'Limit', color: '#dc2626' },
            { type: 'line', axis: 'x', value: '2025-06-03T14:00', label: 'Release' },
          ]
        : undefined,
      title: 'Response time on the day of a release',
    }),
  },
  {
    id: 'line-moving-average',
    type: 'line',
    group: 'Line',
    title: 'Trend through the noise',
    blurb: 'The dashed line is the average of the last 28 days. The daily counts stay visible behind it.',
    asks: ['change'],
    tags: ['moving average', 'smoothing', 'rolling'],
    controls: [range('window', 'Days averaged', 7, 56, 7, 28)],
    spec: (a: StoryArgs = {}) => ({
      type: 'line',
      data: dailySignups(),
      encoding: { x: { field: 'day', type: 'temporal' }, y: { field: 'signups', title: 'Sign-ups' } },
      trendline: { method: 'movingAverage', window: Number(a.window), label: true, color: '#f97316', strokeWidth: 2.5 },
      title: 'Daily sign-ups',
    }),
  },
  {
    id: 'line-forecast-interval',
    type: 'line',
    group: 'Line',
    title: 'Forecast with its uncertainty',
    blurb: '`yMin` and `yMax` shade a range around the forecast, and it widens the further ahead it looks.',
    asks: ['change'],
    tags: ['confidence', 'interval', 'band', 'prediction'],
    spec: () => ({
      type: 'line',
      data: forecast(),
      encoding: {
        x: { field: 'month', type: 'temporal' },
        y: { field: 'revenue', title: 'Revenue ($m)', format: '$,.0f' },
        yMin: { field: 'low' },
        yMax: { field: 'high' },
        series: { field: 'kind' },
      },
      annotations: [{ type: 'line', axis: 'x', value: isoDay(2024, 23), label: 'Today' }],
      title: { text: 'Monthly revenue outlook', subtitle: 'The band is the 80% interval' },
    }),
  },
  {
    id: 'line-channel-facets',
    type: 'line',
    group: 'Line',
    title: 'One panel per channel',
    blurb: '`facet` splits four channels into panels that share both scales, so their heights compare.',
    asks: ['change', 'compare'],
    tags: ['small multiples', 'trellis'],
    size: 'wide',
    spec: () => ({
      type: 'line',
      data: timeSeries({ series: ['Organic', 'Paid search', 'Partners', 'Lifecycle'], points: 30, seed: 16, base: 950, trend: 9, seasonAmp: 95, noise: 42 }),
      encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'value', title: 'Qualified leads', format: ',.0f' }, series: { field: 'series' } },
      facet: { field: 'series', columns: 2 },
      points: true,
      title: 'Qualified leads by acquisition channel',
    }),
  },
  {
    id: 'line-wide-metrics',
    type: 'line',
    group: 'Line',
    title: 'Every column in its own panel',
    blurb: 'The table has a column per measure. `fold` makes a panel of each, and `yScale` lets every panel have its own scale.',
    asks: ['change'],
    tags: ['small multiples', 'wide table', 'fold', 'unpivot', 'independent scales', 'monitoring', 'spreadsheet'],
    size: 'wide',
    controls: [select('yScale', 'Scales', [['independent', 'One per panel'], ['shared', 'The same for all']])],
    spec: (a: StoryArgs = {}) => ({
      type: 'line',
      data: serverMetrics(),
      transform: [{ fold: ['Requests per minute', 'Response time (ms)', 'Errors per thousand', 'Memory (GB)'], as: ['measure', 'value'] }],
      encoding: { x: { field: 'time', type: 'temporal' }, y: { field: 'value', title: '', scale: { zero: false } } },
      facet: { field: 'measure', columns: 2, sort: 'none', yScale: a.yScale as 'independent' | 'shared' },
      title: { text: 'Two days on one server', subtitle: 'Errors and response time peak in the same hour' },
    }),
  },
  {
    id: 'line-languages',
    type: 'line',
    group: 'Line',
    title: 'In the reader’s language',
    blurb: '`locale` writes numbers, currencies and months the way a language does. The formats in the spec stay the same.',
    asks: ['change'],
    tags: ['locale', 'i18n', 'translation', 'german', 'french', 'portuguese', 'hindi', 'japanese', 'currency'],
    controls: [select('locale', 'Language', Object.entries(LANGUAGES).map(([tag, { name }]): [string, string] => [tag, name]))],
    spec: (a: StoryArgs = {}) => {
      const { title, subtitle, axis, series, money: format, scale } = LANGUAGES[String(a.locale)];
      return {
        type: 'line',
        locale: String(a.locale),
        data: monthlyRevenue(series, scale),
        encoding: { x: { field: 'month', type: 'temporal', format: '%b %Y' }, y: { field: 'revenue', title: axis, format }, series: { field: 'channel' } },
        labels: { points: 'last' },
        title: { text: title, subtitle },
      };
    },
  },
  {
    id: 'line-zoom-pan',
    type: 'line',
    group: 'Line',
    title: 'Zoom into 60 days',
    blurb: 'Scroll or pinch to zoom, drag to pan, double-click to reset. Detail comes back as you zoom in.',
    asks: ['change'],
    tags: ['interactive', 'explore', 'sensor'],
    size: 'wide',
    controls: [toggle('fitY', 'Fit y to what is in view', true)],
    spec: (a: StoryArgs = {}) => ({
      type: 'line',
      data: sensor(),
      encoding: { x: { field: 'time', type: 'temporal' }, y: { field: 'load', title: 'CPU load (%)' } },
      zoom: { fitY: Boolean(a.fitY) },
      title: { text: 'Server load', subtitle: '5,760 readings; there is an incident to find in early April' },
    }),
  },
  {
    id: 'line-dense-lttb',
    type: 'line',
    group: 'Line',
    title: '50,000 readings',
    blurb: 'Only the points that change a pixel are drawn. Hovering still finds every reading.',
    asks: ['change'],
    tags: ['downsampling', 'performance', 'lttb'],
    size: 'wide',
    spec: () => ({
      type: 'line',
      data: signal(),
      encoding: { x: { field: 'sample', title: 'Sample' }, y: { field: 'value', title: 'Signal' } },
      title: { text: 'High-frequency service signal', subtitle: '50,000 points, downsampled for fast rendering' },
    }),
  },
  {
    id: 'area-stacked-demand',
    type: 'area',
    group: 'Area',
    title: 'Stacked to a total',
    blurb: 'Four regions add up to the total load. The top edge is the total, and each band is one region.',
    asks: ['change', 'part'],
    tags: ['composition', 'cumulative'],
    controls: [toggle('curve', 'Smooth the edges', true)],
    spec: (a: StoryArgs = {}) => ({
      type: 'area',
      data: timeSeries({ series: REGIONS, points: 36, seed: 6, base: 120, trend: 1.7, seasonAmp: 20, noise: 9 }),
      encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'value', title: 'Load (MW)' }, series: { field: 'series' } },
      stack: true,
      curve: a.curve ? 'monotone' : 'linear',
      title: 'Regional demand stack',
    }),
  },
  {
    id: 'area-normalized-channel-share',
    type: 'area',
    group: 'Area',
    title: 'Share of each week',
    blurb: "`stack` set to `normalize` turns every week into shares of 100%, which leaves only the mix to read.",
    asks: ['part', 'change'],
    tags: ['percent', 'normalized', 'mix'],
    spec: () => ({
      type: 'area',
      data: timeSeries({ series: ['Organic', 'Paid search', 'Partners', 'Product-led'], points: 18, seed: 17, base: 80 }),
      encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'value', title: 'Share of leads' }, series: { field: 'series' } },
      stack: 'normalize',
      title: { text: 'Lead mix by channel', subtitle: 'Share of each week’s leads' },
    }),
  },
  {
    id: 'area-temperature-range',
    type: 'area',
    group: 'Area',
    title: 'Between low and high',
    blurb: "`y2` fills between two columns: each night's low and each day's high over 90 days.",
    asks: ['change'],
    tags: ['range', 'band', 'min max', 'weather'],
    spec: () => ({
      type: 'area',
      data: temperatures(),
      encoding: { x: { field: 'day', type: 'temporal' }, y: { field: 'low', title: 'Temperature (°C)' }, y2: { field: 'high' } },
      curve: 'monotone',
      title: { text: 'Spring in Oslo', subtitle: 'Overnight low to daytime high' },
    }),
  },
];
