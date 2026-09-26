// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChartSpec } from '../spec/types';
import type { DashboardSpec } from '../spec/dashboard';
import { listChartTypes, starterSpec } from '../spec/templates';
import { validateSpec } from '../spec/validate/spec';
import { repairSpec } from '../spec/repair';
import { stressCases } from './stress.fixtures';
import { dashboardStressCases } from './dashboardStress.fixtures';
import {
  assertWellFormedReport,
  cloneJson,
  installCanvasStub,
  renderDomReport,
  renderHeadlessReport,
} from './contract/helpers';

let prevAnim: boolean | undefined;
beforeAll(() => {
  installCanvasStub();
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
});

interface ContractCase {
  name: string;
  spec: ChartSpec | DashboardSpec;
  width?: number;
  height?: number;
}

function docsExamples(): ContractCase[] {
  const dir = [join(process.cwd(), 'docs', 'examples'), join(process.cwd(), '..', '..', 'docs', 'examples')]
    .find((candidate) => existsSync(candidate))!;
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({
      name: `docs/${name}`,
      spec: JSON.parse(readFileSync(join(dir, name), 'utf8')) as ChartSpec | DashboardSpec,
    }));
}

function corpus(): ContractCase[] {
  const catalog = listChartTypes().flatMap(({ type, example }) => [
    { name: `starter/${type}`, spec: starterSpec(type) },
    { name: `catalog-example/${type}`, spec: example as ChartSpec },
  ]);
  const stress = stressCases()
    .filter((c) => c.variant === 'default' && ['tile', 'full'].includes(c.sizeId) &&
      ['baseline', 'ordinary', 'long-labels', 'unicode-labels', 'empty-data', 'negatives', 'mixed-sign', 'time-boundaries', 'invalid-config'].includes(c.mutation))
    .map((c) => ({ name: `stress/${c.type}/${c.mutation}/${c.sizeId}/${c.theme}`, spec: c.spec, width: c.size.width, height: c.size.height }));
  const dashboards = dashboardStressCases()
    .filter((c) => ['one-view-auto', 'three-view-grid-long', 'catalog-table', 'catalog-line', 'invalid-child'].includes(c.id) && c.sizeId !== 'tile')
    .map((c) => ({ name: `dashboard/${c.id}/${c.sizeId}/${c.theme}`, spec: c.spec, width: c.size.width, height: c.size.height }));
  return [...catalog, ...stress, ...dashboards, ...docsExamples()];
}

function exerciseCase(testCase: ContractCase): void {
  const validation = validateSpec(testCase.spec);
  const repaired = repairSpec(testCase.spec, { level: 'data' });
  const repairedValidation = validateSpec(repaired.spec);
  expect(repairedValidation.errors.length).toBeLessThanOrEqual(validation.errors.length);
  if (!validation.valid) return;

  const width = testCase.width ?? ('dimensions' in testCase.spec ? testCase.spec.dimensions?.width : undefined) ?? 640;
  const height = testCase.height ?? ('dimensions' in testCase.spec ? testCase.spec.dimensions?.height : undefined) ?? 400;
  const domReport = renderDomReport(testCase.spec, width, height);
  const headlessReport = renderHeadlessReport(testCase.spec, width, height);
  assertWellFormedReport(domReport, testCase.spec);
  assertWellFormedReport(headlessReport, testCase.spec);
}

