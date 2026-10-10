/**
 * Visual-playground demo registry — pure data, no React, so both the
 * `VisualPlayground` page and the headless render check import the exact
 * same specs (keeping the "everything renders headless" guarantee honest).
 */
import type { ChartSpec, GeoFeatureCollection } from 'graphein';
import { choroplethMetric } from '../content/data';
import usStatesRaw from '../content/us-states.albers.json';
import usStatesGeoRaw from '../content/us-states.geo.json';

/** Which of the two bundled datasets a demo currently renders. */
export type Variant = 0 | 1;

/** Behavioural buckets — the point of the page is to compare these families. */
export type Group = 'Mark-aware entrance' | 'Sweep & count-up' | 'Fade in · morph' | 'Fade in · snap';

export const GROUP_ORDER: Group[] = [
  'Mark-aware entrance',
  'Sweep & count-up',
  'Fade in · morph',
  'Fade in · snap',
];

export const GROUP_BLURB: Record<Group, string> = {
  'Mark-aware entrance':
    'Marks animate in by their shape — bars rise as a staggered wave, lines and areas draw on behind a glowing head, points and bubbles pop in, radar polygons unfold, gantt bars extend and candles rise. Data changes morph the marks themselves while the axes glide with them: bars regrow and slide, lines reshape vertex by vertex, points glide, boxes reshape.',
  'Sweep & count-up':
    'Radial arcs sweep from the minimum and numbers roll up from zero. On data change they tween value-to-value (no re-sweep from scratch) — pie slices re-balance their angles.',
  'Fade in · morph':
    'The whole visual fades in on load; on data change its marks travel to the new values — bars and tiles slide and resize, cells and regions recolor, flows re-balance, and labels count.',
  'Fade in · snap':
    'DOM-rendered visuals (table, matrix) fade in on load, then snap straight to the new data — there is no marks canvas to dissolve.',
};

export interface AnimDemo {
  id: string;
  label: string;
  group: Group;
  /** One-line note on the motion to watch for this visual. */
  watch: string;
  build(v: Variant): ChartSpec;
}

/** Small deterministic RNG so inline distributions stay stable across renders. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 0xffffffff;
  };
}

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];
const WEEKS = [1, 2, 3, 4, 5, 6, 7, 8];

/** Every month of 2025, as ISO strings the temporal scale coerces to dates. */
const MONTHS_2025 = [
  '2025-01', '2025-02', '2025-03', '2025-04', '2025-05', '2025-06',
  '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12',
];

// US-states geo (Albers-projected) + join keys, shared by the choropleth demo.
const US_STATES = usStatesRaw as unknown as GeoFeatureCollection;
const US_STATE_NAMES = US_STATES.features
  .map((f) => (f.properties?.name as string | undefined) ?? '')
  .filter(Boolean);

// ── Mark-aware entrance ────────────────────────────────────────────────────
const barRows = (v: Variant) => {
  const north = v === 0 ? [38, 52, 46, 58] : [61, 44, 55, 72];
  const south = v === 0 ? [24, 31, 40, 44] : [33, 49, 38, 51];
  return QUARTERS.flatMap((quarter, i) => [
    { quarter, region: 'North', units: north[i] },
    { quarter, region: 'South', units: south[i] },
  ]);
};

const LINE_USERS: number[][] = [
  [12, 18, 15, 22, 28, 25, 31, 36, 34, 40, 44, 48],
  [34, 29, 31, 22, 26, 19, 16, 13, 15, 11, 9, 7],
];

const areaRows = (v: Variant) => {
  const bank =
    v === 0
      ? { Organic: [12, 15, 18, 22, 26, 30, 34, 38], Paid: [8, 9, 11, 10, 13, 15, 14, 17], Referral: [3, 4, 5, 6, 6, 7, 9, 10] }
      : { Organic: [22, 20, 18, 16, 15, 13, 12, 10], Paid: [6, 8, 9, 12, 14, 15, 18, 20], Referral: [10, 9, 9, 8, 7, 6, 5, 4] };
  return WEEKS.flatMap((week) =>
    (['Organic', 'Paid', 'Referral'] as const).map((segment) => ({ week, segment, signups: bank[segment][week - 1] })),
  );
};

