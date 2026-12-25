/** What each chapter of the tutorial asks the reader to do, and how it knows that they did. */
import type { AnySpec } from 'graphein';
import { valueAt, type Path } from '../lib/json';

/** Says what is still missing, or nothing once the spec does what was asked. */
type Check = (spec: AnySpec) => string | null;

export interface Exercise {
  task: string;
  starter: AnySpec;
  answer: AnySpec;
  check: Check;
}

const at = (spec: AnySpec, ...path: Path) => valueAt(spec, path);
const list = (value: unknown) => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);

const expect = (passes: (spec: AnySpec) => boolean, hint: string): Check => (spec) => (passes(spec) ? null : hint);
const all = (...checks: Check[]): Check => (spec) => checks.map((check) => check(spec)).find((hint) => hint !== null) ?? null;
const channel = (name: string, field: string) => expect((spec) => at(spec, 'encoding', name, 'field') === field, `Give \`encoding\` a \`${name}\` channel with the field \`${field}\`.`);
const type = (name: string) => expect((spec) => spec.type === name, `Set \`type\` to \`"${name}"\`.`);
const step = (operator: string) => expect((spec) => list(at(spec, 'transform')).some((each) => operator in each), `Add a \`transform\` with one step that has \`${operator}\`.`);

/** The starter with a few properties changed. Unlike a second full spec, it shows what the answer is. */
const change = (starter: AnySpec, changes: object) => ({ ...starter, ...changes }) as AnySpec;

const users = {
  type: 'bar',
  data: [
    { month: 'Jan', users: 4200 },
    { month: 'Feb', users: 4650 },
    { month: 'Mar', users: 5010 },
    { month: 'Apr', users: 5320 },
    { month: 'May', users: 5610 },
    { month: 'Jun', users: 6010 },
  ],
  encoding: { x: { field: 'month' }, y: { field: 'users' } },
  title: 'Monthly active users',
} satisfies AnySpec;

const regionSales = {
  type: 'line',
  data: [
    { month: 'Jan', region: 'North', sales: 120 },
    { month: 'Jan', region: 'South', sales: 90 },
    { month: 'Feb', region: 'North', sales: 150 },
    { month: 'Feb', region: 'South', sales: 110 },
    { month: 'Mar', region: 'North', sales: 170 },
    { month: 'Mar', region: 'South', sales: 140 },
  ],
  encoding: { x: { field: 'month' }, y: { field: 'sales' } },
  title: 'Sales by region',
} satisfies AnySpec;

const salaries = {
  type: 'scatter',
  data: [
    { experience: 1, salary: 82, team: 'Platform', headcount: 4 },
    { experience: 3, salary: 104, team: 'Platform', headcount: 7 },
    { experience: 6, salary: 138, team: 'Growth', headcount: 5 },
    { experience: 2, salary: 91, team: 'Growth', headcount: 3 },
    { experience: 8, salary: 162, team: 'Data', headcount: 9 },
    { experience: 5, salary: 126, team: 'Data', headcount: 6 },
  ],
  encoding: { x: { field: 'experience' }, y: { field: 'salary' } },
  title: 'Experience and salary',
} satisfies AnySpec;

const vendors = {
  type: 'line',
  data: [
    { vendor: 'Acme', share: 38 },
    { vendor: 'Globex', share: 27 },
    { vendor: 'Initech', share: 19 },
    { vendor: 'Umbrella', share: 16 },
  ],
  encoding: { x: { field: 'vendor' }, y: { field: 'share' } },
  title: 'Market share by vendor',
} satisfies AnySpec;

const revenue = {
  type: 'bar',
  data: [
    { category: 'Hardware', amount: 120 },
    { category: 'Hardware', amount: 80 },
    { category: 'Software', amount: 200 },
    { category: 'Software', amount: 150 },
    { category: 'Services', amount: 90 },
    { category: 'Services', amount: 60 },
  ],
  encoding: { x: { field: 'category' }, y: { field: 'amount' } },
  title: 'Revenue by category',
} satisfies AnySpec;

const dollars = {
  type: 'line',
  data: [
    { month: '2024-01', revenue: 1280000 },
    { month: '2024-02', revenue: 1410000 },
    { month: '2024-03', revenue: 1325000 },
    { month: '2024-04', revenue: 1590000 },
    { month: '2024-05', revenue: 1720000 },
  ],
  encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'revenue' } },
  title: 'Monthly revenue',
} satisfies AnySpec;

