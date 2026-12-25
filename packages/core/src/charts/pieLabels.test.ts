import { describe, expect, it } from 'vitest';
import { planPieLabels, reconcilePercents, type PieLabelInput, type PlanPieLabelsOptions } from './pieLabels';

const TAU = Math.PI * 2;

function inputs(shares: number[]): PieLabelInput[] {
  let angle = 0;
  return shares.map((share, index) => {
    const startAngle = angle;
    const endAngle = index === shares.length - 1 ? TAU : angle + share * TAU;
    angle = endAngle;
    return { index, label: `S${index}`, value: share * 1000, share, startAngle, endAngle };
  });
}

function baseOptions(over: Partial<PlanPieLabelsOptions> = {}): PlanPieLabelsOptions {
  return {
    slices: inputs([0.5, 0.3, 0.15, 0.05]),
    cx: 200,
    cy: 150,
    outerR: 120,
    innerR: 0,
    area: { x: 0, y: 0, width: 400, height: 300 },
    placement: 'auto',
    minShare: 0.01,
    lineHeight: 16,
    measure: (t) => t.length * 7,
    formatValue: (v) => String(Math.round(v)),
    ...over,
  };
}

describe('reconcilePercents', () => {
  it('sums equal thirds to 100', () => {
    expect(reconcilePercents([1, 1, 1])).toEqual([34, 33, 33]);
    expect(reconcilePercents([1, 1, 1]).reduce((sum, pct) => sum + pct, 0)).toBe(100);
  });

  it('preserves exact integer percentages', () => {
    expect(reconcilePercents([1, 2, 3])).toEqual([17, 33, 50]);
    expect(reconcilePercents([1, 2, 3]).reduce((sum, pct) => sum + pct, 0)).toBe(100);
  });

  it('handles a single full slice', () => {
    expect(reconcilePercents([42])).toEqual([100]);
  });

  it('returns zero percentages when no positive total exists', () => {
    expect(reconcilePercents([])).toEqual([]);
    expect(reconcilePercents([0, 0, 0])).toEqual([0, 0, 0]);
  });
});