const SCATTER_POINTS: { x: number; y: number; r: number }[][] = [
  [
    { x: 12, y: 22, r: 6 }, { x: 18, y: 28, r: 10 }, { x: 24, y: 19, r: 8 }, { x: 30, y: 34, r: 14 },
    { x: 36, y: 41, r: 7 }, { x: 42, y: 30, r: 12 }, { x: 48, y: 52, r: 9 }, { x: 54, y: 44, r: 16 },
  ],
  [
    { x: 14, y: 40, r: 9 }, { x: 20, y: 33, r: 6 }, { x: 27, y: 46, r: 13 }, { x: 33, y: 25, r: 8 },
    { x: 39, y: 30, r: 11 }, { x: 45, y: 18, r: 7 }, { x: 51, y: 27, r: 15 }, { x: 58, y: 21, r: 10 },
  ],
];
const scatterRows = (v: Variant) =>
  SCATTER_POINTS[v].map((p, i) => ({ ...p, tier: i % 2 === 0 ? 'SMB' : 'Enterprise' }));

const boxRows = (v: Variant) => {
  const rand = lcg(v === 0 ? 41 : 97);
  const plans = ['Free', 'Team', 'Business', 'Enterprise'];
  const phases = ['Before', 'After'];
  const rows: { plan: string; phase: string; ms: number }[] = [];
  plans.forEach((plan, ci) =>
    phases.forEach((phase, gi) => {
      const base = 60 + ci * 14 - gi * 10 + (v === 1 ? 6 : 0);
      for (let i = 0; i < 18; i++) {
        rows.push({ plan, phase, ms: Math.round(base + (rand() - 0.5) * 26 + (rand() > 0.9 ? 34 : 0)) });
      }
    }),
  );
  return rows;
};

const RADAR_ATTRIBUTES = ['Speed', 'Battery', 'Camera', 'Display', 'Price', 'Design'];
const RADAR_SCORES: Record<'Aurora' | 'Nimbus', number[]>[] = [
  { Aurora: [8, 6, 9, 7, 5, 8], Nimbus: [6, 9, 7, 6, 8, 6] },
  { Aurora: [7, 8, 8, 9, 6, 7], Nimbus: [9, 6, 6, 7, 9, 8] },
];
const radarRows = (v: Variant) =>
  (['Aurora', 'Nimbus'] as const).flatMap((phone) =>
    RADAR_ATTRIBUTES.map((attribute, i) => ({ phone, attribute, score: RADAR_SCORES[v][phone][i] })));

/** A launch plan; the second dataset is the same plan after the build slipped. */
const GANTT_PLAN = [
  { task: 'Discovery', team: 'Product', start: ['2025-01-06', '2025-01-06'], end: ['2025-01-24', '2025-01-31'], progress: [1, 1] },
  { task: 'Design', team: 'Design', start: ['2025-01-20', '2025-01-27'], end: ['2025-02-14', '2025-02-28'], progress: [1, 0.85] },
  { task: 'Build API', team: 'Engineering', start: ['2025-02-03', '2025-02-17'], end: ['2025-03-14', '2025-04-04'], progress: [0.7, 0.4] },
  { task: 'Build app', team: 'Engineering', start: ['2025-02-17', '2025-03-03'], end: ['2025-03-28', '2025-04-18'], progress: [0.5, 0.25] },
  { task: 'Beta', team: 'Product', start: ['2025-03-24', '2025-04-14'], end: ['2025-04-11', '2025-05-02'], progress: [0, 0] },
  { task: 'Launch', team: 'Product', start: ['2025-04-14', '2025-05-05'], end: ['2025-04-14', '2025-05-05'], progress: [0, 0] },
];
const ganttRows = (v: Variant) =>
  GANTT_PLAN.map((task) => ({ task: task.task, team: task.team, start: task.start[v], end: task.end[v], progress: task.progress[v] }));

const candleRows = (v: Variant) => {
  const rand = lcg(v === 0 ? 7 : 19);
  let price = v === 0 ? 100 : 108;
  return Array.from({ length: 36 }, (_, i) => {
    const open = price;
    const close = open + (rand() - 0.47) * 6;
    const high = Math.max(open, close) + rand() * 2.6;
    const low = Math.min(open, close) - rand() * 2.6;
    price = close;
    const round = (n: number) => Math.round(n * 100) / 100;
    return { date: new Date(Date.UTC(2025, 0, 2 + i)).toISOString().slice(0, 10), open: round(open), high: round(high), low: round(low), close: round(close) };
  });
};

