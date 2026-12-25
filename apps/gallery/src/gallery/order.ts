import { allStories, sheetStories } from '../stories/registry';
import type { Story } from '../stories/types';

let shown: readonly Story[] = sheetStories;

/** Remembers what the sheet shows, so that "next" in the editor means the next one the reader saw. */
export const setShown = (stories: readonly Story[]): void => {
  shown = stories;
};

export function neighbours(id: string | undefined): { previous: Story; next: Story } {
  const has = (stories: readonly Story[]) => stories.length > 1 && stories.some((story) => story.id === id);
  const stories = [shown, sheetStories, allStories].find(has) ?? sheetStories;
  const at = stories.findIndex((story) => story.id === id);
  return { previous: stories[(at - 1 + stories.length) % stories.length], next: stories[(at + 1) % stories.length] };
}
