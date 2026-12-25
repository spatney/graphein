/** What the console starts with for each tool: the kind of input an agent sends. */
import type { ThemeName } from '../lib/theme';

const sales = [
  { month: '2025-01', region: 'North', sales: 42 },
  { month: '2025-02', region: 'North', sales: 48 },
  { month: '2025-03', region: 'North', sales: 55 },
  { month: '2025-04', region: 'North', sales: 61 },
  { month: '2025-01', region: 'South', sales: 38 },
  { month: '2025-02', region: 'South', sales: 36 },
  { month: '2025-03', region: 'South', sales: 44 },
  { month: '2025-04', region: 'South', sales: 47 },
];

const encoding = { x: { field: 'month', type: 'temporal' }, y: { field: 'sales', title: 'Sales ($k)' }, series: { field: 'region' } };

const good = { data: sales, encoding, title: 'Sales by region' };

/** A draft with two slips: the type and a column are misspelled. */
const draft = { ...good, encoding: { ...encoding, y: { field: 'sale', title: 'Sales ($k)' } } };

const products: [name: string, price: number][] = [['Desk lamp', 49], ['Office chair', 219], ['Monitor arm', 99]];

/** Orders of one quarter, small enough to come back with the answer. */
const orders = Array.from({ length: 36 }, (_, i) => {
  const [product, price] = products[(i * 5 + (i % 4)) % 3];
  const quantity = 1 + ((i * 7) % 3);
  return {
    order_date: new Date(Date.UTC(2025, 0, 3 + Math.floor(i * 2.4))).toISOString().slice(0, 10),
    region: ['North', 'South', 'North', 'West'][(i * 3 + Math.floor(i / 5)) % 4],
    product,
    quantity,
    revenue: price * quantity,
  };
});

const teams = ['Payments and billing', 'Customer onboarding', 'Partner integrations', 'Mobile applications', 'Reporting and exports', 'Access and permissions', 'Data platform', 'Developer experience'];

const inputs: Record<string, (theme: { theme?: ThemeName }) => unknown> = {
  render_chart: (theme) => ({ spec: { type: 'lines', ...theme, ...draft }, width: 720, height: 400, repairLevel: 'data' }),
  critique_chart: (theme) => ({
    spec: {
      type: 'bar',
      ...theme,
      data: teams.map((team, i) => ({ team, tickets: 120 + ((i * 53) % 90) })),
      encoding: { x: { field: 'team' }, y: { field: 'tickets' }, series: { field: 'team' } },
      legend: { position: 'right' },
    },
    width: 300,
    height: 180,
  }),
  validate_chart: () => ({ spec: { type: 'lines', ...draft } }),
  recommend_chart: () => ({ data: 'day,visits,channel\n2025-05-01,1200,Search\n2025-05-02,1340,Search\n2025-05-03,1290,Search\n2025-05-01,410,Email\n2025-05-02,460,Email\n2025-05-03,430,Email', maxResults: 3 }),
  recommend_dashboard: (theme) => ({ data: orders, title: 'Orders this quarter', ...theme }),
  repair_chart: () => ({ spec: { type: 'lines', ...draft }, level: 'data' }),
  list_chart_types: () => ({}),
  get_chart_schema: () => ({ type: 'bar' }),
  transform_data: () => ({ data: sales, transform: [{ aggregate: [{ op: 'sum', field: 'sales', as: 'total' }], groupby: ['region'] }] }),
};

export const inputFor = (tool: string, theme: ThemeName): unknown => inputs[tool]?.(theme === 'dark' ? { theme } : {}) ?? { spec: { type: 'line', ...good } };
