/**
 * Number formatting — the d3-format hints agents reach for plus spreadsheet
 * pictures, without a runtime dependency.
 *
 * Grammar:  [sign][currency][,][.precision][~][type][unit]
 *   sign         + marks non-negative values, ( wraps negatives in parentheses
 *   currency     any currency symbol: $ € £ ¥ ₹ … (US$ and R$ too)
 *   ,            group thousands
 *   .N           precision (digits after the decimal, or significant digits)
 *   ~            trim trailing zeros
 *   type:
 *     f  fixed-point            (.2f  → 3.14)
 *     %  percent (×100)         (.0%  → 42%)
 *     s  SI suffix              (.1s  → 1.2k, 3.4M)
 *     d  integer (rounded)      (,d   → 1,234)
 *     e  exponential            (.2e  → 1.23e+4)
 *     g  significant digits     (.3g  → 12300)
 *     (none) → smart default: the decimals a value is written with, five significant digits
 *            for one with more than four of them, optional grouping
 *   unit         literal text starting with a space or symbol (.1f ms → 12.5 ms, .1f% → 12.5%),
 *                or right after f or d with a letter (.1fx → 2.5x, $,.0fK → $1,145K)
 *
 * Pictures: 0 · 0.00 · #,##0 · $0,0.00 · 0.0% · 0.0a
 */

import { activeLanguage, type DurationUnit } from './locale';

export interface NumberFormatSpec {
  /** `+` marks non-negative values with a plus; `(` wraps negatives in parentheses. */
  sign?: '+' | '(';
  currency?: string;
  group?: boolean;
  precision?: number;
  /** Drop trailing zeros after the decimal point. */
  trim?: boolean;
  type?: 'f' | '%' | 's' | 'd' | 'e' | 'g' | '';
  /** Literal text appended to the number. */
  unit?: string;
}

