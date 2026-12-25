import { describe, expect, it } from 'vitest';
import type { RadarSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import { parseColor, rgbaToCss } from '../color';
import { buildRadarModel, formatRadarValue, niceStepAtLeast, radarDomain, radarFraction, radarLevels } from './radar';

const tokens = resolveTheme('light');

const radar = (data: Array<Record<string, unknown>>, over: Partial<RadarSpec> = {}): RadarSpec => ({
  type: 'radar',
  data,
  encoding: { category: { field: 'axis' }, value: { field: 'score' }, series: { field: 'team' } },
  ...over,
});

const rows = [
  { axis: 'Speed', team: 'A', score: 8 },
  { axis: 'Speed', team: 'B', score: 6 },
  { axis: 'Power', team: 'A', score: 5 },
  { axis: 'Power', team: 'B', score: 9 },
  { axis: 'Range', team: 'A', score: 7 },
  { axis: 'Range', team: 'B', score: 4 },
];

describe('buildRadarModel', () => {
  it('builds spokes in first-seen order and one value slot per spoke for every series', () => {
    const model = buildRadarModel(radar(rows), tokens);
    expect(model.spokes.map((s) => s.label)).toEqual(['Speed', 'Power', 'Range']);
    expect(model.series.map((s) => [s.label, s.values])).toEqual([['A', [8, 5, 7]], ['B', [6, 9, 4]]]);
    expect(model.series.map((s) => s.color)).toEqual(tokens.color.palette.slice(0, 2).map((hex) => rgbaToCss(parseColor(hex)!)));
    expect(model.hasSeries).toBe(true);
    expect(model.representedRows).toBe(6);
    expect(model.finiteCount).toBe(6);
  });

  it('formats Date spokes and series through their channel format', () => {
    const at = (m: number) => new Date(2024, m, 1);
    const dated = radar([{ axis: at(0), team: at(5), score: 1 }, { axis: at(1), team: at(5), score: 2 }], {
      encoding: { category: { field: 'axis', format: '%B' }, value: { field: 'score' }, series: { field: 'team', format: '%Y' } },
    });
    const model = buildRadarModel(dated, tokens);
    expect(model.spokes.map((s) => s.label)).toEqual(['January', 'February']);
    expect(model.series.map((s) => s.label)).toEqual(['2024']);
  });

  it('keeps a series color when a cross-filter removes the ones before it', () => {
    const only = buildRadarModel(radar(rows.filter((row) => row.team === 'B')), tokens, rows);
    expect(only.series[0].color).toBe(buildRadarModel(radar(rows), tokens).series[1].color);
  });

  it('spends no palette color on rows it cannot place', () => {
    const colors = (data: typeof rows) => buildRadarModel(radar(data), tokens).series.map((series) => series.color);
    expect(colors([{ note: 'no category' } as never, ...rows])).toEqual(colors(rows));
  });

  it('keeps the first usable value at a series/spoke and never sums repeats', () => {
    const model = buildRadarModel(radar([...rows, { axis: 'Speed', team: 'A', score: 100 }]), tokens);
    expect(model.series[0].values[0]).toBe(8);
    expect(model.representedRows).toBe(6);
  });

  it('leaves unusable values missing instead of drawing them as zero', () => {
    const model = buildRadarModel(radar([
      ...rows.slice(0, 5),
      { axis: 'Range', team: 'B', score: null },
      { axis: 'Range', team: 'B', score: 'n/a' },
      { note: 'no encoded fields' },
    ]), tokens);
    expect(model.series[1].values[2]).toBeNaN();
    expect(model.series[1].rows[2]).toBeUndefined();
    expect(model.series[1].observed).toBe(2);
    expect(model.spokes).toHaveLength(3);
    expect(model.representedRows).toBe(5);
  });

  it('skips rows without a category and drops series with no usable value', () => {
    const model = buildRadarModel(radar([
      { axis: null, team: 'A', score: 3 },
      { axis: 'Speed', team: 'A', score: 3 },
      { axis: 'Speed', team: 'C', score: 'bad' },
    ]), tokens);
    expect(model.spokes.map((s) => s.key)).toEqual(['Speed']);
    expect(model.series.map((s) => s.key)).toEqual(['A']);
    expect(model.representedRows).toBe(1);
  });

  it('draws a single polygon labeled by the value field without a series channel', () => {
    const model = buildRadarModel({
      type: 'radar',
      data: [{ axis: 'x', score: 1 }, { axis: 'y', score: 2 }],
      encoding: { category: { field: 'axis' }, value: { field: 'score', title: 'Score' } },
    }, tokens);
    expect(model.hasSeries).toBe(false);
    expect(model.series).toHaveLength(1);
    expect(model.series[0].label).toBe('Score');
  });

  it('keeps series colors stable by first-seen order and ignores unusable palette colors', () => {
    const model = buildRadarModel(radar(rows, { palette: ['not-a-color', '#ff0000', '#00ff00'] }), tokens);
    expect(model.series.map((s) => s.color)).toEqual(['rgb(255, 0, 0)', 'rgb(0, 255, 0)']);
    const filtered = buildRadarModel(radar(rows.filter((r) => r.team === 'B'), { palette: ['#ff0000', '#00ff00'] }), tokens);
    expect(filtered.series[0].color).toBe('rgb(255, 0, 0)');
  });

  it('resolves options with their defaults', () => {
    const model = buildRadarModel(radar(rows), tokens);
    expect(model).toMatchObject({ levels: 4, grid: 'polygon', fill: true, points: true, domain: [0, 10] });
    const custom = buildRadarModel(radar(rows, { levels: 5.4, grid: 'circle', fill: false, points: false, format: '.1f' }), tokens);
    expect(custom).toMatchObject({ levels: 5, grid: 'circle', fill: false, points: false, format: '.1f' });
    expect(buildRadarModel(radar(rows, { sketch: true }), tokens).sketch).not.toBeNull();
  });
});

describe('radarDomain', () => {
  it('starts at zero and ends on a readable ring step', () => {
    expect(radarDomain([2, 9], 4)).toEqual({ domain: [0, 10], ringValues: [2.5, 5, 7.5, 10] });
    expect(radarDomain([42, 42], 4).domain).toEqual([0, 60]);
    expect(radarDomain([95], 4).domain).toEqual([0, 100]);
    expect(radarDomain([1.111e10], 4).domain).toEqual([0, 1.2e10]);
    expect(radarDomain([9e-7], 4).ringValues).toEqual([2.5e-7, 5e-7, 7.5e-7, 1e-6]);
  });

  it('floors negative data to a ring and keeps zero on a ring', () => {
    expect(radarDomain([-9, -5], 4)).toEqual({ domain: [-10, 0], ringValues: [-7.5, -5, -2.5, 0] });
    expect(radarDomain([-9, 9], 4)).toEqual({ domain: [-10, 10], ringValues: [-5, 0, 5, 10] });
    expect(radarDomain([-1, 9], 4)).toEqual({ domain: [-3, 9], ringValues: [0, 3, 6, 9] });
  });

  it('honors explicit bounds', () => {
    expect(radarDomain([3, 4], 5, 0, 10)).toEqual({ domain: [0, 10], ringValues: [2, 4, 6, 8, 10] });
    expect(radarDomain([3, 140], 4, undefined, 100).domain).toEqual([0, 100]);
    expect(radarDomain([-30, 40], 4, undefined, 100).domain[0]).toBeLessThanOrEqual(-30);
    expect(radarDomain([12, 18], 4, 10)).toEqual({ domain: [10, 18], ringValues: [12, 14, 16, 18] });
  });

  it('falls back to a unit scale when there is nothing to span', () => {
    expect(radarDomain([], 4).domain).toEqual([0, 1]);
    expect(radarDomain([0, 0], 4).domain).toEqual([0, 1]);
  });
});

describe('radar helpers', () => {
  it('picks readable steps', () => {
    expect([0.24, 2.25, 10.5, 21.75, 2.78e9].map(niceStepAtLeast)).toEqual([0.25, 2.5, 15, 25, 3e9]);
  });

  it('clamps levels into 1..12', () => {
    expect([undefined, 0, 3.6, 40, Number.NaN].map(radarLevels)).toEqual([4, 1, 4, 12, 4]);
  });

  it('maps values to a clamped radius fraction', () => {
    expect(radarFraction(5, [0, 10])).toBe(0.5);
    expect(radarFraction(15, [0, 10])).toBe(1);
    expect(radarFraction(-3, [0, 10])).toBe(0);
    expect(radarFraction(Number.NaN, [0, 10])).toBe(0);
  });

  it('formats values with the format, SI for huge magnitudes, and a dash when missing', () => {
    expect(formatRadarValue(7.25, '.1f')).toBe('7.3');
    expect(formatRadarValue(3e9)).toBe('3B');
    expect(formatRadarValue(1234)).toBe('1,234');
    expect(formatRadarValue(Number.NaN)).toBe('—');
  });
});
