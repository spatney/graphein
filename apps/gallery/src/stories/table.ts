/** Tables and pivots. */
import { rng, salesTable } from '../content/data';
import type { Story } from './types';

const money = '$,.0f';
const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

function tableRows() {
  return salesTable({ n: 18, seed: 91 }).map((d, i) => ({
    ...d,
    account: ['Northwind', 'Contoso', 'Fabrikam', 'Adventure Works', 'Tailspin', 'Litware'][i % 6],
    risk: Number(d.margin) < 0.18 ? 'High' : Number(d.margin) < 0.32 ? 'Medium' : 'Low',
    riskScore: Number(d.margin) < 0.18 ? 3 : Number(d.margin) < 0.32 ? 2 : 1,
  }));
}
function accountHealth() {
  const r = rng(58);
  const names = ['Northwind', 'Contoso', 'Fabrikam', 'Tailspin', 'Litware', 'Woodgrove', 'Proseware', 'Alpine Ski', 'Coho Winery', 'Wingtip'];
  const owners = ['Ava Chen', 'Ben Ortiz', 'Cleo Park', 'Dev Rao', 'Eli Moss'];
  return names.map((account, i) => {
    const drift = (r() - 0.42) * 3.2;
    let level = 20 + r() * 30;
    const usage = Array.from({ length: 12 }, () => (level = Math.max(2, level + drift + (r() - 0.5) * 6)));
    const tickets = Array.from({ length: 8 }, () => Math.round(r() * (drift < 0 ? 9 : 4)));
    return {
      account,
      owner: owners[i % owners.length],
      arr: Math.round(40 + r() * 160) * 1000,
      growth: round(drift / 12 + (r() - 0.5) * 0.1, 3),
      usage: usage.map((v) => round(v, 1)),
      tickets,
      health: drift > 0.6 ? 'Healthy' : drift > -0.6 ? 'Watch' : 'At risk',
    };
  });
}

