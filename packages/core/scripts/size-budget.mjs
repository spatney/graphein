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
    budget: { min: 2971, gzip: 1213 },
  },
  parseColor: {
    code: "import { parseColor } from 'graphein'; console.log(parseColor('#fff'));",
    budget: { min: 2233, gzip: 1029 },
  },
  validateSpec: {
    code: "import { validateSpec } from 'graphein'; console.log(validateSpec({type:'bar',data:[],encoding:{x:{field:'a'},y:{field:'b'}}}).valid);",
    budget: { min: 84375, gzip: 24760 },
  },
  repairSpec: {
    code: "import { repairSpec } from 'graphein'; console.log(repairSpec({type:'bart'}).spec.type);",
    budget: { min: 106306, gzip: 31828 },
  },
  listChartTypesStarterSpec: {
    code: "import { listChartTypes, starterSpec } from 'graphein'; console.log(listChartTypes().length, starterSpec('bar').type);",
    budget: { min: 26462, gzip: 7537 },
  },
  profileData: {
    code: "import { profileData } from 'graphein'; console.log(profileData([{a:1}]).rowCount);",
    budget: { min: 10224, gzip: 3664 },
  },
  recommendChart: {
    code: "import { recommendChart } from 'graphein'; console.log(recommendChart([{a:'x',b:1}]).length);",
    budget: { min: 102477, gzip: 30501 },
  },
  render: {
    code: "import { render } from 'graphein'; console.log(typeof render);",
    budget: { min: 492964, gzip: 172842 },
  },
  renderDashboard: {
    code: "import { renderDashboard } from 'graphein'; console.log(typeof renderDashboard);",
    budget: { min: 519890, gzip: 181324 },
  },
  draft: {
    code: "import { draft } from 'graphein'; console.log(typeof draft);",
    budget: { min: 567815, gzip: 196917 },
  },
  everything: {
    code: "import * as g from 'graphein'; console.log(Object.keys(g).length);",
    budget: { min: 591822, gzip: 204587 },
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
