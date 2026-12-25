/** Parts of a whole: pies, treemaps and sunbursts. */
import { range, select, toggle } from './controls';
import type { Story, StoryArgs } from './types';

const money = '$,.0f';

const browserShare = [
  { browser: 'Chrome', share: 53.02 },
  { browser: 'Safari', share: 18.61 },
  { browser: 'Edge', share: 11.4 },
  { browser: 'Firefox', share: 7.07 },
  { browser: 'Samsung Internet', share: 4.12 },
  { browser: 'Opera', share: 2.43 },
  { browser: 'Other', share: 3.35 },
];

/** Quarterly revenue ($k) by region › country › product line. */
const REVENUE: Array<[string, string, number, number, number]> = [
  ['Americas', 'United States', 420, 260, 150],
  ['Americas', 'Canada', 110, 70, 40],
  ['Americas', 'Brazil', 80, 60, 30],
  ['Europe', 'Germany', 190, 120, 70],
  ['Europe', 'United Kingdom', 170, 90, 60],
  ['Europe', 'France', 120, 80, 45],
  ['Asia Pacific', 'Japan', 160, 150, 50],
  ['Asia Pacific', 'Australia', 95, 55, 35],
  ['Asia Pacific', 'India', 90, 75, 30],
];

function revenueRows() {
  return REVENUE.flatMap(([region, country, cloud, devices, services]) => [
    { region, country, product: 'Cloud', revenue: cloud },
    { region, country, product: 'Devices', revenue: devices },
    { region, country, product: 'Services', revenue: services },
  ]);
}

/** Monthly cloud spend ($k) by service › resource. */
const CLOUD_SPEND: Array<[string, string, number]> = [
  ['Compute', 'API servers', 148],
  ['Compute', 'ML inference', 121],
  ['Compute', 'Batch jobs', 92],
  ['Compute', 'Kubernetes', 64],
  ['Storage', 'Warehouse', 104],
  ['Storage', 'Object store', 64],
  ['Storage', 'Backups', 28],
  ['Databases', 'Postgres', 86],
  ['Databases', 'Search', 41],
  ['Databases', 'Redis', 34],
  ['Network', 'Egress', 73],
  ['Network', 'CDN', 58],
  ['Network', 'Load balancers', 22],
  ['Monitoring', 'Logs', 46],
  ['Monitoring', 'Metrics', 24],
  ['Monitoring', 'Tracing', 12],
];

/**
 * Disk usage (GB) by area › folder › file type. Applications stop at the folder
 * level, so their arcs have no outer ring — parents are never invented.
 */
const STORAGE: Array<{ area: string; folder: string; kind?: string; gb: number }> = [
  { area: 'Media', folder: 'Videos', kind: 'MP4', gb: 182 },
  { area: 'Media', folder: 'Videos', kind: 'MOV', gb: 64 },
  { area: 'Media', folder: 'Photos', kind: 'HEIC', gb: 58 },
  { area: 'Media', folder: 'Photos', kind: 'JPEG', gb: 41 },
  { area: 'Media', folder: 'Photos', kind: 'RAW', gb: 37 },
  { area: 'Media', folder: 'Music', kind: 'FLAC', gb: 22 },
  { area: 'Media', folder: 'Music', kind: 'MP3', gb: 14 },
  { area: 'Documents', folder: 'Projects', kind: 'Design', gb: 46 },
  { area: 'Documents', folder: 'Projects', kind: 'Code', gb: 31 },
  { area: 'Documents', folder: 'Archives', kind: 'ZIP', gb: 27 },
  { area: 'Documents', folder: 'Reports', kind: 'PDF', gb: 19 },
  { area: 'Documents', folder: 'Reports', kind: 'DOCX', gb: 6 },
  { area: 'Applications', folder: 'Creative suite', gb: 68 },
  { area: 'Applications', folder: 'Games', gb: 55 },
  { area: 'Applications', folder: 'SDKs', gb: 42 },
  { area: 'System', folder: 'OS', kind: 'Core', gb: 28 },
  { area: 'System', folder: 'Caches', kind: 'Temp', gb: 19 },
  { area: 'System', folder: 'OS', kind: 'Logs', gb: 6 },
];

