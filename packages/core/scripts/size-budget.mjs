// @ts-check
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, '.size-probe');

const cases = {
  formatNumber: {
    code: "import { formatNumber } from 'graphein'; console.log(formatNumber(1234));",
    budget: { min: 1967, gzip: 1026 },
  },
  linearScale: {
    code: "import { linearScale } from 'graphein'; console.log(linearScale([0,1],[0,1])(0.5));",
    budget: { min: 2971, gzip: 1211 },
  },
  parseColor: {
    code: "import { parseColor } from 'graphein'; console.log(parseColor('#fff'));",
    budget: { min: 2239, gzip: 1031 },
  },
  // Raised for six new chart types (radar, gantt, sunburst, candlestick, bubbleMap,
  // radialBar): their validators (~+1 KB gzip here and in repairSpec/recommendChart)
  // and their starter specs + capability metadata (~+2 KB gzip in listChartTypes).
  // Raised again for the table/matrix rebuild: validation of sparkline columns,
  // frozenColumns, gridlines, subtotalPosition, expandDepth and rowSort (~+0.3 KB
  // gzip here and in repairSpec/recommendChart) plus their capability metadata.
  validateSpec: {
    code: "import { validateSpec } from 'graphein'; console.log(validateSpec({type:'bar',data:[],encoding:{x:{field:'a'},y:{field:'b'}}}).valid);",
    budget: { min: 90093, gzip: 26277 },
  },
  repairSpec: {
    code: "import { repairSpec } from 'graphein'; console.log(repairSpec({type:'bart'}).spec.type);",
    budget: { min: 113722, gzip: 33703 },
  },
  listChartTypesStarterSpec: {
    code: "import { listChartTypes, starterSpec } from 'graphein'; console.log(listChartTypes().length, starterSpec('bar').type);",
    budget: { min: 35336, gzip: 9764 },
  },
  profileData: {
    code: "import { profileData } from 'graphein'; console.log(profileData([{a:1}]).rowCount);",
    budget: { min: 10224, gzip: 3665 },
  },
  recommendChart: {
    code: "import { recommendChart } from 'graphein'; console.log(recommendChart([{a:'x',b:1}]).length);",
    budget: { min: 109877, gzip: 32385 },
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
  render: {
    code: "import { render } from 'graphein'; console.log(typeof render);",
    budget: { min: 716645, gzip: 254175 },
  },
  renderDashboard: {
    code: "import { renderDashboard } from 'graphein'; console.log(typeof renderDashboard);",
    budget: { min: 744498, gzip: 262962 },
  },
  draft: {
    code: "import { draft } from 'graphein'; console.log(typeof draft);",
    budget: { min: 795566, gzip: 279249 },
  },
  everything: {
    code: "import * as g from 'graphein'; console.log(Object.keys(g).length);",
    budget: { min: 835210, gzip: 292366 },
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

mkdirSync(outDir, { recursive: true });
const failures = [];
const rows = [];
try {
  for (const [name, { code, budget }] of Object.entries(cases)) {
    const entry = join(outDir, `${name}.js`);
    const outfile = join(outDir, `${name}.bundle.js`);
    writeFileSync(entry, code);
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'browser',
      absWorkingDir: root,
      logLevel: 'silent',
    });
    const bytes = readFileSync(outfile);
    const actual = { min: bytes.length, gzip: gzipSync(bytes).length };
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
