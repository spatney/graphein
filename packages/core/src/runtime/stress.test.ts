// @vitest-environment node
/**
 * The visual-fidelity gate.
 *
 * Every chart type is rendered headlessly across the stress matrix (hostile data
 * × container shapes × themes) and judged by its own render report. A chart that
 * throws, drops its marks, draws text off the canvas, or overlaps its labels
 * fails here — so fidelity regressions are caught on every PR instead of by
 * eyeballing screenshots.
 */
import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToContext } from './headless';
import { stressCases, type StressCase } from './stress.fixtures';
import { STRESS_BUDGET } from './stress.budget';
import { validateSpec } from '../spec/validate';
import type { RenderReport } from './report';

/** A 2D-context stand-in that tallies draw ops (node env, no DOM). */
function stubCtx(width: number, height: number) {
  let ops = 0;
  const grad = { addColorStop() {} };
  const data: Record<string, unknown> = {
    canvas: { width, height },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    createPattern: () => null,
    measureText: (t: string) => ({ width: String(t).length * 6.2 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    setLineDash() {},
  };
  const ctx = new Proxy(data, {
    get(t, p: string) {
      if (p in t) return t[p];
      return (...args: unknown[]) => {
        void args;
        ops += 1;
        return undefined;
      };
    },
    set() {
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, ops: () => ops };
}

interface Outcome {
  c: StressCase;
  report?: RenderReport;
  error?: unknown;
}

function run(c: StressCase): Outcome {
  const { ctx } = stubCtx(c.size.width, c.size.height);
  try {
    return {
      c,
      report: renderToContext({ marks: ctx, width: c.size.width, height: c.size.height }, c.spec),
    };
  } catch (error) {
    return { c, error };
  }
}

const label = (c: StressCase): string => `${c.type}/${c.mutation}/${c.variant}/${c.sizeId}/${c.theme}`;

const CASES = stressCases();
const OUTCOMES = CASES.map(run);

/** Codes that describe the data rather than a rendering defect. */
const DATA_CODES = new Set(['empty-data', 'degenerate-axis', 'marks-clipped']);

/**
 * Known fidelity gaps: the most non-advisory diagnostics a (chart type, code)
 * pair may still produce across the whole matrix.
 *
 * This is a ratchet, not an excuse list. A new pair fails the build, and a count
 * above its budget fails the build — so fidelity can only improve. `npm run
 * stress:budget` regenerates it after a genuine fix.
 */
const KNOWN_GAPS: Record<string, number> = STRESS_BUDGET;

function tally(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const o of OUTCOMES) {
    for (const d of o.report?.diagnostics ?? []) {
      if (d.severity === 'info' || DATA_CODES.has(d.code)) continue;
      const key = `${o.c.type}|${d.code}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

function offenders(code: string): string[] {
  return OUTCOMES.filter((o) => o.report?.diagnostics.some((d) => d.code === code)).map((o) => {
    const d = o.report!.diagnostics.find((x) => x.code === code)!;
    return `${label(o.c)}: ${d.message}`;
  });
}

describe('stress matrix', () => {
  it('covers every chart type across sizes and themes', () => {
    expect(CASES.length).toBeGreaterThan(500);
    const types = new Set(CASES.map((c) => c.type));
    expect(types.size).toBeGreaterThanOrEqual(20);
  });

  it('emits only validator-clean variant specs', () => {
    const invalid = CASES.flatMap((c) => {
      const errors = validateSpec(c.spec).errors;
      return errors.length ? [`${label(c)}: ${errors.map((e) => `${e.path} ${e.message}`).join('; ')}`] : [];
    });
    expect(invalid).toEqual([]);
  });

  it('never throws, for any permutation', () => {
    const thrown = OUTCOMES.filter((o) => o.error).map(
      (o) => `${label(o.c)}: ${(o.error as Error)?.message ?? o.error}`,
    );
    expect(thrown).toEqual([]);
  });

  it('never collapses the plot to nothing', () => {
    expect(offenders('empty-plot')).toEqual([]);
  });

  it('raises no error-severity diagnostics', () => {
    const errors = OUTCOMES.flatMap((o) =>
      (o.report?.diagnostics ?? [])
        .filter((d) => d.severity === 'error')
        .map((d) => `${label(o.c)}: [${d.code}] ${d.message}`),
    );
    expect(errors).toEqual([]);
  });

  it('draws marks whenever there is data', () => {
    const silent = OUTCOMES.filter(
      (o) => o.c.mutation !== 'empty-data' && o.report && o.report.markCount === 0,
    ).map((o) => label(o.c));
    expect(silent).toEqual([]);
  });

  it('has no fidelity regressions against the known-gap budget', () => {
    const regressions: string[] = [];
    for (const [key, n] of tally()) {
      const budget = KNOWN_GAPS[key] ?? 0;
      if (n > budget) {
        const [type, code] = key.split('|');
        const example = OUTCOMES.find(
          (o) => o.c.type === type && o.report?.diagnostics.some((d) => d.code === code),
        );
        const message = example?.report?.diagnostics.find((d) => d.code === code)?.message ?? '';
        regressions.push(`${key}: ${n} occurrences (budget ${budget}) — e.g. ${message}`);
      }
    }
    expect(regressions).toEqual([]);
  });

  it('keeps the budget tight — no stale allowances', () => {
    const counts = tally();
    const stale = Object.entries(KNOWN_GAPS)
      .filter(([key, budget]) => (counts.get(key) ?? 0) < budget)
      .map(([key, budget]) => `${key}: budget ${budget}, actual ${counts.get(key) ?? 0} — lower it`);
    expect(stale).toEqual([]);
  });

  // `npm run stress:budget --workspace graphein` rewrites the committed budget
  // from the current run. Skipped in a normal test pass.
  it.runIf(process.env.GRAPHEIN_WRITE_STRESS_BUDGET)('regenerates the budget file', () => {
    const entries = [...tally().entries()].sort(([a], [b]) => a.localeCompare(b));
    const body = entries.map(([key, n]) => `  '${key}': ${n},`).join('\n');
    const file = fileURLToPath(new URL('./stress.budget.ts', import.meta.url));
    writeFileSync(
      file,
      `/**\n` +
        ` * Committed budget for {@link ../runtime/stress.test.ts}.\n` +
        ` *\n` +
        ` * Each key is \`<chartType>|<diagnosticCode>\` and the value is how many times\n` +
        ` * that pair may still occur across the whole stress matrix. Regenerate with\n` +
        ` * \`npm run stress:budget --workspace graphein\` after a genuine fidelity fix —\n` +
        ` * never by hand, and never upward without an explicit reason.\n` +
        ` */\n` +
        `export const STRESS_BUDGET: Record<string, number> = {\n${body}\n};\n`,
      'utf8',
    );
    expect(entries.length).toBeGreaterThanOrEqual(0);
  });
});
