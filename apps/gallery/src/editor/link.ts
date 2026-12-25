/**
 * What an address in the editor says. An example with its controls moved is described by
 * the controls. One edited by hand carries its spec, minus the parts, such as the data, that
 * are still the example's own.
 */
import type { AnySpec } from 'graphein';
import { formatJson, parseJson, same } from '../lib/json';
import { pack, unpack } from '../lib/pack';
import type { ThemeName } from '../lib/theme';
import { defaultArgs, type Story, type StoryArgs } from '../stories/types';
import { withAwkwardData, withRowsOf } from './awkward';
import { exampleSpec } from './example';
import { DEFAULT_SIZE, readSize, type StageSize } from './sizes';

/** Longer addresses get cut off by chat apps, issue trackers and some servers. */
export const LINK_LIMIT = 8000;

export interface EditorState {
  text: string;
  args: StoryArgs;
  dataCase: string;
  /** The spec with its own data, while it is being tried with awkward data. */
  clean?: AnySpec;
  size: StageSize;
}

interface Packed {
  spec?: Record<string, unknown>;
  /** The text itself, when it isn't valid JSON. A link can also ask what is wrong with it. */
  text?: string;
  /** Top-level parts to take from the example. */
  keep?: string[];
}

export function themeOf(spec: unknown): ThemeName {
  const theme = (spec as { theme?: unknown } | null | undefined)?.theme;
  const name = theme && typeof theme === 'object' ? (theme as { base?: unknown }).base : theme;
  return name === 'dark' ? 'dark' : 'light';
}

function readArgs(params: URLSearchParams, story: Story): StoryArgs {
  const args = defaultArgs(story);
  for (const control of story.controls ?? []) {
    const value = params.get(`c.${control.id}`);
    if (value === null) continue;
    if (control.kind === 'toggle') args[control.id] = value === '1';
    else if (control.kind === 'range') args[control.id] = Math.min(control.max, Math.max(control.min, Number(value) || control.default));
    else if (control.options.some((option) => option.value === value)) args[control.id] = value;
  }
  return args;
}

/** The state an address describes. Rejects when it carries a spec that can't be read. */
export function readLink(params: URLSearchParams, story: Story | null, site: ThemeName): EditorState | Promise<EditorState> {
  const theme = params.has('theme') ? (params.get('theme') === 'dark' ? 'dark' : 'light') : site;
  const args = story ? readArgs(params, story) : {};
  const dataCase = params.get('data') ?? '';
  const size = readSize(params.get('size'));
  const example = exampleSpec(story, { args, dataCase: '', theme });

  const withData = (spec: AnySpec): EditorState => ({
    text: formatJson(dataCase ? withAwkwardData(spec, dataCase) : spec),
    args,
    dataCase,
    clean: dataCase ? spec : undefined,
    size,
  });

  const packed = params.get('spec');
  if (!packed) return withData(example);
  return unpack(packed).then((json) => {
    const { spec = {}, text, keep = [] } = JSON.parse(json) as Packed;
    if (text !== undefined) return { text, args, dataCase: '', size };
    const own = example as unknown as Record<string, unknown>;
    return withData(Object.fromEntries(Object.entries(spec).map(([key, value]) => [key, keep.includes(key) ? own[key] : value])) as unknown as AnySpec);
  });
}

/** The other way around. `whole` spells out the theme too, for a link that someone else will open. */
export async function writeLink(state: EditorState, story: Story | null, site: ThemeName, whole = false): Promise<URLSearchParams> {
  const params = new URLSearchParams();
  const parsed = parseJson(state.text);
  const theme = parsed.ok ? themeOf(parsed.value) : site;

  const defaults = story ? defaultArgs(story) : {};
  for (const [id, value] of Object.entries(state.args)) if (value !== defaults[id]) params.set(`c.${id}`, typeof value === 'boolean' ? (value ? '1' : '0') : String(value));
  if (state.dataCase) params.set('data', state.dataCase);
  if (state.size !== DEFAULT_SIZE) params.set('size', state.size);
  if (theme !== site || whole) params.set('theme', theme);

  if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    params.set('spec', await pack(JSON.stringify({ text: state.text } satisfies Packed)));
    return params;
  }
  const spec = (state.clean ? withRowsOf(parsed.value as AnySpec, state.clean) : parsed.value) as unknown as Record<string, unknown>;
  const example = JSON.parse(JSON.stringify(exampleSpec(story, { args: state.args, dataCase: '', theme }))) as Record<string, unknown>;
  if (!same(spec, example)) {
    const keep = Object.keys(spec).filter((key) => typeof spec[key] === 'object' && same(spec[key], example[key]));
    const rest = Object.fromEntries(Object.entries(spec).map(([key, value]) => [key, keep.includes(key) ? 0 : value]));
    params.set('spec', await pack(JSON.stringify({ spec: rest, keep } satisfies Packed)));
  }
  return params;
}