export const partsStories: Story[] = [
  {
    id: 'pie-budget-donut',
    type: 'pie',
    group: 'Pie',
    title: 'Shares with a total',
    blurb: 'Five budget areas as percentages, with the whole amount in the middle.',
    asks: ['part'],
    tags: ['donut', 'doughnut', 'ring', 'budget', 'percent'],
    spec: () => ({
      type: 'pie',
      data: [
        { area: 'Engineering', spend: 3_800_000 },
        { area: 'Sales', spend: 2_100_000 },
        { area: 'Customer success', spend: 1_800_000 },
        { area: 'Marketing', spend: 1_400_000 },
        { area: 'Operations', spend: 900_000 },
      ],
      encoding: { theta: { field: 'spend', title: 'Budget', format: '$.2s' }, color: { field: 'area' } },
      donut: 0.62,
      labels: { content: 'percent' },
      legend: { position: 'right' },
      title: 'Operating budget',
    }),
  },
  {
    id: 'pie-browser-share',
    type: 'pie',
    group: 'Pie',
    title: 'Thin slices called out',
    blurb: 'Slices too thin to hold a label get one outside, on a leader line, so all seven stay readable.',
    asks: ['part'],
    tags: ['callouts', 'share', 'percent', 'donut'],
    controls: [toggle('donut', 'Donut')],
    spec: (a: StoryArgs = {}) => ({
      type: 'pie',
      data: browserShare,
      encoding: { theta: { field: 'share', title: 'Share', format: '.1f' }, color: { field: 'browser' } },
      donut: a.donut ? 0.55 : false,
      labels: { placement: 'auto', content: 'percent', connector: 'slice', minShare: 0.01 },
      legend: { position: 'right' },
      title: 'Browser share across customer sessions',
    }),
  },
  {
    id: 'treemap-product-revenue',
    type: 'treemap',
    group: 'Treemap',
    title: 'Sized by one value, colored by another',
    blurb: 'Area is revenue and color is growth, so a large pale tile is big but slow.',
    asks: ['part', 'compare'],
    tags: ['hierarchy', 'tiles', 'nested'],
    spec: () => ({
      type: 'treemap',
      data: [
        { group: 'Core platform', category: 'Workflow automation', revenue: 420, growth: 18 },
        { group: 'Core platform', category: 'Data sync', revenue: 310, growth: 11 },
        { group: 'Core platform', category: 'Governance', revenue: 180, growth: 8 },
        { group: 'AI suite', category: 'Assistant seats', revenue: 360, growth: 34 },
        { group: 'AI suite', category: 'Evaluation tools', revenue: 170, growth: 28 },
        { group: 'Experience', category: 'Dashboards', revenue: 260, growth: 15 },
        { group: 'Experience', category: 'Templates', revenue: 130, growth: 21 },
        { group: 'Services', category: 'Enablement', revenue: 90, growth: 6 },
      ],
      encoding: {
        group: { field: 'group' },
        category: { field: 'category' },
        value: { field: 'revenue', title: 'Revenue ($k)', format: money },
        color: { field: 'growth', title: 'Growth %' },
      },
      scheme: 'teal',
      title: 'Revenue by product area',
    }),
  },
  {
    id: 'treemap-cloud-costs',
    type: 'treemap',
    group: 'Treemap',
    title: 'Tiles in groups',
    blurb: 'Eight services nested under four cost centers, one color for each center.',
    asks: ['part'],
    tags: ['hierarchy', 'tiles', 'nested', 'cost'],
    spec: () => ({
      type: 'treemap',
      data: [
        { group: 'Compute', category: 'API workers', cost: 148 },
        { group: 'Compute', category: 'Batch jobs', cost: 92 },
        { group: 'Compute', category: 'ML inference', cost: 121 },
        { group: 'Storage', category: 'Warehouse', cost: 104 },
        { group: 'Storage', category: 'Object store', cost: 64 },
        { group: 'Network', category: 'CDN', cost: 58 },
        { group: 'Network', category: 'Egress', cost: 73 },
        { group: 'Observability', category: 'Logs', cost: 46 },
      ],
      encoding: { group: { field: 'group' }, category: { field: 'category' }, value: { field: 'cost', title: 'Monthly cost ($k)', format: money } },
      labels: true,
      title: 'Monthly cloud cost by service',
    }),
  },
  {
    id: 'sunburst-revenue-regions',
    type: 'sunburst',
    group: 'Sunburst',
    title: 'Three rings deep',
    blurb: 'Regions split into countries, and countries into product lines. The total sits in the middle.',
    asks: ['part'],
    tags: ['hierarchy', 'rings', 'nested', 'drill'],
    controls: [
      range('innerRadius', 'Center hole', 0, 0.6, 0.02, 0.32),
      toggle('labels', 'Names', true),
      select('sort', 'Order', [['value', 'Largest first'], ['data', 'As in the data']]),
    ],
    spec: (a: StoryArgs = {}) => ({
      type: 'sunburst',
      data: revenueRows(),
      levels: ['region', 'country', 'product'],
      encoding: { value: { field: 'revenue', title: 'Revenue ($k)' } },
      innerRadius: typeof a.innerRadius === 'number' ? a.innerRadius : 0.32,
      labels: a.labels !== false,
      sort: a.sort === 'data' ? 'data' : 'value',
      format: '$,.0f',
      title: { text: 'Quarterly revenue', subtitle: 'Region › country › product line · $k' },
    }),
  },
  {
    id: 'sunburst-cloud-spend',
    type: 'sunburst',
    group: 'Sunburst',
    title: 'Two rings, wide center',
    blurb: 'Cloud services on the inside, the resources they pay for on the outside.',
    asks: ['part'],
    tags: ['hierarchy', 'rings', 'donut', 'cost'],
    spec: () => ({
      type: 'sunburst',
      data: CLOUD_SPEND.map(([service, resource, cost]) => ({ service, resource, cost })),
      levels: ['service', 'resource'],
      encoding: { value: { field: 'cost', title: 'Monthly spend' } },
      innerRadius: 0.42,
      format: '$,.0f',
      title: { text: 'Monthly cloud spend', subtitle: 'Service › resource · $k' },
    }),
  },
  {
    id: 'sunburst-storage',
    type: 'sunburst',
    group: 'Sunburst',
    title: 'Uneven depth',
    blurb: 'Applications stop at the second ring because their rows do. Nothing is invented to fill the gap.',
    asks: ['part'],
    tags: ['hierarchy', 'rings', 'disk usage', 'legend'],
    spec: () => ({
      type: 'sunburst',
      data: STORAGE.map(({ area, folder, kind, gb }) => ({ area, folder, kind: kind ?? null, gb })),
      levels: ['area', 'folder', 'kind'],
      encoding: { value: { field: 'gb', title: 'Used' } },
      format: ',.0f',
      legend: { position: 'right' },
      title: { text: 'Disk usage', subtitle: 'Area › folder › file type · GB' },
    }),
  },
];