describe('validate ⇒ render contract', () => {
  it.each(corpus().map((c) => [c.name, c] as const))('%s validates defensively and valid specs render in DOM/headless', (_name, testCase) => {
    expect(() => validateSpec(testCase.spec)).not.toThrow();
    expect(() => repairSpec(testCase.spec, { level: 'data' })).not.toThrow();
    exerciseCase(testCase);
  });

  it('fuzzes mutated specs without validation, repair, or valid-render crashes', () => {
    const iterations = Number(process.env.GRAPHEIN_FUZZ_ITERATIONS ?? 120);
    const rng = mulberry32(0x572c0a7);
    const seeds = listChartTypes().map(({ type }) => starterSpec(type));
    for (let i = 0; i < iterations; i += 1) {
      const seed = seeds[Math.floor(rng() * seeds.length)];
      const spec = mutateSpec(seed, rng, i);
      expect(() => validateSpec(spec), `validate fuzz ${i}`).not.toThrow();
      expect(() => repairSpec(spec, { level: 'data' }), `repair fuzz ${i}`).not.toThrow();
      exerciseCase({ name: `fuzz/${i}`, spec: spec as ChartSpec | DashboardSpec });
    }
  });
});

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function mutateSpec(seed: ChartSpec, rng: () => number, iteration: number): unknown {
  const spec = cloneJson(seed) as Record<string, unknown>;
  for (let step = 0; step < 1 + Math.floor(rng() * 5); step += 1) {
    const op = Math.floor(rng() * 12);
    if (op === 0) delete spec.data;
    else if (op === 1) spec.data = randomData(rng, iteration);
    else if (op === 2) spec.encoding = mutateEncoding(spec.encoding, rng);
    else if (op === 3) spec.type = pick(rng, [spec.type, 'unknown', null, 42, [], {}]);
    else if (op === 4) spec.transform = pick(rng, [null, true, [{ filter: { field: 'x', eq: 1, gt: 0 } }], [{ calculate: longString(250), as: 'x' }]]);
    else if (op === 5) spec.params = pick(rng, [null, [{ name: 'sel', select: 'point' }], [{ name: '', select: { type: 'bogus' } }], { name: 'bad' }]);
    else if (op === 6) spec.filter = pick(rng, [null, [{ param: 'sel' }], [{ field: 'date', range: ['2024-01-01', '2024-01-31'] }], [{ field: 'v', gt: 1, lt: 3 }]]);
    else if (op === 7) spec.highlight = pick(rng, [null, { param: 'sel' }, { field: 'region', eq: 'West' }, []]);
    else if (op === 8) spec.dimensions = pick(rng, [{ width: 1, height: 1 }, { width: 1e9, height: -20 }, null, { width: 640, height: 400 }]);
    else if (op === 9) spec.palette = pick(rng, [[], ['#2563eb', 'not-a-color'], null, longString(80)]);
    else if (op === 10) spec.title = pick(rng, [longString(500), { text: longString(100), subtitle: 4 }, null, []]);
    else spec.deep = nested(0, rng);
  }
  return spec;
}

function randomData(rng: () => number, iteration: number): unknown {
  const length = pick(rng, [0, 1, 3, 12, 60]) as number;
  return Array.from({ length }, (_, i) => ({
    category: pick(rng, ['A', 'B', '', null, longString(80), ['array'], { nested: true }]),
    series: pick(rng, ['East', 'West', undefined, `Series ${i}`]),
    value: pick(rng, [i, -i, 0, 1e-12, 1e12, Number.NaN, Infinity, -Infinity, `${i}`, 'not-a-number']),
    date: pick(rng, ['2024-01-01', '2024-02-30', new Date(2024, 0, Math.max(1, i + 1)), Date.UTC(2024, 0, 1 + i), null]),
    extra: iteration,
  }));
}

function mutateEncoding(encoding: unknown, rng: () => number): unknown {
  if (!encoding || typeof encoding !== 'object' || Array.isArray(encoding)) return pick(rng, [null, true, [], { x: null }]);
  const out = { ...(encoding as Record<string, unknown>) };
  const keys = ['x', 'y', 'theta', 'color', 'series', 'size'];
  const key = pick(rng, keys) as string;
  out[key] = pick(rng, [null, true, { field: 'missing' }, { field: 'value', type: 'bogus' }, { field: ['bad'] }, { field: 'date', type: 'temporal' }]);
  if (rng() < 0.35) out.unknown = { field: 'value' };
  return out;
}

function nested(depth: number, rng: () => number): unknown {
  if (depth > 24 || rng() < 0.15) return pick(rng, [null, true, 1, longString(120)]);
  return { value: nested(depth + 1, rng) };
}

function longString(length: number): string {
  return 'x'.repeat(length);
}

function pick<T>(rng: () => number, values: readonly T[]): T {
  return values[Math.floor(rng() * values.length)];
}
