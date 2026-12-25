import { describe, expect, it } from 'vitest';
import type { ChartSpec } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { resolveTheme } from '../theme';
import { paletteFor } from './categories';
import { renderToContext } from './headless';
import { stressContext } from './stress.context';

/** The colors a chart fills and strokes with, as hex. */
function inks(spec: ChartSpec): Set<string> {
  const { ctx } = stressContext(520, 340);
  const colors = new Set<string>();
  const hex = (color: string): string => {
    const [r, g, b] = (/rgba?\(([\d.]+), ?([\d.]+), ?([\d.]+)/.exec(color)?.slice(1) ?? []).map(Number);
    return r === undefined ? color : `#${[r, g, b].map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
  };
  const recorder = new Proxy(ctx as unknown as Record<PropertyKey, unknown>, {
    get: (target, key) => (typeof target[key] === 'function' ? (target[key] as () => void).bind(target) : target[key]),
    set: (target, key, value) => {
      if ((key === 'fillStyle' || key === 'strokeStyle') && typeof value === 'string') colors.add(hex(value));
      target[key] = value;
      return true;
    },
  });
  renderToContext({ marks: recorder as unknown as CanvasRenderingContext2D, width: 520, height: 340 }, spec);
  return colors;
}

const tokens = resolveTheme('light');
const rows = [
  { team: 'Won', half: 'H1', n: 4, m: 2, day: '2024-01-01', end: '2024-02-01', to: 'Paid' }, { team: 'Lost', half: 'H1', n: 3, m: 5, day: '2024-01-10', end: '2024-02-10', to: 'Gone' },
  { team: 'Won', half: 'H2', n: 6, m: 3, day: '2024-03-01', end: '2024-04-01', to: 'Paid' }, { team: 'Lost', half: 'H2', n: 2, m: 6, day: '2024-03-10', end: '2024-04-10', to: 'Gone' },
];
const team = { field: 'team' };
const half = { field: 'half' };
const n = { field: 'n' };
const m = { field: 'm' };

const CHARTS: Record<string, Record<string, unknown>> = {
  line: { encoding: { x: half, y: n, series: team } },
  area: { encoding: { x: half, y: n, series: team }, stack: true },
  bar: { encoding: { x: half, y: n, color: team } },
  scatter: { encoding: { x: n, y: m, color: team } },
  box: { encoding: { x: half, y: n, series: team } },
  histogram: { encoding: { x: n, series: team } },
  pie: { encoding: { theta: n, color: team } },
  funnel: { encoding: { stage: team, value: n } },
  sankey: { encoding: { source: team, target: { field: 'to' }, value: n } },
  treemap: { encoding: { category: half, value: n, group: team } },
  slope: { encoding: { x: half, y: n, series: team } },
  dumbbell: { encoding: { category: half, value: n, group: team } },
  radar: { encoding: { category: half, value: n, series: team } },
  gantt: { encoding: { task: half, start: { field: 'day' }, end: { field: 'end' }, group: team } },
  sunburst: { levels: ['team', 'half'], encoding: { value: n } },
  radialBar: { encoding: { category: team, value: n } },
  bubbleMap: { encoding: { longitude: n, latitude: m, color: team } },
  network: { encoding: { source: team, target: { field: 'to' }, group: team } },
  combo: { encoding: { x: half }, layers: [{ mark: 'bar', name: 'Won', encoding: { y: { ...n, aggregate: 'sum' } } }, { mark: 'line', name: 'Lost', encoding: { y: { ...m, aggregate: 'sum' } } }] },
};

describe('a palette with a color per value', () => {
  it.each(Object.entries(CHARTS))('colors a %s by name, whatever the order', (type, chart) => {
    const spec = { type, data: rows, palette: { Lost: '#aa1122', Won: '#118833', Paid: '#118833', Gone: '#aa1122' }, animation: false, ...chart } as unknown as ChartSpec;
    expect(validateSpec(spec).errors).toEqual([]);
    const drawn = inks(spec);
    expect([...drawn]).toEqual(expect.arrayContaining(['#aa1122', '#118833']));
    // The theme's first color is what either would have had.
    expect(drawn.has(tokens.color.palette[0])).toBe(false);
  });

  it('gives values it leaves out the theme colors it does not use', () => {
    const [first, second] = tokens.color.palette;
    expect(paletteFor({ b: first }, tokens, ['a', 'b', 'c'])).toEqual([expect.any(String), first, expect.any(String)]);
    const [a, , c] = paletteFor({ b: first }, tokens, ['a', 'b', 'c']);
    expect(new Set([a, c, first]).size).toBe(3);
    expect(paletteFor(['#111', '#222'], tokens, ['a'])).toEqual(['#111', '#222']);
    expect(paletteFor(undefined, tokens, ['a', 'b']).slice(0, 2)).toEqual([first, second]);
  });
});