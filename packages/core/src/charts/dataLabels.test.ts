import { describe, expect, it } from 'vitest';
import { renderToSVG } from '../runtime/export';
import { buildCartesianModel, type CartesianChartSpec } from '../runtime/cartesian';
import { resolveTheme } from '../theme';
import type { ChartSpec } from '../spec/types';
import { labelRoom } from './dataLabels';

const regions = ['North', 'South', 'East', 'West'];
const sales = regions.map((region, i) => ({ region, sales: [420_000, 318_000, 505_000, 167_000][i] }));
const byChannel = regions.flatMap((region, i) => [
  { region, channel: 'Web', sales: 60 + i * 5 },
  { region, channel: 'Store', sales: 40 - i * 5 },
]);
const months = Array.from({ length: 12 }, (_, i) => `2024-${String(i + 1).padStart(2, '0')}`);
const teams = ['Alpha', 'Beta', 'Gamma'].flatMap((team, k) => months.map((month, i) => ({ month, team, score: 50 + k * 20 + i })));
const bar = (extra: object): ChartSpec =>
  ({ type: 'bar', data: sales, encoding: { x: { field: 'region' }, y: { field: 'sales' } }, axes: { y: { show: false } }, ...extra }) as ChartSpec;
const lines = (extra: object): ChartSpec =>
  ({
    type: 'line',
    data: teams,
    encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'score' }, series: { field: 'team' } },
    axes: { y: { show: false } },
    ...extra,
  }) as ChartSpec;

interface Text {
  text: string;
  x: number;
  y: number;
}

function drawn(spec: ChartSpec, size = { width: 640, height: 360 }) {
  const { svg, report } = renderToSVG(spec, size);
  const texts: Text[] = [...svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]*>([^<]*)</g)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    text: m[3],
  }));
  return { texts, report, words: texts.map(({ text }) => text) };
}

