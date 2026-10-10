import type { StoryArgs } from './types';
import type { Story } from './types';

const story = (s: Story) => s;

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

/** Sunburst stories. */
export const sunburstStories: Story[] = [
  story({
    id: 'sunburst-revenue-regions',
    group: 'Sunburst',
    title: 'Sunburst — Revenue by Region',
    blurb: 'Three rings read from the center out: regions split into countries, countries into product lines, with the total in the hole.',
    tags: ['hierarchy', 'revenue', 'part-to-whole'],
    height: 460,
    controls: [
      { id: 'innerRadius', kind: 'range', label: 'Center hole', min: 0, max: 0.6, step: 0.02, default: 0.32 },
      { id: 'labels', kind: 'toggle', label: 'Arc labels', default: true },
      {
        id: 'sort',
        kind: 'select',
        label: 'Sibling order',
        options: [
          { value: 'value', label: 'Largest first' },
          { value: 'data', label: 'Data order' },
        ],
        default: 'value',
      },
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
  }),
  story({
    id: 'sunburst-cloud-spend',
    group: 'Sunburst',
    title: 'Sunburst — Cloud Spend',
    blurb: 'Two rings break monthly cloud spend into services and the resources behind them; the wide hole keeps the total front and center.',
    tags: ['cost', 'cloud', 'donut'],
    height: 460,
    spec: () => ({
      type: 'sunburst',
      data: CLOUD_SPEND.map(([service, resource, cost]) => ({ service, resource, cost })),
      levels: ['service', 'resource'],
      encoding: { value: { field: 'cost', title: 'Monthly spend' } },
      innerRadius: 0.42,
      format: '$,.0f',
      title: { text: 'Monthly cloud spend', subtitle: 'Service › resource · $k' },
    }),
  }),
  story({
    id: 'sunburst-storage',
    group: 'Sunburst',
    title: 'Sunburst — Disk Usage',
    blurb: 'Uneven depth stays honest: applications stop at the folder ring, and a legend names each area alongside the in-place labels.',
    tags: ['storage', 'legend', 'uneven-depth'],
    wide: true,
    height: 460,
    spec: () => ({
      type: 'sunburst',
      data: STORAGE.map(({ area, folder, kind, gb }) => ({ area, folder, kind: kind ?? null, gb })),
      levels: ['area', 'folder', 'kind'],
      encoding: { value: { field: 'gb', title: 'Used' } },
      format: ',.0f',
      legend: { position: 'right' },
      title: { text: 'Disk usage', subtitle: 'Area › folder › file type · GB' },
    }),
  }),
];