describe('planPieLabels', () => {
  it('enforces outside-column capacity after considering the final slice', () => {
    const options = baseOptions({
      placement: 'outside', content: 'category',
      slices: inputs(Array.from({ length: 36 }, () => 1 / 36)),
      area: { x: 0, y: 0, width: 400, height: 120 }, cx: 200, cy: 60, outerR: 50,
    });
    const plan = planPieLabels(options);
    const capacity = Math.floor((options.area.height - options.lineHeight * 1.5) / options.lineHeight);
    expect(plan.outside.length).toBeGreaterThan(0);
    for (const side of ['left', 'right']) expect(plan.outside.filter((label) => label.side === side).length).toBeLessThanOrEqual(capacity);
  });

  it('keeps every label inside and leaves geometry untouched for placement:inside', () => {
    const plan = planPieLabels(baseOptions({ placement: 'inside' }));
    expect(plan.outside).toHaveLength(0);
    expect(plan.inside).toHaveLength(4);
    expect(plan.outerR).toBe(120);
    expect(plan.innerR).toBe(0);
    expect(plan.cx).toBe(200);
  });

  it('pushes every label outside for placement:outside', () => {
    const plan = planPieLabels(baseOptions({ placement: 'outside' }));
    expect(plan.inside).toHaveLength(0);
    expect(plan.outside).toHaveLength(4);
    for (const o of plan.outside) {
      expect(o.points).toHaveLength(3);
      expect(o.align).toBe(o.side === 'right' ? 'left' : 'right');
    }
  });

  it('reserves room by shrinking the pie when labels go outside', () => {
    const plan = planPieLabels(baseOptions({ placement: 'outside', outerR: 190 }));
    expect(plan.outerR).toBeLessThan(190);
    expect(plan.outerR).toBeGreaterThan(0);
  });

  it('keeps outside callouts within the drawing area', () => {
    const opt = baseOptions({ placement: 'outside' });
    const plan = planPieLabels(opt);
    for (const o of plan.outside) {
      expect(o.y).toBeGreaterThanOrEqual(opt.area.y);
      expect(o.y).toBeLessThanOrEqual(opt.area.y + opt.area.height);
      expect(o.maxWidth).toBeGreaterThan(0);
      if (o.align === 'left') {
        expect(o.x + o.maxWidth).toBeLessThanOrEqual(opt.area.x + opt.area.width);
      } else {
        expect(o.x - o.maxWidth).toBeGreaterThanOrEqual(opt.area.x);
      }
    }
  });

  it('separates collided labels on the same side by at least a line height', () => {
    const opt = baseOptions({ placement: 'outside' });
    const plan = planPieLabels(opt);
    for (const side of ['left', 'right'] as const) {
      const ys = plan.outside
        .filter((o) => o.side === side)
        .map((o) => o.y)
        .sort((a, b) => a - b);
      for (let i = 1; i < ys.length; i++) {
        expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(opt.lineHeight - 1e-6);
      }
    }
  });

  it('auto-places a dominant slice inside and a sliver outside', () => {
    const plan = planPieLabels(baseOptions({ slices: inputs([0.7, 0.28, 0.02]), placement: 'auto' }));
    const inside = new Set(plan.inside.map((l) => l.index));
    const outside = new Set(plan.outside.map((l) => l.index));
    expect(inside.has(0)).toBe(true); // 70% slice
    expect(outside.has(2)).toBe(true); // 2% sliver
  });

  it('keeps callouts off the pie when their neighbours push them along it', () => {
    const plan = planPieLabels(baseOptions({ slices: inputs([0.53, 0.19, 0.11, 0.07, 0.03, 0.02, 0.02, 0.02, 0.01]), content: 'category-percent' }));
    expect(plan.outside.length).toBeGreaterThan(4);
    for (const { x, y } of plan.outside) {
      expect(Math.hypot(x - plan.cx, Math.max(0, Math.abs(y - plan.cy) - 8))).toBeGreaterThan(plan.outerR);
    }
  });

  it('labels a slice outside when the ring is narrower than the text, and leaves no slice without a label', () => {
    const slices = inputs([0.27, 0.29, 0.25, 0.19]);
    const ring = planPieLabels(baseOptions({ slices, innerR: 90, content: 'category-percent' }));
    expect(ring.outside).toHaveLength(4);
    const percent = planPieLabels(baseOptions({ slices, innerR: 72 }));
    expect(percent.inside.map(({ text }) => text)).toEqual(['27%', '29%', '25%', '19%']);
    for (const innerR of [0, 40, 80, 110]) {
      const plan = planPieLabels(baseOptions({ slices: inputs([0.53, 0.19, 0.11, 0.1, 0.07]), innerR, content: 'category-percent' }));
      expect(plan.inside.length + plan.outside.length).toBe(5);
    }
  });

  it('shortens a long name rather than its value', () => {
    const slices = inputs([0.6, 0.4]).map((slice) => ({ ...slice, label: 'Human resources and administration' }));
    const label = planPieLabels(baseOptions({ slices, placement: 'outside', cx: 240, area: { x: 0, y: 0, width: 480, height: 300 } })).outside.find(({ index }) => index === 0)!;
    expect(label.text).toMatch(/^Human.*… · 60%$/);
    expect(label.fullText).toBe('Human resources and administration · 60%');
    expect(label.text.length * 7).toBeLessThanOrEqual(label.maxWidth);
  });

  it('puts names above their values where pills would leave little of the pie', () => {
    const slices = inputs([0.58, 0.12, 0.3]).map((slice, i) => ({ ...slice, label: ['Online', 'Phone', 'Store'][i] }));
    const narrow = { slices, content: 'category-percent' as const, innerR: 55, outerR: 92, cx: 100, area: { x: 0, y: 0, width: 200, height: 300 } };
    const plan = planPieLabels(baseOptions(narrow));
    expect(plan.pills).toBe(false);
    expect(plan.outside.map(({ text, below }) => [text, below]).sort()).toEqual([['Online', '58%'], ['Phone', '12%'], ['Store', '30%']]);
    expect(plan.outerR).toBeGreaterThan(45);
    for (const { x, text, align } of plan.outside) {
      const end = align === 'left' ? x + text.length * 7 : x - text.length * 7;
      expect(end).toBeGreaterThanOrEqual(0);
      expect(end).toBeLessThanOrEqual(200);
    }
    const wide = planPieLabels(baseOptions({ ...narrow, cx: 200, area: { x: 0, y: 0, width: 400, height: 300 } }));
    expect(wide.pills).toBe(true);
    expect(wide.outside.some(({ below }) => below !== undefined)).toBe(false);
  });

  it('gives a pie its full size when no label fits beside it', () => {
    const plan = planPieLabels(baseOptions({ content: 'category-value', formatValue: () => '1,234,567,890', innerR: 60, outerR: 60, cx: 70, cy: 70, area: { x: 0, y: 0, width: 140, height: 140 } }));
    expect(plan.outside).toEqual([]);
    expect(plan.outerR).toBe(60);
  });

  it('drops labels below minShare', () => {
    const plan = planPieLabels(
      baseOptions({ slices: inputs([0.6, 0.39, 0.005, 0.005]), placement: 'outside', minShare: 0.01 }),
    );
    const labelled = new Set([...plan.inside, ...plan.outside].map((l) => l.index));
    expect(labelled.has(2)).toBe(false);
    expect(labelled.has(3)).toBe(false);
    expect(labelled.size).toBe(2);
  });

  it('honours the content selector', () => {
    const plan = planPieLabels(baseOptions({ placement: 'outside', content: 'category' }));
    expect(plan.outside.every((o) => /^S\d$/.test(o.text))).toBe(true);
  });

  it('drops least-significant callouts when a side cannot fit every row', () => {
    const opt = baseOptions({
      slices: inputs(Array.from({ length: 24 }, () => 1 / 24)),
      placement: 'outside',
      area: { x: 0, y: 0, width: 220, height: 96 },
      cx: 110,
      cy: 48,
      outerR: 42,
      lineHeight: 16,
      minShare: 0,
    });
    const plan = planPieLabels(opt);
    expect(plan.outside.length).toBeLessThan(24);
    for (const side of ['left', 'right'] as const) {
      const ys = plan.outside
        .filter((o) => o.side === side)
        .map((o) => o.y)
        .sort((a, b) => a - b);
      for (let i = 1; i < ys.length; i += 1) {
        expect(ys[i] - ys[i - 1]).toBeGreaterThanOrEqual(opt.lineHeight - 1e-6);
      }
    }
  });
});
