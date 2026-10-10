import type { Story, StoryArgs } from './types';

const GOALS = [
  { goal: 'New ARR', attainment: 0.92 },
  { goal: 'Net retention', attainment: 1.08 },
  { goal: 'Pipeline coverage', attainment: 0.74 },
  { goal: 'Win rate', attainment: 0.61 },
  { goal: 'Expansion', attainment: 0.47 },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TICKETS = [412, 388, 341, 296, 262, 231, 248, 275, 318, 362, 437, 498];
/** One color per month (the palette cycles by category order): winter, spring, summer, autumn. */
const SEASONS = ['#3b82f6', '#3b82f6', '#10b981', '#10b981', '#10b981', '#f59e0b', '#f59e0b', '#f59e0b', '#f97316', '#f97316', '#f97316', '#3b82f6'];

const REGIONS = [
  { region: 'North America', booked: 4.2 },
  { region: 'Europe', booked: 3.1 },
  { region: 'Asia Pacific', booked: 2.4 },
  { region: 'Latin America', booked: 1.3 },
  { region: 'Middle East & Africa', booked: 0.8 },
];

/** Radial bar stories. */
export const radialBarStories: Story[] = [
  {
    id: 'radial-bar-goal-attainment',
    group: 'Radial bar',
    title: 'Radial bar — Quarterly Goal Attainment',
    blurb: 'Progress rings: each goal sweeps clockwise from 12 o’clock toward 100% of target, the first goal outermost. Net retention beat its target, so its ring fills and carries an overflow chevron.',
    tags: ['progress', 'target', 'overflow'],
    controls: [
      { id: 'sweep', kind: 'range', label: 'Sweep (degrees)', min: 90, max: 360, step: 15, default: 270 },
      { id: 'innerRadius', kind: 'range', label: 'Inner radius', min: 0, max: 0.6, step: 0.05, default: 0.25 },
      { id: 'track', kind: 'toggle', label: 'Background tracks', default: true },
    ],
    spec: (a: StoryArgs = {}) => ({
      type: 'radialBar',
      title: { text: 'Q3 goal attainment', subtitle: 'Share of each quarterly target reached' },
      data: GOALS,
      encoding: { category: { field: 'goal' }, value: { field: 'attainment', title: 'Attainment' } },
      max: 1,
      format: '.0%',
      sweep: typeof a.sweep === 'number' ? a.sweep : 270,
      innerRadius: typeof a.innerRadius === 'number' ? a.innerRadius : 0.25,
      track: a.track !== false,
    }),
  },
  {
    id: 'radial-bar-ticket-rose',
    group: 'Radial bar',
    title: 'Radial bar — Support Ticket Rose',
    blurb: 'A polar-area (nightingale) rose: twelve equal-angle wedges, one per month, whose area grows with ticket volume — the winter peak and the summer lull read at a glance. An explicit palette colors the wedges by season.',
    tags: ['polar', 'seasonality', 'nightingale'],
    spec: () => ({
      type: 'radialBar',
      layout: 'polar',
      title: { text: 'Support tickets by month', subtitle: 'Wedge area is proportional to tickets opened, colored by season' },
      data: MONTHS.map((month, i) => ({ month, tickets: TICKETS[i] })),
      encoding: { category: { field: 'month' }, value: { field: 'tickets', title: 'Tickets', format: ',.0f' } },
      palette: SEASONS,
      innerRadius: 0.12,
    }),
  },
  {
    id: 'radial-bar-regional-bookings',
    group: 'Radial bar',
    title: 'Radial bar — Regional Bookings',
    blurb: 'A half-circle sweep compares bookings by region against the largest region; the scale defaults to the data maximum when no max is given.',
    tags: ['comparison', 'sweep'],
    spec: () => ({
      type: 'radialBar',
      title: 'Bookings by region ($M)',
      data: REGIONS,
      encoding: { category: { field: 'region' }, value: { field: 'booked', title: 'Bookings ($M)' } },
      format: '$,.1f',
      sweep: 180,
      innerRadius: 0.3,
    }),
  },
];
