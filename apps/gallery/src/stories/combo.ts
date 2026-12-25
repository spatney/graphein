/** Several marks over one shared axis. */
import type { Story } from './types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const money = '$,.0f';
const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

function commerce() {
  return MONTHS.map((month, i) => ({
    month,
    bookings: Math.round(420 + i * 34 + Math.sin(i / 1.7) * 60),
    pipeline: Math.round(880 + i * 45 + Math.cos(i / 2) * 95),
    conversion: round(0.038 + i * 0.0028 + Math.sin(i / 2.3) * 0.006, 4),
    satisfaction: round(78 + i * 0.7 + Math.sin(i / 1.8) * 4, 1),
  }));
}

/**
 * Revenue by product line. Every row repeats its month's overall margin, because a line
 * breaks at rows without a value.
 */
function productMargin() {
  return MONTHS.flatMap((month, i) => {
    const margin = round(0.24 + i * 0.011 + Math.sin(i / 1.9) * 0.018, 3);
    return [
      { month, product: 'Subscriptions', revenue: Math.round(210 + i * 17 + Math.sin(i / 1.6) * 14), margin },
      { month, product: 'Usage', revenue: Math.round(96 + i * 14 + Math.cos(i / 2) * 18), margin },
      { month, product: 'Services', revenue: Math.round(88 - i * 3 + Math.sin(i) * 9), margin },
    ];
  });
}

export const comboStories: Story[] = [
  {
    id: 'combo-revenue-conversion',
    type: 'combo',
    group: 'Combo',
    title: 'A line on a second axis',
    blurb: 'Bookings are bars on the left axis. Conversion is a line with its own scale on the right.',
    asks: ['change', 'relationship'],
    tags: ['dual axis', 'bar and line', 'two measures'],
    spec: () => ({
      type: 'combo',
      data: commerce(),
      encoding: { x: { field: 'month', title: 'Month' } },
      layers: [
        { mark: 'bar', name: 'Bookings', cornerRadius: 5, encoding: { y: { field: 'bookings', title: 'Bookings ($k)', format: money } } },
        { mark: 'line', name: 'Conversion', axis: 'right', points: true, encoding: { y: { field: 'conversion', title: 'Conversion rate', format: '.1%' } } },
      ],
      title: { text: 'Bookings versus conversion rate', subtitle: 'Shared months, independent y-axes' },
    }),
  },
  {
    id: 'combo-stacked-margin',
    type: 'combo',
    group: 'Combo',
    title: 'Stacked columns and a rate',
    blurb: 'Three product lines stack to monthly revenue. Margin runs over them on the right axis, with its target marked.',
    asks: ['change', 'part'],
    tags: ['dual axis', 'stacked', 'margin', 'target'],
    spec: () => ({
      type: 'combo',
      data: productMargin(),
      encoding: { x: { field: 'month' } },
      layers: [
        { mark: 'bar', stack: true, encoding: { y: { field: 'revenue', title: 'Revenue ($k)', format: money }, series: { field: 'product' } } },
        { mark: 'line', name: 'Margin', axis: 'right', points: true, encoding: { y: { field: 'margin', title: 'Margin', format: '.0%', scale: { domain: [0, 0.45] } } } },
      ],
      annotations: [{ type: 'line', value: 0.35, scale: 'right', label: 'Target margin' }],
      title: 'Revenue by product and gross margin',
    }),
  },
  {
    id: 'combo-pipeline-satisfaction',
    type: 'combo',
    group: 'Combo',
    title: 'Area, bars and a line',
    blurb: 'Pipeline, bookings and customer satisfaction, each drawn its own way from one monthly table.',
    asks: ['change'],
    tags: ['dual axis', 'layers', 'mixed'],
    spec: () => ({
      type: 'combo',
      data: commerce(),
      encoding: { x: { field: 'month' } },
      layers: [
        { mark: 'area', name: 'Pipeline', encoding: { y: { field: 'pipeline', title: 'Pipeline ($k)', format: money } } },
        { mark: 'bar', name: 'Bookings', cornerRadius: 4, encoding: { y: { field: 'bookings', title: 'Bookings ($k)', format: money } } },
        { mark: 'line', name: 'Satisfaction', axis: 'right', points: true, encoding: { y: { field: 'satisfaction', title: 'CSAT', format: ',.0f' } } },
      ],
      title: 'Pipeline, bookings, and customer satisfaction',
    }),
  },
];
