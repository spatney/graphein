// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  fitLabel,
  labelBox,
  boxesOverlap,
  labelsOverlap,
  LabelLedger,
  recordLabel,
  type LabelRecord,
} from './labelLedger';
import { measureText, fontString } from './text';

const FONT = fontString(12, 'Inter', 400);

describe('fitLabel', () => {
  it('leaves text alone when it fits', () => {
    const wide = measureText('Revenue', FONT).width + 10;
    expect(fitLabel('Revenue', wide, FONT)).toEqual({ text: 'Revenue', truncated: false });
  });

  it('ellipsizes text that overruns its budget', () => {
    const half = measureText('Revenue by region', FONT).width / 2;
    const out = fitLabel('Revenue by region', half, FONT);
    expect(out.truncated).toBe(true);
    expect(out.text.endsWith('…')).toBe(true);
    expect(measureText(out.text, FONT).width).toBeLessThanOrEqual(half);
  });

  it('treats a missing or non-positive budget as unconstrained', () => {
    // A caller with no room to declare must not blank the label.
    expect(fitLabel('Revenue', undefined, FONT).truncated).toBe(false);
    expect(fitLabel('Revenue', 0, FONT)).toEqual({ text: 'Revenue', truncated: false });
    expect(fitLabel('Revenue', -5, FONT).text).toBe('Revenue');
  });
});

describe('labelBox', () => {
  const base = { left: 100, top: 50, text: 'Sales', color: '#000', size: 12 };

  it('anchors left-aligned text at its origin', () => {
    const { box, angle } = labelBox(base, FONT);
    expect(angle).toBe(0);
    expect(box.x).toBe(100);
    expect(box.y).toBe(50);
    expect(box.width).toBeCloseTo(measureText('Sales', FONT).width, 5);
  });

  it('shifts a translateX(-50%) box left by half its width', () => {
    const { box } = labelBox({ ...base, transform: 'translateX(-50%)' }, FONT);
    expect(box.x).toBeCloseTo(100 - box.width / 2, 5);
  });

  it('centers a translateY(-50%) box on its anchor', () => {
    const { box } = labelBox({ ...base, transform: 'translateY(-50%)' }, FONT);
    expect(box.y + box.height / 2).toBeCloseTo(50, 5);
  });

  it('swaps the extents of rotated text', () => {
    const flat = labelBox(base, FONT).box;
    const { box, angle } = labelBox({ ...base, transform: 'rotate(-90deg)' }, FONT);
    expect(Math.round(angle)).toBe(-90);
    // A quarter turn makes the box as tall as the text was wide.
    expect(box.height).toBeCloseTo(flat.width, 5);
    expect(box.width).toBeCloseTo(flat.height, 5);
  });
});

describe('boxesOverlap', () => {
  const a = { x: 0, y: 0, width: 10, height: 10 };

  it('detects a real overlap', () => {
    expect(boxesOverlap(a, { x: 5, y: 5, width: 10, height: 10 })).toBe(true);
  });

  describe('rotated label collisions', () => {
    const label = (left: number, angle = -45): LabelRecord => {
      const text = 'A long category label';
      const geometry = labelBox(
        { left, top: 100, text, size: 12, color: '#000', transform: `rotate(${angle}deg)` },
        FONT,
      );
      return { role: 'axis-label', text, fullText: text, truncated: false, size: 12, ...geometry };
    };

    it('does not report a collision merely because rotated envelopes intersect', () => {
      const a = label(100);
      const b = label(124);
      expect(boxesOverlap(a.box, b.box, 2)).toBe(true);
      expect(labelsOverlap(a, b, 2)).toBe(false);
    });

    it('still detects genuinely colliding rotated and upright labels', () => {
      expect(labelsOverlap(label(100), label(104), 2)).toBe(true);
      expect(labelsOverlap(label(100, 0), label(104, 0), 2)).toBe(true);
      expect(labelsOverlap(label(100, -90), label(104, -90), 2)).toBe(true);
    });

    it('does not treat an empty fitted label as visible text', () => {
      const a = label(100);
      expect(labelsOverlap(a, { ...a, text: '' })).toBe(false);
    });
  });

  it('ignores boxes that only touch', () => {
    expect(boxesOverlap(a, { x: 10, y: 0, width: 10, height: 10 })).toBe(false);
  });

  it('honours the tolerance', () => {
    const grazing = { x: 9, y: 0, width: 10, height: 10 };
    expect(boxesOverlap(a, grazing)).toBe(true);
    expect(boxesOverlap(a, grazing, 2)).toBe(false);
  });
});

describe('LabelLedger', () => {
  const record = (role: 'legend' | 'title') => ({
    role,
    text: role,
    fullText: role,
    truncated: false,
    box: { x: 0, y: 0, width: 1, height: 1 },
    angle: 0,
    size: 12,
  });

  it('collects, filters by role, and clears', () => {
    const ledger = new LabelLedger();
    ledger.add(record('legend'));
    ledger.add(record('title'));
    expect(ledger.records).toHaveLength(2);
    expect(ledger.byRole('legend')).toHaveLength(1);
    ledger.clear();
    expect(ledger.records).toHaveLength(0);
  });

  it('tolerates a missing ledger so partial surfaces still render', () => {
    expect(() => recordLabel(undefined, record('title'))).not.toThrow();
  });
});

describe('measureText fallback (no canvas)', () => {
  it('counts full-width glyphs as a whole em', () => {
    // Latin ≈ 0.55em, CJK ≈ 1em — assuming 0.55 for both under-measures by ~45%
    // and silently mis-sizes every gutter derived from it.
    const latin = measureText('abcd', FONT).width;
    const cjk = measureText('売上高推', FONT).width;
    expect(cjk).toBeGreaterThan(latin * 1.5);
    expect(cjk).toBeCloseTo(4 * 12, 5);
  });

  it('measures astral-plane characters as single wide glyphs', () => {
    expect(measureText('📈', FONT).width).toBeCloseTo(12, 5);
  });
});
