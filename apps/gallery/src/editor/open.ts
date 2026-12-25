import { chartTypeLabel, listChartTypes, type AnySpec } from 'graphein';
import type { ThemeName } from '../lib/theme';
import { storyById } from '../stories/registry';
import type { Story } from '../stories/types';
import { readLink, type EditorState } from './link';

export interface Opened {
  story: Story | null;
  state: EditorState;
  /** Something the reader should know about how it was opened. */
  notice?: string;
}

/** Specs that have an address but no place in the gallery, dressed as examples. */
async function find(id: string): Promise<Story | null> {
  const as = (spec: AnySpec, title: string, blurb: string): Story => ({ id, type: spec.type, group: '', title, blurb, asks: [], listed: false, spec: () => spec });

  const type = listChartTypes().find((info) => id === `starter-${info.type}`);
  if (type) return as(type.example, chartTypeLabel(type.type), 'The smallest spec for this type. Change it, or paste your own over it.');

  if (id.startsWith('guide-')) {
    const [{ examples }, { guides }] = await Promise.all([import('../guides/examples'), import('../guides/registry')]);
    const example = examples[id.slice('guide-'.length)];
    const guide = guides.find((item) => item.id === example?.guide)?.title;
    return example ? as(example.spec, `${guide}: example`, `From the guide “${guide}”.`) : null;
  }

  const fixture = (await (await import('../lib/shot-registry')).loadShotRegistry()).get(id);
  return fixture ? as(fixture.spec, fixture.title, 'A fixture from the library’s own tests.') : null;
}

async function load(id: string, params: URLSearchParams, site: ThemeName): Promise<Opened | null> {
  const story = storyById(id) ?? (await find(id));
  if (!story) return null;
  await story.load?.();
  return begin(story, params, site);
}

function begin(story: Story | null, params: URLSearchParams, site: ThemeName): Opened | Promise<Opened> {
  const state = readLink(params, story, site);
  if (!(state instanceof Promise)) return { story, state };
  return state
    .then((read) => ({ story, state: read }))
    .catch(() => {
      params.delete('spec');
      return { story, state: readLink(params, story, site) as EditorState, notice: 'This link is damaged, so the edits in it could not be read.' };
    });
}

/** Kept by address. React asks again while it waits, and has to get the same promise. */
const visits = new Map<string, Opened | null | Promise<Opened | null>>();

/** What an address opens. At once when it can, so that the chart is there on the first frame. */
export function open(id: string | undefined, search: string, site: ThemeName): Opened | null | Promise<Opened | null> {
  const key = `${id ?? ''}${search}/${site}`;
  let opened = visits.get(key);
  if (opened === undefined) {
    const params = new URLSearchParams(search);
    const story = id === undefined ? null : storyById(id);
    opened = id === undefined || (story && !story.load) ? begin(story ?? null, params, site) : load(id, params, site);
    visits.set(key, opened);
  }
  return opened;
}
