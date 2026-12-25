import type { AnySpec } from 'graphein';

/** What a reader wants to know; the gallery's first filter. Labels live in `facets.ts`. */
export type Question =
  | 'change'
  | 'compare'
  | 'distribution'
  | 'relationship'
  | 'part'
  | 'flow'
  | 'place'
  | 'goal'
  | 'number'
  | 'table'
  | 'page';

export type StoryArgs = Record<string, string | number | boolean>;

interface ControlBase {
  id: string;
  label: string;
}

export type StoryControl =
  | (ControlBase & { kind: 'toggle'; default: boolean })
  | (ControlBase & { kind: 'select'; options: { value: string; label?: string }[]; default: string })
  | (ControlBase & { kind: 'range'; min: number; max: number; step: number; default: number });

/** One example. The gallery, its filters, counts and search, and the screenshots all derive from it. */
export interface Story {
  /** Used in the URL (`/charts/:id`) and as the screenshot name, so never rename one. */
  id: string;
  /** The spec's `type`, stated so that listing and searching don't have to build the spec. */
  type: AnySpec['type'];
  /** The family it belongs to, normally the name of its chart type. */
  group: string;
  /** The technique, without the chart type: "Ranked, with values". */
  title: string;
  /** One sentence about what the reader is looking at. Spec keys go in backticks. */
  blurb: string;
  /** The questions it answers. */
  asks: Question[];
  /** Words to find it by that its title, type and blurb don't contain. */
  tags?: string[];
  /** Room on the contact sheet: two columns for wide shapes, two by two for whole pages. */
  size?: 'wide' | 'large';
  /** Natural height in CSS pixels, for tiles that shouldn't stretch to fill the editor. */
  height?: number;
  /** `false` leaves it off the contact sheet. It still opens by URL and turns up in search. */
  listed?: boolean;
  /** Fetches what `spec` needs, such as map outlines. Awaited before the first call. */
  load?(): Promise<unknown>;
  controls?: StoryControl[];
  spec(args: StoryArgs): AnySpec;
}

/** Every control at its default. */
export function defaultArgs(story: Story): StoryArgs {
  return Object.fromEntries((story.controls ?? []).map((control) => [control.id, control.default]));
}
