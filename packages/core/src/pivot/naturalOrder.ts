import { formatDate } from '../format/date';
import { activeLanguage, textOrder } from '../format/locale';
import { isTemporalValue } from '../util/calendar';
import { toKey, toNumber, toTime } from '../util/data';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** Weeks start on Sunday, as in the calendar heatmap and the `week` time unit. */
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** A name of at least three letters, optionally with a year: "Mar", "Sept.", "March 2024", "Mar '24". */
const NAMED_PERIOD = /^([a-z]{3,})\.?(?:[\s,'’-]+(\d{4}|\d{2}))?$/i;

function indexOfName(names: readonly string[], text: string): number {
  const index = names.findIndex((name) => name.startsWith(text.toLowerCase()));
  return index < 0 ? NaN : index;
}

function monthRank(value: unknown): number {
  const [, name, year] = NAMED_PERIOD.exec(String(value)) ?? [];
  return name ? Number(year ?? 0) * 12 + indexOfName(MONTHS, name) : NaN;
}

function weekdayRank(value: unknown): number {
  const [, name, year] = NAMED_PERIOD.exec(String(value)) ?? [];
  return name && !year ? indexOfName(WEEKDAYS, name) : NaN;
}

/** The position of a month or weekday that is named in the chart's own language. */
function localRank(dates: readonly Date[], ...patterns: string[]): (value: unknown) => number {
  return (value) => {
    const index = activeLanguage() ? dates.findIndex((date) => patterns.some((pattern) => formatDate(date, pattern) === value)) : -1;
    return index < 0 ? NaN : index;
  };
}

/** Ways to place a value on a line, tried in turn; NaN means "not that kind of value". */
const RANKS: ReadonlyArray<(value: unknown) => number> = [
  (value) => (typeof value === 'number' || typeof value === 'string' ? toNumber(value) : NaN),
  (value) => (isTemporalValue(value) ? toTime(value) : NaN),
  monthRank,
  weekdayRank,
  localRank(Array.from({ length: 12 }, (_, month) => new Date(2023, month, 1)), '%b', '%B'),
  localRank(Array.from({ length: 7 }, (_, day) => new Date(2023, 0, 1 + day)), '%a', '%A'),
];

/**
 * The order a reader expects of these group values: numbers by size, dates and month
 * or weekday names by calendar, anything else alphabetically. One reading has to fit
 * every value; blanks don't count and come first. Compares values by their `toKey`.
 */
export function naturalOrder(values: readonly unknown[]): (keyA: string, keyB: string) => number {
  const present = values.filter((value) => toKey(value) !== '');
  const rank = RANKS.find((candidate) => present.length > 0 && present.every((value) => !Number.isNaN(candidate(value))));
  const ranks = new Map(rank ? present.map((value) => [toKey(value), rank(value)]) : []);
  const { compare } = textOrder();
  return (a, b) => {
    if (a === '' || b === '') return a === b ? 0 : a === '' ? -1 : 1;
    return (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0) || compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
  };
}
