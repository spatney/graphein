import { describe, expect, it } from 'vitest';
import { EvidenceLedger, recordRuns } from './evidence';

function ledger() {
  const evidence = new EvidenceLedger();
  evidence.reset({ width: 100, height: 100 }, 4, '#fff');
  evidence.begin();
  return evidence;
}

describe('logical mark evidence', () => {
  it('distinguishes drawn, visible, transparent, clipped and non-finite primitives', () => {
    const e = ledger();
    e.mark('bar', 10, 10, 8, 20, '#000');
    e.mark('bar', 200, 10, 8, 20, '#000');
    e.mark('bar', 20, 10, 8, 20, 'rgba(0,0,0,0)');
    e.mark('bar', NaN, 10, 8, 20, '#000');
    expect(e.snapshot()).toMatchObject({
      marks: { drawn: 4, visible: 1, byKind: { bar: { drawn: 4, visible: 1 } } },
      geometry: { nonFinite: 1, clipped: 1, bounds: { x: 10, y: 10, width: 8, height: 20 } },
    });
  });

  it('does not count paint operations, zero-area geometry, or empty clips as visible', () => {
    const e = ledger();
    e.mark('slice', 10, 10, 20, 20, '#000', 0);
    e.mark('bar', 10, 10, 20, 0, '#000');
    e.mark('point', -1, -1, 3, 3, '#000', 1, { x: 0, y: 0, width: 0, height: 0 });
    expect(e.snapshot().marks).toMatchObject({ drawn: 3, visible: 0 });
  });

  it('counts finite runs separately from observed point samples', () => {
    const e = ledger();
    const runs = recordRuns(e, [{ x: 1, y: 2 }, { x: 5, y: 8 }, { x: 8, y: 3 },
      { x: NaN, y: NaN }, { x: 20, y: 30 }], '#000', 1, { x: 0, y: 0, width: 100, height: 100 }, 2);
    expect(runs).toEqual({ observations: 4, singletons: 1 });
    expect(e.snapshot().marks).toMatchObject({ drawn: 1, visible: 1, segments: 2, byKind: { 'line-run': { drawn: 1 } } });
  });

  it('bounds color storage and copies snapshots rather than retaining per-mark records', () => {
    const e = ledger();
    for (let i = 0; i < 10_000; i++) e.mark('cell', 1, 1, 2, 2, `rgb(${i % 256},20,40)`);
    const snapshot = e.snapshot();
    expect(snapshot.marks.drawn).toBe(10_000);
    expect(snapshot.colors.samples.length).toBeLessThanOrEqual(64);
    expect(snapshot.colors.truncated).toBe(true);
    expect(snapshot.coverage.colors).toBe('partial');
    e.reset({ width: 10, height: 10 });
    expect(snapshot.marks.drawn).toBe(10_000);
    expect(e.snapshot().coverage.marks).toBe('none');
  });

  it('keeps literal and intentionally deferred rows distinct from omissions', () => {
    const e = ledger();
    e.data(0, 'literal');
    expect(e.snapshot().data).toMatchObject({ inputRows: 4, representedRows: 0, omittedRows: 0, representation: 'literal' });
    e.data(1, 'rows', 0, 3);
    expect(e.snapshot().data).toMatchObject({ representedRows: 1, deferredRows: 3, omittedRows: 0 });
  });

  it('never publishes infinite aggregate bounds', () => {
    const e = ledger();
    e.mark('bar', Number.MAX_VALUE, 0, Number.MAX_VALUE, 3, '#000');
    expect(e.snapshot().geometry.nonFinite).toBe(1);
    expect(e.snapshot().geometry.bounds).toBeUndefined();
  });

  it('records a visible actual perimeter even with a transparent interior', () => {
    const e = ledger();
    const boundary = { color: '#000000', opacity: 1, width: 1 };
    e.mark('tile', 10, 10, 20, 20, 'rgba(0,0,0,0)', 1, undefined, 1, '#ffffff', false, boundary);
    const snapshot = e.snapshot();
    expect(snapshot.marks.visible).toBe(1);
    boundary.width = 0;
    expect(snapshot.colors.samples[0].boundary?.width).toBe(1);
  });

  it('retains known zero reduction/deferral rather than turning completion into unknown evidence', () => {
    const e = ledger();
    e.data(2, 'rows', 1, 2);
    expect(e.snapshot().data).toMatchObject({ reducedRows: 1, deferredRows: 2 });
    e.data(4);
    expect(e.snapshot().data).toMatchObject({ reducedRows: 0, deferredRows: 0, representedRows: 4, omittedRows: 0 });
    e.unknownData('derived');
    expect(e.snapshot().data.reducedRows).toBeUndefined();
    expect(e.snapshot().data.deferredRows).toBeUndefined();
    expect(e.snapshot().coverage.data).toBe('none');
  });

  it('records backing-store clamping evidence across resets', () => {
    const e = new EvidenceLedger();
    e.reset(
      { width: 50000, height: 40000 },
      0,
      '#fff',
      undefined,
      { requestedDpr: 2, effectiveDpr: 0.32768, pixelWidth: 16384, pixelHeight: 13107, clamped: true },
    );
    expect(e.snapshot().backingStore).toEqual({
      requestedDpr: 2,
      effectiveDpr: 0.32768,
      pixelWidth: 16384,
      pixelHeight: 13107,
      clamped: true,
    });

    e.reset({ width: 50000, height: 40000 }, 2, '#fff');
    expect(e.snapshot().backingStore?.clamped).toBe(true);
  });
});
