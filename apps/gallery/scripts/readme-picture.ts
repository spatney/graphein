/**
 * Draws the picture at the top of the README, once for light and once for dark pages: a
 * contact sheet of the gallery's examples, by @graphein/node.
 *
 *   npm run picture --workspace @graphein/gallery
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AnySpec } from 'graphein';
import { renderChart } from '../../../packages/node/src/index.ts';
import { loadShotRegistry } from '../src/lib/shot-registry.ts';
import { FONTS } from './fonts.ts';

/** Four to a row. */
const STORIES = [
  'area-stacked-demand', 'candlestick-volume-averages', 'sunburst-revenue-regions', 'scatter-home-prices',
  'bar-quarter-region', 'network-code-reviews', 'line-forecast-interval', 'choropleth-states-density',
  'treemap-product-revenue', 'violin-payment-times', 'heatmap-traffic-week-hour', 'sankey-energy',
  'radar-phone-comparison', 'combo-revenue-conversion', 'gantt-launch-roadmap', 'pie-budget-donut',
  'table-order-health', 'waterfall-cash-bridge', 'dumbbell-life-expectancy', 'kpi-arr',
  'line-direct-labels', 'bubble-map-us-metros', 'gauge-service-health', 'bar-sketch',
];

const COLUMNS = 4;
const TILE = { width: 340, height: 224 };
const MARGIN = 14;
const DPR = 1.3;
const THEMES = [
  { theme: 'light', name: 'showcase', paper: '#ffffff', rule: '#e2e8f0' },
  { theme: 'dark', name: 'showcase-dark', paper: '#0b1220', rule: '#1e293b' },
] as const;

const registry = await loadShotRegistry();

/** The example as the gallery's own sheet shows it: a short title, and no room for a subtitle. */
function tileSpec(id: string, theme: string): AnySpec {
  const spec = registry.get(id)?.spec as (AnySpec & { title?: string | { text?: string } }) | undefined;
  if (!spec) throw new Error(`There is no example called ${id}.`);
  return { ...spec, theme, title: typeof spec.title === 'object' ? spec.title.text : spec.title, padding: { top: 0, right: 0, bottom: 0, left: 0 } } as AnySpec;
}

const width = COLUMNS * TILE.width;
const height = Math.ceil(STORIES.length / COLUMNS) * TILE.height;
for (const { theme, name, paper, rule } of THEMES) {
  const canvas = createCanvas(Math.round((width + 1) * DPR), Math.round((height + 1) * DPR));
  const context = canvas.getContext('2d');
  context.scale(DPR, DPR);
  context.fillStyle = paper;
  context.fillRect(0, 0, width + 1, height + 1);
  context.strokeStyle = rule;
  for (const [i, id] of STORIES.entries()) {
    const [x, y] = [(i % COLUMNS) * TILE.width, Math.floor(i / COLUMNS) * TILE.height];
    const { png } = renderChart(tileSpec(id, theme), { width: TILE.width - MARGIN * 2, height: TILE.height - MARGIN * 2, dpr: DPR, fonts: FONTS });
    context.drawImage(await loadImage(png), x + MARGIN, y + MARGIN, TILE.width - MARGIN * 2, TILE.height - MARGIN * 2);
    context.strokeRect(x + 0.5, y + 0.5, TILE.width, TILE.height);
  }
  const file = fileURLToPath(new URL(`../../../docs/images/${name}.png`, import.meta.url));
  writeFileSync(file, canvas.toBuffer('image/png'));
  console.log(`${name}.png: ${STORIES.length} examples, ${canvas.width} × ${canvas.height}`);
}
