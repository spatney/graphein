/** The spec at the top of the gallery: real JSON in which some values can be changed by clicking them. */
import type { ChartSpec } from 'graphein';

export interface HeroState {
  type: 'bar' | 'line' | 'area' | 'radar';
  stack: false | true | 'normalize';
  sort: 'none' | 'descending' | 'ascending';
  curve: 'linear' | 'monotone' | 'step';
  points: boolean;
  grid: 'polygon' | 'circle';
  fill: boolean;
  labels: boolean;
  theme: 'light' | 'dark';
  sketch: boolean;
}

export const FIRST: HeroState = {
  type: 'bar',
  stack: true,
  sort: 'none',
  curve: 'linear',
  points: true,
  grid: 'polygon',
  fill: true,
  labels: false,
  theme: 'light',
  sketch: false,
};

/** What each click moves on to. The order goes from the plainest choice to the most surprising. */
const CHOICES: { [K in keyof HeroState]: readonly HeroState[K][] } = {
  type: ['bar', 'line', 'area', 'radar'],
  stack: [true, 'normalize', false],
  sort: ['none', 'descending', 'ascending'],
  curve: ['linear', 'monotone', 'step'],
  points: [true, false],
  grid: ['polygon', 'circle'],
  fill: [true, false],
  labels: [false, true],
  theme: ['light', 'dark'],
  sketch: [false, true],
};

export function following<K extends keyof HeroState>(key: K, value: HeroState[K]): HeroState[K] {
  const choices = CHOICES[key];
  return choices[(choices.indexOf(value) + 1) % choices.length];
}

/** The options each type has. Every type gets five, so the spec never changes height. */
const OPTIONS: Record<HeroState['type'], (keyof HeroState)[]> = {
  bar: ['stack', 'sort', 'labels', 'theme', 'sketch'],
  line: ['curve', 'points', 'labels', 'theme', 'sketch'],
  area: ['stack', 'curve', 'labels', 'theme', 'sketch'],
  radar: ['grid', 'fill', 'points', 'theme', 'sketch'],
};

const CHANNELS = (type: HeroState['type']): [string, string][] =>
  type === 'radar'
    ? [['category', 'month'], ['value', 'orders'], ['series', 'item']]
    : [['x', 'month'], ['y', 'orders'], ['series', 'item']];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ORDERS: Record<string, number[]> = {
  Coffee: [420, 405, 372, 318, 262, 214, 190, 196, 258, 330, 388, 432],
  'Iced drinks': [62, 70, 104, 168, 246, 338, 402, 386, 268, 150, 88, 66],
  Pastries: [210, 204, 215, 222, 236, 241, 228, 232, 240, 238, 246, 288],
};

const data = MONTHS.flatMap((month, i) => Object.entries(ORDERS).map(([item, orders]) => ({ month, item, orders: orders[i] })));

export function heroSpec(state: HeroState): ChartSpec {
  const options = Object.fromEntries(OPTIONS[state.type].map((key) => [key, state[key]]));
  const encoding = Object.fromEntries(CHANNELS(state.type).map(([channel, field]) => [channel, { field }]));
  return { type: state.type, data, encoding, ...options } as unknown as ChartSpec;
}

/** A line of the JSON: text, and at most one value that can be changed. */
interface HeroLine {
  before: string;
  key?: keyof HeroState;
  after?: string;
}

export function heroLines(state: HeroState): HeroLine[] {
  const channels = CHANNELS(state.type);
  const options = OPTIONS[state.type];
  return [
    { before: '{' },
    { before: '  "type": ', key: 'type', after: ',' },
    { before: `  "data": [ …${data.length} rows ],` },
    { before: '  "encoding": {' },
    ...channels.map(([channel, field], i) => ({ before: `    "${channel}": { "field": "${field}" }${i < channels.length - 1 ? ',' : ''}` })),
    { before: '  },' },
    ...options.map((key, i) => ({ before: `  "${key}": `, key, after: i < options.length - 1 ? ',' : '' })),
    { before: '}' },
  ];
}
