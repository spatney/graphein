// @ts-check
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, '.size-probe');

const cases = {
  // Raised for signs, any currency, units, trimming and spreadsheet pictures (~+0.15 KB gzip),
  // then for the hook that languages format through (~+0.3 KB gzip).
  formatNumber: {
    code: "import { formatNumber } from 'graphein'; console.log(formatNumber(1234));",
    budget: { min: 2947, gzip: 1466 },
  },
  // Raised for the hook that sqrt/pow/symlog scales share with it (~+0.1 KB gzip).
  linearScale: {
    code: "import { linearScale } from 'graphein'; console.log(linearScale([0,1],[0,1])(0.5));",
    budget: { min: 3229, gzip: 1336 },
  },
  // Raised for the 148 CSS color names and oklch()/oklab() (~+1.6 KB gzip).
  parseColor: {
    code: "import { parseColor } from 'graphein'; console.log(parseColor('#fff'));",
    budget: { min: 4979, gzip: 2621 },
  },
  // Raised for six new chart types (radar, gantt, sunburst, candlestick, bubbleMap,
  // radialBar): their validators (~+1 KB gzip here and in repairSpec/recommendChart)
  // and their starter specs + capability metadata (~+2 KB gzip in listChartTypes).
  // Raised again for the table/matrix rebuild: validation of sparkline columns,
  // frozenColumns, gridlines, subtotalPosition, expandDepth and rowSort (~+0.3 KB
  // gzip here and in repairSpec/recommendChart) plus their capability metadata.
  // Raised again to check every property and option value of a spec, not just the
  // known ones (~+20 KB gzip here and in every entry point that validates): the
  // property table generated from the types (4 KB), the check with its corrections
  // and names from other libraries (6 KB), eight new transforms with validation
  // (5 KB), and the color, palette, theme and format readers it consults (4 KB).
  // Raised again for more first guesses, a color per value, reading numbers and dates
  // that came as text, and rules for networks and waterfall totals (~+11 KB gzip).
  validateSpec: {
    code: "import { validateSpec } from 'graphein'; console.log(validateSpec({type:'bar',data:[],encoding:{x:{field:'a'},y:{field:'b'}}}).valid);",
    budget: { min: 162703, gzip: 57580 },
  },
  // Raised for translating Vega-Lite, Chart.js, Plotly, ECharts and Highcharts specs
  // (~+48 KB gzip), which only repairSpec, draft and translateSpec bring in.
  repairSpec: {
    code: "import { repairSpec } from 'graphein'; console.log(repairSpec({type:'bart'}).spec.type);",
    budget: { min: 331261, gzip: 118051 },
  },
  // Raised for violin and network, and for clearer field roles (~+1.3 KB gzip).
  listChartTypesStarterSpec: {
    code: "import { listChartTypes, starterSpec } from 'graphein'; console.log(listChartTypes().length, starterSpec('bar').type);",
    budget: { min: 41014, gzip: 11096 },
  },
  // Raised for faster single-pass profiling and date reading (~+0.7 KB gzip), then for
  // quarters, weeks, dotted dates and other forms dates come in (~+2.3 KB gzip).
  profileData: {
    code: "import { profileData } from 'graphein'; console.log(profileData([{a:1}]).rowCount);",
    budget: { min: 16873, gzip: 6636 },
  },
  // Raised for ranking by what columns mean and for tables with text numbers or a column
  // per period (~+13 KB gzip, 11 of them shared with validateSpec).
  recommendChart: {
    code: "import { recommendChart } from 'graphein'; console.log(recommendChart([{a:'x',b:1}]).length);",
    budget: { min: 198434, gzip: 69538 },
  },
  // Raised for the motion & fidelity pass: geometry morphs on update/cross-filter,
  // animated hover focus/glide, staggered entrances, rounded arcs and gradient
  // sankey links (~+12 KB gzip across the render entry points), then again for
  // keyed update morphs in every custom canvas chart (waterfall, funnel, treemap,
  // heatmap, calendar, choropleth, sankey, slope, dumbbell, combo, histogram,
  // bullet, box) so data changes travel instead of cross-fading (~+7 KB gzip).
  // Raised again for six new chart types — radar, gantt, sunburst, candlestick,
  // bubbleMap (with an Albers projection shared with choropleth) and radialBar —
  // each a full renderer with layout, labels, hover, entrance and keyed morph
  // (~+40 KB gzip), plus axis/gridline/annotation/trendline motion (~+6 KB gzip).
  // Raised again for the table/matrix rebuild: a content-aware column layout
  // engine, a pooled/windowed DOM renderer with frozen columns, sort and expand
  // controls, a scoped theme-aware stylesheet and inline sparklines (~+10.5 KB gzip
  // net, after slimmer pivot and conditional-format code saved ~2 KB gzip).
  // Raised again for zoom, brushing, streaming, exports, locales, violins, networks,
  // smarter labels and ticks and keyboard access (~+22 KB gzip). The validator moved to
  // a chunk that loads on demand (80 KB gzip), which paid for part of it.
  render: {
    code: "import { render } from 'graphein'; console.log(typeof render);",
    budget: { min: 837086, gzip: 297734 },
  },
  // One line chart, for apps that name their chart types.
  slimLine: {
    code: "import { createRender, line } from 'graphein/slim'; console.log(typeof createRender([line]));",
    budget: { min: 386269, gzip: 135794 },
  },
  slimDashboard: {
    code: "import { createRenderDashboard, bar, dropdown, kpi, line, table } from 'graphein/slim'; console.log(typeof createRenderDashboard([bar, dropdown, kpi, line, table]));",
    budget: { min: 533331, gzip: 185050 },
  },
  renderDashboard: {
    code: "import { renderDashboard } from 'graphein'; console.log(typeof renderDashboard);",
    budget: { min: 884208, gzip: 312935 },
  },
  // draft validates and repairs before it draws, so it carries the translators as well.
  draft: {
    code: "import { draft } from 'graphein'; console.log(typeof draft);",
    budget: { min: 1164165, gzip: 412938 },
  },
  everything: {
    code: "import * as g from 'graphein'; console.log(Object.keys(g).length);",
    budget: { min: 1223988, gzip: 434374 },
  },
};