// Lon/lat US states for the bubble map, without the non-contiguous states.
const US_LOWER_48: GeoFeatureCollection = {
  type: 'FeatureCollection',
  features: (usStatesGeoRaw as unknown as GeoFeatureCollection).features
    .filter((f) => !['Alaska', 'Hawaii', 'Puerto Rico'].includes(String(f.properties?.name))),
};
const BUBBLE_CITIES: Array<[string, number, number, number, number]> = [
  ['Seattle', -122.33, 47.61, 120, 168],
  ['San Francisco', -122.42, 37.77, 340, 296],
  ['Los Angeles', -118.24, 34.05, 280, 362],
  ['Denver', -104.99, 39.74, 150, 194],
  ['Dallas', -96.8, 32.78, 210, 262],
  ['Chicago', -87.63, 41.88, 260, 228],
  ['Atlanta', -84.39, 33.75, 170, 212],
  ['New York', -74.01, 40.71, 410, 378],
  ['Boston', -71.06, 42.36, 190, 146],
  ['Miami', -80.19, 25.76, 140, 204],
];
const bubbleRows = (v: Variant) =>
  BUBBLE_CITIES.map(([city, lon, lat, a, b]) => ({ city, lon, lat, customers: v === 0 ? a : b }));

const SUNBURST_ROWS: Array<[string, string, number, number]> = [
  ['Americas', 'United States', 120, 140], ['Americas', 'Canada', 30, 26], ['Americas', 'Brazil', 40, 52],
  ['Europe', 'Germany', 70, 62], ['Europe', 'France', 50, 58], ['Europe', 'United Kingdom', 45, 38],
  ['Asia', 'Japan', 60, 66], ['Asia', 'India', 35, 58], ['Asia', 'Korea', 25, 22],
];

const RADIAL_GOALS = ['Revenue', 'Pipeline', 'Retention', 'NPS', 'Hiring'];
const RADIAL_VALUES: number[][] = [
  [82, 64, 91, 47, 70],
  [68, 88, 76, 62, 95],
];

// ── Sweep & count-up ───────────────────────────────────────────────────────
const PIE_NAMES = ['Cloud', 'Devices', 'Gaming', 'Search', 'Other'];
const PIE_VALUES: number[][] = [
  [44, 18, 22, 9, 7],
  [52, 12, 16, 14, 6],
];

const KPI_SERIES: number[][] = [
  [58, 61, 60, 65, 69, 70, 76, 78],
  [78, 74, 71, 66, 62, 55, 51, 47],
];

// ── Fade in · morph ────────────────────────────────────────────────────────
const heatRows = (v: Variant) => {
  const rand = lcg(v === 0 ? 3 : 8);
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const hours = ['9a', '12p', '3p', '6p', '9p'];
  return days.flatMap((day, di) =>
    hours.map((hour, hi) => ({
      day,
      hour,
      requests: Math.round(20 + di * 6 + hi * 9 + rand() * 40 + (v === 1 ? di * 5 : 0)),
    })),
  );
};

const sankeyRows = (v: Variant) => {
  const s = v === 0 ? 1 : 1.4;
  return [
    { source: 'Visitors', target: 'Signups', value: Math.round(520 * s) },
    { source: 'Visitors', target: 'Bounced', value: 300 },
    { source: 'Signups', target: 'Active', value: Math.round(360 * s) },
    { source: 'Signups', target: 'Churned', value: 160 },
    { source: 'Active', target: 'Paid', value: Math.round(210 * s) },
    { source: 'Active', target: 'Free', value: 150 },
  ];
};

// ── Fade in · snap ─────────────────────────────────────────────────────────
const COMBO_REVENUE: number[][] = [
  [120, 145, 138, 172],
  [96, 128, 156, 210],
];
const COMBO_MARGIN: number[][] = [
  [0.31, 0.34, 0.33, 0.39],
  [0.22, 0.27, 0.35, 0.44],
];

const histRows = (v: Variant) => {
  const rand = lcg(v === 0 ? 24 : 61);
  const base = v === 0 ? 40 : 62;
  return Array.from({ length: 240 }, () => {
    const ms = Math.max(1, base - Math.log(1 - rand()) * 30 + (rand() > 0.9 ? 60 : 0));
    return { latency: Math.round(ms) };
  });
};

const funnelRows = (v: Variant) => {
  const base = v === 0 ? [12480, 5210, 3120, 1840, 1430] : [9800, 4600, 3350, 2100, 1520];
  return ['Visited', 'Trial', 'Connected', 'Invited', 'Subscribed'].map((stage, i) => ({ stage, users: base[i] }));
};

