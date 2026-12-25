// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EvidenceLedger } from '../render/evidence';
import { LabelLedger } from '../render/labelLedger';
import type { Surface } from '../render/surface';
import { renderToContext } from '../runtime/headless';
import type { ChartSpec } from '../spec/types';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { resolveTheme } from '../theme';
import { customRenderers } from './index';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const SIZE = { width: 640, height: 400 };
const data = [
  { name: 'A', line: 'x', region: 'north', day: '2024-01-01', value: 30 },
  { name: 'B', line: 'x', region: 'south', day: '2024-01-02', value: 20 },
  { name: 'C', line: 'y', region: 'north', day: '2024-01-03', value: 10 },
];
const name = { field: 'name' };
const value = { field: 'value' };

/** The same three rows as every chart type this file covers. */
const SPECS = {
  pie: { type: 'pie', data, encoding: { theta: value, color: name } },
  funnel: { type: 'funnel', data, encoding: { stage: name, value } },
  treemap: { type: 'treemap', data, encoding: { category: name, value } },
  waterfall: { type: 'waterfall', data, encoding: { stage: name, value } },
  heatmap: { type: 'heatmap', data, encoding: { x: name, y: { field: 'line' }, color: value } },
  calendarHeatmap: { type: 'calendarHeatmap', data, encoding: { date: { field: 'day' }, color: value } },
  histogram: { type: 'histogram', data, encoding: { x: value } },
  combo: { type: 'combo', data, encoding: { x: name }, layers: [{ mark: 'bar', encoding: { y: value } }, { mark: 'line', encoding: { y: value } }] },
  box: { type: 'box', data, encoding: { x: name, y: value } },
  violin: { type: 'violin', data, encoding: { x: name, y: value } },
  kpi: { type: 'kpi', value: 42, label: 'Orders' },
  gauge: { type: 'gauge', value: 42, max: 100, label: 'Orders' },
  bullet: { type: 'bullet', value: 42, max: 100, label: 'Orders' },
} satisfies Record<string, ChartSpec>;
type Type = keyof typeof SPECS;

const render = (spec: ChartSpec) =>
  renderToContext({ marks: createCanvasStub({ ...SIZE, measure: (text) => String(text).length * 6 }).ctx, ...SIZE }, spec);

/** Draw with real ledgers and return everything the renderer placed. */
function draw(spec: ChartSpec) {
  const tokens = resolveTheme('light');
  const { ctx } = createCanvasStub({ ...SIZE, measure: (text) => String(text).length * 6 });
  const labels = new LabelLedger();
  const evidence = new EvidenceLedger();
  evidence.reset(SIZE, data.length, tokens.color.background);
  const surface = { headless: true, ...SIZE, marks: { ctx }, labels, evidence } as unknown as Surface;
  const model = customRenderers[spec.type]!(surface, spec, tokens, SIZE);
  return { model, texts: labels.records.map((label) => label.fullText), boxes: labels.records.map((label) => label.box), bounds: evidence.snapshot().geometry.bounds };
}

const colorsOf = (spec: ChartSpec) => render(spec).evidence!.colors.samples.map((paint) => paint.color);

describe('options every chart here shares', () => {
  it.each<Type>(['pie', 'funnel', 'treemap', 'waterfall', 'heatmap', 'calendarHeatmap', 'histogram', 'combo', 'box', 'violin'])(
    '%s lights the marks of a highlight on a column it does not encode', (type) => {
      const { colors } = render({
        ...SPECS[type],
        params: [{ name: 'pick', select: { type: 'point' }, value: { kind: 'set', field: 'region', values: ['north'] } }],
        highlight: { param: 'pick' },
      } as ChartSpec).evidence!;
      expect(colors.samples.some((paint) => paint.intentionalDim)).toBe(true);
      expect(colors.samples.some((paint) => !paint.intentionalDim)).toBe(true);
    });

  it.each<Type>(['pie', 'funnel', 'treemap', 'waterfall', 'heatmap', 'calendarHeatmap', 'histogram', 'combo'])(
    '%s stays clickable with its tooltip off', (type) => {
      expect(draw({ ...SPECS[type], tooltip: false } as ChartSpec).model?.pick).toBeTypeOf('function');
    });

  it.each<Type>(['pie', 'funnel', 'treemap', 'heatmap', 'calendarHeatmap', 'kpi', 'gauge', 'bullet'])(
    '%s keeps everything it draws inside the padding', (type) => {
      const { boxes, bounds } = draw({ ...SPECS[type], title: 'Orders', padding: { top: 40, right: 60, bottom: 30, left: 50 } } as ChartSpec);
      for (const box of bounds ? [...boxes, bounds] : boxes) {
        expect(box.x).toBeGreaterThanOrEqual(50 - 1);
        expect(box.y).toBeGreaterThanOrEqual(40 - 1);
        expect(box.x + box.width).toBeLessThanOrEqual(640 - 60 + 1);
        expect(box.y + box.height).toBeLessThanOrEqual(400 - 30 + 1);
      }
      expect(boxes.length).toBeGreaterThan(0);
    });

  it.each<Type>(['pie', 'combo', 'histogram'])('%s prints its legend title', (type) => {
    const series = { field: 'region' };
    const specs = {
      pie: SPECS.pie,
      combo: SPECS.combo,
      histogram: { ...SPECS.histogram, encoding: { x: value, series } },
    } as Record<string, ChartSpec>;
    expect(draw({ ...specs[type], legend: { position: 'top', title: 'Split by' } } as ChartSpec).texts).toContain('Split by');
  });

  it.each<Type>(['pie', 'funnel', 'treemap', 'histogram', 'combo', 'box', 'violin', 'gauge', 'bullet'])(
    '%s takes its colors from the palette', (type) => {
      expect(colorsOf({ ...SPECS[type], palette: ['#aa0000', '#00aa00', '#0000aa'] } as ChartSpec).join(' ')).toMatch(/170, 0, 0|#aa0000/);
    });

  it.each<Type>(['pie', 'funnel', 'treemap'])('%s keeps a category\'s color when a filter removes the others', (type) => {
    const [, second] = colorsOf(SPECS[type]);
    expect(colorsOf({ ...SPECS[type], filter: [{ field: 'name', equals: 'B' }] } as ChartSpec)).toEqual([second]);
  });

  it.each<Type>(['pie', 'funnel', 'treemap', 'waterfall', 'heatmap'])('%s formats Date categories', (type) => {
    const months = data.map((row, i) => ({ ...row, name: new Date(2024, i, 1) }));
    const channel = { pie: 'color', funnel: 'stage', treemap: 'category', waterfall: 'stage', heatmap: 'x' }[type as string]!;
    const { encoding } = SPECS[type] as { encoding: Record<string, object> };
    const spec = { ...SPECS[type], data: months, encoding: { ...encoding, [channel]: { field: 'name', format: '%b %Y' } } } as ChartSpec;
    expect(draw(spec).texts).toEqual(expect.arrayContaining(['Jan 2024', 'Feb 2024', 'Mar 2024']));
  });
});
