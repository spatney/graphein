// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { drawOverlay } from './draw';
import { buildCartesianModel } from '../runtime/cartesian';
import { dashboardStressCases } from '../runtime/dashboardStress.fixtures';
import { stressContext } from '../runtime/stress.context';
import { LabelLedger, labelsOverlap } from '../render/labelLedger';
import type { Surface } from '../render/surface';
import type { BarSpec, LineSpec } from '../spec/types';
import { resolveTheme } from '../theme';

const fixture = dashboardStressCases().find((value) => value.id === 'thirteen-view-kpi-first-many')!;
const source = fixture.spec.views.find((view) => view.id === 'trend-a')!.spec as LineSpec;

describe('flat axis labels and title bands', () => {
  it.each(['left', 'right'] as const)('keeps formatted endpoint labels out of the %s legend without changing scales', (position) => {
    const spec: LineSpec = {
      ...source, data: fixture.spec.data!,
      encoding: { ...source.encoding, x: { ...source.encoding.x, format: '%b %Y' } },
      legend: { position },
      // Labels at the exact ends of the data are the ones that could reach into the legend.
      axes: { x: { tickValues: [0, 6, 11].map((month) => new Date(2024, month, 1).getTime()) } },
    };
    const model = buildCartesianModel(spec, resolveTheme('dark'), { width: 380, height: 460 });
    const ticks = model.xTicks.map((tick) => ({ ...tick }));
    const plot = { ...model.plot };
    const positions = spec.data.map((row) => [model.x.pixel(row.month), model.y.pixel(row.sales)]);
    const probe = stressContext(380, 460);
    const labels = new LabelLedger();
    drawOverlay({ headless: true, marks: { ctx: probe.ctx }, labels } as unknown as Surface, model);
    const legend = labels.records.filter((label) => label.role === 'legend');
    const dates = labels.records.filter((label) => label.role === 'axis-label' && label.axis === 'x');
    expect(dates.length).toBeGreaterThan(0);
    expect(legend.some((label) => label.text.includes('more'))).toBe(true);
    for (const date of dates) {
      expect(date.angle).toBe(0);
      for (const entry of legend) expect(labelsOverlap(date, entry, 0.5), `${date.text}/${entry.text}`).toBe(false);
    }
    expect(dates.some((label) => label.fullText === ticks[ticks.length - 1].label)).toBe(true);
    expect(model.xTicks).toEqual(ticks);
    expect(model.plot).toEqual(plot);
    expect(spec.data.map((row) => [model.x.pixel(row.month), model.y.pixel(row.sales)])).toEqual(positions);
    expect(model.spec.encoding.x.format).toBe('%b %Y');
  });

  it.each(['bottom', 'left'] as const)('places axis titles beside, not inside, the reserved %s legend', (position) => {
    const spec: LineSpec = {
      ...source, data: fixture.spec.data!, legend: { position },
      axes: { x: { title: 'Month' }, y: { title: 'Sales' } },
    };
    const model = buildCartesianModel(spec, resolveTheme('light'), { width: 460, height: 360 });
    const probe = stressContext(460, 360);
    const labels = new LabelLedger();
    drawOverlay({ headless: true, marks: { ctx: probe.ctx }, labels } as unknown as Surface, model);
    const titles = labels.records.filter((label) => label.role === 'axis-title');
    expect(titles.map((label) => label.fullText)).toEqual(expect.arrayContaining(['Month', 'Sales']));
    for (const title of titles) {
      for (const other of labels.records.filter((label) => label.role === 'legend' || label.role === 'axis-label')) {
        expect(labelsOverlap(title, other, 0.5), `${title.text}/${other.text}`).toBe(false);
      }
    }
    expect(probe.invalidGeometry).toEqual([]);
  });

  it.each(['vertical', 'horizontal'] as const)('starts %s axis titles from the padding, not the canvas edge', (orientation) => {
    const spec: BarSpec = {
      type: 'bar', orientation, data: [{ team: 'A', tickets: 12 }, { team: 'B', tickets: 30 }],
      encoding: { x: { field: 'team', title: 'Team' }, y: { field: 'tickets', title: 'Tickets' } },
      padding: { left: 40, bottom: 30 },
    };
    const model = buildCartesianModel(spec, resolveTheme('light'), { width: 460, height: 360 });
    const labels = new LabelLedger();
    drawOverlay({ headless: true, marks: { ctx: stressContext(460, 360).ctx }, labels } as unknown as Surface, model);
    const [bottom, left] = [0, -90].map((angle) => labels.records.find((label) => label.role === 'axis-title' && label.angle === angle)!.box);
    expect(left.x).toBeGreaterThanOrEqual(40 - left.height);
    expect(left.x + left.width / 2).toBeGreaterThan(40);
    expect(bottom.y + bottom.height).toBeLessThanOrEqual(360 - 30 + 1);
  });
});