const treemapRows = (v: Variant) => {
  const ai = v === 1 ? 1.5 : 1;
  const core = v === 0 ? 1 : 0.7;
  return [
    { group: 'Core', category: 'Automation', revenue: Math.round(420 * core), growth: 18 },
    { group: 'Core', category: 'Data sync', revenue: Math.round(310 * core), growth: 11 },
    { group: 'Core', category: 'Governance', revenue: 180, growth: 8 },
    { group: 'AI', category: 'Assistant', revenue: Math.round(360 * ai), growth: 34 },
    { group: 'AI', category: 'Evaluation', revenue: Math.round(170 * ai), growth: 28 },
    { group: 'Experience', category: 'Dashboards', revenue: 260, growth: 15 },
    { group: 'Experience', category: 'Templates', revenue: 130, growth: 21 },
  ];
};

const waterfallRows = (v: Variant) => {
  const d = v === 0 ? [1200, 540, 320, -180, -90, -260, 0] : [1000, 610, 260, -140, -120, -300, 0];
  return ['Opening', 'Product', 'Services', 'Churn', 'Refunds', 'Opex', 'Closing'].map((stage, i) => ({
    stage,
    delta: d[i],
  }));
};

const calendarRows = (v: Variant) => {
  const rand = lcg(v === 0 ? 64 : 128);
  const start = Date.UTC(2024, 0, 1);
  const boost = v === 1 ? 4 : 0;
  return Array.from({ length: 140 }, (_, i) => {
    const date = new Date(start + i * 86_400_000);
    const dow = date.getUTCDay();
    return {
      date: date.toISOString().slice(0, 10),
      commits: Math.max(0, Math.round(6 + Math.sin(i / 20) * 4 + (dow === 0 || dow === 6 ? -4 : 3) + rand() * 7 + boost)),
    };
  });
};

const slopeRows = (v: Variant) => {
  const before = v === 0 ? [34, 18, 27, 21] : [30, 22, 24, 25];
  const after = v === 0 ? [22, 29, 31, 18] : [26, 33, 28, 15];
  return ['Aurora', 'Borealis', 'Cirrus', 'Delta'].flatMap((brand, i) => [
    { year: '2019', brand, share: before[i] },
    { year: '2024', brand, share: after[i] },
  ]);
};

const dumbbellRows = (v: Variant) => {
  const cur = v === 0 ? [108, 136, 176, 221, 285] : [112, 140, 172, 210, 300];
  const mkt = v === 0 ? [116, 151, 190, 236, 292] : [120, 148, 198, 250, 305];
  return ['L3', 'L4', 'L5', 'L6', 'L7'].flatMap((level, i) => [
    { level, group: 'Current', pay: cur[i] },
    { level, group: 'Market', pay: mkt[i] },
  ]);
};

const tableDataRows = (v: Variant) => {
  const bump = v === 1 ? 1.22 : 1;
  return [
    { account: 'Northwind', region: 'West', units: 320, sales: Math.round(48200 * bump), profit: Math.round(16400 * bump), margin: 0.34, trend: 0.34 },
    { account: 'Contoso', region: 'East', units: 210, sales: Math.round(31800 * bump), profit: Math.round(6000 * bump), margin: 0.19, trend: -0.12 },
    { account: 'Fabrikam', region: 'North', units: 260, sales: Math.round(40100 * bump), profit: Math.round(10800 * bump), margin: 0.27, trend: 0.05 },
    { account: 'Adventure', region: 'South', units: 180, sales: Math.round(24600 * bump), profit: Math.round(-2700 * bump), margin: -0.11, trend: -0.2 },
    { account: 'Tailspin', region: 'West', units: 300, sales: Math.round(44900 * bump), profit: Math.round(13900 * bump), margin: 0.31, trend: 0.09 },
  ];
};

const matrixDataRows = (v: Variant) => {
  const rand = lcg(v === 0 ? 5 : 15);
  const rows: { region: string; category: string; sales: number }[] = [];
  ['West', 'East', 'North'].forEach((region) =>
    ['Hardware', 'Software', 'Services'].forEach((category) => {
      for (let i = 0; i < 6; i++) rows.push({ region, category, sales: Math.round(400 + rand() * 600 + (v === 1 ? 200 : 0)) });
    }),
  );
  return rows;
};