describe('data labels', () => {
  it('prints each bar value past its end, in the channel format', () => {
    const { texts } = drawn(bar({ labels: true, encoding: { x: { field: 'region' }, y: { field: 'sales', format: '$,.0f' } } }));
    const values = sales.map(({ sales: value }) => texts.find(({ text }) => text === `$${value.toLocaleString('en-US')}`)!);
    expect(values.every(Boolean)).toBe(true);
    // The tallest bar's label is the highest on screen.
    expect(Math.min(...values.map(({ y }) => y))).toBe(values[2].y);
    expect(values[2].y).toBeGreaterThan(0);
  });

  it('draws nothing unless asked to, and can be switched off', () => {
    expect(drawn(bar({})).words).not.toContain('420,000');
    expect(drawn(bar({ labels: { show: false } })).words).not.toContain('420,000');
  });

  it('puts the label of a range beside it when it is too small to hold one', () => {
    const ranges = [{ region: 'North', low: 10, high: 90 }, { region: 'South', low: 40, high: 41 }];
    const spec = (placement?: string) => bar({ data: ranges, orientation: 'horizontal', encoding: { x: { field: 'region' }, y: { field: 'low' }, y2: { field: 'high' } }, labels: { placement } });
    const at = (placement?: string) => ranges.map(({ low, high }) => drawn(spec(placement)).texts.find(({ text }) => text === `${low}\u2013${high}`)?.x);
    const [wide, narrow] = at();
    expect(narrow).toBeGreaterThan(0);
    expect(at('outside')[0]).toBeGreaterThan(wide!);
    expect(at('inside')[1]).toBeUndefined();
  });

  it('shortens crowded values together instead of dropping some', () => {
    const { words } = drawn(bar({ labels: true }), { width: 160, height: 300 });
    expect(words).toEqual(expect.arrayContaining(['420k', '318k', '505k', '167k']));
  });

  it('leaves out labels that cannot fit and says how many', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ region: `R${i}`, sales: 100_000 + i }));
    const { report, texts } = drawn(bar({ data: many, labels: true }), { width: 300, height: 200 });
    const labels = texts.filter(({ text }) => /^100k$/.test(text));
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.length).toBeLessThan(80);
    expect(report.evidence?.labels?.suppressed).toBeGreaterThanOrEqual(80 - labels.length);
    expect(report.diagnostics.map((d) => d.code)).not.toContain('label-collision');
  });

  it('labels stacked segments inside and their totals on top', () => {
    const spec = bar({ data: byChannel, stack: true, encoding: { x: { field: 'region' }, y: { field: 'sales' }, series: { field: 'channel' } } });
    const { texts, words } = drawn({ ...spec, labels: { totals: true } } as ChartSpec);
    expect(words).toEqual(expect.arrayContaining(['60', '40', '65', '35', '70', '30', '75', '25']));
    const total = texts.filter(({ text }) => text === '100');
    expect(total).toHaveLength(4);
    expect(Math.max(...total.map(({ y }) => y))).toBeLessThan(texts.find(({ text }) => text === '40')!.y);
  });

  it('states shares by default on a normalized stack', () => {
    const spec = bar({
      data: byChannel, stack: 'normalize', labels: true,
      encoding: { x: { field: 'region' }, y: { field: 'sales' }, series: { field: 'channel' } },
    });
    expect(drawn(spec).words).toEqual(expect.arrayContaining(['60%', '40%', '75%', '25%']));
  });

  it('names lines at their ends in place of the legend', () => {
    const { texts, words } = drawn(lines({ labels: { points: 'last', content: 'series' } }));
    expect(words.filter((word) => word === 'Alpha')).toHaveLength(1);
    const names = ['Alpha', 'Beta', 'Gamma'].map((name) => texts.find(({ text }) => text === name)!);
    expect(new Set(names.map(({ x }) => Math.round(x))).size).toBeLessThanOrEqual(3);
    // Higher series are named higher up.
    expect(names[0].y).toBeGreaterThan(names[1].y);
    expect(names[1].y).toBeGreaterThan(names[2].y);
    expect(drawn(lines({})).words).toContain('Alpha');
  });

  it('keeps coinciding end labels apart', () => {
    const flat = teams.map((row) => ({ ...row, score: 50 }));
    const { texts, report } = drawn(lines({ data: flat, labels: { points: 'last', content: 'series' } }));
    const ys = ['Alpha', 'Beta', 'Gamma'].map((name) => texts.find(({ text }) => text === name)!.y).sort((a, b) => a - b);
    expect(ys[1] - ys[0]).toBeGreaterThan(8);
    expect(ys[2] - ys[1]).toBeGreaterThan(8);
    expect(report.diagnostics.map((d) => d.code)).not.toContain('label-collision');
  });

  it('labels only the highest and lowest point when asked for extremes', () => {
    const values = [5, 9, 3, 7, 6, 4, 8, 5, 6, 5, 7, 6];
    const data = months.map((month, i) => ({ month, score: values[i] * 111 }));
    const { words } = drawn(lines({ data, encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'score' } }, labels: { points: 'extremes' } }));
    expect(words.filter((word) => /^\d{3}$/.test(word)).sort()).toEqual(['333', '999']);
  });

  it('names scatter points from a label column without being asked twice', () => {
    const data = [{ x: 1, y: 2, city: 'Oslo' }, { x: 5, y: 9, city: 'Lima' }, { x: 9, y: 4, city: 'Cairo' }];
    const spec = { type: 'scatter', data, encoding: { x: { field: 'x' }, y: { field: 'y' }, label: { field: 'city' } } } as ChartSpec;
    expect(drawn(spec).words).toEqual(expect.arrayContaining(['Oslo', 'Lima', 'Cairo']));
    expect(drawn({ ...spec, labels: false } as ChartSpec).words).not.toContain('Oslo');
  });

  it('keeps room for labels past the outermost bars, only as much as they need', () => {
    const horizontal = { ...bar({ labels: true, orientation: 'horizontal' }), encoding: { x: { field: 'region' }, y: { field: 'sales', scale: { domain: [0, 505_000] } } } } as CartesianChartSpec;
    const model = buildCartesianModel(horizontal, resolveTheme('light'), { width: 640, height: 300 });
    const end = model.y.pixel(505_000);
    const room = model.plot.x + model.plot.width - end;
    expect(room).toBeGreaterThan(30);
    expect(room).toBeLessThan(80);
    expect(labelRoom(model, model.plot, () => 0.2)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });
});
