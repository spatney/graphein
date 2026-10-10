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
import { stressCases, stressCoverageManifest, STRESS_MUTATORS, STRESS_VARIANTS, type StressCase } from './stress.fixtures';
import { STRESS_MUTATION_IDS, STRESS_TYPE_COVERAGE, STRESS_VARIANT_IDS, typeCoverage } from './stress.coverage';
import { freezeStressData, stressContext } from './stress.context';
import { consumeExpectedDiagnostic, missingRequiredDiagnostics } from './stress.expectations';
import { STRESS_BUDGET } from './stress.budget';
import { validateSpec } from '../spec/validate';
import { listChartTypes, starterSpec } from '../spec/templates';
import type { RenderReport } from './report';

interface Outcome {
  c: StressCase;
  report?: RenderReport;
  error?: unknown;
  paints: number;
  invalidGeometry: string[];
}

function run(c: StressCase): Outcome {
  const probe = stressContext(c.size.width, c.size.height);
  freezeStressData(c.spec);
  if (c.expected.validation === 'invalid' || !validateSpec(c.spec).valid) return { c, paints: 0, invalidGeometry: [] };
  try {
    const report = renderToContext({ marks: probe.ctx, width: c.size.width, height: c.size.height }, c.spec);
    return {
      c, report, paints: probe.paints(), invalidGeometry: probe.invalidGeometry,
    };
  } catch (error) {
    return { c, error, paints: probe.paints(), invalidGeometry: probe.invalidGeometry };
  }
}

const label = (c: StressCase): string => `${c.type}/${c.mutation}/${c.variant}/${c.sizeId}/${c.theme}`;

const CASES = stressCases();
const OUTCOMES = CASES.map(run);

/**
 * Known fidelity gaps: the most non-advisory diagnostics a (chart type, code)
 * pair may still produce across the whole matrix.
 *
 * This is a ratchet, not an excuse list. A new pair fails the build, and a count
 * above its budget fails the build — so fidelity can only improve. `npm run
 * stress:budget` regenerates it after a genuine fix.
 */
const KNOWN_GAPS: Record<string, number> = STRESS_BUDGET;

function unexpectedDiagnostics(o: Outcome) {
  const allowed = o.c.expected.diagnostics.map((d) => ({ ...d }));
  return (o.report?.diagnostics ?? []).filter((d) => d.severity !== 'info' && !consumeExpectedDiagnostic(allowed, d));
}

function missingRequired(o: Outcome): string[] {
  const allowed = o.c.expected.diagnostics.map((d) => ({ ...d }));
  for (const d of o.report?.diagnostics ?? []) {
    if (d.severity !== 'info') consumeExpectedDiagnostic(allowed, d);
  }
  return missingRequiredDiagnostics(allowed).map((message) => `${label(o.c)}: ${message}`);
}

