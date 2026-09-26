// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChartSpec } from '../spec/types';
import type { DashboardSpec } from '../spec/dashboard';
import { listChartTypes, starterSpec } from '../spec/templates';
import { validateSpec } from '../spec/validate/spec';
import { stressCases } from './stress.fixtures';
import { dashboardStressCases } from './dashboardStress.fixtures';
import type { AnyRenderReport } from './report';
import { installCanvasStub, renderDomReport, renderHeadlessReport } from './contract/helpers';

let prevAnim: boolean | undefined;
beforeAll(() => {
  installCanvasStub();
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
});

interface ParityCase {
  name: string;
  spec: ChartSpec | DashboardSpec;
  width: number;
  height: number;
}

const ALLOWED_DIAGNOSTIC_DRIFT: Record<string, string> = {
  'labels-suppressed': 'DOM tables/slicers can window content while static headless exports disclose the clipped viewport.',
  'text-clipped': 'DOM and canvas text measurement have different overflow paths under jsdom stubs.',
  'text-occluded': 'DOM layout boxes are synthetic in jsdom; headless uses deterministic canvas positions.',
  'label-collision': 'DOM layout boxes are synthetic in jsdom; headless uses deterministic canvas positions.',
  'render-evidence-incomplete': 'Some DOM-only measurements are intentionally partial in jsdom.',
};

function parityCases(): ParityCase[] {
  const starters = listChartTypes().map(({ type }) => ({ name: `starter/${type}`, spec: starterSpec(type), width: 640, height: 400 }));
  const representative = stressCases()
    .filter((c) => c.variant === 'default' && c.sizeId === 'full' &&
      ['ordinary', 'long-labels', 'negatives', 'empty-data', 'time-boundaries'].includes(c.mutation))
    .filter((c, index, all) => all.findIndex((other) => other.type === c.type && other.mutation === c.mutation) === index)
    .map((c) => ({ name: `stress/${c.type}/${c.mutation}`, spec: c.spec, width: c.size.width, height: c.size.height }));
  const dashboards = dashboardStressCases()
    .filter((c) => ['one-view-auto', 'three-view-grid-long', 'catalog-table'].includes(c.id) && c.sizeId === 'wide')
    .map((c) => ({ name: `dashboard/${c.id}`, spec: c.spec, width: c.size.width, height: c.size.height }));
  return [...starters, ...representative, ...dashboards].filter((c) => validateSpec(c.spec).valid);
}

describe('DOM ⇔ headless report parity', () => {
  it.each(parityCases().map((c) => [c.name, c] as const))('%s matches report essentials', (_name, testCase) => {
    const dom = renderDomReport(testCase.spec, testCase.width, testCase.height);
    const headless = renderHeadlessReport(testCase.spec, testCase.width, testCase.height);
    expect(essentials(dom)).toEqual(essentials(headless));
    compareDiagnostics(dom, headless);
    compareChildren(dom, headless);
  });
});

function essentials(report: AnyRenderReport) {
  return {
    type: report.type,
    markCount: report.markCount,
    data: {
      inputRows: report.evidence?.data.inputRows,
      representedRows: report.evidence?.data.representedRows,
      omittedRows: report.evidence?.data.omittedRows,
      reducedRows: report.evidence?.data.reducedRows,
    },
    summary: report.summary,
  };
}

function compareDiagnostics(dom: AnyRenderReport, headless: AnyRenderReport): void {
  const domCodes = codeSet(dom);
  const headlessCodes = codeSet(headless);
  expect(unexpectedDrift(domCodes, headlessCodes)).toEqual([]);
}

function compareChildren(dom: AnyRenderReport, headless: AnyRenderReport): void {
  expect((dom.views ?? []).map((view) => view.id)).toEqual((headless.views ?? []).map((view) => view.id));
  for (let i = 0; i < (dom.views ?? []).length; i += 1) {
    const left = dom.views![i].report;
    const right = headless.views![i].report;
    expect(essentials(left)).toEqual(essentials(right));
    compareDiagnostics(left, right);
  }
}

function codeSet(report: AnyRenderReport): string[] {
  return [...new Set(report.diagnostics.map((d) => d.code))].sort();
}

function unexpectedDrift(left: readonly string[], right: readonly string[]): string[] {
  const all = new Set([...left, ...right]);
  return [...all].filter((code) => left.includes(code) !== right.includes(code) && !(code in ALLOWED_DIAGNOSTIC_DRIFT)).sort();
}
