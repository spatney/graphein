// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { render } from '../runtime/render';
import { applyFacetState, buildFacetModels, drawFacet, facetInteraction, type FacetLayout } from '../runtime/facet';
import { allCharts } from '../charts';
import { renderToContext } from '../runtime/headless';
import { resolveTheme } from '../theme';
import type { ChartSpec, LineSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { EvidenceLedger } from '../render/evidence';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { createSelectionStore } from './store';
import type { InteractionModel } from './types';

const SIZE = { width: 640, height: 400 };
const tokens = resolveTheme('light');

const line = (extra: Partial<LineSpec> = {}): LineSpec => ({
  type: 'line',
  data: ['North', 'South', 'West'].flatMap((region, r) =>
    ['web', 'store'].flatMap((channel, c) =>
      ['Jan', 'Feb', 'Mar'].map((month, m) => ({ region, channel, month, sales: 10 + r * 20 + c * 5 + m })),
    ),
  ),
  encoding: { x: { field: 'month' }, y: { field: 'sales' }, series: { field: 'channel' } },
  facet: { field: 'region', columns: 3 },
  ...extra,
});

function facet(spec: ChartSpec): { layout: FacetLayout; interaction: InteractionModel } {
  const layout = buildFacetModels(spec, tokens, SIZE)!;
  const surface = {
    headless: true, ...SIZE, dpr: 1, marks: { ctx: createCanvasStub().ctx }, labels: new LabelLedger(), evidence: new EvidenceLedger(),
  } as unknown as Surface;
  drawFacet(surface, spec, layout, tokens, allCharts);
  return { layout, interaction: facetInteraction(layout, allCharts) };
}

/** Where a panel plots a value. */
function at(layout: FacetLayout, panel: number, x: unknown, y: number): [number, number] {
  const { model } = layout.panels[panel];
  return [model.x.pixel(x)!, model.y.pixel(y)];
}

/** The x of every full-height vertical line a hover strokes. */
function verticals(draw: (ctx: CanvasRenderingContext2D) => void): number[] {
  const { ctx, calls } = createCanvasStub();
  draw(ctx);
  const lines = calls.filter(({ name }) => name === 'moveTo' || name === 'lineTo');
  return lines.flatMap(({ name, args }, i) => (name === 'moveTo' && lines[i + 1]?.args[0] === args[0] ? [args[0] as number] : []));
}

beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
  globalThis.__GRAPHEIN_DISABLE_ANIM = true;
});
afterAll(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = undefined;
  restoreCanvasStub();
});
afterEach(() => document.body.replaceChildren());

