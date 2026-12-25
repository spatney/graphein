/** The reference as data. Everything in it comes from the schema and the library, so it can't go stale. */
import { chartTypeLabel, listChartTypes, type ChartTypeInfo } from 'graphein';
import { descriptionOf, resolve, root, variants, type Schema } from './schema';

export interface Option {
  /** From the spec down, as in `legend.position`. */
  path: string;
  name: string;
  schema: Schema;
  required: boolean;
  description: string;
}

const specFor = new Map(variants(root).map((schema) => [resolve(schema.properties!.type).const as string, schema]));

/** Definitions with a page of their own. The pages that mention them link to it. */
const pages = new Map([...[...specFor].map(([type, { name }]) => [name!, type] as const), ['ChartSpec', ''], ['Transform', 'transform'], ['ThemeInput', 'theme']]);

/** The page that explains what goes into an option, when that isn't the page it is on. */
export function pageFor(schema: Schema): string | undefined {
  const whole = resolve(schema);
  return pages.get((whole.type === 'array' && whole.items ? resolve(whole.items) : whole).name ?? '');
}

/** What is written inside an option: its own options, for an object or a list of them. */
export function optionsOf(schema: Schema, path = ''): Option[] {
  const found = new Map<string, Option>();
  if (path && pageFor(schema) !== undefined) return [];
  for (const variant of variants(schema)) {
    const holder = variant.type === 'array' && variant.items ? variants(variant.items) : [variant];
    for (const { properties = {}, required = [], name: definition } of holder) {
      // The shape of a map is not for writing by hand.
      if (definition?.startsWith('Geo')) continue;
      for (const [name, property] of Object.entries(properties)) {
        if (found.has(name)) continue;
        found.set(name, { path: path ? `${path}.${name}` : name, name, schema: property, required: required.includes(name), description: descriptionOf(property) });
      }
    }
  }
  return [...found.values()];
}

const HOW_DEEP = 4;

/** An option and everything inside it. */
function flatten(options: Option[], depth = 1): Option[] {
  return options.flatMap((option) => [option, ...(depth < HOW_DEEP ? flatten(optionsOf(option.schema, option.path), depth + 1) : [])]);
}

/** Options most specs share are explained once, on a page of their own. */
const shared = (() => {
  const all = [...specFor.values()].map((schema) => new Set(Object.keys(schema.properties ?? {})));
  return new Set([...all[0]].filter((name) => name !== 'type' && name !== 'encoding' && all.filter((names) => names.has(name)).length > all.length / 2));
})();

export const isShared = (option: string) => shared.has(option.split('.')[0]);

const types = new Map(listChartTypes().map((info) => [info.type as string, info]));

export type Group = 'Charts' | 'Filters' | 'Pages of charts' | 'In every spec' | 'In JavaScript';

export interface Entry {
  id: string;
  label: string;
  group: Group;
  summary: string;
}

const typeEntries: Entry[] = [...types.values()]
  .map(({ type, purpose, capabilities }): Entry => ({ id: type, label: chartTypeLabel(type), group: capabilities?.features.includes('selection-param') ? 'Filters' : 'Charts', summary: purpose }))
  .sort((a, b) => a.label.localeCompare(b.label));

export const entries: Entry[] = [
  ...typeEntries,
  { id: 'dashboard', label: 'Dashboard', group: 'Pages of charts', summary: 'Several charts and filters on one grid, sharing data and selections.' },
  { id: 'common', label: 'Shared options', group: 'In every spec', summary: 'Titles, legends, axes, selections and everything else that works for any chart.' },
  { id: 'transform', label: 'Transforms', group: 'In every spec', summary: 'Steps that reshape the rows before they are drawn.' },
  { id: 'theme', label: 'Theme', group: 'In every spec', summary: 'The colors, type, spacing and strokes of the light and dark themes, and how to change them.' },
  { id: 'functions', label: 'Functions', group: 'In JavaScript', summary: 'What the package exports, and what the functions take and return.' },
  { id: 'report', label: 'Report codes', group: 'In JavaScript', summary: 'Everything a drawn chart can report about itself, and what to do about it.' },
];

export const entryFor = (id: string): Entry | undefined => entries.find((entry) => entry.id === id);
export const typeInfo = (id: string): ChartTypeInfo | undefined => types.get(id);

