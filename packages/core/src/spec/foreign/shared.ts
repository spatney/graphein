/**
 * What the translators share: reading options of unknown shape, carrying text,
 * formats, limits and colors over, and naming columns so that none collide.
 */

import { contrastRatio, parseColor, toHex } from '../../color';
import { formatDate, formatValue, isDateFormat, isNumberFormat } from '../../format';
import { niceDomain } from '../../ticks';
import { startOfLocalDay } from '../../util/calendar';
import { extentOf, toDate, toKey, toNumber } from '../../util/data';
import type { LegendPosition } from '../types';
import { isObject } from '../validate/common';
import { formatProblem } from '../validate/format';

export { isObject };

export type Json = Record<string, unknown>;

/** Notes that a setting is lost, by its path in the original. */
export type Drop = (path: string) => void;

/** The object itself, or an empty one to read options from. */
export const object = (value: unknown): Json => (isObject(value) ? value : {});

/** A list as it is, a lone value as a list of one, and nothing as an empty list. */
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);

export const objects = (value: unknown): Json[] => list(value).filter(isObject);

export const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** `dimensions` from a width and a height, where these are sizes. */
export const dimensions = (width: unknown, height: unknown): Json => {
  const [w, h] = [width, height].map((size) => (typeof size === 'number' && size > 0 && size < 1e5 ? Math.round(size) : undefined));
  return { width: w, height: h };
};

/** Whether an annotation has every place it needs, which those of malformed options lack. */
export function isPlaced({ type, value, from, to, x, y }: Json): boolean {
  const known = (place: unknown): boolean => typeof place === 'string' || place instanceof Date || number(place) !== undefined;
  return type === 'point' ? known(x) && known(y) : known(value) || (known(from) && known(to));
}

/** Read a nested option such as `plugins.title.text`; undefined when any part of the way is missing. */
export function read(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (Array.isArray(value) ? value[Number(key)] : isObject(value) ? value[key] : undefined), source);
}

/** The first of several options that is set. */
export const either = (source: unknown, ...paths: string[]): unknown => paths.map((path) => read(source, path)).find((value) => value !== undefined && value !== null);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'" };