describe('facet interaction', () => {
  it('answers with the panel under the pointer and echoes the crosshair in the others', () => {
    const { layout, interaction } = facet(line());
    const hover = interaction.hitTest(...at(layout, 1, 'Feb', 31))!;
    expect(hover.content.title).toBe('South · Feb');
    expect(hover.content.rows.map((row) => `${row.label} ${row.value}`)).toEqual(['web 31', 'store 36']);

    const expected = [1, 0, 2].map((panel) => Math.round(at(layout, panel, 'Feb', 0)[0]) + 0.5);
    expect(verticals((ctx) => hover.draw!(ctx))).toEqual(expected);
  });

  it('keeps the echoed crosshair in step while it glides, and does not glide between panels', () => {
    const { layout, interaction } = facet(line());
    const [jan, mar] = ['Jan', 'Mar'].map((month) => interaction.hitTest(...at(layout, 0, month, 10))!);
    verticals((ctx) => jan.paint!(ctx, { focus: 1, glide: 1 }));
    const [own, ...echoes] = verticals((ctx) => mar.paint!(ctx, { focus: 1, glide: 0.5, from: jan }));
    const midway = (panel: number): number => Math.round(at(layout, panel, 'Feb', 0)[0]) + 0.5;
    expect([own, ...echoes]).toEqual([midway(0), midway(1), midway(2)]);

    const other = interaction.hitTest(...at(layout, 2, 'Jan', 50))!;
    expect(verticals((ctx) => other.paint!(ctx, { focus: 1, glide: 0.5, from: mar }))).not.toContain(midway(2));
  });

  it('picks the mark together with its panel, once', () => {
    const quarters = [new Date(2024, 0, 1), new Date(2024, 3, 1)];
    const data = quarters.flatMap((quarter) => ['A', 'B'].map((team, i) => ({ quarter, team, n: i + 2 })));
    const spec = { type: 'bar', data, encoding: { x: { field: 'team' }, y: { field: 'n' } }, facet: { field: 'quarter' } } as ChartSpec;
    const byQuarter = facet(spec);
    expect(byQuarter.interaction.pick!(...at(byQuarter.layout, 1, 'B', 1))).toEqual({
      kind: 'point', fields: ['team', 'quarter'], tuples: [['B', quarters[1]]],
    });

    const byChannel = facet(line({ facet: { field: 'channel' } }));
    const picked = byChannel.interaction.pick!(...at(byChannel.layout, 0, 'Jan', 15));
    expect(picked).toEqual({ kind: 'point', fields: ['month', 'channel'], tuples: [['Jan', 'store']] });
  });

  it('selects, highlights and filters by legend like a single chart', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const spec = line({
      dimensions: { ...SIZE, autoResize: false },
      params: [{ name: 'picked', select: { type: 'point' } }],
      highlight: { param: 'picked' },
      legend: { interactive: true, param: 'shown' },
    });
    const { layout } = facet(spec);
    const chart = render(host, spec);
    const click = ([clientX, clientY]: [number, number]): void => {
      chart.surface.root.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY }));
    };
    try {
      click(at(layout, 2, 'Mar', 52));
      expect(chart.getSelection('picked')).toEqual({
        kind: 'point', fields: ['month', 'channel', 'region'], tuples: [['Mar', 'web', 'West']],
      });
      expect(chart.report().evidence?.colors.samples.some((sample) => sample.intentionalDim)).toBe(true);

      const lines = (): number | undefined => chart.report().evidence?.marks.byKind['line-run']?.drawn;
      expect(lines()).toBe(6);
      const { rect } = layout.header.legendHits![1];
      click([rect.x + rect.width / 2, rect.y + rect.height / 2]);
      expect(chart.getSelection('shown')).toEqual({ kind: 'set', field: 'channel', values: ['web'] });
      expect(lines()).toBe(3);

      const store = createSelectionStore();
      store.set('shown', { kind: 'set', field: 'channel', values: ['web'] });
      store.set('picked', { kind: 'point', fields: ['region'], tuples: [['West']] });
      const report = renderToContext({ marks: createCanvasStub().ctx, ...SIZE, store }, spec);
      expect(report.evidence?.marks.byKind['line-run']?.drawn).toBe(3);
      expect(report.evidence?.colors.samples.some((sample) => sample.intentionalDim)).toBe(true);
    } finally {
      chart.destroy();
    }
  });

  it('hides only the series switched off when a panel has nothing else', () => {
    const spec = line({ legend: { interactive: true }, data: line().data!.filter((row) => row.region !== 'West' || row.channel === 'store') });
    const layout = buildFacetModels(spec, tokens, SIZE)!;
    const store = createSelectionStore();
    store.set('channel', { kind: 'set', field: 'channel', values: ['web'] });
    applyFacetState(layout, null, store);
    expect(layout.panels.map((panel) => panel.model.series.map((s) => s.key))).toEqual([['web'], ['web'], []]);
  });

  it('gives every box plot panel its quartiles', () => {
    const data = ['Q1', 'Q2'].flatMap((quarter, q) => [1, 2, 3, 4, 5].map((n) => ({ quarter, team: 'A', n: n + q * 10 })));
    const spec = { type: 'box', data, encoding: { x: { field: 'team' }, y: { field: 'n' } }, facet: { field: 'quarter' } } as ChartSpec;
    const { layout, interaction } = facet(spec);
    const hover = interaction.hitTest(...at(layout, 1, 'A', 13))!;
    expect(hover.content.title).toBe('Q2 · A');
    expect(hover.content.rows.find((row) => row.label === 'Median')?.value).toBe('13');
  });
});
