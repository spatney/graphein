import { expect } from 'vitest';
import type { ChartSpec } from '../../spec/types';
import type { DashboardSpec } from '../../spec/dashboard';
import { applyPatch } from '../../spec/jsonpatch';
import { validateSpec } from '../../spec/validate/spec';
import { render } from '../render';
import { renderDashboard } from '../dashboard';
import { renderToContext } from '../headless';
import type { AnyRenderReport, RenderDiagnostic } from '../report';

export function fakeContext(): CanvasRenderingContext2D {
  const grad = { addColorStop() {} };
  const data: Record<string, unknown> = {
    canvas: { width: 820, height: 460 },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    setLineDash() {},
    getLineDash: () => [],
  };
  return new Proxy(data, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set() {
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

export function installCanvasStub(): void {
  HTMLCanvasElement.prototype.getContext = (() =>
    fakeContext()) as unknown as typeof HTMLCanvasElement.prototype.getContext;
}

export function mount(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

export function renderDomReport(spec: ChartSpec | DashboardSpec, width = 640, height = 400): AnyRenderReport {
  const host = mount();
  host.style.width = `${width}px`;
  host.style.height = `${height}px`;
  try {
    if (spec.type === 'dashboard') {
      const dash = renderDashboard(host, spec, { synchronous: true, inspect: false });
      try {
        return dash.report();
      } finally {
        dash.destroy();
      }
    }
    const chart = render(host, spec, { synchronous: true, inspect: false });
    try {
      return chart.report();
    } finally {
      chart.destroy();
    }
  } finally {
    host.remove();
  }
}

export function renderHeadlessReport(spec: ChartSpec | DashboardSpec, width = 640, height = 400): AnyRenderReport {
  return renderToContext({ marks: fakeContext(), width, height }, spec);
}

export function assertWellFormedReport(report: AnyRenderReport, spec: ChartSpec | DashboardSpec, checkFixes = true): void {
  expect(report.type).toBe(spec.type);
  expect(Number.isFinite(report.size.width)).toBe(true);
  expect(Number.isFinite(report.size.height)).toBe(true);
  expect(Number.isFinite(report.markCount)).toBe(true);
  expect(Number.isFinite(report.seriesCount)).toBe(true);
  expect(Number.isFinite(report.colorCount)).toBe(true);
  const hasProblem = report.diagnostics.some((d) => d.severity === 'error' || d.severity === 'warning');
  expect(report.ok).toBe(!hasProblem);
  for (const diagnostic of report.diagnostics) assertDiagnostic(diagnostic, spec, checkFixes);
  assertFiniteEvidence(report.evidence);
  for (const view of report.views ?? []) assertWellFormedReport(view.report, view.report as unknown as ChartSpec, false);
}

function assertDiagnostic(diagnostic: RenderDiagnostic, spec: ChartSpec | DashboardSpec, checkFixes: boolean): void {
  expect(['error', 'warning', 'info']).toContain(diagnostic.severity);
  expect(diagnostic.message.trim().length).toBeGreaterThan(0);
  if (!checkFixes || !diagnostic.fix?.length) return;
  expect(() => applyPatch(spec, diagnostic.fix!)).not.toThrow();
  if (diagnostic.action?.safety === 'default-only') {
    const fixed = applyPatch(spec, diagnostic.fix);
    expect(validateSpec(fixed).valid).toBe(true);
  }
}

function assertFiniteEvidence(evidence: AnyRenderReport['evidence']): void {
  if (!evidence) return;
  for (const value of [
    evidence.marks.drawn,
    evidence.marks.visible,
    evidence.marks.segments,
    evidence.data.inputRows,
    evidence.data.representedRows ?? 0,
    evidence.data.omittedRows ?? 0,
    evidence.data.reducedRows ?? 0,
    evidence.data.deferredRows ?? 0,
    evidence.geometry.nonFinite,
    evidence.geometry.clipped,
  ]) expect(Number.isFinite(value)).toBe(true);
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