const FORMAT_RE =
  /^([+(-])?([A-Z]{0,3}\p{Sc})?0?(,)?(?:\.(\d+))?(~)?(?:(%)(\s.*)?|([fsdeg])([^\w.,~+({[-].*)?|(\s.*)?)$/u;
/** Letters straight after the type, for hints that open like a number: `fixed` is a word, `.1fx` a format. */
const LETTER_UNIT_RE = /^(?![A-Za-z]+$)([+(-])?([A-Z]{0,3}\p{Sc})?0?(,)?(?:\.(\d+))?(~)?(?:(%)(%))?([fd])([A-Za-z].*)$/u;
/** `d MMM yyyy` from other libraries, which would otherwise be a whole number and an odd unit. */
const CALENDAR_RE = /^d.*[My]/;
const PICTURE_RE =
  /^([+(-])?([A-Z]{0,3}\p{Sc})?\s?(0|#+0?|[#0]{1,3}(?:,[#0]+)+)(?:\.([#0]+))?([%a])?(\s.*|[^\w\s.,%].*|(?![fsdeg]$)[A-Za-z].*)?$/u;

const cache = new Map<string, NumberFormatSpec | null>();

function parseHint(hint: string): NumberFormatSpec | null {
  if (CALENDAR_RE.test(hint)) return null;
  const picture = PICTURE_RE.exec(hint);
  const m = picture ?? FORMAT_RE.exec(hint) ?? LETTER_UNIT_RE.exec(hint);
  if (!m) return null;
  const shared = { sign: m[1] === '-' ? undefined : (m[1] as NumberFormatSpec['sign']), currency: m[2] };
  if (picture) {
    const decimals = picture[4] ?? '';
    return {
      ...shared,
      group: picture[3].includes(','),
      precision: decimals.length,
      trim: decimals.includes('#'),
      type: picture[5] === 'a' ? 's' : picture[5] === '%' ? '%' : 'f',
      unit: literalUnit(shared.sign, picture[6]),
    };
  }
  return {
    ...shared,
    group: Boolean(m[3]),
    precision: m[4] != null ? Number(m[4]) : undefined,
    trim: Boolean(m[5]),
    type: (m[6] ?? m[8] ?? '') as NumberFormatSpec['type'],
    unit: literalUnit(shared.sign, m[7] ?? m[9] ?? m[10]),
  };
}

/** The unit as it prints: `($,.2f)` spells out a parenthesis the `(` sign adds, and spreadsheets quote text. */
function literalUnit(sign: NumberFormatSpec['sign'], unit: string | undefined): string | undefined {
  return sign === '(' && unit === ')' ? undefined : unit?.replace(/"([^"]*)"/g, '$1');
}

function lookup(spec: string): NumberFormatSpec | null {
  let parsed = cache.get(spec);
  if (parsed === undefined) cache.set(spec, (parsed = parseHint(spec.trim())));
  return parsed;
}

/** Whether a hint uses the supported numeric mini-language rather than date tokens. */
export function isNumberFormat(spec: string): boolean {
  return lookup(spec) !== null;
}

export function parseNumberFormat(spec: string): NumberFormatSpec {
  return lookup(spec) ?? {};
}

const SI_SYMBOLS: Array<[number, string]> = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'k'],
  [1, ''],
  [1e-3, 'm'],
  [1e-6, 'µ'],
  [1e-9, 'n'],
  [1e-12, 'p'],
];

function groupThousands(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// `Number.prototype.toFixed`/`toExponential` accept 0..100 digits and
// `toPrecision` accepts 1..100; anything outside throws a RangeError. A spec may
// legitimately *look* valid (e.g. ".0g" or ".101f") yet land out of range, so we
// clamp the requested digits into the engine's supported window instead of
// crashing the whole render.
function clampDigits(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** Group a plain number's thousands and put in the decimal mark, both as the language writes them. */
function writeDigits(plain: string, grouped = false): string {
  const language = activeLanguage();
  if (!grouped && !language) return plain;
  const end = plain.search(/\D/);
  const whole = end < 0 ? plain : plain.slice(0, end);
  const rest = end < 0 ? '' : plain.slice(end);
  return (grouped ? (language ?? { group: groupThousands }).group(whole) : whole) + (language ? rest.replace('.', language.decimal) : rest);
}

function trimZeros(s: string): string {
  const exponentAt = s.search(/[eE]/);
  const mantissa = exponentAt < 0 ? s : s.slice(0, exponentAt);
  const exponent = exponentAt < 0 ? '' : s.slice(exponentAt);
  return (mantissa.includes('.') ? mantissa.replace(/\.?0+$/, '') : mantissa) + exponent;
}

/** SI-suffixed magnitude (`abs` is non-negative). */
function formatSI(abs: number, precision?: number): string {
  if (abs === 0) return '0';
  let index = SI_SYMBOLS.findIndex(([factor]) => abs >= factor);
  if (index < 0) index = SI_SYMBOLS.length - 1;

  for (;;) {
    const [factor, symbol] = SI_SYMBOLS[index];
    const scaled = abs / factor;
    const digits = precision ?? (scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2);
    const text = scaled.toFixed(clampDigits(digits, 0, 100));
    // Rounding can reach the next unit: 999,950 with one digit is 1M, not 1000k.
    if (index > 0 && Number(text) >= 1000) index--;
    else return trimZeros(text) + symbol;
  }
}

/** Decimals to print when no format asks for a number of them. Past the fourth they mostly come from computing a mean. */
function decimalsWorthReading(abs: number): number {
  return Number(abs.toFixed(4)) === abs ? 4 : Math.max(2, 4 - Math.floor(Math.log10(abs)));
}

/** The digits of a non-negative magnitude, before sign, currency and unit. */
function formatMagnitude(abs: number, format: NumberFormatSpec): string {
  const language = activeLanguage();
  if (format.type === 's' && language && abs >= 1) return language.compact(abs, format.precision);
  return writeDigits(plainMagnitude(abs, format), format.group);
}

function plainMagnitude(abs: number, { precision, type = '', trim }: NumberFormatSpec): string {
  switch (type) {
    case 'f':
    case '%': {
      const body = (type === '%' ? abs * 100 : abs).toFixed(clampDigits(precision ?? (type === '%' ? 0 : 2), 0, 100));
      return trim ? trimZeros(body) : body;
    }
    case 's':
      return formatSI(abs, precision);
    case 'd':
      return String(abs);
    case 'e': {
      const body = abs.toExponential(clampDigits(precision ?? 2, 0, 100));
      return trim ? trimZeros(body) : body;
    }
    case 'g':
      return trimZeros(String(Number(abs.toPrecision(clampDigits(precision ?? 6, 1, 100)))));
    default:
      if (Number.isInteger(abs)) return String(abs);
      if (precision === undefined && abs < 1e-6) return trimZeros(abs.toExponential(5));
      return trimZeros(abs.toFixed(clampDigits(precision ?? decimalsWorthReading(abs), 0, 100)));
  }
}

/** The smallest difference a format can show (0 when it adapts to the value), so axis ticks never repeat a label. */
export function formatStep(spec: string): number {
  const { type, precision } = parseNumberFormat(spec);
  if (type === 'd') return 1;
  if (type === 'f') return 10 ** -(precision ?? 2);
  if (type === '%') return 10 ** -((precision ?? 0) + 2);
  return type === '' && precision !== undefined ? 10 ** -precision : 0;
}

/** Format a number according to a parsed or string spec. */
export function formatNumber(value: number, spec?: string | NumberFormatSpec): string {
  if (value == null || Number.isNaN(value)) return '';
  if (!Number.isFinite(value)) return value > 0 ? '∞' : '-∞';
  const f: NumberFormatSpec = typeof spec === 'string' ? parseNumberFormat(spec) : (spec ?? {});

  const language = activeLanguage();
  let body = formatMagnitude(Math.abs(f.type === 'd' ? Math.round(value) : value), f);
  // A value that rounds to zero loses its sign: "0.00", never "-0.00".
  const negative = value < 0 && /[1-9]/.test(body.replace(/e.*/, ''));
  if (f.type === '%') body = affixed(body, '%', language?.percent);
  if (f.currency) body = affixed(body, f.currency, language ? language.currency : { before: true, gap: '' });
  const sign = negative ? (f.sign === '(' ? '(' : (language?.minus ?? '-')) : f.sign === '+' ? '+' : '';
  return sign + body + (f.unit ?? '') + (sign === '(' ? ')' : '');
}

/** A length of time in brief and in words: `18d`, `18 days`. */
export function formatDuration(value: number, unit: DurationUnit): { short: string; long: string } {
  const language = activeLanguage();
  if (language) return { short: language.duration(value, unit, 'narrow'), long: language.duration(value, unit, 'long') };
  const number = formatNumber(value, ',');
  return { short: number + unit[0], long: `${number} ${unit === 'minute' ? 'min' : value === 1 ? unit : `${unit}s`}` };
}

function affixed(body: string, symbol: string, { before, gap } = { before: false, gap: '' }): string {
  return before ? symbol + gap + body : body + gap + symbol;
}
