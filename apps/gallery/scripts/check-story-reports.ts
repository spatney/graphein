import { renderChart } from '../../../packages/node/src/index.ts';
import { buildShotRegistry } from '../src/lib/shot-registry.ts';

const CANONICAL_SIZE = { width: 820, height: 460, dpr: 1 } as const;

interface AllowedDiagnostic {
  id: string;
  code: string;
  reason: string;
}

const ALLOWED_DIAGNOSTICS: AllowedDiagnostic[] = [
  {
    id: 'matrix-revenue-pivot',
    code: 'labels-suppressed',
    reason: 'The static PNG intentionally captures the top of a scrollable pivot matrix; below-fold body values remain accessible in the live table.',
  },
];

function allowedReason(id: string, code: string): string | null {
  return ALLOWED_DIAGNOSTICS.find((entry) => entry.id === id && entry.code === code)?.reason ?? null;
}

let failed = false;
let checked = 0;
const allowed: string[] = [];
for (const entry of buildShotRegistry().values()) {
  if (!entry.canonical) continue;
  checked++;
  const out = renderChart(entry.spec as never, CANONICAL_SIZE);
  if (out.report.ok) continue;
  const unexpected = out.report.diagnostics.filter((diagnostic) => !allowedReason(entry.id, diagnostic.code));
  if (unexpected.length === 0) {
    allowed.push(`${entry.id}: ${out.report.diagnostics.map((diagnostic) => `${diagnostic.code} (${allowedReason(entry.id, diagnostic.code)})`).join(', ')}`);
    continue;
  }
  failed = true;
  const diagnostics = unexpected
    .map((diagnostic) => `${diagnostic.code} [${diagnostic.severity}]: ${diagnostic.message}`)
    .join('\n  ');
  console.error(`${entry.id} (${entry.kind}/${entry.type}) report was not ok:\n  ${diagnostics}`);
}

if (allowed.length) console.log(`Allowed diagnostics:\n${allowed.map((line) => `  ${line}`).join('\n')}`);
if (failed) process.exit(1);
console.log(`Checked ${checked} canonical gallery report${checked === 1 ? '' : 's'}.`);