export const tableStories: Story[] = [
  {
    id: 'table-order-health',
    type: 'table',
    group: 'Table',
    title: 'Bars, scales and rules',
    blurb: 'Ten orders with grouped headings, totals, data bars, a color scale, arrows and a rule that flags risk.',
    asks: ['table'],
    tags: ['grid', 'conditional formatting', 'totals'],
    size: 'wide',
    spec: () => ({
      type: 'table',
      data: tableRows().slice(0, 10),
      columns: [
        { field: 'account', title: 'Account', group: 'Order', wrap: true },
        { field: 'region', title: 'Region', group: 'Order' },
        { field: 'category', title: 'Category', group: 'Order' },
        { field: 'units', title: 'Units', align: 'right', group: 'Volume', total: 'sum' },
        { field: 'sales', title: 'Sales', format: ',.0f', prefix: '$', align: 'right', group: 'Financials', total: 'sum', conditionalFormat: { type: 'bar', showValue: true } },
        { field: 'profit', title: 'Profit', format: ',.0f', prefix: '$', align: 'right', group: 'Financials', total: 'sum', negativeStyle: 'parens-red', conditionalFormat: { type: 'bar', baseline: 'zero' } },
        { field: 'margin', title: 'Margin', format: '.1%', align: 'right', group: 'Financials', conditionalFormat: { type: 'colorScale', scheme: 'teal', diverging: true, midpoint: 0.25 } },
        { field: 'margin', title: 'Trend', format: '.1%', align: 'right', group: 'Signals', conditionalFormat: { type: 'icon', set: 'arrows', position: 'left' } },
        { field: 'risk', title: 'Risk', group: 'Signals' },
        { field: 'riskScore', title: 'Risk score', align: 'right', group: 'Signals', conditionalFormat: { type: 'rules', rules: [{ when: 'gte', value: 3, weight: 'bold', icon: '!' }, { when: 'between', value: 2, to: 2, icon: '•' }] } },
      ],
      density: 'compact',
      totals: { label: 'Portfolio' },
      sort: { field: 'sales', order: 'desc' },
      frozenColumns: 1,
      title: 'Regional order health',
    }),
  },
  {
    id: 'table-account-health',
    type: 'table',
    group: 'Table',
    title: 'Sparklines in cells',
    blurb: 'A cell can hold a series: weekly usage as areas and tickets as bars. The first column stays put while you scroll.',
    asks: ['table'],
    tags: ['grid', 'inline chart', 'frozen column'],
    size: 'wide',
    spec: () => ({
      type: 'table',
      data: accountHealth(),
      columns: [
        { field: 'account', title: 'Account' },
        { field: 'owner', title: 'Owner' },
        { field: 'arr', title: 'ARR', format: money, conditionalFormat: { type: 'bar' } },
        { field: 'growth', title: 'Growth', format: '.1%', total: false, conditionalFormat: { type: 'icon', set: 'arrows', rules: [{ when: 'gt', value: 0.02, icon: '▲', color: 'green' }, { when: 'lt', value: -0.02, icon: '▼', color: 'red' }, { when: 'between', value: -0.02, to: 0.02, icon: '▬', color: 'amber' }] } },
        { field: 'usage', title: 'Weekly usage', sparkline: { type: 'area' } },
        { field: 'tickets', title: 'Support tickets', sparkline: { type: 'bar', color: '#f59e0b', domain: 'column' } },
        { field: 'health', title: 'Health', conditionalFormat: { type: 'rules', rules: [{ when: 'eq', value: 'At risk', weight: 'bold', icon: '!' }] } },
      ],
      frozenColumns: 1,
      totals: true,
      sort: { field: 'arr', order: 'desc' },
      title: { text: 'Account health', subtitle: 'Usage over the last 12 weeks and support load over 8 weeks' },
    }),
  },
  {
    id: 'table-customer-ledger',
    type: 'table',
    group: 'Table',
    title: 'Sortable ledger',
    blurb: 'Twelve orders with dates and currency formatted. Click a heading to sort.',
    asks: ['table'],
    tags: ['grid', 'sort', 'orders'],
    size: 'wide',
    spec: () => ({
      type: 'table',
      data: salesTable({ n: 12, seed: 39 }),
      columns: [
        { field: 'order', title: 'Order' },
        { field: 'date', title: 'Date', format: '%b %e, %Y' },
        { field: 'region', title: 'Region' },
        { field: 'segment', title: 'Segment' },
        { field: 'category', title: 'Category' },
        { field: 'units', title: 'Units', align: 'right' },
        { field: 'sales', title: 'Sales', format: money, align: 'right', conditionalFormat: { type: 'bar' } },
        { field: 'margin', title: 'Margin', format: '.1%', align: 'right', conditionalFormat: { type: 'colorScale', scheme: 'teal' } },
      ],
      density: 'standard',
      sort: { field: 'sales', order: 'desc' },
      title: 'Customer order ledger',
    }),
  },
  {
    id: 'matrix-revenue-pivot',
    type: 'matrix',
    group: 'Matrix',
    title: 'Pivot with subtotals',
    blurb: "120 orders by region, segment and category, with each cell's share of the total.",
    asks: ['table', 'compare'],
    tags: ['pivot', 'cross-tab', 'percent of total'],
    size: 'wide',
    spec: () => ({
      type: 'matrix',
      data: salesTable({ n: 120, seed: 73 }),
      rows: ['region', 'segment'],
      columns: ['category'],
      values: [
        { field: 'sales', op: 'sum', label: 'Sales', format: money, conditionalFormat: { type: 'colorScale', scheme: 'teal' } },
        { field: 'sales', op: 'sum', label: '% total', showAs: 'percentOfTotal', conditionalFormat: { type: 'bar' } },
      ],
      subtotals: true,
      grandTotals: true,
      density: 'compact',
      columnSort: { by: 'value', valueIndex: 0, order: 'desc' },
      title: { text: 'Revenue mix by region', subtitle: 'Sales and percent of total by category' },
    }),
  },
  {
    id: 'matrix-sales-hierarchy',
    type: 'matrix',
    group: 'Matrix',
    title: 'Groups that open and close',
    blurb: 'Region, then segment, then category. Click an arrow to open a level. Every level is ranked by sales.',
    asks: ['table'],
    tags: ['pivot', 'hierarchy', 'expand', 'collapse'],
    size: 'wide',
    spec: () => ({
      type: 'matrix',
      data: salesTable({ n: 240, seed: 27 }),
      rows: ['region', 'segment', 'category'],
      values: [
        { field: 'sales', op: 'sum', label: 'Sales', format: money, conditionalFormat: { type: 'bar' } },
        { field: 'profit', op: 'sum', label: 'Profit', format: money, negativeStyle: 'parens-red' },
        { field: 'units', op: 'sum', label: 'Units', format: ',.0f' },
        { field: 'sales', op: 'sum', label: 'Share', showAs: 'percentOfTotal', conditionalFormat: { type: 'colorScale', scheme: 'teal' } },
      ],
      subtotals: true,
      grandTotals: true,
      expandDepth: 1,
      rowSort: { by: 'value', order: 'desc' },
      title: { text: 'Sales by region, segment, and category', subtitle: 'Expand a segment to see its categories' },
    }),
  },
  {
    id: 'matrix-margin-share',
    type: 'matrix',
    group: 'Matrix',
    title: 'Share of each row',
    blurb: "`showAs` turns sales into percentages across each row, next to the profit.",
    asks: ['table', 'compare'],
    tags: ['pivot', 'cross-tab', 'percent of row'],
    size: 'wide',
    spec: () => ({
      type: 'matrix',
      data: salesTable({ n: 80, seed: 73 }),
      rows: ['category'],
      columns: ['region'],
      values: [
        { field: 'profit', op: 'sum', label: 'Profit', format: money, negativeStyle: 'parens-red', conditionalFormat: { type: 'colorScale', scheme: 'teal', diverging: true, midpoint: 0 } },
        { field: 'sales', op: 'sum', label: '% row', showAs: 'percentOfRow', conditionalFormat: { type: 'bar' } },
      ],
      grandTotals: true,
      density: 'compact',
      title: 'Profit and sales mix by category',
    }),
  },
];
