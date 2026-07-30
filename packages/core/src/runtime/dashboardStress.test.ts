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
import { renderDashboardToContext } from './dashboardHeadless';
import { dashboardStressCases, type DashboardStressCase } from './dashboardStress.fixtures';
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
  c: DashboardStressCase;
  ops: number;
  report?: RenderReport;
  error?: unknown;
}

function run(c: DashboardStressCase): Outcome {
  const { ctx, ops } = stubCtx(c.size.width, c.size.height);
  try {
    const report = renderDashboardToContext({ marks: ctx, width: c.size.width, height: c.size.height }, c.spec);
    return { c, ops: ops(), report };
  } catch (error) {
    return { c, ops: ops(), error };
  }
}

const label = (c: DashboardStressCase): string => `${c.id}/${c.sizeId}/${c.theme}`;
const CASES = dashboardStressCases();
const OUTCOMES = CASES.map(run);

describe('dashboard stress matrix', () => {
  it('covers the representative dashboard fidelity subset', () => {
    expect(CASES).toHaveLength(24);
    expect(new Set(CASES.map((c) => c.spec.views.length))).toEqual(new Set([1, 3, 6, 12, 13]));
    expect(new Set(CASES.map((c) => c.spec.layout?.preset ?? 'auto'))).toEqual(
      new Set(['auto', 'kpi-first', 'sidebar']),
    );
    expect(new Set(CASES.map((c) => c.sizeId))).toEqual(new Set(['tile', 'card', 'page', 'wide']));
    expect(new Set(CASES.map((c) => c.theme))).toEqual(new Set(['light', 'dark']));
  });

  it('generates only valid dashboard specs', () => {
    const invalid = CASES.map((c) => ({ c, result: validateSpec(c.spec) }))
      .filter(({ result }) => result.errors.length > 0)
      .map(({ c, result }) => `${label(c)}: ${result.errors.map((e) => `${e.path} ${e.message}`).join('; ')}`);
    expect(invalid).toEqual([]);
  });

  it('never throws, for any permutation', () => {
    const thrown = OUTCOMES.filter((o) => o.error).map(
      (o) => `${label(o.c)}: ${(o.error as Error)?.message ?? o.error}`,
    );
    expect(thrown).toEqual([]);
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
    const blank = OUTCOMES.filter((o) => o.ops === 0).map((o) => label(o.c));
    const silent = OUTCOMES.filter((o) => !o.c.empty && o.report && o.report.markCount === 0).map((o) => label(o.c));
    expect(blank).toEqual([]);
    expect(silent).toEqual([]);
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
