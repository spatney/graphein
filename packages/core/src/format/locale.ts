/**
 * How numbers, dates and the words charts add themselves read in a language.
 *
 * Whoever draws a chart sets its locale for as long as that takes ({@link withLocale}),
 * and formatters ask for the active one. Work that runs later, on an event or an
 * animation frame, takes the locale along with {@link inLocale}.
 */

/** Every word or phrase a chart can add, as `locale.words` looks it up. `{…}` is filled in. */
export const BUILT_IN_WORDS = [
  'No data', 'No values', 'No positive values', '(blank)', 'true', 'false',
  '{n} rows', '+{n} more', '+{n} more rows', '+{n} more columns',
  'Total', 'Grand Total', 'Value', 'Count', 'Density', 'Share', 'Change', 'Rows',
  '% of total', '% of max', '% of {name}', 'vs previous', 'vs first', 'Running total',
  'Actual', 'Target', 'Prior period', 'Gap', 'Location', '{n}-point average',
  'Max', 'Q3', 'Median', 'Q1', 'Min', 'Outliers',
  'Date', 'Start', 'End', 'Duration', 'Progress',
  'Open', 'High', 'Low', 'Close', 'Volume', 'Up', 'Down',
  'In', 'Out', '{in} in, {out} out', 'Links', 'Linked to', 'Ungrouped',
  'All', 'Any', 'From', 'To', 'Last {n}d', '{n} selected', 'No matches',
  'Filter…', 'Search {name}…', 'Select all', 'Clear', 'Clear all', 'Reset zoom',
  'Clear selection', 'Active filters', 'Remove filter {name}', 'Filter {name} options',
  'Expand {name}', 'Collapse {name}', 'Resize {name}',
] as const;

export type BuiltInWord = (typeof BUILT_IN_WORDS)[number];

/** A language for a chart's numbers, dates and built-in words. */
export interface LocaleConfig {
  /** Language tag: `'de-DE'`, `'fr'`, `'ja-JP'`, `'pt-BR'`. */
  tag?: string;
  /**
   * Translations of the words charts add themselves, by their English text:
   * `{ "Total": "Gesamt", "+{n} more": "+{n} weitere" }`. Words left out stay in English.
   */
  words?: { [Word in BuiltInWord]?: string };
}

/** Where a language writes a percent sign or currency symbol. */
interface Affix {
  before: boolean;
  gap: string;
}

/** What a language does differently from the built-in English forms. */
export interface Language {
  decimal: string;
  minus: string;
  percent: Affix;
  currency: Affix;
  group(integer: string): string;
  /** `1,2 Mio.`, `120万`. */
  compact(magnitude: number, precision?: number): string;
  duration(value: number, unit: DurationUnit, display: 'long' | 'narrow'): string;
  collator: Intl.Collator;
  /** Some parts of a date in the language's own order. Pass the same object for the same parts. */
  date(value: Date, parts: Intl.DateTimeFormatOptions): string;
}

export type DurationUnit = 'minute' | 'hour' | 'day' | 'year';

interface ActiveLocale {
  language?: Language;
  words?: LocaleConfig['words'];
}

const ENGLISH: ActiveLocale = {};
let active = ENGLISH;

function run<T>(locale: ActiveLocale, work: () => T): T {
  const outer = active;
  active = locale;
  try {
    return work();
  } finally {
    active = outer;
  }
}

/** Do some work in a chart's locale. Without one, numbers, dates and words are English. */
export function withLocale<T>(locale: string | LocaleConfig | undefined, work: () => T): T {
  const { tag, words } = typeof locale === 'string' ? { tag: locale, words: undefined } : (locale ?? {});
  return run(tag || words ? { language: languageOf(tag), words } : ENGLISH, work);
}

/** A callback that runs in the locale that is active now, whenever it is called. */
export function inLocale<Args extends unknown[], Result>(callback: (...args: Args) => Result): (...args: Args) => Result {
  const locale = active;
  return (...args) => run(locale, () => callback(...args));
}

export function activeLanguage(): Language | undefined {
  return active.language;
}

/** Alphabetical order that ignores case and reads digits as numbers: `Store 2` before `Store 10`. */
function createCollator(tag: string): Intl.Collator {
  return new Intl.Collator(tag, { numeric: true, sensitivity: 'base' });
}

let englishOrder: Intl.Collator | undefined;

