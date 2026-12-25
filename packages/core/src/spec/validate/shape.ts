/**
 * Structural check of a spec against the property table generated from the
 * TypeScript types. It covers what the per-chart validators do not spell out:
 * misspelled or foreign property names, unknown option values, and values of the
 * wrong type — each with the correction when there is an obvious one.
 */

import { categoricalSchemes, divergingSchemes, sequentialSchemes } from '../../color/palettes';
import { parseColor } from '../../color/parse';
import { themes } from '../../theme/tokens';
import { chartDefinition } from '../chartDefinitions';
import type { JsonPatchOp } from '../jsonpatch';
import type { ChartType } from '../types';
import { literalValues, objectShape, typeOptions, type ObjectShape } from '../shape';
import { channelSynonyms, closestName, suggestNames } from '../suggest';
import { isObject, type FieldChecker, type ValidationError } from './common';
import { formatProblem } from './format';
import { readFigure } from '../transform/parse';

type Path = readonly (string | number)[];

const pathText = (path: Path): string =>
  path.reduce<string>((text, part) => (typeof part === 'number' ? `${text}[${part}]` : text ? `${text}.${part}` : part), '');
const pointer = (path: Path): string => path.map((part) => `/${String(part).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
/** The property a path ends in, with its array index if it has one. */
function label(path: Path): string {
  let start = path.length - 1;
  while (start > 0 && typeof path[start] === 'number') start--;
  return pathText(path.slice(start));
}

/** Property names whose string value is a CSS color. */
const COLOR_PROPERTY = /^(?:color|background|accent)$|Color$/;

const SHORTHAND_TYPES: Record<string, string> = { Q: 'quantitative', T: 'temporal', O: 'ordinal', N: 'nominal' };

/** Read the string shorthands other libraries accept for a field: `"month"`, `"month:T"`, `"sum(sales)"`. */
function fieldShorthand(text: string, shape: ObjectShape): Record<string, unknown> {
  const typed = /^(.+):([QTON])$/.exec(text);
  const base = typed ? typed[1] : text;
  const call = shape.has('aggregate') ? /^(\w+)\((.+)\)$/.exec(base) : null;
  const aggregate = call && closestName(call[1], literalValues(typeOptions(shape.get('aggregate')!.token)));
  return {
    field: aggregate ? call![2] : base,
    ...(aggregate ? { aggregate } : {}),
    ...(typed && shape.has('type') ? { type: SHORTHAND_TYPES[typed[2]] } : {}),
  };
}

/** "zero" is how Vega-Lite spells plain stacking. */
const BOOLEAN_WORDS: Record<string, boolean> = { true: true, yes: true, on: true, zero: true, false: false, no: false, off: false, none: false };

function acceptsPrimitive(value: unknown, options: readonly string[]): boolean {
  if (value instanceof Date) return options.some((option) => option === 'd' || option === 's' || option === 'n');
  if (typeof value === 'number') return Number.isFinite(value) && options.includes('n');
  if (typeof value === 'boolean') return options.includes('b') || literalValues(options).includes(String(value));
  return options.includes('s') || options.includes('d') || literalValues(options).includes(value as string);
}

const arrayItem = (option: string): string => option.slice(1, option.lastIndexOf(']'));
const isArrayOption = (option: string): boolean => option[0] === '[';

/** Whether a value has an accepted kind, without looking inside objects. */
function fits(value: unknown, options: readonly string[]): boolean {
  if (options.includes('*')) return true;
  if (Array.isArray(value)) {
    return options.filter(isArrayOption).some((option) => value.every((item) => fits(item, typeOptions(arrayItem(option)))));
  }
  if (isObject(value) && !(value instanceof Date)) return options.some((option) => option === '{s}' || objectShape(option) !== undefined);
  return value !== null && acceptsPrimitive(value, options);
}

/** The same value in the accepted form ("400px" → 400, "region" → { field: "region" }), or undefined. */
function coerce(value: unknown, options: readonly string[]): unknown {
  const shapes = options.map(objectShape).filter((shape) => shape !== undefined);
  if (typeof value === 'string') {
    const number = /^\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*(?:px)?\s*$/.exec(value);
    if (number && options.includes('n')) return Number(number[1]);
    const word = BOOLEAN_WORDS[value.trim().toLowerCase()];
    if (word !== undefined && acceptsPrimitive(word, options)) return word;
    for (const shape of shapes) {
      if (shape.get('field')?.required) return fieldShorthand(value, shape);
      const named = [...shape].filter(([, property]) => literalValues(typeOptions(property.token)).includes(value));
      if (named.length === 1) return { [named[0][0]]: value };
    }
  } else if (typeof value === 'number' && options.includes('s')) {
    return String(value);
  } else if (typeof value === 'boolean') {
    if (shapes.some((shape) => shape.get('show')?.token === 'b')) return { show: value };
  } else if (isObject(value) && typeof value.field === 'string' && options.includes('s')) {
    return value.field;
  }
  const array = options.find((option) => isArrayOption(option) && fits(value, typeOptions(arrayItem(option))));
  return array ? [value] : undefined;
}

function describe(options: readonly string[]): string {
  const names: Record<string, string> = { s: 'a string', n: 'a number', b: 'a boolean', d: 'a date', '[n]': 'an array of numbers', '[s]': 'an array of strings' };
  const parts = options.map((option) =>
    names[option] ?? (option[0] === '=' ? option.slice(1).split('/').map((value) => `"${value}"`).join(', ') : isArrayOption(option) ? 'an array' : 'an object'));
  return [...new Set(parts)].join(' or ');
}

interface Correction {
  /** The property to name in "did you mean". */
  target: string;
  fix: JsonPatchOp[];
}

class ShapeCheck {
  constructor(
    private readonly root: Record<string, unknown>,
    private readonly errors: ValidationError[],
    private readonly warnings: ValidationError[],
    private readonly checkField?: FieldChecker,
  ) {}

  private error(path: Path, message: string, extra: Partial<ValidationError>): void {
    const text = pathText(path);
    const known = this.errors.find((finding) => finding.path === text);
    if (!known) this.errors.push({ path: text, message, ...extra });
    // A more specific check already explained this value; lend it the correction.
    else {
      if (!known.fix && extra.fix) known.fix = extra.fix;
      if (!known.suggestion && extra.suggestion) known.suggestion = extra.suggestion;
    }
  }

  private warn(path: Path, message: string, extra: Partial<ValidationError>): void {
    const text = pathText(path);
    if (!this.warnings.some((finding) => finding.path === text)) this.warnings.push({ path: text, message, ...extra });
  }

  /** Check every property of an object and report the ones its type does not have. */
  object(name: string, value: Record<string, unknown>, path: Path): void {
    const shape = objectShape(name)!;
    for (const [key, child] of Object.entries(value)) {
      // Rows have checks of their own, and an icon rule's color names a tone (green, amber, red).
      if ((key === 'data' && path.length === 0) || (key === 'color' && name === 'IconRule' && typeof child === 'string')) continue;
      const property = shape.get(key);
      if (property) this.value(child, property.token, [...path, key]);
      else if (child !== undefined && key[0] !== '$') this.unknownProperty(name, shape, value, key, path);
    }
  }

  private value(value: unknown, token: string, path: Path): void {
    const options = typeOptions(token);
    if (value === undefined || options.includes('*')) return;
    if (value === null) {
      if (options.includes('0')) return;
      const inArray = typeof path[path.length - 1] === 'number';
      this.error(path, `"${label(path)}" is null; leave it out instead.`, inArray ? {} : { fix: [{ op: 'remove', path: pointer(path) }] });
    } else if (Array.isArray(value) && options.some(isArrayOption)) {
      // A list of numbers, such as a dash pattern, is one setting: judge it as a whole.
      if (options.includes('[n]') && !fits(value, options)) this.mismatch(value, options, path);
      else this.array(value, options.filter(isArrayOption), path);
    } else if (isObject(value) && !(value instanceof Date) && options.some((option) => objectShape(option))) {
      const name = this.variant(options.filter((option) => objectShape(option)), value, path);
      if (name) this.object(name, value, path);
    } else if (isObject(value) && options.includes('{s}')) {
      // Whoever reads the map says what its strings must be.
    } else if (!Array.isArray(value) && (!isObject(value) || value instanceof Date) && acceptsPrimitive(value, options)) {
      if (typeof value === 'string') this.text(value, path);
    } else {
      this.mismatch(value, options, path);
    }
  }

  private array(value: readonly unknown[], options: readonly string[], path: Path): void {
    const item = options.map(arrayItem).join('|');
    if (typeOptions(item).includes('*')) return;
    const length = options.length === 1 ? Number(options[0].slice(options[0].lastIndexOf(']') + 1)) : 0;
    if (length && value.length !== length) this.error(path, `"${label(path)}" must have exactly ${length} items.`, {});
    value.forEach((child, i) => this.value(child, item, [...path, i]));
  }

  /** The member of a union an object was meant to be: the one sharing most of its keys and any `type` tag. */
  private variant(names: readonly string[], value: Record<string, unknown>, path: Path): string | undefined {
    if (names.length === 1) return names[0];
    if (this.errors.some((finding) => finding.path === pathText(path))) return undefined;
    let best: string | undefined;
    let bestScore = 0;
    for (const name of names) {
      let score = 0;
      for (const [key, { token, required }] of objectShape(name)!) {
        if (value[key] === undefined) score -= required ? 0.5 : 0;
        else if (/^=[^/|]+$/.test(token)) score += token.slice(1) === value[key] ? 10 : -10;
        else score += 1;
      }
      if (score > bestScore) [best, bestScore] = [name, score];
    }
    return best;
  }

  private mismatch(value: unknown, options: readonly string[], path: Path): void {
    const fix = this.figure(value, options, path) ?? this.measures(value, path);
    if (fix) {
      this.error(path, `"${label(path)}" must be ${describe(options)}.`, { fix });
      return;
    }
    const coerced = coerce(value, options);
    const literals = literalValues(options);
    if (coerced === undefined && typeof value === 'string' && literals.length) {
      const best = closestName(value, literals);
      const candidates = suggestNames(value, literals);
      this.error(path, `Expected "${label(path)}" to be one of: ${literals.join(', ')}.`, {
        ...(candidates.length ? { suggestion: { kind: 'enum', candidates } } : {}),
        ...(best ? { fix: [{ op: 'replace', path: pointer(path), value: best }] } : {}),
      });
      return;
    }
    this.error(
      path,
      typeof value === 'number' && options.includes('n') ? `"${label(path)}" must be a finite number.` : `"${label(path)}" must be ${describe(options)}.`,
      coerced === undefined ? {} : { fix: [{ op: 'replace', path: pointer(path), value: coerced }] },
    );
  }

  /** A headline value written as text: `"$1,234"`, or `"72%"`, which is 72 on a gauge up to 100. */
  private figure(value: unknown, options: readonly string[], path: Path): JsonPatchOp[] | undefined {
    if (typeof value !== 'string' || !options.includes('n') || !options.some((option) => objectShape(option)?.has('field')) || this.isColumn(value)) return undefined;
    const { max, format } = this.root;
    const read = readFigure(value);
    if (!read) return undefined;
    const ofHundred = read.format?.endsWith('%') && typeof max === 'number' && max > 1;
    const written = ofHundred ? read.format!.replace('%', 'f%') : read.format;
    return [
      { op: 'replace', path: pointer(path), value: ofHundred ? Number((read.value * 100).toPrecision(12)) : read.value },
      ...(written && path[0] === 'value' && format === undefined ? [{ op: 'add' as const, path: '/format', value: written }] : []),
    ];
  }

  private isColumn(name: unknown): name is string {
    const { data } = this.root;
    return typeof name === 'string' && Array.isArray(data) && isObject(data[0]) && name in data[0];
  }

  /** Several measures on one channel, `y: ["sales", "costs"]`: one row for each of them, split by its name. */
  private measures(value: unknown, path: Path): JsonPatchOp[] | undefined {
    const { encoding, transform } = this.root;
    if (path[0] !== 'encoding' || path.length !== 2 || !Array.isArray(value) || value.length < 2 || !isObject(encoding)) return undefined;
    const fields = value.map((item) => (typeof item === 'string' ? item : isObject(item) ? item.field : undefined));
    const shape = objectShape(`${String(this.root.type)}.encoding`);
    if (encoding.series !== undefined || !shape?.has('series') || !fields.every((field) => typeof field === 'string')) return undefined;
    const { field: _field, title: _title, ...shared } = isObject(value[0]) ? value[0] : {} as Record<string, unknown>;
    const step = { fold: fields, as: ['measure', 'value'] };
    return [
      Array.isArray(transform) ? { op: 'add', path: '/transform/-', value: step } : { op: 'add', path: '/transform', value: [step] },
      { op: 'replace', path: pointer(path), value: { ...shared, field: 'value' } },
      { op: 'add', path: '/encoding/series', value: { field: 'measure' } },
    ];
  }

  /** Strings that are valid JSON but name something that does not exist. */
  private text(value: string, path: Path): void {
    const key = path[path.length - 1];
    const parent = path[path.length - 2];
    // Transform steps see other columns, and a selection may name a field of another view.
    if (key === 'field' && path[0] !== 'transform' && path[0] !== 'params') {
      const text = pathText(path);
      if (![...this.errors, ...this.warnings].some((finding) => finding.path === text)) this.checkField?.(text, value);
    } else if (typeof key === 'string' && /^format$|Format$/.test(key)) {
      const problem = formatProblem(value);
      if (!problem) return;
      this.warn(path, problem.message, {
        ...(problem.suggestion ? { suggestion: { kind: 'enum', candidates: [problem.suggestion] } } : {}),
        ...(problem.certain ? { fix: [{ op: 'replace', path: pointer(path), value: problem.suggestion }] } : {}),
      });
    } else if (key === 'palette') {
      if (parseColor(value)) {
        this.warn(path, `"${value}" is a color, not a palette name; pass a list of colors.`, { fix: [{ op: 'replace', path: pointer(path), value: [value] }] });
      } else this.name('palette', value, categoricalSchemes, path);
    } else if (key === 'scheme') this.name('color scheme', value, [...sequentialSchemes, ...divergingSchemes], path);
    else if (key === 'theme' || (key === 'base' && parent === 'theme')) this.name('theme', value, Object.keys(themes), path);
    else if (!parseColor(value) && ((typeof key === 'string' && COLOR_PROPERTY.test(key)) || (path[0] === 'theme' && (parent === 'color' || parent === 'palette')))) {
      this.warn(path, `"${value}" is not a color this library can read. Use a CSS name, hex, rgb(), hsl() or oklch().`, {});
    }
  }

  private name(what: string, value: string, known: readonly string[], path: Path): void {
    if (known.some((candidate) => candidate.toLowerCase() === value.toLowerCase())) return;
    const best = closestName(value, known);
    this.warn(path, `Unknown ${what} "${value}"; the default is used. Known: ${known.join(', ')}.`, {
      suggestion: { kind: 'enum', candidates: suggestNames(value, known).length ? suggestNames(value, known) : [...known] },
      ...(best ? { fix: [{ op: 'replace', path: pointer(path), value: best }] } : {}),
    });
  }

  private unknownProperty(name: string, shape: ObjectShape, owner: Record<string, unknown>, key: string, path: Path): void {
    const near = suggestNames(key, [...shape.keys()]);
    const correction = this.moved(name, shape, owner, key, path) ?? this.renamed(shape, owner, key, path);
    const candidates = correction ? [correction.target, ...near.filter((candidate) => candidate !== correction.target)] : near;
    const where = path.length ? `on "${pathText(path)}"` : `for "${name}"`;
    this.warn([...path, key], `Unknown property "${key}" ${where}${candidates.length ? `. Did you mean "${candidates[0]}"?` : '; it is ignored.'}`, {
      ...(candidates.length ? { suggestion: { kind: name.endsWith('.encoding') ? 'channel' : 'property', candidates } } : {}),
      ...(correction ? { fix: correction.fix } : {}),
    });
  }

  /** Rename to the property it spells or stands for, unless that one is set or would not take the value. */
  private renamed(shape: ObjectShape, owner: Record<string, unknown>, key: string, path: Path): Correction | undefined {
    const target = closestName(key, [...shape.keys()]);
    if (!target || owner[target] !== undefined) return undefined;
    const options = typeOptions(shape.get(target)!.token);
    const given = owner[key];
    const value = fits(given, options) ? given : coerce(given, options) ?? (typeof given === 'string' ? closestName(given, literalValues(options)) : undefined);
    if (value === undefined) return undefined;
    return { target, fix: [{ op: 'add', path: pointer([...path, target]), value }, { op: 'remove', path: pointer([...path, key]) }] };
  }

  /** Options that other libraries put elsewhere or express differently. */
  private moved(name: string, shape: ObjectShape, owner: Record<string, unknown>, key: string, path: Path): Correction | undefined {
    const value = owner[key];
    const replace = (target: string, replacement: unknown, sources = [key], within = ''): Correction | undefined =>
      shape.has(target)
        ? {
            target: target + within,
            fix: [
              { op: 'add', path: pointer([...path, target]), value: replacement },
              ...sources.map((source): JsonPatchOp => ({ op: 'remove', path: pointer([...path, source]) })),
            ],
          }
        : undefined;
    const existing = (target: string): Record<string, unknown> => (isObject(owner[target]) ? owner[target] : {});
    /** Several misplaced siblings share one patch, so applying any or all of them gives the same result. */
    const gather = (target: string, read: (source: string) => [string, unknown] | undefined): Correction | undefined => {
      const moves = Object.keys(owner).filter((source) => !shape.has(source)).map((source) => [source, read(source)] as const)
        .filter((move): move is readonly [string, [string, unknown]] => move[1] !== undefined && move[1][1] !== undefined);
      const own = moves.find(([source]) => source === key);
      if (!own) return undefined;
      const merged = { ...Object.fromEntries(moves.map(([, entry]) => entry)), ...existing(target) };
      return replace(target, merged, moves.map(([source]) => source), `.${own[1][0]}`);
    };

    const isColor = (color: unknown): boolean => typeof color === 'string' && parseColor(color) !== null;
    if (/colou?r/i.test(key) && isObject(value) && owner.palette === undefined && Object.values(value).every(isColor)) return replace('palette', value);
    const limits = path.length ? null : /^([xy])_?(?:axis)?_?(?:lim|limits|range|domain)$/i.exec(key);
    if (limits) return this.limits(limits[1].toLowerCase(), value, key);
    const [channel, setting] = path.slice(1);
    if (path[0] === 'encoding' && setting === 'scale' && key === 'range') return this.colorRange(value, owner.domain, path);
    if (path[0] === 'encoding' && path.length === 2 && key === 'sort') return this.channelSort(String(channel), value, owner, path);

    switch (key.toLowerCase()) {
      case 'horizontal':
        return owner.orientation === undefined ? replace('orientation', value ? 'horizontal' : 'vertical') : undefined;
      case 'smooth':
        return owner.curve === undefined ? replace('curve', value ? 'monotone' : 'linear') : undefined;
      case 'innerradius':
      case 'hole':
        return owner.donut === undefined && typeof value === 'number' && value > 0 && value < 1 ? replace('donut', value) : undefined;
      case 'color':
      case 'fill':
        if (owner.palette === undefined && isColor(value)) return replace('palette', [value]);
        break;
      case 'subtitle':
        return typeof value === 'string' && typeof owner.title !== 'object' ? replace('title', { ...(owner.title === undefined ? {} : { text: owner.title }), subtitle: value }) : undefined;
      case 'width':
      case 'height':
        return gather('dimensions', (source) => (source === 'width' || source === 'height' ? [source, coerce(owner[source], ['n']) ?? (typeof owner[source] === 'number' ? owner[source] : undefined)] : undefined));
      case 'unit':
      case 'suffix':
      case 'prefix': {
        const { format = ',.2~f' } = owner;
        if (typeof value !== 'string' || typeof format !== 'string') return undefined;
        // One letter belongs to the number (25k); a word stands beside it.
        const written = key.toLowerCase() === 'prefix' ? `${value}${format}` : `${format}${/^\w{2}/.test(value) ? ' ' : ''}${value}`;
        return formatProblem(written) ? undefined : replace('format', written);
      }
    }
    const axes = /^[xy]_?(?:axis)?_?(?:label|title|name)?$/i;
    if (/^[xy]_?(?:axis|label|title|name)/i.test(key)) {
      return gather('axes', (source) => {
        const given = owner[source];
        if (!axes.test(source) || source.length < 2) return undefined;
        const axis = source[0].toLowerCase();
        return isObject(given) ? [axis, given] : typeof given === 'string' ? [axis, { title: given }] : undefined;
      });
    }
    const channels = objectShape(`${name}.encoding`);
    const { encodingChannels = [], optionalChannels = [] } = path.length || !channels ? {} : chartDefinition(name as ChartType);
    const read = path.length ? [...channels?.keys() ?? []] : [...encodingChannels, ...optionalChannels];
    return channels && gather('encoding', (source) => {
      const def = owner[source];
      // `{ mark: 'bar', field: 'sales' }` can only mean its values.
      if (path.length && source === 'field' && typeof def === 'string') return ['y', { field: def }];
      if (Array.isArray(def)) return channels.has(source) ? [source, def] : undefined;
      if (!channels.has(source)) {
        // `names: "region"` is the channel other libraries call so, provided there is such a column.
        const name = source.toLowerCase().replace(/s$/, '');
        const taken = existing('encoding');
        const stands = this.isColumn(def) ? read.find((channel) => owner[channel] === undefined && taken[channel] === undefined && channelSynonyms(channel).includes(name)) : undefined;
        return stands ? [stands, { field: def }] : undefined;
      }
      return [source, typeof def === 'string' ? fieldShorthand(def, objectShape('FieldDef')!) : isObject(def) && typeof def.field === 'string' ? def : undefined];
    });
  }

  /** `ylim: [0, 100]` is the domain of the channel. */
  private limits(channel: string, value: unknown, key: string): Correction | undefined {
    const def = isObject(this.root.encoding) ? this.root.encoding[channel] : undefined;
    if (!isObject(def) || !Array.isArray(value) || value.length !== 2 || !value.every((end) => typeof end === 'number')) return undefined;
    const scale = isObject(def.scale) ? def.scale : {};
    if (scale.domain !== undefined) return undefined;
    return {
      target: `encoding.${channel}.scale.domain`,
      fix: [{ op: 'add', path: `/encoding/${channel}/scale`, value: { ...scale, domain: value } }, { op: 'remove', path: pointer([key]) }],
    };
  }

  /** The colors Vega-Lite lists beside a domain are a palette here. */
  private colorRange(value: unknown, domain: unknown, path: Path): Correction | undefined {
    if (!Array.isArray(value) || this.root.palette !== undefined || !value.length || !value.every((color) => typeof color === 'string' && parseColor(color))) return undefined;
    const paired = Array.isArray(domain) && domain.length === value.length;
    return {
      target: 'palette',
      fix: [
        { op: 'add', path: '/palette', value: paired ? Object.fromEntries(domain.map((name, i) => [String(name), value[i]])) : value },
        { op: 'remove', path: pointer([...path, 'range']) },
      ],
    };
  }

  /** Vega-Lite sorts a channel (`"-y"`, or a list of categories); here the chart sorts, and a list is the domain. */
  private channelSort(channel: string, value: unknown, def: Record<string, unknown>, path: Path): Correction | undefined {
    const remove: JsonPatchOp = { op: 'remove', path: pointer([...path, 'sort']) };
    if (Array.isArray(value) && value.length && value.every((item) => typeof item === 'string')) {
      const scale = isObject(def.scale) ? def.scale : {};
      return scale.domain === undefined ? { target: `encoding.${channel}.scale.domain`, fix: [{ op: 'add', path: pointer([...path, 'scale']), value: { ...scale, domain: value } }, remove] } : undefined;
    }
    const order = typeof value === 'string' ? /^(-?)[xy]$/.exec(value) : null;
    if (!order || this.root.sort !== undefined || !objectShape(String(this.root.type))?.has('sort')) return undefined;
    return { target: 'sort', fix: [{ op: 'add', path: '/sort', value: order[1] ? 'descending' : 'ascending' }, remove] };
  }

  /** Axis limits written on the axis belong to the channel's scale. */
  axisLimits(): void {
    const axes = this.root.axes;
    const encoding = this.root.encoding;
    if (!isObject(axes) || !isObject(encoding)) return;
    for (const channel of ['x', 'y']) {
      const axis = axes[channel];
      const def = encoding[channel];
      if (!isObject(axis) || !isObject(def)) continue;
      const { min, max } = axis;
      if (typeof min !== 'number' || typeof max !== 'number' || (isObject(def.scale) && def.scale.domain !== undefined)) continue;
      const fix: JsonPatchOp[] = [
        { op: 'add', path: `/encoding/${channel}/scale`, value: { ...(isObject(def.scale) ? def.scale : {}), domain: [min, max] } },
        { op: 'remove', path: `/axes/${channel}/min` },
        { op: 'remove', path: `/axes/${channel}/max` },
      ];
      for (const key of ['min', 'max']) {
        this.warn(['axes', channel, key], `Unknown property "${key}" on "axes.${channel}". Set "encoding.${channel}.scale.domain" to fix the axis range.`, {
          suggestion: { kind: 'property', candidates: [`encoding.${channel}.scale.domain`] },
          fix,
        });
      }
    }
  }
}

/**
 * Check `spec` as the named object of the property table, adding to the findings
 * of the validators that ran before.
 */
export function validateShape(
  name: string, spec: Record<string, unknown>, errors: ValidationError[], warnings: ValidationError[], checkField?: FieldChecker,
): void {
  const check = new ShapeCheck(spec, errors, warnings, checkField);
  check.axisLimits();
  check.object(name, spec, []);
}
