// @vitest-environment node
/**
 * Dashboard visual-fidelity stress coverage.
 *
 * The chart stress matrix deliberately excludes `dashboard`: dashboards are not
 * a `ChartType` and render through `renderDashboardToContext`, not the normal
 * chart entry point. This suite checks the dashboard-specific path across
 * layout, card/page chrome, slicers, hostile data, sizes, and themes.
 */

import { describe, expect, it } from 'vitest';
import { validateSpec } from '../spec/validate';
import { listChartTypes } from '../spec/templates';
import { renderDashboardToContext } from './dashboardHeadless';
import { placeViews, type WiredView } from './dashboard';
import { dashboardCoverageManifest, dashboardStressCases, type DashboardStressCase } from './dashboardStress.fixtures';
import type { AnyRenderReport } from './report';
import { freezeStressData, stressContext } from './stress.context';
import { consumeExpectedDiagnostic, missingRequiredDiagnostics } from './stress.expectations';

interface Outcome {
  c: DashboardStressCase;
  ops: number;
  report?: AnyRenderReport;
  error?: unknown;
  invalidGeometry: string[];
}

function run(c: DashboardStressCase): Outcome {
  const { ctx, paints: ops, invalidGeometry } = stressContext(c.size.width, c.size.height);
  freezeStressData(c.spec);
  if (!c.expected.valid || !validateSpec(c.spec).valid) return { c, ops: 0, invalidGeometry };
  try {
    const report = renderDashboardToContext({ marks: ctx, width: c.size.width, height: c.size.height }, c.spec);
    return { c, ops: ops(), report, invalidGeometry };
  } catch (error) {
    return { c, ops: ops(), error, invalidGeometry };
  }
}

const label = (c: DashboardStressCase): string => `${c.id}/${c.sizeId}/${c.theme}`;
const CASES = dashboardStressCases();
const OUTCOMES = CASES.map(run);