const weekly = {
  type: 'line',
  data: [
    { week: 'W1', users: 4200 },
    { week: 'W2', users: 4600 },
    { week: 'W3', users: 4900 },
    { week: 'W4', users: 5200 },
    { week: 'W5', users: 5500 },
  ],
  encoding: { x: { field: 'week' }, y: { field: 'users' } },
  title: 'Weekly active users',
} satisfies AnySpec;

const signups = {
  type: 'scatter',
  data: [
    { spend: 10, signups: 22 },
    { spend: 18, signups: 33 },
    { spend: 25, signups: 41 },
    { spend: 32, signups: 60 },
    { spend: 41, signups: 66 },
    { spend: 50, signups: 84 },
  ],
  encoding: { x: { field: 'spend' }, y: { field: 'signups' } },
  title: 'Ad spend and signups',
} satisfies AnySpec;

const sessions = {
  type: 'line',
  data: [
    { month: 'Jan', region: 'North', sessions: 120 },
    { month: 'Feb', region: 'North', sessions: 150 },
    { month: 'Mar', region: 'North', sessions: 170 },
    { month: 'Jan', region: 'South', sessions: 90 },
    { month: 'Feb', region: 'South', sessions: 110 },
    { month: 'Mar', region: 'South', sessions: 140 },
    { month: 'Jan', region: 'West', sessions: 70 },
    { month: 'Feb', region: 'West', sessions: 95 },
    { month: 'Mar', region: 'West', sessions: 130 },
  ],
  encoding: { x: { field: 'month' }, y: { field: 'sessions' }, series: { field: 'region' } },
  title: 'Sessions by region',
} satisfies AnySpec;

const products = {
  type: 'line',
  data: Object.entries({ Alpha: [40, 52, 61], Beta: [30, 44, 50], Gamma: [22, 28, 33], Delta: [18, 25, 29] }).flatMap(([product, units]) =>
    units.map((sold, i) => ({ month: ['Jan', 'Feb', 'Mar'][i], product, units: sold })),
  ),
  encoding: { x: { field: 'month' }, y: { field: 'units' }, series: { field: 'product' } },
  title: 'Units sold by product',
} satisfies AnySpec;

const quarters = [
  { region: 'North', quarter: 'Q1', sales: 120 },
  { region: 'North', quarter: 'Q2', sales: 150 },
  { region: 'South', quarter: 'Q1', sales: 90 },
  { region: 'South', quarter: 'Q2', sales: 130 },
  { region: 'West', quarter: 'Q1', sales: 80 },
  { region: 'West', quarter: 'Q2', sales: 110 },
];

const oneView = {
  type: 'dashboard',
  title: 'Regional sales',
  data: quarters,
  views: [{ id: 'sales', title: 'By quarter', w: 12, h: 3, spec: { type: 'bar', encoding: { x: { field: 'quarter' }, y: { field: 'sales' }, series: { field: 'region' } } } }],
  interactions: 'auto',
} satisfies AnySpec;

const threeViews = {
  type: 'dashboard',
  title: 'Sales overview',
  data: quarters,
  views: [
    { id: 'total', title: 'Total', spec: { type: 'kpi', value: { field: 'sales', aggregate: 'sum' } } },
    { id: 'byRegion', title: 'By region', spec: { type: 'bar', encoding: { x: { field: 'region' }, y: { field: 'sales' }, series: { field: 'quarter' } } } },
    { id: 'trend', title: 'By quarter', spec: { type: 'line', encoding: { x: { field: 'quarter' }, y: { field: 'sales' }, series: { field: 'region' } } } },
  ],
} satisfies AnySpec;

const releases = {
  type: 'bar',
  data: [
    { quarter: 'Q1', releases: 8 },
    { quarter: 'Q2', releases: 12 },
    { quarter: 'Q3', releases: 10 },
    { quarter: 'Q4', releases: 15 },
  ],
  encoding: { x: { field: 'quarter' }, y: { field: 'releases' } },
  title: 'Releases per quarter',
} satisfies AnySpec;

