// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { contrastRatio, parseColor } from '../color';
import { buildCartesianInteraction } from '../interaction';
import { buildCartesianModel } from '../runtime/cartesian';
import { renderToSVG } from '../runtime/export';
import type { BarSpec, ScatterSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import { layoutBars } from './bar';
import { layoutScatter } from './scatter';

const rows = Array.from({ length: 11 }, (_, i) => ({ x: i, y: i % 4, heat: i * 10 }));
const scatter = (extra: Partial<ScatterSpec> = {}, data: ScatterSpec['data'] = rows): ScatterSpec => ({
  type: 'scatter', data, encoding: { x: { field: 'x' }, y: { field: 'y' }, color: { field: 'heat', title: 'Heat', format: '.0f' } }, ...extra,
});
const modelOf = (spec: ScatterSpec | BarSpec) => buildCartesianModel(spec, resolveTheme(spec.theme), { width: 480, height: 320 });
const colors = (spec: ScatterSpec) => layoutScatter(modelOf(spec)).points.map((point) => point.color);
const against = (color: string, background: string) => contrastRatio(parseColor(color)!, parseColor(background)!);

describe('a numeric color field', () => {
  it('shades points along a ramp instead of splitting them into series', () => {
    const model = modelOf(scatter());
    expect(model.series).toHaveLength(1);
    const shades = colors(scatter());
    expect(new Set(shades).size).toBe(rows.length);
    const contrast = shades.map((color) => against(color, '#ffffff'));
    expect(contrast).toEqual([...contrast].sort((a, b) => a - b));
  });

  it.each([
    ['teal', 'light'], ['teal', 'dark'], ['viridis', 'light'], ['viridis', 'dark'], ['redblue', 'light'], ['redblue', 'dark'],
  ] as const)('keeps every shade of %s visible on a %s plot', (scheme, theme) => {
    const background = resolveTheme(theme).color.background;
    for (const color of colors(scatter({ scheme, theme }))) expect(against(color, background)).toBeGreaterThan(1.5);
  });

  it('makes higher values stand out more on a dark plot too', () => {
    const { background } = resolveTheme('dark').color;
    const shades = colors(scatter({ theme: 'dark' }));
    expect(against(shades[shades.length - 1], background)).toBeGreaterThan(against(shades[0], background));
  });

  it('keeps the middle of a diverging scheme the quietest, on either plot', () => {
    for (const theme of ['light', 'dark'] as const) {
      const contrast = colors(scatter({ scheme: 'redblue', theme })).map((color) => against(color, resolveTheme(theme).color.background));
      expect(contrast[5], theme).toBeLessThan(Math.min(contrast[0], contrast[10]));
    }
  });

  it('gives points without a value a neutral color of their own', () => {
    const shades = colors(scatter({}, [...rows, { x: 11, y: 1, heat: null }]));
    expect(shades.slice(0, -1)).toEqual(colors(scatter()));
    expect(shades.slice(0, -1)).not.toContain(shades[shades.length - 1]);
  });

  it('still splits when the field is declared a category, and leaves color to `series` when there is one', () => {
    const { x, y, color } = scatter().encoding;
    expect(modelOf(scatter({ encoding: { x, y, color: { ...color!, type: 'nominal' } } })).series).toHaveLength(rows.length);
    const split = modelOf(scatter({ encoding: { x, y, color, series: { field: 'y' } } }));
    expect(split.measureColors).toBeUndefined();
    expect(split.series).toHaveLength(4);
  });

  it('explains itself in a legend and in the tooltip', () => {
    const { svg } = renderToSVG(scatter(), { width: 480, height: 320 });
    for (const text of ['>Heat<', '>0<', '>100<']) expect(svg).toContain(text);
    expect(renderToSVG(scatter({ legend: false }), { width: 480, height: 320 }).svg).not.toContain('>Heat<');
    const model = modelOf(scatter());
    const [first] = layoutScatter(model).points;
    const hover = buildCartesianInteraction(model)!.hitTest(first.x, first.y)!;
    expect(hover.content.rows[hover.content.rows.length - 1]).toEqual({ label: 'Heat', value: '0', swatch: first.color });
  });

  it('shades bars by a second measure, centered on a diverging scheme\'s midpoint', () => {
    const bars: BarSpec = {
      type: 'bar', scheme: 'redblue',
      data: [{ r: 'a', v: 5, d: -4 }, { r: 'b', v: 7, d: 4 }, { r: 'c', v: 6, d: 0 }],
      encoding: { x: { field: 'r' }, y: { field: 'v' }, color: { field: 'd' } },
    };
    const model = modelOf(bars);
    expect(model.measureColors!.ramp.domain).toEqual([-4, 4]);
    const [down, up, even] = layoutBars(model)!.marks.map((mark) => parseColor(mark.color)!);
    expect(down.r).toBeGreaterThan(down.b);
    expect(up.b).toBeGreaterThan(up.r);
    expect(Math.abs(even.r - even.b)).toBeLessThan(25);
  });
});
