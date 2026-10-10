import type { ChartSpec } from 'graphein';
import type { Story, StoryArgs } from './types';

const story = (s: Story) => s;

const PHONE_SCORES: Record<string, number[]> = {
  'Nova X': [9.1, 8.6, 8.8, 9.4, 6.2, 7.4],
  'Pixelate 8': [7.8, 9.5, 8.4, 8.1, 7.6, 7.9],
  'Lumen Lite': [8.4, 6.8, 7.2, 6.9, 9.3, 8.6],
};
const PHONE_ATTRIBUTES = ['Battery', 'Camera', 'Display', 'Performance', 'Value', 'Durability'];

const SKILLS: Array<[string, number, number]> = [
  ['TypeScript', 82, 90],
  ['Testing', 64, 85],
  ['System design', 58, 80],
  ['Accessibility', 41, 75],
  ['Observability', 70, 80],
  ['Data viz', 76, 85],
  ['Security', 52, 70],
  ['Mentoring', 68, 75],
];

const FLAVOR: Array<[string, number]> = [
  ['Aroma', 4.4],
  ['Acidity', 3.6],
  ['Sweetness', 3.1],
  ['Body', 4.1],
  ['Bitterness', 1.8],
  ['Aftertaste', 3.9],
  ['Balance', 4.2],
  ['Fruitiness', 2.7],
];

/** Radar stories. */
export const radarStories: Story[] = [
  story({
    id: 'radar-phone-comparison',
    group: 'Radar',
    title: 'Radar — Product Comparison',
    blurb: 'One polygon per phone across six review scores: strengths and trade-offs read as shape at a glance.',
    tags: ['comparison', 'series', 'scores'],
    spec: (): ChartSpec => ({
      type: 'radar',
      title: { text: 'Flagship phones compared', subtitle: 'Review scores out of 10' },
      data: Object.entries(PHONE_SCORES).flatMap(([phone, scores]) =>
        PHONE_ATTRIBUTES.map((attribute, i) => ({ attribute, phone, score: scores[i] })),
      ),
      encoding: {
        category: { field: 'attribute' },
        value: { field: 'score', title: 'Score' },
        series: { field: 'phone' },
      },
      max: 10,
      levels: 5,
      format: '.1f',
    }),
  }),
  story({
    id: 'radar-team-skills',
    group: 'Radar',
    title: 'Radar — Team Skills vs Target',
    blurb: 'A circular grid compares the team’s current proficiency with its target profile across eight skills.',
    tags: ['profile', 'target', 'circle-grid'],
    spec: (): ChartSpec => ({
      type: 'radar',
      title: { text: 'Platform team skills', subtitle: 'Self-assessed proficiency vs. next-quarter target (%)' },
      data: SKILLS.flatMap(([skill, current, target]) => [
        { skill, profile: 'Current', level: current },
        { skill, profile: 'Target', level: target },
      ]),
      encoding: {
        category: { field: 'skill' },
        value: { field: 'level', title: 'Proficiency' },
        series: { field: 'profile' },
      },
      max: 100,
      grid: 'circle',
      palette: ['#6366f1', '#f59e0b'],
      format: ',.0f',
    }),
  }),
  story({
    id: 'radar-flavor-profile',
    group: 'Radar',
    title: 'Radar — Single Profile',
    blurb: 'Without a series channel the radar draws one profile — here a cupping score sheet — with tunable grid, rings, wash and markers.',
    tags: ['profile', 'single-series', 'controls'],
    controls: [
      { id: 'grid', kind: 'select', label: 'Grid', options: [{ value: 'polygon' }, { value: 'circle' }], default: 'polygon' },
      { id: 'levels', kind: 'range', label: 'Rings', min: 2, max: 8, step: 1, default: 5 },
      { id: 'fill', kind: 'toggle', label: 'Fill', default: true },
      { id: 'points', kind: 'toggle', label: 'Points', default: true },
    ],
    spec: (args: StoryArgs = {}): ChartSpec => ({
      type: 'radar',
      title: { text: 'Ethiopia Yirgacheffe — cupping notes', subtitle: 'Intensity, 0–5' },
      data: FLAVOR.map(([note, intensity]) => ({ note, intensity })),
      encoding: {
        category: { field: 'note' },
        value: { field: 'intensity', title: 'Intensity' },
      },
      max: 5,
      levels: Number(args.levels ?? 5),
      grid: args.grid === 'circle' ? 'circle' : 'polygon',
      fill: args.fill !== false,
      points: args.points !== false,
      palette: ['#14b8a6'],
      format: '.1f',
    }),
  }),
];
