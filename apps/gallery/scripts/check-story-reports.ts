import { renderChart } from '../../../packages/node/src/index.ts';
import { chartStories } from '../src/stories/charts.tsx';

const CHECKED_STORIES = [
  'choropleth-states-adoption',
  'choropleth-states-density',
  'heatmap-traffic-week-hour',
  'treemap-product-revenue',
  'dumbbell-pay-gap',
] as const;

let failed = false;
for (const id of CHECKED_STORIES) {
  const story = chartStories.find((candidate) => candidate.id === id);
  if (!story) throw new Error(`Missing story: ${id}`);
  const out = renderChart(story.spec({}) as never, {
    width: story.wide ? 920 : 720,
    height: story.height ?? (story.wide ? 460 : 420),
    dpr: 1,
  });
  if (!out.report.ok) {
    failed = true;
    const diagnostics = out.report.diagnostics.map((d) => `${d.code}: ${d.message}`).join('\n  ');
    console.error(`${id} report was not ok:\n  ${diagnostics}`);
  }
}

if (failed) process.exit(1);
console.log(`Checked ${CHECKED_STORIES.length} gallery story reports.`);