describe('dashboard stress matrix', () => {
  it('covers every declared dashboard layout/pair and every registered child type', () => {
    const expected = dashboardCoverageManifest().flatMap((entry) =>
      entry.pairs.map(({ sizeId, theme }) => `${entry.id}/${sizeId}/${theme}`),
    );
    expect(CASES.map(label).sort()).toEqual(expected.sort());
    expect(new Set(expected).size).toBe(expected.length);
    for (const c of CASES) {
      expect(c.spec.views.map(({ id }) => id), label(c)).toEqual(c.expected.viewIds);
    }
    expect(new Set(CASES.filter((c) => c.id.startsWith('catalog-')).flatMap((c) => c.spec.views.map(({ spec }) => spec.type)))).toEqual(
      new Set(listChartTypes().map(({ type }) => type)),
    );
    expect(new Set(CASES.map((c) => c.spec.layout?.preset ?? 'auto'))).toEqual(
      new Set(['auto', 'kpi-first', 'sidebar']),
    );
    expect(new Set(CASES.map((c) => c.sizeId))).toEqual(new Set(['tile', 'card', 'page', 'wide']));
    expect(new Set(CASES.map((c) => c.theme))).toEqual(new Set(['light', 'dark']));
  });

  it('validates every fixture, rejecting explicitly invalid children before rendering', () => {
    const invalid = CASES.map((c) => ({ c, result: validateSpec(c.spec) }))
      .filter(({ c, result }) => result.valid !== c.expected.valid)
      .map(({ c, result }) => `${label(c)}: ${result.errors.map((e) => `${e.path} ${e.message}`).join('; ')}`);
    expect(invalid).toEqual([]);
    for (const o of OUTCOMES.filter(({ c }) => !c.expected.valid)) {
      expect(o.report, label(o.c)).toBeUndefined();
      expect(o.ops, label(o.c)).toBe(0);
      expect(validateSpec(o.c.spec).errors.some((error) => error.path.startsWith('views')), label(o.c)).toBe(true);
    }
  });

  it('does not overlap span-only views in an automatic sidebar or KPI-first grid', () => {
    const layouts = new Map(CASES.filter((c) =>
      c.expected.valid && ['sidebar', 'kpi-first'].includes(c.spec.layout?.preset ?? '') &&
      c.spec.views.every((view) => view.x == null && view.y == null),
    ).map((c) => [c.id, c]));
    const overlaps: string[] = [];
    for (const c of layouts.values()) {
      const cells = placeViews(c.spec.views as WiredView[], c.spec.layout?.cols ?? 12, c.spec.layout?.preset);
      cells.forEach((a, i) => {
        for (const b of cells.slice(i + 1)) {
          if (a.x! < b.x! + b.w && a.x! + a.w > b.x! && a.y! < b.y! + b.h && a.y! + a.h > b.y!) {
            overlaps.push(`${c.id}: ${a.view.id} (${a.x},${a.y},${a.w},${a.h}) overlaps ${b.view.id} (${b.x},${b.y},${b.w},${b.h})`);
          }
        }
      });
    }
    expect(overlaps, overlaps.join('\n')).toEqual([]);
  });

  it('never throws, for any permutation', () => {
    const thrown = OUTCOMES.filter((o) => o.error).map(
      (o) => `${label(o.c)}: ${(o.error as Error)?.message ?? o.error}`,
    );
    expect(thrown, thrown.join('\n')).toEqual([]);
  });

  it('renders every dashboard view and does not collapse a view to nothing', () => {
    const collapsed = OUTCOMES.flatMap((o) =>
      (o.report?.diagnostics ?? [])
        .filter((d) => d.code === 'empty-view' || d.code === 'empty-plot')
        .map((d) => `${label(o.c)}: [${d.code}] ${d.message}`),
    );
    const missing = OUTCOMES.filter((o) => o.report && o.report.seriesCount !== o.c.spec.views.length).map(
      (o) => `${label(o.c)}: rendered ${o.report!.seriesCount} of ${o.c.spec.views.length} views`,
    );
    expect(collapsed).toEqual([]);
    expect(missing).toEqual([]);
  });

  it('raises no error-severity diagnostics', () => {
    const errors = OUTCOMES.flatMap((o) =>
      (o.report?.diagnostics ?? [])
        .filter((d) => d.severity === 'error')
        .map((d) => `${label(o.c)}: [${d.code}] ${d.message}`),
    );
    expect(errors).toEqual([]);
  });

  it('draws a non-blank page and data marks when data is present', () => {
    const blank = OUTCOMES.filter((o) => o.c.expected.valid && o.ops === 0).map((o) => label(o.c));
    const silent = OUTCOMES.filter((o) => !o.c.empty && o.report && !(o.report.evidence?.marks.visible ?? 0)).map((o) => label(o.c));
    expect(blank).toEqual([]);
    expect(silent).toEqual([]);
    expect(OUTCOMES.flatMap((o) => o.invalidGeometry.map((op) => `${label(o.c)}: ${op}`))).toEqual([]);
  });

  it('aggregates real evidence and preserves expected empty/unusable view identities', () => {
    const failures: string[] = [];
    for (const o of OUTCOMES) {
      if (!o.report) continue;
      if (o.report.type !== 'dashboard') failures.push(`${label(o.c)}: lost dashboard report discriminator`);
      const evidence = o.report.evidence;
      if (!evidence || evidence.coverage.marks !== 'complete') {
        failures.push(`${label(o.c)}: missing complete aggregate mark evidence`);
        continue;
      }
      if (evidence.marks.visible > evidence.marks.drawn || evidence.geometry.nonFinite > 0) {
        failures.push(`${label(o.c)}: invalid aggregate mark geometry/accounting`);
      }
      const clipped = o.report.diagnostics.filter((d) => d.code === 'view-clipped').map((d) => d.details?.viewId).sort();
      if (JSON.stringify(clipped) !== JSON.stringify([...o.c.expected.clippedViews].sort())) {
        failures.push(`${label(o.c)}: static clipped-view inventory changed: ${JSON.stringify(clipped)}`);
      }
      for (const viewId of o.c.expected.emptyViews) {
        if (!o.report.diagnostics.some((d) => d.code === 'empty-data' && d.details?.viewId === viewId)) {
          failures.push(`${label(o.c)}: empty view ${viewId} was not identified`);
        }
      }
      for (const viewId of o.c.expected.unusableViews) {
        if (!o.report.diagnostics.some((d) => ['no-visible-marks', 'unrepresented-data'].includes(d.code) && d.details?.viewId === viewId)) {
          failures.push(`${label(o.c)}: unusable view ${viewId} was not identified`);
        }
      }
    }
    expect(failures, failures.slice(0, 30).join('\n')).toEqual([]);
  });

  it('has no unaccounted warning diagnostics in dashboard or child views', () => {
    const unexpected = OUTCOMES.flatMap((o) => {
      const allowed = o.c.expected.diagnostics.map((d) => ({ ...d }));
      return (o.report?.diagnostics ?? []).flatMap((d) => {
        if (d.severity === 'info') return [];
        if (consumeExpectedDiagnostic(allowed, d)) return [];
        return [`${label(o.c)} [${d.code}] ${d.message}`];
      });
    });
    expect(unexpected, unexpected.slice(0, 40).join('\n')).toEqual([]);
  });

  it('retains required dashboard disclosures', () => {
    const missing = OUTCOMES.flatMap((o) => {
      const allowed = o.c.expected.diagnostics.map((d) => ({ ...d }));
      for (const d of o.report?.diagnostics ?? []) {
        if (d.severity !== 'info') consumeExpectedDiagnostic(allowed, d);
      }
      return missingRequiredDiagnostics(allowed).map((message) => `${label(o.c)}: ${message}`);
    });
    expect(missing, missing.slice(0, 40).join('\n')).toEqual([]);
  });

  it('surfaces dashboard and per-view diagnostics instead of dropping them', () => {
    const withDiagnostics = OUTCOMES.filter((o) => (o.report?.diagnostics.length ?? 0) > 0);
    const clippedChrome = OUTCOMES.filter((o) =>
      o.report?.diagnostics.some((d) => d.message.startsWith('Dashboard chrome:') && d.code === 'text-clipped'),
    );
    const perView = OUTCOMES.filter((o) => o.report?.diagnostics.some((d) => String(d.details?.viewId ?? '').length > 0));
    expect(withDiagnostics.length).toBeGreaterThan(0);
    expect(clippedChrome.length).toBeGreaterThan(0);
    expect(perView.length).toBeGreaterThan(0);
  });
});
