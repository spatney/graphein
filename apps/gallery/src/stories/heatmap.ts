/** Values as color: heatmaps and calendars. */
import { heatmapGrid, rng } from '../content/data';
import { toggle } from './controls';
import type { Story, StoryArgs } from './types';

/** A year of daily commits: quiet weekends and a launch in September. */
function calendar(year = 2024) {
  const r = rng(64);
  const start = new Date(Date.UTC(year, 0, 1));
  return Array.from({ length: 366 }, (_, i) => {
    const date = new Date(start.getTime() + i * 86_400_000);
    const dow = date.getUTCDay();
    const launch = i > 238 && i < 282 ? 10 : 0;
    return {
      date: date.toISOString().slice(0, 10),
      commits: Math.max(0, Math.round(7 + Math.sin((i / 366) * Math.PI * 2 - 0.8) * 5 + (dow === 0 || dow === 6 ? -5 : 4) + launch + r() * 8)),
    };
  });
}

/** Pearson's r between every pair of columns of 240 simulated homes. */
function homeCorrelations() {
  const r = rng(505);
  const noise = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const homes = Array.from({ length: 240 }, () => {
    const size = noise();
    const age = noise();
    const distance = noise();
    return {
      Price: size * 0.8 - distance * 0.55 - age * 0.25 + noise() * 0.35,
      Size: size,
      Rooms: size * 0.85 + noise() * 0.45,
      Age: age,
      Energy: age * 0.7 + size * 0.35 + noise() * 0.6,
      Distance: distance,
    };
  });
  type Column = keyof (typeof homes)[number];
  const columns = Object.keys(homes[0]) as Column[];
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const centered = (column: Column) => {
    const values = homes.map((home) => home[column]);
    const middle = mean(values);
    return values.map((value) => value - middle);
  };
  const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0);
  return columns.flatMap((a) =>
    columns.map((b) => {
      const [x, y] = [centered(a), centered(b)];
      return { a, b, r: Math.round((dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y))) * 100) / 100 };
    }),
  );
}

export const heatmapStories: Story[] = [
  {
    id: 'heatmap-traffic-week-hour',
    type: 'heatmap',
    group: 'Heatmap',
    title: 'Day by hour',
    blurb: 'Requests build through the day and peak late in the evening. Weekends stay pale.',
    asks: ['relationship', 'change'],
    tags: ['grid', 'density', 'schedule', 'punch card'],
    spec: () => ({
      type: 'heatmap',
      data: heatmapGrid({ cols: Array.from({ length: 12 }, (_, h) => `${h * 2}:00`) }),
      encoding: { x: { field: 'hour' }, y: { field: 'day' }, color: { field: 'value', type: 'quantitative', title: 'Requests' } },
      scheme: 'teal',
      title: 'Traffic by day and hour',
    }),
  },
  {
    id: 'heatmap-correlation',
    type: 'heatmap',
    group: 'Heatmap',
    title: 'Correlation matrix',
    blurb: 'Six columns of housing data against each other. Blue moves together, red moves apart, and the scale is fixed at −1 to 1.',
    asks: ['relationship'],
    tags: ['diverging', 'labels', 'pearson', 'grid'],
    controls: [toggle('labels', 'Values', true)],
    spec: (a: StoryArgs = {}) => ({
      type: 'heatmap',
      data: homeCorrelations(),
      encoding: { x: { field: 'a' }, y: { field: 'b' }, color: { field: 'r', title: 'Correlation', scale: { domain: [-1, 1] } } },
      scheme: 'redblue',
      labels: a.labels ? { format: '.2f' } : false,
      title: 'What moves with the price of a home',
    }),
  },
  {
    id: 'heatmap-support-sla',
    type: 'heatmap',
    group: 'Heatmap',
    title: 'Two categories, one count',
    blurb: 'Open tickets for every pair of queue and severity. The darkest cells hold the most.',
    asks: ['relationship', 'compare'],
    tags: ['grid', 'cross table', 'support'],
    spec: () => ({
      type: 'heatmap',
      data: heatmapGrid({ rows: ['P0 incident', 'P1 urgent', 'P2 normal', 'P3 question'], cols: ['Billing', 'Auth', 'Integrations', 'Data', 'Mobile', 'Admin'], seed: 77 }),
      encoding: { x: { field: 'hour', title: 'Queue' }, y: { field: 'day', title: 'Severity' }, color: { field: 'value', type: 'quantitative', title: 'Open tickets' } },
      scheme: 'teal',
      title: 'Open support tickets by queue and severity',
    }),
  },
  {
    id: 'calendar-activity-year',
    type: 'calendarHeatmap',
    group: 'Calendar heatmap',
    title: 'A year of days',
    blurb: '366 days of commits. Weekends are pale, and a launch darkens September.',
    asks: ['change'],
    tags: ['contributions', 'github', 'daily'],
    size: 'wide',
    spec: () => ({
      type: 'calendarHeatmap',
      data: calendar(2024),
      encoding: { date: { field: 'date', type: 'temporal' }, color: { field: 'commits', type: 'quantitative', title: 'Commits' } },
      scheme: 'teal',
      title: { text: 'Daily engineering activity', subtitle: '2024 contribution-style activity map' },
    }),
  },
];
