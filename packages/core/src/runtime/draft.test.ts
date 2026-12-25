// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { VERSION } from '../index';
import type { ChartSpec, LineSpec } from '../spec/types';
import { draft } from './draft';
import { createCanvasStub } from '../test/canvasStub';

/** A 2D-context stand-in that tallies draw ops (node env, no DOM). */
function recordingCtx() {
  const stub = createCanvasStub({ width: 800, height: 500, measure: (text) => String(text).length * 6 });
  return { ctx: stub.ctx, texts: stub.texts, ops: () => stub.calls.length };
}

const validLine: LineSpec = {
  type: 'line',
  data: [
    { month: '2024-01', users: 10 },
    { month: '2024-02', users: 15 },
    { month: '2024-03', users: 20 },
  ],
  encoding: {
    x: { field: 'month', type: 'temporal' },
    y: { field: 'users' },
  },
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

describe('draft', () => {
  it('returns a valid spec with no patches and a summary', () => {
    const result = draft(validLine);

    expect(result.valid).toBe(true);
    expect(result.rendered).toBe(false);
    expect(result.patches).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.summary).toBeTruthy();
    expect(result.quality).toBeUndefined();
  });

  it('applies safe repairs and ends valid', () => {
    const result = draft({
      type: 'bart',
      data: [{ category: 'A', value: 1 }],
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
    });

    expect(result.valid).toBe(true);
    expect((result.spec as ChartSpec).type).toBe('bar');
    expect(result.patches).toEqual([{ op: 'replace', path: '/type', value: 'bar' }]);
    expect(result.errors).toEqual([]);
  });

  it('repairs a misnamed option of an otherwise valid spec', () => {
    const result = draft({ type: 'bar', stacked: true, data: [{ category: 'A', value: 1 }], encoding: { x: { field: 'category' }, y: { field: 'value' } } });
    expect(result.spec).toMatchObject({ stack: true });
    expect(result.spec).not.toHaveProperty('stacked');
    expect(result.repairs.length).toBeGreaterThan(0);
    expect(result.warnings).toEqual([]);
  });

  it('returns unrepairable structural errors and does not render', () => {
    const explodingTarget = {
      get marks(): CanvasRenderingContext2D {
        throw new Error('render attempted');
      },
      width: 640,
      height: 400,
    };
    const result = draft(
      { type: 'line', data: 'not rows', encoding: validLine.encoding },
      { target: explodingTarget },
    );

    expect(result.valid).toBe(false);
    expect(result.rendered).toBe(false);
    expect(result.report).toBeUndefined();
    expect(result.errors.map((e) => e.path)).toContain('data');
  });

  it('renders headlessly and returns a report', () => {
    const { ctx, ops } = recordingCtx();
    const result = draft(validLine, { target: { marks: ctx, width: 640, height: 400 } });

    expect(result.valid).toBe(true);
    expect(result.rendered).toBe(true);
    expect(ops()).toBeGreaterThan(0);
    expect(result.report?.type).toBe('line');
    expect(result.report?.markCount).toBe(3);
    expect(result.quality).toBeUndefined();
  });

  it('explicitly reports that quality was not evaluated without a render target', () => {
    const result = draft(validLine, { quality: true });
    expect(result.spec).toBe(validLine);
    expect(result.quality).toMatchObject({ evaluated: false, renderPasses: 0, stopReason: 'no-target' });
    expect(result.rendered).toBe(false);
    expect(result.report).toBeUndefined();
  });

  it('rejects invalid input before attempting quality evaluation', () => {
    const result = draft({ type: 'line' }, { repair: false, quality: true });
    expect(result.quality).toMatchObject({ evaluated: false, renderPasses: 0, stopReason: 'invalid-spec' });
    expect(result.valid).toBe(false);
    expect(result.rendered).toBe(false);
  });

  it('keeps presentation quality independent from data-aware repair', () => {
    const input = { ...validLine, encoding: { ...validLine.encoding, y: { field: 'uesrs' } } };
    const result = draft(input, { quality: true });
    expect(result.patches).toEqual([]);
    expect(result.spec).toBe(input);
    const repaired = draft(input, { quality: true, repairLevel: 'data' });
    expect(repaired.repairs.length).toBeGreaterThan(0);
    expect(repaired.quality?.stopReason).toBe('no-target');
  });

  it('reports selected headless diagnostics and never exceeds three whole renders', () => {
    const { ctx } = recordingCtx();
    const result = draft(validLine, { target: { marks: ctx, width: 640, height: 400 }, quality: true });
    expect(result.quality?.evaluated).toBe(true);
    expect(result.quality?.renderPasses).toBeLessThanOrEqual(3);
    const final = result.quality?.iterations.find((i) => i.pass === result.quality?.selectedPass);
    expect(result.report).toBe(final?.report);
    expect(result.spec).toEqual(validLine);
  });

  it('does not mutate a deep-frozen caller spec or its data during quality rendering', () => {
    const frozen = deepFreeze(structuredClone(validLine));
    const { ctx } = recordingCtx();
    const result = draft(frozen, { target: { marks: ctx, width: 640, height: 400 }, quality: true });
    expect(result.valid).toBe(true);
    expect(result.quality?.renderPasses).toBeLessThanOrEqual(3);
    expect(frozen).toEqual(validLine);
    expect((result.spec as LineSpec).data).toBe(frozen.data);
  });

  it('keeps VERSION in sync with package.json', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string };

    expect(VERSION).toBe(pkg.version);
  });
});

describe('draft — data-aware repair level', () => {
  it('leaves a typo unfixed at the default safe level', () => {
    const spec = {
      type: 'bar',
      data: [
        { region: 'East', sales: 10 },
        { region: 'West', sales: 14 },
      ],
      encoding: { x: { field: 'regoin' }, y: { field: 'sales' } },
    };
    const r = draft(spec);
    expect(r.patches).toEqual([]);
    expect(r.repairs).toEqual([]);
  });

  it("corrects a typo'd field from the spec's own data at level 'data'", () => {
    const spec = {
      type: 'bar',
      data: [
        { region: 'East', sales: 10 },
        { region: 'West', sales: 14 },
      ],
      encoding: { x: { field: 'regoin' }, y: { field: 'sales' } },
    };
    const r = draft(spec, { repairLevel: 'data' });
    expect(r.valid).toBe(true);
    expect((r.spec as { encoding: { x: { field: string } } }).encoding.x.field).toBe('region');
    // Every inferred change is explained, never silent.
    expect(r.repairs.length).toBeGreaterThan(0);
    for (const detail of r.repairs) expect(detail.rationale).toBeTruthy();
  });
});
