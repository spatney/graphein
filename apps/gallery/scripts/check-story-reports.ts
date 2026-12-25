import { renderChart } from '../../../packages/node/src/index.ts';
import { neededHeight } from '../src/lib/needed-height.ts';
import { loadShotRegistry } from '../src/lib/shot-registry.ts';
import { FONTS } from './fonts.ts';

const CANONICAL_SIZE = { width: 820, height: 460, dpr: 1 } as const;

/** At the canonical size, except that pages, which scroll in the browser, get the height they need. */
function draw(spec: unknown) {
  const options = { ...CANONICAL_SIZE, fonts: FONTS };
  const first = renderChart(spec as never, options);
  const height = neededHeight(first.report);
  return height ? renderChart(spec as never, { ...options, height }) : first;
}

let failed = false;
let checked = 0;
for (const entry of (await loadShotRegistry()).values()) {
  if (!entry.canonical) continue;
  checked++;
  const out = draw(entry.spec);
  if (out.report.ok) continue;
  failed = true;
  const diagnostics = out.report.diagnostics
    .filter(({ severity }) => severity !== 'info')
    .map((diagnostic) => `${diagnostic.code} [${diagnostic.severity}]: ${diagnostic.message}`)
    .join('\n  ');
  console.error(`${entry.id} (${entry.kind}/${entry.type}) report was not ok:\n  ${diagnostics}`);
}

if (failed) process.exit(1);
console.log(`Checked ${checked} canonical gallery report${checked === 1 ? '' : 's'}.`);