/** Whether a chart type does anything with a channel. The schema lets most types name them all. */
function uses(info: ChartTypeInfo, channel: Option, siblings: Option[], own: Option[]): boolean {
  const roles = info.capabilities?.fieldRoles ?? [];
  if (roles.some(({ path }) => path === `encoding.${channel.name}`)) return true;
  // "Upper bound of the uncertainty. See `yMin`."
  const other = /\bSee `(\w+)`/.exec(channel.description)?.[1];
  const about = `${channel.description} ${siblings.find(({ name }) => name === other)?.description ?? ''}`.toLowerCase();
  // "Funnel stage (…, one bar per stage)" is about funnels.
  const first = /^\w+/.exec(about)?.[0] ?? '';
  if (types.has(first) && first !== info.type) return false;
  if (new RegExp(`\\b${info.type.toLowerCase()}s?\\b`).test(about)) return true;
  return flatten(own).some(({ description }) => description.includes(`encoding.${channel.name}\``) || description.includes(`encoding.${channel.name} `));
}

interface TypePage {
  info: ChartTypeInfo;
  channels: Option[];
  /** Channels the schema accepts here that only do something in other charts. */
  ignored: string[];
  own: Option[];
}

export function typePage(id: string): TypePage | null {
  const info = types.get(id);
  const schema = specFor.get(id);
  if (!info || !schema) return null;
  const all = optionsOf(schema);
  const own = all.filter(({ name }) => !shared.has(name) && name !== 'type' && name !== 'encoding');
  const encoding = all.find(({ name }) => name === 'encoding');
  const channels = encoding ? optionsOf(encoding.schema, 'encoding') : [];
  const [used, ignored] = [true, false].map((wanted) => channels.filter((channel) => uses(info, channel, channels, own) === wanted));
  return { info, channels: used.sort((a, b) => Number(b.required) - Number(a.required)), ignored: ignored.map(({ name }) => name), own };
}

/** The options an entry explains, in the order its page shows them. */
export function optionsFor(id: string): Option[] {
  if (id === 'common') return optionsOf(specFor.get('line')!).filter(({ name }) => shared.has(name));
  if (id === 'dashboard') return optionsOf(specFor.get('dashboard')!).filter(({ name }) => name !== 'type');
  if (id === 'theme') return optionsOf(root.$defs.ThemeInput);
  if (id === 'transform') return variants(root.$defs.Transform).flatMap((step) => optionsOf(step));
  const page = typePage(id);
  return page ? [...page.channels, ...page.own] : [];
}

/** Each kind of transform by itself. */
export const transforms = variants(root.$defs.Transform).map((schema) => ({
  name: (schema.required ?? Object.keys(schema.properties ?? {}))[0],
  description: descriptionOf(schema),
  options: optionsOf(schema),
}));

/* ---- Finding an option anywhere ------------------------------------------------------- */

export interface Found {
  name: string;
  description: string;
  schema: Schema;
  /** The entries that have it, and where in them. */
  places: { entry: Entry; path: string }[];
}

let everything: Found[] | undefined;

/** Every option there is. One that means the same in several charts is listed once, with all of them. */
export function allOptions(): Found[] {
  if (everything) return everything;
  const found = new Map<string, Found>();
  for (const entry of entries) {
    for (const { name, path, schema, description } of flatten(optionsFor(entry.id))) {
      const key = `${name}/${description}`;
      const known = found.get(key) ?? { name, description, schema, places: [] };
      known.places.push({ entry, path });
      found.set(key, known);
    }
  }
  return (everything = [...found.values()]);
}

/* ---- Defaults ------------------------------------------------------------------------- */

const LITERAL = /^(?:-?\d+(?:\.\d+)?|true|false|null|'[^']*'|"[^"]*"|\[.*\]|\{.*\})$/;

/** Text up to where a sentence turns to something else, reading quotes, code and lists as one thing. */
const PHRASE = '((?:`[^`]*`|\'[^\']*\'|\\[[^\\]]*\\]|\\.\\d|[^.,;:()])+)';
const AFTER = new RegExp(`\\((?:the )?default(?:s to|:| is)? ${PHRASE}`);
const SENTENCE = new RegExp(`\\bDefaults? (?:to |is )?${PHRASE}`);

/** The default a description mentions. The types have no other place for it. */
export function defaultOf(description: string): { text: string; code: boolean } | null {
  const found =
    /`([^`]+)`(?: \(default\)|, default\b)/.exec(description) ?? AFTER.exec(description) ?? SENTENCE.exec(description);
  const text = found?.[1].trim();
  if (!text || text.length > 60) return null;
  const bare = text.replace(/^`(.*)`$/, '$1');
  const isCode = bare !== text || LITERAL.test(bare) || found![0].startsWith('`');
  return { text: isCode ? bare.replace(/^'(.*)'$/, '"$1"') : text.replace(/`/g, ''), code: isCode };
}