/** Plain text from a string (which may hold HTML), a number, lines of text, or an object with a `text`. */
export function text(value: unknown): string | undefined {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(' ') || undefined;
  if (isObject(value)) return value instanceof Date ? undefined : text(value.text);
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const plain = String(value).replace(/<br\s*\/?>|\n/gi, ' ').replace(/<\/?[a-z][^<>]*>/gi, '').replace(/&(\w+|#39);/g, (entity, name: string) => ENTITIES[name] ?? entity);
  return plain.replace(/\s+/g, ' ').trim() || undefined;
}

/** A title, with the lines below its first as the subtitle unless there is one of its own. */
export function titled(title: unknown, subtitle?: unknown): string | { text?: string; subtitle: string } | undefined {
  const source = isObject(title) ? title.text : title;
  const [first, ...rest] = Array.isArray(source) ? source : typeof source === 'string' ? source.split(/<br\s*\/?>|\n/i) : [source];
  const head = text(first);
  const below = text(subtitle) ?? text(rest);
  return below ? { ...(head ? { text: head } : {}), subtitle: below } : head;
}

/** A copy without undefined values and the objects they leave empty. Lists, and so rows, are kept as they are. */
export function compact<T extends object>(source: T): T {
  return Object.fromEntries(Object.entries(source).flatMap(([key, value]) => {
    const kept: unknown = isObject(value) && !(value instanceof Date) ? compact(value) : value;
    return kept === undefined || (isObject(kept) && !(kept instanceof Date) && Object.keys(kept).length === 0) ? [] : [[key, kept]];
  })) as T;
}

/** A readable name, of a column unless told otherwise, that `taken` doesn't hold yet. It does afterwards. */
export function columnName(wanted: unknown, fallback: string, taken: Set<string>, separator = ' '): string {
  const base = text(wanted) ?? fallback;
  // `toString` and the like would be read from every row.
  const safe = base in {} ? `${base}_` : base;
  let name = safe;
  for (let n = 2; taken.has(name); n++) name = `${safe}${separator}${n}`;
  taken.add(name);
  return name;
}

/** What to call the values along an axis: its title without the unit, where that is a name. */
export function nameFrom(title: unknown, otherwise: string): string {
  const name = text(title)?.replace(/\s*[([].*$/, '');
  return name && /^[a-z\u00c0-\uffff].{2,29}$/i.test(name) ? name : otherwise;
}

/** A number or date format in the notation used here, or undefined when it has no equivalent. */
export function formatHint(hint: unknown): string | undefined {
  if (typeof hint !== 'string' || !hint.trim()) return undefined;
  // d3 counts all the digits before an SI suffix, a format here those after the point.
  const own = hint.trim().replace(/\.(\d+)(?=~?s$)/, (_, digits: string) => `.${Math.max(0, Number(digits) - 1)}`);
  return isNumberFormat(own) || isDateFormat(own) ? own : formatProblem(own)?.suggestion;
}

/** Labels an axis shows about as many of, however many dates it spans. */
const FEW_LABELS = 7;

/** A date format, unless it is too coarse to tell the dates of an axis apart. */
export function dateFormat(format: string | undefined, dates: readonly unknown[]): string | undefined {
  if (!format || !isDateFormat(format)) return undefined;
  const labels = new Map(dates.map((date) => [toKey(date), formatValue(toDate(date), format)]));
  return new Set(labels.values()).size >= Math.min(labels.size, FEW_LABELS) ? format : undefined;
}

/** A format for numbers with something written before or after them, such as `$` or ` °C`. */
export function unitFormat(before: unknown, after: unknown, base?: string, decimals?: number): string | undefined {
  const prefix = typeof before === 'string' ? before.trim() : '';
  const suffix = typeof after === 'string' ? after.replace(/^(?=\w)/, ' ') : '';
  if (!prefix && !suffix && decimals === undefined) return base;
  const digits = base ?? (decimals === undefined ? (/^\s/.test(suffix) || !suffix ? ',' : ',~f') : `,.${decimals}f`);
  return [prefix + digits + suffix, digits + suffix, prefix + digits, base].find((format) => format !== undefined && isNumberFormat(format));
}

/** What `value => '$' + value` prints, as the template `${value}`. Braces are left empty for anything less plain, which makes it no template. */
function functionTemplate(source: string): string {
  const body = /(?:=>|\breturn\b)\s*(`[^`]*`|[^{};]+?)\s*;?\s*\}?\s*$/.exec(source)?.[1] ?? '';
  const placeholder = (code: string): string => {
    const variable = /^\s*\w+(?:\.value)?(?:\.toLocaleString\([^)]*\)|\.toFixed\((\d+)\))?\s*$/.exec(code);
    return variable ? `{value${variable[1] ? `:.${variable[1]}f` : ''}}` : '{}';
  };
  if (body[0] === '`') return body.slice(1, -1).replace(/\$\{([^}]*)\}/g, (_, code: string) => placeholder(code));
  return body.split('+').map((part) => /^\s*(['"])(.*)\1\s*$/.exec(part)?.[2] ?? placeholder(part)).join('');
}
/** The number format behind a label template such as `{value} °C` or `${point.y:.1f}`, or behind a plain formatter function. */
export function templateFormat(template: unknown): string | undefined {
  const source = typeof template === 'function' || (typeof template === 'string' && /=>|\bfunction\b/.test(template)) ? functionTemplate(String(template)) : template;
  const parts = typeof source === 'string' && /^([^{}]*)\{[\w.]+(?::([^{}]*))?\}([^{}]*)$/.exec(source.replace(/<[^>]*>/g, ''));
  return parts ? unitFormat(parts[1], parts[3], formatHint(parts[2])) : undefined;
}

/** `[min, max]` for an axis limited at one or both ends; the open end comes from the data. */
export function limits(min: unknown, max: unknown, values: readonly number[]): [number, number] | undefined {
  const [low, high] = [number(min), number(max)];
  const extent = extentOf(values);
  if ((low === undefined && high === undefined) || (!extent && (low === undefined || high === undefined))) return undefined;
  const from = low ?? Math.min(0, niceDomain(extent![0], high!, 6)[0]);
  const to = high ?? niceDomain(low!, extent![1], 6)[1];
  return from < to ? [from, to] : undefined;
}

const WHITE = '#ffffff';
/** Fainter than this, a mark is reported as hard to see. */
const FAINT = 1.55;

/** An opaque color that shows on the background: the same one, or a slightly stronger shade of a faint one. */
export function solidColor(value: unknown, background: unknown = WHITE, faintest = FAINT): string | undefined {
  const color = typeof value === 'string' ? parseColor(value) : null;
  if (!color || color.a === 0) return undefined;
  const backdrop = parseColor(String(background)) ?? parseColor(WHITE)!;
  const ink = contrastRatio(parseColor('#000')!, backdrop) > contrastRatio(parseColor(WHITE)!, backdrop) ? 0 : 255;
  let { r, g, b } = color;
  for (let i = 0; i < 20 && contrastRatio({ r, g, b, a: 1 }, backdrop) < faintest; i++) [r, g, b] = [r, g, b].map((channel) => channel + (ink - channel) * 0.05);
  // Names and hex codes stay as they were written.
  return r === color.r && g === color.g && b === color.b && color.a === 1 && !String(value).includes('(') ? String(value).trim() : toHex({ r, g, b, a: 1 });
}

/** A palette from the colors given to each part, or undefined unless every part has a usable one. */
export function palette(colors: readonly unknown[], background?: unknown): string[] | undefined {
  const usable = colors.map((color) => solidColor(color, background));
  return usable.length > 0 && usable.every((color) => color !== undefined) ? (usable as string[]) : undefined;
}

/** Continuous color schemes of other libraries and the closest one here; the rest use the default ramp. */
const SCHEMES: readonly [names: RegExp, scheme: string][] = [
  [/^(?:viridis|cividis|parula)/, 'viridis'],
  [/^(?:magma|inferno|plasma|hot|blackbody|electric)/, 'magma'],
  [/^gr[ae]ys?/, 'greys'],
  [/^(?:bluered|blueorange|picnic|portland|coolwarm)/, 'bluered'],
  [/^(?:redblue|rdbu|redgr[ae]y|redyellowblue|rdylbu)/, 'redblue'],
  [/^(?:spectral|redyellowgreen|rdylgn|rainbow|jet|turbo)/, 'spectral'],
  [/^(?:blue|darkblue|lightblue|tealblue|purpleblue|ylgnbu|yellowgreenblue|pubu)/, 'blues'],
];

export function schemeName(name: unknown): string | undefined {
  const plain = String(name).toLowerCase().replace(/[^a-z]/g, '');
  return SCHEMES.find(([names]) => names.test(plain))?.[1];
}

/** The scheme closest to a color scale, given by its name or as a list of colors with or without their places. */
export function schemeOf(scale: unknown): string | undefined {
  if (!Array.isArray(scale)) return typeof scale === 'string' ? schemeName(scale) : undefined;
  const colors = scale.map((stop) => parseColor(String(Array.isArray(stop) ? stop[1] : stop))).filter((color) => color !== null);
  if (colors.length < 2) return undefined;
  const [first, middle, last] = [colors[0], colors[colors.length >> 1], colors[colors.length - 1]];
  const light = ({ r, g, b }: typeof first): number => r + g + b;
  if (colors.length > 2 && light(middle) > light(first) && light(middle) > light(last)) return first.r > first.b ? 'redblue' : 'bluered';
  return light(last) < light(first) && last.b > last.r + 40 ? 'blues' : undefined;
}

/** The background of a chart that has one of its own, with the theme whose text shows on it when it is dark. */
export function backdrop(color: unknown): Json {
  const own = typeof color === 'string' ? parseColor(color) : null;
  if (!own || own.a < 1 || own.r + own.g + own.b === 765) return {};
  return { background: color, theme: contrastRatio(own, parseColor(WHITE)!) > contrastRatio(own, parseColor('#000')!) ? 'dark' : undefined };
}

/** `legend` for a chart that hides, moves or titles it; undefined where that is the default already. */
export function legend(show: unknown, position?: unknown, title?: unknown): false | { position?: LegendPosition; title?: string } | undefined {
  if (show === false) return false;
  const side = ['right', 'bottom', 'left'].find((name) => name === position) as LegendPosition | undefined;
  const named = text(title);
  return side || named ? compact({ position: side, title: named }) : undefined;
}

/** A value of a row as JSON has it: dates as text that reads back as the same moment. */
export function plainValue(value: unknown): unknown {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return value;
  return formatDate(value, value.getTime() === startOfLocalDay(value).getTime() ? '%F' : '%FT%T');
}

/** Epoch milliseconds as the ISO text of that moment in UTC, without a time at midnight. */
export function isoDate(ms: number): string {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString().replace(/(?:T00:00)?(?::00)?(?:\.000)?Z$/, '');
}

/** Whether values run in a straight line, as a fitted trend does. */
export function isStraight(points: readonly { x: unknown; y: unknown }[]): boolean {
  const at = points.map(({ x, y }) => [toNumber(x), toNumber(y)]);
  const [x0, y0] = at[0] ?? [];
  const [x1, y1] = at[at.length - 1] ?? [];
  const slope = (y1 - y0) / (x1 - x0);
  const tolerance = Math.max(...at.map(([, y]) => Math.abs(y)), Number.MIN_VALUE) * 1e-3;
  return points.length > 1 && Number.isFinite(slope) && at.every(([x, y]) => Math.abs(y0 + slope * (x - x0) - y) <= tolerance);
}


export const isUnique = (values: readonly unknown[]): boolean => new Set(values.map(toKey)).size === values.length;