function tally(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const o of OUTCOMES) {
    for (const d of unexpectedDiagnostics(o)) {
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
  it('accounts for every registered type, condition, variant, size/theme pair, and exclusion', () => {
    const types = listChartTypes().map(({ type }) => type).sort();
    expect(Object.keys(STRESS_TYPE_COVERAGE).sort()).toEqual(types);
    expect(STRESS_MUTATORS.map(({ id }) => id)).toEqual([...STRESS_MUTATION_IDS]);
    expect(STRESS_VARIANTS.map(({ id }) => id)).toEqual([...STRESS_VARIANT_IDS]);
    const manifest = stressCoverageManifest();
    expect(manifest.map(({ type, mutation }) => `${type}/${mutation}`).sort()).toEqual(
      types.flatMap((type) => STRESS_MUTATION_IDS.map((mutation) => `${type}/${mutation}`)).sort(),
    );
    const expected = manifest.flatMap((entry) => entry.variants.flatMap((variant) =>
      variant.pairs.map(({ sizeId, theme }) => `${entry.type}/${entry.mutation}/${variant.id}/${sizeId}/${theme}`),
    ));
    expect(CASES.map(label).sort()).toEqual(expected.sort());
    expect(new Set(expected).size).toBe(expected.length);
    expect(manifest.filter((entry) => !entry.reason.trim())).toEqual([]);
    for (const entry of manifest) {
      expect([...entry.variants.map(({ id }) => id), ...entry.variantExclusions.map(({ id }) => id)].sort()).toEqual([...STRESS_VARIANT_IDS].sort());
      expect(entry.variantExclusions.every(({ reason }) => reason.trim().length > 0)).toBe(true);
    }
    for (const type of types) {
      const profile = typeCoverage(type);
      const roles = [...profile.numeric, ...profile.nominal, ...profile.temporal, ...(profile.fixed ?? [])];
      const fields = new Set(starterSpec(type).data?.flatMap((row) => Object.keys(row)) ?? []);
      expect(new Set(roles), `${type}: every starter field has a declared role`).toEqual(fields);
      expect(new Set(roles).size, `${type}: field roles are disjoint`).toBe(roles.length);
      for (const mutation of ['baseline', 'ordinary'] as const) {
        expect(CASES.filter((c) => c.type === type && c.mutation === mutation && c.variant === 'default')).toHaveLength(8);
      }
    }
  });

  it('matches explicit validation outcomes without silently dropping invalid inputs', () => {
    const mismatches = CASES.flatMap((c) => {
      const result = validateSpec(c.spec);
      return result.valid !== (c.expected.validation === 'valid')
        ? [`${label(c)} expected ${c.expected.validation}: ${result.errors.map((e) => `${e.path} ${e.message}`).join('; ')}`]
        : [];
    });
    expect(mismatches, mismatches.join('\n')).toEqual([]);
    for (const o of OUTCOMES.filter(({ c }) => c.expected.validation === 'invalid')) {
      expect(o.report, label(o.c)).toBeUndefined();
      expect(o.paints, label(o.c)).toBe(0);
      expect(validateSpec(o.c.spec).errors.some((e) => e.path === 'data'), label(o.c)).toBe(true);
    }
  });

  it('never throws, for any permutation', () => {
    const thrown = OUTCOMES.filter((o) => o.error).map(
      (o) => `${label(o.c)}: ${(o.error as Error)?.message ?? o.error}`,
    );
    expect(thrown, thrown.join('\n')).toEqual([]);
  });

  it('never collapses the plot to nothing', () => {
    const collapsed = offenders('empty-plot');
    expect(collapsed, collapsed.join('\n')).toEqual([]);
  });

  it('never submits non-finite geometry and independently paints every valid surface', () => {
    const invalid = OUTCOMES.flatMap((o) => o.invalidGeometry.map((op) => `${label(o.c)}: ${op}`));
    expect(invalid).toEqual([]);
    expect(OUTCOMES.filter((o) => o.c.expected.validation === 'valid' && !o.error && o.paints === 0).map((o) => label(o.c))).toEqual([]);
  });

  it('raises no error-severity diagnostics', () => {
    const errors = OUTCOMES.flatMap((o) =>
      (o.report?.diagnostics ?? [])
        .filter((d) => d.severity === 'error')
        .map((d) => `${label(o.c)}: [${d.code}] ${d.message}`),
    );
    expect(errors).toEqual([]);
  });

  it('retains represented data, while distinguishing empty, unusable, and invalid fixtures', () => {
    const silent = OUTCOMES.filter(
      (o) => ['represented', 'partial'].includes(o.c.expected.render) && o.report && !(o.report.evidence?.marks.visible ?? 0),
    ).map((o) => label(o.c));
    expect(silent, silent.slice(0, 30).join('\n')).toEqual([]);
  });

  it('uses real mark/row evidence, never positive input counts as proof of drawing', () => {
    const missing = OUTCOMES.filter((o) => o.report && o.report.evidence?.coverage.marks !== 'complete').map((o) => label(o.c));
    expect(missing, missing.slice(0, 30).join('\n')).toEqual([]);
    const problems: string[] = [];
    for (const o of OUTCOMES) {
      const evidence = o.report?.evidence;
      if (!evidence) continue;
      const { marks, data, geometry } = evidence;
      if (o.c.spec.type === 'combo') {
        const field = o.c.spec.encoding.x.field;
        const categories = new Set((o.c.spec.data ?? []).map((row) => row[field]).filter((value) => value != null));
        const hidden = (o.report?.diagnostics ?? []).filter((diagnostic) =>
          diagnostic.code === 'labels-suppressed' && diagnostic.axis === 'x' && diagnostic.details?.role === 'axis-label',
        ).reduce((count, diagnostic) => count + Number(diagnostic.details?.count ?? 0), 0);
        if (hidden > categories.size) problems.push(`${label(o.c)}: ${hidden} x-label omissions exceed ${categories.size} category positions`);
      }
      const counts = [marks.drawn, marks.visible, marks.segments, data.inputRows,
        ...[data.representedRows, data.omittedRows, data.deferredRows, data.reducedRows].filter((n): n is number => n !== undefined)];
      if (!counts.every((n) => Number.isInteger(n) && n >= 0) || marks.visible > marks.drawn) {
        problems.push(`${label(o.c)}: impossible mark/data counters ${JSON.stringify(counts)}`);
      }
      if (geometry.nonFinite !== 0) problems.push(`${label(o.c)}: ${geometry.nonFinite} invalid logical marks`);
      if ((o.c.type === 'slope' || o.c.type === 'dumbbell') && o.c.mutation === 'single-row' &&
          (marks.segments !== 0 || (marks.byKind.comparison?.drawn ?? 0) !== 0)) {
        problems.push(`${label(o.c)}: a comparison was invented from one endpoint`);
      }
      if (o.c.type === 'area' && (o.c.mutation === 'single-row' || (o.c.variant === 'log-y' && o.c.mutation === 'mixed-sign'))) {
        const points = o.c.mutation === 'single-row' ? 1 : 2;
        if ((marks.byKind['area-region']?.drawn ?? 0) !== 0 || marks.segments !== 0) {
          problems.push(`${label(o.c)}: an area or connection was invented between isolated observations`);
        }
        if (marks.byKind.point?.drawn !== points || marks.byKind.point?.visible !== points ||
            evidence.coverage.data !== 'complete' || data.representedRows !== points ||
            data.omittedRows !== data.inputRows - points) {
          problems.push(`${label(o.c)}: expected exactly ${points} represented/visible isolated points and ${data.inputRows - points} omitted rows`);
        }
      }
      if (data.inputRows !== o.c.spec.data?.length) problems.push(`${label(o.c)}: incorrect effective input count`);
      if (evidence.coverage.data === 'complete') {
        if (data.representation !== 'literal' && data.representedRows! + data.omittedRows! + (data.deferredRows ?? 0) !== data.inputRows) {
          problems.push(`${label(o.c)}: represented/omitted/deferred row accounting does not balance`);
        }
        if (o.c.expected.render === 'unrepresentable' && data.representedRows !== 0) problems.push(`${label(o.c)}: unusable observations claimed as represented`);
        if (o.c.expected.render === 'represented' && data.representation !== 'literal' && data.inputRows > 0 && data.representedRows === 0) problems.push(`${label(o.c)}: valid observations silently lost`);
        const rawOrControl = ['table', 'dropdown', 'list', 'search', 'range', 'dateRange'].includes(o.c.type);
        if (!rawOrControl && ['null-values', 'blank-values', 'partially-invalid', 'non-finite-strings', 'heterogeneous-rows', 'invalid-dates'].includes(o.c.mutation) &&
            data.omittedRows !== 1) {
          problems.push(`${label(o.c)}: expected the one unavailable source row to be disclosed, observed ${data.omittedRows} omitted`);
        }
        if (o.c.mutation === 'duplicate-keys' && (data.omittedRows ?? 0) > 1) {
          problems.push(`${label(o.c)}: more than the single duplicated observation was lost`);
        }
        if (o.c.type === 'waterfall' && o.c.mutation === 'duplicate-keys' && data.representedRows !== data.inputRows) {
          problems.push(`${label(o.c)}: repeated named stages lost their distinct positions`);
        }
        if (o.c.variant === 'literal-value' &&
            (data.representation !== 'literal' || evidence.coverage.data !== 'complete' || marks.visible === 0)) {
          problems.push(`${label(o.c)}: literal zero was mistaken for missing or unobserved data`);
        }
      }
      if ((o.c.expected.render === 'empty' || o.c.expected.render === 'unrepresentable') && marks.visible !== 0) {
        problems.push(`${label(o.c)}: ${marks.visible} visible data marks claimed for ${o.c.expected.render} input`);
      }
      if (o.c.expected.render === 'unrepresentable' && !o.report?.diagnostics.some((d) => ['no-visible-marks', 'unrepresented-data'].includes(d.code))) {
        problems.push(`${label(o.c)}: unrepresentable input was not diagnosed`);
      }
    }
    expect(problems, problems.slice(0, 40).join('\n')).toEqual([]);
  });

  it('has no fidelity regressions against the known-gap budget', () => {
    const regressions: string[] = [];
    for (const [key, n] of tally()) {
      const budget = KNOWN_GAPS[key] ?? 0;
      if (n > budget) {
        const [type, code] = key.split('|');
        const example = OUTCOMES.find(
          (o) => o.c.type === type && unexpectedDiagnostics(o).some((d) => d.code === code),
        );
        const message = example ? unexpectedDiagnostics(example).find((d) => d.code === code)?.message ?? '' : '';
        regressions.push(`${key}: ${n} occurrences (budget ${budget}) — ${example ? label(example.c) : ''}: ${message}`);
      }
    }
    expect(regressions, regressions.join('\n')).toEqual([]);
  });

  it('retains required stress disclosures', () => {
    const missing = OUTCOMES.flatMap(missingRequired);
    expect(missing, missing.slice(0, 40).join('\n')).toEqual([]);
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
    const increases = entries.filter(([key, count]) => count > (KNOWN_GAPS[key] ?? 0));
    expect(increases, 'Refusing to increase the ratchet. Fix the render or declare a precise, documented fixture limitation.').toEqual([]);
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