function check(name, kind, actual, budget) {
  const upper = Math.ceil(budget * 1.03);
  const lower = Math.floor(budget * 0.9);
  if (actual > upper) {
    return `${name} ${kind} ${actual} exceeds budget ${budget} by more than 3% (limit ${upper})`;
  }
  if (actual < lower) {
    return `${name} ${kind} ${actual} is more than 10% below budget ${budget}; lower the committed budget`;
  }
  return null;
}

/**
 * What an app pays for `code`: the chunks its entry needs before it can run, and
 * separately those it only fetches on demand (the sketch font, the validator).
 */
async function weigh(name, code) {
  const entry = join(outDir, `${name}.js`);
  writeFileSync(entry, code);
  const { metafile, outputFiles } = await build({
    entryPoints: [entry],
    outdir: join(outDir, name),
    bundle: true,
    splitting: true,
    minify: true,
    metafile: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    absWorkingDir: root,
    logLevel: 'silent',
  });
  const contents = new Map(outputFiles.map((file) => [relative(root, file.path).replaceAll('\\', '/'), file.contents]));
  const { outputs } = metafile;
  const initial = new Set();
  const visit = (path) => {
    if (initial.has(path)) return;
    initial.add(path);
    for (const { path: next, kind } of outputs[path].imports) if (kind === 'import-statement') visit(next);
  };
  visit(Object.keys(outputs).find((path) => outputs[path].entryPoint?.endsWith(`${name}.js`)));
  const total = (paths, size) => paths.reduce((sum, path) => sum + size(contents.get(path)), 0);
  const gzip = (bytes) => gzipSync(bytes).length;
  return {
    min: total([...initial], (bytes) => bytes.length),
    gzip: total([...initial], gzip),
    lazyGzip: total(Object.keys(outputs).filter((path) => !initial.has(path)), gzip),
  };
}

mkdirSync(outDir, { recursive: true });
const failures = [];
const rows = [];
try {
  for (const [name, { code, budget }] of Object.entries(cases)) {
    const actual = await weigh(name, code);
    rows.push({ name, ...actual, budgetMin: budget.min, budgetGzip: budget.gzip });
    for (const kind of ['min', 'gzip']) {
      const failure = check(name, kind, actual[kind], budget[kind]);
      if (failure) failures.push(failure);
    }
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.table(rows);
if (failures.length) {
  for (const failure of failures) console.error(`ERROR: ${failure}`);
  process.exit(1);
}
