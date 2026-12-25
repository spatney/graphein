import type { AnySpec } from 'graphein';
import { barStories } from './bar';
import { candlestickStories } from './candlestick';
import { comboStories } from './combo';
import { distributionStories } from './distribution';
import { flowStories } from './flow';
import { ganttStories } from './gantt';
import { heatmapStories } from './heatmap';
import { lineStories } from './line';
import { mapStories } from './map';
import { networkStories } from './network';
import { pageStories } from './page';
import { partsStories } from './parts';
import { profileStories } from './profile';
import { scatterStories } from './scatter';
import { tableStories } from './table';
import { valueStories } from './value';
import { defaultArgs, type Story } from './types';

/** Every example. The order sets which family, and which example of it, the gallery shows first. */
export const allStories: Story[] = [
  ...lineStories,
  ...barStories,
  ...scatterStories,
  ...partsStories,
  ...heatmapStories,
  ...distributionStories,
  ...flowStories,
  ...networkStories,
  ...comboStories,
  ...profileStories,
  ...mapStories,
  ...ganttStories,
  ...valueStories,
  ...candlestickStories,
  ...tableStories,
  ...pageStories,
];

const byId = new Map(allStories.map((story) => [story.id, story]));

export const storyById = (id: string): Story | undefined => byId.get(id);

/** The examples on the contact sheet: the first of every family, then the second of each, and so on. */
export const sheetStories: Story[] = (() => {
  const families = new Map<string, Story[]>();
  for (const story of allStories) {
    if (story.listed === false) continue;
    families.set(story.group, [...(families.get(story.group) ?? []), story]);
  }
  const shelves = [...families.values()];
  const deepest = Math.max(...shelves.map((shelf) => shelf.length));
  return Array.from({ length: deepest }, (_, i) => shelves.flatMap((shelf) => shelf[i] ?? [])).flat();
})();

const defaults = new Map<string, AnySpec>();

/** A story's spec with every control at its default. Built once; callers must not change it. */
export function defaultSpec(story: Story): AnySpec {
  let spec = defaults.get(story.id);
  if (!spec) defaults.set(story.id, (spec = story.spec(defaultArgs(story))));
  return spec;
}