/** How the active locale orders text. */
export function textOrder(): Intl.Collator {
  return active.language?.collator ?? (englishOrder ??= createCollator('en'));
}

/** A built-in word in the active locale, with its placeholders filled in. */
export function word(text: BuiltInWord, values?: Readonly<Record<string, string | number>>): string {
  const translated = active.words?.[text] ?? text;
  return values ? translated.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole)) : translated;
}

/** Whether this environment knows the language. An unknown tag would silently format in the browser's own. */
export function isSupportedLocale(tag: string): boolean {
  try {
    return Intl.NumberFormat.supportedLocalesOf(tag).length > 0;
  } catch {
    return false;
  }
}

/** Tags whose forms are the built-in ones. */
const BUILT_IN = new Set(['en', 'en-US']);
const languages = new Map<string, Language | undefined>();

function languageOf(tag: string | undefined): Language | undefined {
  if (!tag) return undefined;
  if (!languages.has(tag)) languages.set(tag, !BUILT_IN.has(tag) && isSupportedLocale(tag) ? createLanguage(tag) : undefined);
  return languages.get(tag);
}

/** One formatter per key: they are slow to create and quick to use. */
function remember<Key, Options, Formatter>(keyOf: (options: Options) => Key, create: (options: Options) => Formatter): (options: Options) => Formatter {
  const made = new Map<Key, Formatter>();
  return (options) => {
    const key = keyOf(options);
    let formatter = made.get(key);
    if (!formatter) made.set(key, (formatter = create(options)));
    return formatter;
  };
}

function createLanguage(tag: string): Language {
  // Digits stay 0–9 and years Gregorian, so formatted text agrees with patterns such as %Y.
  const name = new Intl.Locale(tag, { numberingSystem: 'latn', calendar: 'gregory' }).toString();
  const numbers = remember(JSON.stringify, (options: Intl.NumberFormatOptions) => new Intl.NumberFormat(name, options));
  const dates = remember((parts: Intl.DateTimeFormatOptions) => parts, (parts) => new Intl.DateTimeFormat(name, parts));
  const partsOf = (value: number, options: Intl.NumberFormatOptions = {}): Intl.NumberFormatPart[] => numbers(options).formatToParts(value);
  const symbol = (type: Intl.NumberFormatPartTypes, fallback: string): string =>
    partsOf(-1.5).find((part) => part.type === type)?.value ?? fallback;

  const groups = partsOf(123_456_789_012).filter(({ type }) => type === 'integer').map(({ value }) => value.length);
  const first = groups[groups.length - 1];
  const next = groups[groups.length - 2] ?? first;
  const separator = partsOf(123_456_789_012).find(({ type }) => type === 'group')?.value ?? '';
  // Some languages leave four digits alone: 1234, but 12.345.
  const shortest = partsOf(1234).some(({ type }) => type === 'group') ? first + 1 : first + 2;

  return {
    decimal: symbol('decimal', '.'),
    minus: symbol('minusSign', '-'),
    percent: affix(partsOf(1, { style: 'percent' }), 'percentSign'),
    currency: affix(partsOf(1, { style: 'currency', currency: 'EUR', currencyDisplay: 'narrowSymbol' }), 'currency'),
    group(integer) {
      if (integer.length < shortest) return integer;
      let at = integer.length - first;
      let text = integer.slice(at);
      for (; at > 0; at -= next) text = integer.slice(Math.max(0, at - next), at) + separator + text;
      return text;
    },
    compact(magnitude, precision) {
      const whole = partsOf(magnitude, { notation: 'compact' }).filter(({ type }) => type === 'integer');
      const digits = precision ?? Math.max(0, 3 - whole.reduce((n, { value }) => n + value.length, 0));
      return numbers({ notation: 'compact', maximumFractionDigits: Math.min(20, digits) }).format(magnitude);
    },
    duration: (value, unit, display) => numbers({ style: 'unit', unit, unitDisplay: display }).format(value),
    collator: createCollator(name),
    date: (value, parts) => dates(parts).format(value),
  };
}

function affix(parts: readonly Intl.NumberFormatPart[], type: Intl.NumberFormatPartTypes): Affix {
  const sign = parts.findIndex((part) => part.type === type);
  const number = parts.findIndex((part) => part.type === 'integer');
  const between = parts.slice(Math.min(sign, number) + 1, Math.max(sign, number));
  return { before: sign < number, gap: between.filter((part) => part.type === 'literal').map((part) => part.value).join('') };
}
