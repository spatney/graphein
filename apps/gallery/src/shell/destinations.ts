import { chapters, guides } from '../guides/registry';
import { search } from '../lib/search';
import { QUESTIONS } from '../stories/facets';
import { allStories } from '../stories/registry';

export interface Destination {
  to: string;
  name: string;
  /** What kind of page it is, and for an example or an option, of which chart type. */
  kind: string;
  /** Words that find it besides its name. */
  text: string;
  /** Spec keys and type names are set as code. */
  code?: boolean;
}

const pages: Destination[] = [
  { to: '/', name: 'Gallery', kind: 'Page', text: 'examples charts' },
  { to: '/edit', name: 'Editor', kind: 'Page', text: 'playground paste spec json' },
  { to: '/guides', name: 'Guides', kind: 'Page', text: 'learn tutorial documentation' },
  { to: '/reference', name: 'Reference', kind: 'Page', text: 'api options schema types' },
  { to: '/agents', name: 'Agents', kind: 'Page', text: 'mcp tools server console' },
];

const questions = new Map<string, string>(QUESTIONS.map(({ id, label }) => [id, label]));

const known: Destination[] = [
  ...pages,
  ...allStories.map((story) => ({
    to: `/charts/${story.id}`,
    name: story.title,
    kind: `Example · ${story.type}`,
    text: [story.type, story.group, story.blurb, ...story.asks.map((ask) => questions.get(ask)), ...(story.tags ?? [])].join(' '),
  })),
  ...guides.map(({ id, title, summary }) => ({ to: `/guides/${id}`, name: title, kind: 'Guide', text: summary })),
  ...chapters.map(({ id, title, summary }) => ({ to: `/guides/tutorial/${id}`, name: title, kind: 'Tutorial', text: summary })),
];

let everything: Promise<Destination[]> | undefined;

/** Adds the reference's options to what is known already. They come from the schema, which loads on first use. */
export const loadDestinations = (): Promise<Destination[]> =>
  (everything ??= import('../reference/destinations').then(({ destinations }) => [...known, ...destinations()]));

export function find(destinations: readonly Destination[] | null, query: string): Destination[] {
  if (!query.trim()) return pages.concat(known.filter(({ kind }) => kind === 'Guide').slice(0, 1));
  return search(destinations ?? known, query, ({ name, text }) => ({ name, text })).slice(0, 60);
}
