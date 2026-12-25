import { isDateFormat, isNumberFormat, unknownDateTokens } from '../../format';

/** Words used in place of a format. "currency" names no symbol, so it is only ever suggested. */
const NAMED_FORMATS: Record<string, string> = {
  currency: '$,.2f',
  percent: '.1%',
  percentage: '.1%',
  integer: ',d',
  number: ',',
  decimal: ',.2f',
  compact: '.1s',
  short: '.1s',
  date: '%b %e, %Y',
  datetime: '%b %e, %Y %H:%M',
  time: '%H:%M',
  month: '%b %Y',
  year: '%Y',
};

/** Moment/date-fns style tokens and their strftime equivalents. */
const CALENDAR_TOKENS: Record<string, string> = {
  YYYY: '%Y', yyyy: '%Y', YY: '%y', yy: '%y', Q: '%q', MMMM: '%B', MMM: '%b', MM: '%m', M: '%-m',
  DD: '%d', dd: '%d', D: '%e', d: '%e', dddd: '%A', EEEE: '%A', ddd: '%a', EEE: '%a',
  HH: '%H', H: '%-H', hh: '%I', h: '%-I', mm: '%M', ss: '%S', A: '%p', a: '%P',
};

function fromCalendarPattern(hint: string): string | undefined {
  let known = true;
  const pattern = hint.replace(/([A-Za-z])\1*/g, (token) => {
    known &&= token in CALENDAR_TOKENS;
    return CALENDAR_TOKENS[token] ?? token;
  });
  return known && pattern !== hint ? pattern : undefined;
}

/** `{:,.2f}` and `%.2f` wrap the same number format this library writes bare. */
function fromTemplate(hint: string): string | undefined {
  const inner = /^\{:?([^{}]*)\}(.*)$/.exec(hint);
  const bare = inner ? inner[1] + inner[2] : hint.replace(/^%(?=[.,\d])/, '');
  return bare !== hint && isNumberFormat(bare) ? bare : undefined;
}

export interface FormatProblem {
  message: string;
  suggestion?: string;
  /** The suggestion says exactly what the hint did, so it is safe to apply. */
  certain?: boolean;
}

/** Explain a format hint the formatter would ignore or print literally; null when it works. */
export function formatProblem(hint: string): FormatProblem | null {
  if (isNumberFormat(hint)) return null;
  if (isDateFormat(hint)) {
    const unknown = unknownDateTokens(hint);
    return unknown.length ? { message: `"${hint}" contains ${unknown.join(', ')}, which is not a date directive and prints as written.` } : null;
  }
  const named = NAMED_FORMATS[hint.trim().toLowerCase()];
  const translated = named ?? fromTemplate(hint) ?? fromCalendarPattern(hint);
  return {
    message: `"${hint}" is neither a number format (such as ",.2f") nor a date pattern (such as "%b %Y"), so it is ignored.`,
    ...(translated ? { suggestion: translated, certain: !translated.startsWith('$') } : {}),
  };
}
