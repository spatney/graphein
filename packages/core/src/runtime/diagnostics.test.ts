// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import { DIAGNOSTIC_CATALOG } from './diagnostics';
import { render } from './render';
import { renderDashboard } from './dashboard';
import { renderToContext } from './headless';
import type { ChartSpec } from '../spec/types';
import type { DashboardSpec } from '../spec/dashboard';

function fakeContext(): CanvasRenderingContext2D {
  const grad = { addColorStop() {} };
  const data: Record<string, unknown> = {
    canvas: { width: 640, height: 400 },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    createPattern: () => ({}),
    measureText: (t: string) => ({ width: String(t).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    putImageData() {},
    setLineDash() {},
    getLineDash: () => [],
  };
  return new Proxy(data, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop: string, value) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

let previousDpr: number | undefined;
let previousAnim: boolean | undefined;

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() => fakeContext()) as typeof HTMLCanvasElement.prototype.getContext;
  previousDpr = globalThis.devicePixelRatio;
  previousAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});

afterAll(() => {
  if (previousDpr === undefined) delete globalThis.devicePixelRatio;
  else globalThis.devicePixelRatio = previousDpr;
  globalThis.__GRAPHEIN_DISABLE_ANIM = previousAnim;
});

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const sourceRoot = path.join(repoRoot, 'packages');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (p.includes(`${path.sep}src${path.sep}`) && p.endsWith('.ts')) out.push(p);
  }
  return out;
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

describe('diagnostic catalog', () => {
  it('covers every emitted diagnostic code and only emitted codes', () => {
    const emitted = new Map<string, string[]>();
    const re = /\bcode\s*:\s*['"]([^'"]+)['"]/g;
    for (const file of walk(sourceRoot)) {
      const normalized = file.replaceAll(path.sep, '/');
      if (/\.test\.ts$/.test(normalized) || /diagnostics\.ts$/.test(normalized) || /dashboardStress\.|stress\.coverage/.test(normalized)) continue;
      const source = fs.readFileSync(file, 'utf8');
      let match: RegExpExecArray | null;
      while ((match = re.exec(source))) {
        const at = `${path.relative(repoRoot, file)}:${lineOf(source, match.index)}`;
        emitted.set(match[1], [...(emitted.get(match[1]) ?? []), at]);
      }
    }
    const catalog = new Set(Object.keys(DIAGNOSTIC_CATALOG));
    const missing = [...emitted.keys()].filter((code) => !catalog.has(code)).sort();
    const stale = [...catalog].filter((code) => !emitted.has(code)).sort();
    expect([
      ...missing.map((code) => `Missing \`${code}\` emitted at ${emitted.get(code)?.join(', ')}. Add it to packages/core/src/runtime/diagnostics.ts with severities, summary, and whatToDo, then run npm run gen:docs.`),
      ...stale.map((code) => `Catalog code \`${code}\` is no longer emitted. Remove it from packages/core/src/runtime/diagnostics.ts and run npm run gen:docs, or update the drift scanner if this code is intentionally adjacent documentation.`),
    ]).toEqual([]);
  });

  it('emits backing-store clamp diagnostics in DOM and headless reports', () => {
    const spec = {
      type: 'bar',
      dimensions: { width: 50000, height: 40000 },
      data: [{ c: 'A', v: 1 }],
      encoding: { x: { field: 'c' }, y: { field: 'v' } },
    } as const;
    globalThis.devicePixelRatio = 4;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const chart = render(host, spec, { synchronous: true });
    const domReport = chart.report();
    chart.destroy();
    expect(domReport.evidence?.backingStore?.clamped).toBe(true);
    expect(domReport.diagnostics.some((d) => d.code === 'backing-store-clamped' && d.severity === 'info')).toBe(true);

    const headless = renderToContext({
      marks: fakeContext(),
      width: 320,
      height: 200,
      backingStore: { requestedDpr: 4, effectiveDpr: 2, pixelWidth: 640, pixelHeight: 400, clamped: true },
    }, { ...spec, dimensions: { width: 320, height: 200 } });
    expect(headless.evidence?.backingStore?.clamped).toBe(true);
    expect(headless.diagnostics.some((d) => d.code === 'backing-store-clamped' && d.severity === 'info')).toBe(true);
  });
});

describe('generated documentation', () => {
  it('has no generated-section drift', () => {
    execFileSync(process.execPath, ['packages/core/scripts/gen-docs.mjs', '--check'], { cwd: repoRoot, stdio: 'pipe' });
  });
});

describe('documentation examples', () => {
  it('validate and render through DOM/headless paths', () => {
    const examplesDir = path.join(repoRoot, 'docs', 'examples');
    for (const file of fs.readdirSync(examplesDir).filter((name) => name.endsWith('.json'))) {
      const spec = JSON.parse(fs.readFileSync(path.join(examplesDir, file), 'utf8')) as ChartSpec | DashboardSpec;
      const validation = validateSpec(spec);
      expect(validation.errors, file).toEqual([]);
      const report = renderToContext({ marks: fakeContext(), width: 640, height: 400 }, spec);
      expect(report.type, file).toBe(spec.type);
      const host = document.createElement('div');
      document.body.appendChild(host);
      if (spec.type === 'dashboard') {
        const dashboard = renderDashboard(host, spec, { synchronous: true });
        expect(dashboard.report().type, file).toBe('dashboard');
        dashboard.destroy();
      } else {
        const instance = render(host, { ...spec, dimensions: { width: 640, height: 400 } }, { synchronous: true });
        expect(instance.report().type, file).toBe(spec.type);
        instance.destroy();
      }
      host.remove();
    }
  });
});