export const exercises: Record<string, Exercise> = {
  'one-rule': {
    task: 'Change `type` from `"bar"` to `"line"`, and watch the bars become a line.',
    starter: users,
    answer: change(users, { type: 'line' }),
    check: type('line'),
  },
  'tidy-data': {
    task: 'Add a `series` channel for the `region` column, so North and South each get a line.',
    starter: regionSales,
    answer: change(regionSales, { encoding: { ...regionSales.encoding, series: { field: 'region' } } }),
    check: channel('series', 'region'),
  },
  'encoding-channels': {
    task: 'Add `color` for the `team` column and `size` for `headcount`.',
    starter: salaries,
    answer: change(salaries, { encoding: { ...salaries.encoding, color: { field: 'team' }, size: { field: 'headcount' } } }),
    check: all(channel('color', 'team'), channel('size', 'headcount')),
  },
  'choose-a-type': {
    task: 'Switch `type` to `"bar"`, so each vendor’s share stands by itself.',
    starter: vendors,
    answer: change(vendors, { type: 'bar' }),
    check: type('bar'),
  },
  transforms: {
    task: 'Sum `amount` by `category` into `total`, and point `y` at `total`.',
    starter: revenue,
    answer: change(revenue, {
      transform: [{ aggregate: [{ op: 'sum', field: 'amount', as: 'total' }], groupby: ['category'] }],
      encoding: { x: { field: 'category' }, y: { field: 'total' } },
    }),
    check: all(step('aggregate'), channel('y', 'total')),
  },
  formatting: {
    task: 'Give `y` the format `"$,.0f"`, so revenue reads as dollars.',
    starter: dollars,
    answer: change(dollars, { encoding: { ...dollars.encoding, y: { field: 'revenue', format: '$,.0f' } } }),
    check: expect((spec) => String(at(spec, 'encoding', 'y', 'format') ?? '').includes('$'), 'Give the `y` channel a `format` with a `$` in it.'),
  },
  annotations: {
    task: 'Add a line at 5000 with the label “Target”.',
    starter: weekly,
    answer: change(weekly, { annotations: [{ type: 'line', value: 5000, label: 'Target' }] }),
    check: expect((spec) => list(at(spec, 'annotations')).some(({ value }) => value !== undefined), 'Add `annotations`, a list with one line that has a `value` and a `label`.'),
  },
  'insights-trendlines': {
    task: 'Add `"trendline": true` and see how signups follow spend.',
    starter: signups,
    answer: change(signups, { trendline: true }),
    check: expect((spec) => Boolean(at(spec, 'trendline')), 'Set `trendline` to `true`.'),
  },
  faceting: {
    task: 'Add a `facet` for `region`, so each region gets its own panel.',
    starter: sessions,
    answer: change(sessions, { facet: { field: 'region' } }),
    check: expect((spec) => at(spec, 'facet', 'field') === 'region', 'Add `facet`, an object with the field `region`.'),
  },
  'validate-repair': {
    task: 'Add a `y` channel for `signups`.',
    starter: change(signups, { encoding: { x: { field: 'spend' } } }),
    answer: signups,
    check: channel('y', 'signups'),
  },
  'report-summarize': {
    task: 'Keep two or three of the products with a `filter`.',
    starter: products,
    answer: change(products, { transform: [{ filter: { field: 'product', oneOf: ['Alpha', 'Beta'] } }] }),
    check: step('filter'),
  },
  slicers: {
    task: 'Add a second view with a `dropdown` for `region`. Then pick a region and see the chart follow.',
    starter: oneView,
    answer: change(oneView, { views: [{ id: 'region', w: 4, h: 2, spec: { type: 'dropdown', field: 'region', multiple: true } }, ...oneView.views] }),
    check: expect((spec) => list(at(spec, 'views')).some((view) => valueAt(view, ['spec', 'type']) === 'dropdown'), 'Add a view whose `spec` has the type `"dropdown"` and the field `region`.'),
  },
  dashboards: {
    task: 'Give each view a `w`, for example 4, 8 and 12, so the figure and the bars share a row above the trend.',
    starter: threeViews,
    answer: change(threeViews, { views: threeViews.views.map((view, i) => ({ ...view, w: [4, 8, 12][i], h: [3, 3, 3][i] })) }),
    check: expect((spec) => list(at(spec, 'views')).every(({ w }) => w !== undefined), 'Give every view a `w`.'),
  },
  'themes-sketch': {
    task: 'Add `"sketch": true`.',
    starter: releases,
    answer: change(releases, { sketch: true }),
    check: expect((spec) => Boolean(at(spec, 'sketch')), 'Set `sketch` to `true`.'),
  },
};