export const DEMOS: AnimDemo[] = [
  // ── Mark-aware entrance ──
  {
    id: 'bar',
    label: 'Bar',
    group: 'Mark-aware entrance',
    watch: 'Grouped bars rise as a staggered wave on load; on change every bar regrows to its new value. Hover a quarter to focus its group. Note the dashed target line.',
    build: (v) => ({
      type: 'bar',
      title: 'Units sold by region',
      data: barRows(v),
      encoding: {
        x: { field: 'quarter', title: 'Quarter' },
        y: { field: 'units', title: 'Units' },
        series: { field: 'region' },
      },
      cornerRadius: 4,
      annotations: [{ type: 'line', axis: 'y', value: 50, label: 'Target', strokeDash: [4, 4] }],
    }),
  },
  {
    id: 'line',
    label: 'Line',
    group: 'Mark-aware entrance',
    watch: 'The stroke draws on behind a glowing head on load and reshapes point by point on change. The max ▲ / min ▼ markers and the R² trendline are derived, not hand-placed.',
    build: (v) => ({
      type: 'line',
      title: 'Monthly active users',
      data: MONTHS_2025.map((date, i) => ({ date, users: LINE_USERS[v][i] })),
      encoding: {
        x: { field: 'date', type: 'temporal', title: 'Month' },
        y: { field: 'users', title: 'Users (k)' },
      },
      points: true,
      insights: true,
      trendline: { label: true },
      annotations: [{ type: 'band', axis: 'x', from: '2025-05', to: '2025-06', label: 'Launch', fillOpacity: 0.1 }],
    }),
  },
  {
    id: 'area',
    label: 'Area',
    group: 'Mark-aware entrance',
    watch: 'The stacked bands draw on on load and reflow on change. Hover a band to focus it — three channels stack into the total.',
    build: (v) => ({
      type: 'area',
      title: 'Signups by channel',
      data: areaRows(v),
      encoding: {
        x: { field: 'week', type: 'quantitative', title: 'Week' },
        y: { field: 'signups', title: 'Signups (k)' },
        series: { field: 'segment' },
      },
      stack: true,
    }),
  },
  {
    id: 'scatter',
    label: 'Scatter',
    group: 'Mark-aware entrance',
    watch: 'Points pop in as a wave on load and glide to their new positions on change. A per-segment trendline (with R²) is fit from the plotted rows.',
    build: (v) => ({
      type: 'scatter',
      title: 'Spend vs. conversion',
      data: scatterRows(v),
      encoding: {
        x: { field: 'x', title: 'Ad spend ($k)' },
        y: { field: 'y', title: 'Conversions' },
        size: { field: 'r', title: 'Deal size' },
        color: { field: 'tier', title: 'Segment' },
      },
      trendline: { label: true },
    }),
  },
  {
    id: 'box',
    label: 'Box',
    group: 'Mark-aware entrance',
    watch: 'Grouped boxes wipe in on load; on change, quartiles, whiskers, and medians glide to their new levels and outliers slide along the whiskers. Stats are computed from raw observations.',
    build: (v) => ({
      type: 'box',
      title: 'Task time before / after release',
      data: boxRows(v),
      encoding: {
        x: { field: 'plan', title: 'Plan' },
        y: { field: 'ms', title: 'Task time (sec)' },
        series: { field: 'phase' },
      },
    }),
  },
  {
    id: 'radar',
    label: 'Radar',
    group: 'Mark-aware entrance',
    watch: 'Polygons unfold from the center on load; on change every vertex slides along its spoke to the new score. Hover a polygon to focus that phone.',
    build: (v) => ({
      type: 'radar',
      title: 'Phone comparison',
      data: radarRows(v),
      encoding: {
        category: { field: 'attribute' },
        value: { field: 'score', title: 'Score' },
        series: { field: 'phone' },
      },
      max: 10,
    }),
  },
  {
    id: 'gantt',
    label: 'Gantt',
    group: 'Mark-aware entrance',
    watch: 'Bars extend from their start dates as a top-to-bottom wave on load; on change the plan slips — bars slide and stretch to their new dates while the time axis and the Today line glide. Launch is a milestone.',
    build: (v) => ({
      type: 'gantt',
      title: 'Launch plan',
      data: ganttRows(v),
      encoding: {
        task: { field: 'task' },
        start: { field: 'start', type: 'temporal' },
        end: { field: 'end', type: 'temporal' },
        group: { field: 'team' },
        progress: { field: 'progress' },
      },
      annotations: [{ type: 'line', axis: 'x', value: '2025-03-03', label: 'Today' }],
    }),
  },
  {
    id: 'candlestick',
    label: 'Candlestick',
    group: 'Mark-aware entrance',
    watch: 'Candles rise as a left-to-right wave on load; on change each body and wick travels to its new prices while the price axis glides.',
    build: (v) => ({
      type: 'candlestick',
      title: 'Daily price',
      data: candleRows(v),
      encoding: {
        x: { field: 'date', type: 'temporal', title: 'Date' },
        open: { field: 'open' },
        high: { field: 'high' },
        low: { field: 'low' },
        close: { field: 'close' },
      },
      format: '$,.2f',
    }),
  },
  {
    id: 'bubbleMap',
    label: 'Bubble map',
    group: 'Mark-aware entrance',
    watch: 'Bubbles pop in over the basemap on load; on change each one grows or shrinks to its new customer count.',
    build: (v) => ({
      type: 'bubbleMap',
      title: 'Customers by city',
      data: bubbleRows(v),
      geo: US_LOWER_48,
      projection: 'albers',
      encoding: {
        longitude: { field: 'lon' },
        latitude: { field: 'lat' },
        size: { field: 'customers', title: 'Customers' },
        label: { field: 'city' },
      },
      labels: true,
    }),
  },

  // ── Sweep & count-up ──
  {
    id: 'pie',
    label: 'Pie · donut',
    group: 'Sweep & count-up',
    watch: 'Wedges sweep clockwise from 12 o’clock on load and re-balance their angles on change. Hover a slice to lift it. Thin slices get outside callouts with leader lines.',
    build: (v) => ({
      type: 'pie',
      title: 'Revenue mix',
      data: PIE_NAMES.map((name, i) => ({ name, value: PIE_VALUES[v][i] })),
      encoding: { theta: { field: 'value', title: 'Share' }, color: { field: 'name' } },
      donut: 0.55,
      labels: { placement: 'auto', content: 'category-percent' },
    }),
  },
  {
    id: 'gauge',
    label: 'Gauge',
    group: 'Sweep & count-up',
    watch: 'The Actual fill and the thinner Prior-period arc both sweep up from the minimum on load; on data change each arc tweens to its new value. The Target marker crosses the band at 90.',
    build: (v) => ({
      type: 'gauge',
      title: 'SLA attainment',
      value: v === 0 ? 82 : 61,
      compare: v === 0 ? 74 : 68,
      target: 90,
      min: 0,
      max: 100,
      format: ',.0f',
      label: 'Uptime %',
      valueLabel: 'This month',
      compareLabel: 'Last month',
      trackLabel: 'SLA target',
    }),
  },
  {
    id: 'kpi',
    label: 'KPI · scorecard',
    group: 'Sweep & count-up',
    watch: 'The value counts up from zero on load; the sparkline morphs point-by-point into its new shape on both load and data change. Comparison rows sit beneath the divider.',
    build: (v) => ({
      type: 'kpi',
      title: 'Revenue',
      data: KPI_SERIES[v].map((s) => ({ s })),
      value: { field: 's', aggregate: 'last' },
      unit: ' B',
      delta: v === 0 ? 0.184 : -0.096,
      sparkline: { field: 's', markers: true },
      comparisons: [
        { label: 'BU', delta: v === 0 ? 0.04 : -0.03, amount: v === 0 ? 42 : -31 },
        { label: 'PY', delta: v === 0 ? 0.12 : 0.05, amount: v === 0 ? 120 : 55 },
      ],
    }),
  },
  {
    id: 'card',
    label: 'KPI · card mode',
    group: 'Sweep & count-up',
    watch: 'With only a value + label, the KPI degrades to a clean card. The number counts up from zero on load and tweens value-to-value on change.',
    build: (v) => ({
      type: 'kpi',
      title: 'Monthly revenue',
      value: v === 0 ? 1284 : 2571,
      format: ',.0f',
      unit: ' k',
      label: v === 0 ? 'March' : 'April',
    }),
  },
  {
    id: 'sunburst',
    label: 'Sunburst',
    group: 'Sweep & count-up',
    watch: 'Rings sweep clockwise from 12 o’clock on load; on change every arc re-balances within its parent and the center total counts to the new sum.',
    build: (v) => ({
      type: 'sunburst',
      title: 'Revenue by region',
      data: SUNBURST_ROWS.map(([region, country, a, b]) => ({ region, country, revenue: v === 0 ? a : b })),
      levels: ['region', 'country'],
      encoding: { value: { field: 'revenue', title: 'Revenue' } },
    }),
  },
  {
    id: 'radialBar',
    label: 'Radial bar',
    group: 'Sweep & count-up',
    watch: 'Progress rings sweep to their values on load; on change each arc tweens to its new attainment.',
    build: (v) => ({
      type: 'radialBar',
      title: 'Goal attainment',
      data: RADIAL_GOALS.map((goal, i) => ({ goal, pct: RADIAL_VALUES[v][i] })),
      encoding: { category: { field: 'goal' }, value: { field: 'pct', title: 'Attainment' } },
      max: 100,
      format: ',.0f',
    }),
  },

  // ── Fade in · morph ──
  {
    id: 'heatmap',
    label: 'Heatmap',
    group: 'Fade in · morph',
    watch: 'The grid fades in as one layer on load; on data change each cell recolors to its new value.',
    build: (v) => ({
      type: 'heatmap',
      title: 'Traffic by day & hour',
      data: heatRows(v),
      encoding: {
        x: { field: 'hour', title: 'Hour' },
        y: { field: 'day', title: 'Day' },
        color: { field: 'requests', type: 'quantitative', title: 'Requests' },
      },
      scheme: 'teal',
    }),
  },
  {
    id: 'sankey',
    label: 'Sankey',
    group: 'Fade in · morph',
    watch: 'The flow diagram fades in on load; on data change links thicken or thin and nodes slide as the flows re-balance.',
    build: (v) => ({
      type: 'sankey',
      title: 'Conversion flow',
      data: sankeyRows(v),
      encoding: { source: { field: 'source' }, target: { field: 'target' }, value: { field: 'value', title: 'Users' } },
      nodePadding: 16,
      nodeValues: true,
    }),
  },
  {
    id: 'choropleth',
    label: 'Choropleth · map',
    group: 'Fade in · morph',
    watch: 'The US map fades in on load; on data change each state recolors to its new value.',
    build: (v) => ({
      type: 'choropleth',
      title: 'Adoption index by state',
      geo: US_STATES,
      data: choroplethMetric(US_STATE_NAMES, { seed: v === 0 ? 51 : 88, base: 40 }),
      encoding: {
        key: { field: 'name' },
        color: { field: 'value', title: 'Index', type: 'quantitative' },
      },
      featureId: 'name',
      projection: 'identity',
      scheme: 'teal',
    }),
  },

  // ── Fade in · morph (canvas-painted customs) ──
  {
    id: 'combo',
    label: 'Combo',
    group: 'Fade in · morph',
    watch: 'Bar + line layers fade in together on load; on data change the bars regrow and the line reshapes over the shared axis.',
    build: (v) => ({
      type: 'combo',
      title: 'Revenue & margin',
      data: QUARTERS.map((q, i) => ({ q, revenue: COMBO_REVENUE[v][i], margin: COMBO_MARGIN[v][i] })),
      encoding: { x: { field: 'q', title: 'Quarter' } },
      layers: [
        { mark: 'bar', name: 'Revenue', cornerRadius: 4, encoding: { y: { field: 'revenue', title: 'Revenue ($k)' } } },
        { mark: 'line', name: 'Margin', axis: 'right', points: true, encoding: { y: { field: 'margin', title: 'Margin', format: '.0%' } } },
      ],
    }),
  },
  {
    id: 'histogram',
    label: 'Histogram',
    group: 'Fade in · morph',
    watch: 'Auto-binned bars fade in on load; on data change the bins resize and slide into the re-binned distribution.',
    build: (v) => ({
      type: 'histogram',
      title: 'Latency distribution',
      data: histRows(v),
      encoding: { x: { field: 'latency', title: 'Latency (ms)' } },
      bin: { maxbins: 20 },
      cornerRadius: 2,
    }),
  },
  {
    id: 'funnel',
    label: 'Funnel',
    group: 'Fade in · morph',
    watch: 'Stage bars fade in on load; on data change each stage narrows or widens to its new value while its labels count.',
    build: (v) => ({
      type: 'funnel',
      title: 'Signup funnel',
      data: funnelRows(v),
      encoding: { stage: { field: 'stage' }, value: { field: 'users', title: 'Users', format: ',.0f' } },
      percent: 'first',
    }),
  },
  {
    id: 'treemap',
    label: 'Treemap',
    group: 'Fade in · morph',
    watch: 'Tiles fade in on load; on data change they slide and resize into the re-tiled layout. Color encodes growth.',
    build: (v) => ({
      type: 'treemap',
      title: 'Revenue by product area',
      data: treemapRows(v),
      encoding: {
        group: { field: 'group' },
        category: { field: 'category' },
        value: { field: 'revenue', title: 'Revenue ($k)' },
        color: { field: 'growth', title: 'Growth %' },
      },
      scheme: 'teal',
    }),
  },
  {
    id: 'waterfall',
    label: 'Waterfall',
    group: 'Fade in · morph',
    watch: 'The running-total bridge fades in on load; on data change each step glides to its new level and the delta labels count. Opening / Closing are pinned totals.',
    build: (v) => ({
      type: 'waterfall',
      title: 'Cash flow bridge',
      data: waterfallRows(v),
      totals: ['Opening', 'Closing'],
      encoding: { stage: { field: 'stage' }, value: { field: 'delta', title: 'USD (000s)', format: ',.0f' } },
      cornerRadius: 4,
    }),
  },
  {
    id: 'calendarHeatmap',
    label: 'Calendar heatmap',
    group: 'Fade in · morph',
    watch: 'The day grid fades in on load; on data change each day recolors to its new value.',
    build: (v) => ({
      type: 'calendarHeatmap',
      title: 'Daily activity',
      data: calendarRows(v),
      encoding: { date: { field: 'date', type: 'temporal' }, color: { field: 'commits', type: 'quantitative', title: 'Commits' } },
      scheme: 'teal',
    }),
  },
  {
    id: 'slope',
    label: 'Slope',
    group: 'Fade in · morph',
    watch: 'Before / after slopes fade in on load; on data change the endpoints glide to their new values. Rising lines colour green, falling red.',
    build: (v) => ({
      type: 'slope',
      title: 'Market share shift',
      data: slopeRows(v),
      encoding: { x: { field: 'year' }, y: { field: 'share', title: 'Share %' }, series: { field: 'brand' } },
      colorByChange: true,
      format: ',.0f',
    }),
  },
  {
    id: 'dumbbell',
    label: 'Dumbbell',
    group: 'Fade in · morph',
    watch: 'The two-dot rows fade in on load; on data change the dots slide to the new pairs. The gap between Current and Market is the story.',
    build: (v) => ({
      type: 'dumbbell',
      title: 'Compensation vs. market',
      data: dumbbellRows(v),
      encoding: { category: { field: 'level' }, value: { field: 'pay', title: 'Total comp ($k)' }, group: { field: 'group' } },
      sort: 'ascending',
      labels: true,
      format: ',.0f',
    }),
  },
  {
    id: 'bullet',
    label: 'Bullet',
    group: 'Fade in · morph',
    watch: 'The measure bar, target tick, and qualitative range bands fade in on load; on change the bar and target glide to their new values.',
    build: (v) => ({
      type: 'bullet',
      title: 'Quarterly revenue attainment',
      label: 'Revenue',
      value: v === 0 ? 820000 : 940000,
      target: 900000,
      min: 0,
      max: 1000000,
      ranges: [600000, 800000, 1000000],
      format: '$,.0f',
    }),
  },
  // ── Fade in · snap (DOM-rendered — no marks canvas to dissolve) ──
  {
    id: 'table',
    label: 'Table',
    group: 'Fade in · snap',
    watch: 'Rows fade in on load, then snap to the new figures. Data bars, colour scales, and arrow icons are conditional formats.',
    build: (v) => ({
      type: 'table',
      title: 'Account health',
      data: tableDataRows(v),
      columns: [
        { field: 'account', title: 'Account' },
        { field: 'region', title: 'Region' },
        { field: 'units', title: 'Units', align: 'right', total: 'sum' },
        { field: 'sales', title: 'Sales', format: ',.0f', prefix: '$', align: 'right', total: 'sum', conditionalFormat: { type: 'bar', showValue: true } },
        { field: 'profit', title: 'Profit', format: ',.0f', prefix: '$', align: 'right', total: 'sum', negativeStyle: 'parens-red', conditionalFormat: { type: 'bar', baseline: 'zero' } },
        { field: 'margin', title: 'Margin', format: '.1%', align: 'right', total: false, conditionalFormat: { type: 'colorScale', scheme: 'teal', diverging: true, midpoint: 0.2 } },
        { field: 'trend', title: 'Trend', format: '.1%', align: 'right', total: false, conditionalFormat: { type: 'icon', set: 'arrows', position: 'left' } },
      ],
      density: 'compact',
      totals: { label: 'Portfolio' },
      sort: { field: 'sales', order: 'desc' },
    }),
  },
  {
    id: 'matrix',
    label: 'Matrix',
    group: 'Fade in · snap',
    watch: 'The pivot fades in on load, then snaps to the new cross-tab. The second measure is a render-time percent-of-total.',
    build: (v) => ({
      type: 'matrix',
      title: 'Revenue mix by region',
      data: matrixDataRows(v),
      rows: ['region'],
      columns: ['category'],
      values: [
        { field: 'sales', op: 'sum', label: 'Sales', format: ',.0f', conditionalFormat: { type: 'colorScale', scheme: 'teal' } },
        { field: 'sales', op: 'sum', label: '% total', showAs: 'percentOfTotal', conditionalFormat: { type: 'bar' } },
      ],
      grandTotals: true,
      density: 'compact',
    }),
  },
];
