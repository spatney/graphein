// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { formatDate, formatDuration, formatNumber, formatValue, inLocale, prettyDate, smartDate, withLocale, word } from './index';

/** Languages separate with several kinds of space; which one is up to the Unicode data. */
const inLanguage = (tag: string, text: () => string): string => withLocale(tag, text).replace(/[\u00a0\u202f]/g, ' ');
const afternoon = new Date(2024, 0, 5, 14, 30);
const DAY = 86_400_000;

describe('numbers in a language', () => {
  it.each([
    ['de-DE', [',.2f', 1234567.891], '1.234.567,89'],
    ['de-DE', [undefined, 1234.5], '1234,5'],
    ['de-DE', ['€,.2f', -1234.5], '-1.234,50 €'],
    ['de-DE', ['.1%', 0.4256], '42,6 %'],
    ['de-DE', ['s', 12_345_678], '12,3 Mio.'],
    ['fr-FR', [',.0f', 1234567], '1 234 567'],
    ['es-ES', [',.0f', 1234], '1234'],
    ['en-IN', [',.0f', 1234567], '12,34,567'],
    ['ja-JP', ['.0s', 12_345_678], '1235万'],
    ['tr-TR', ['.0%', 0.42], '%42'],
    ['ar-EG', [',.0f', 1234], '1,234'],
  ] as const)('%s writes %j as %s', (tag, [format, value], expected) => {
    expect(inLanguage(tag, () => formatNumber(value, format))).toBe(expected);
  });

  it('keeps small SI units and literal ones', () => {
    expect(inLanguage('de-DE', () => formatNumber(0.0052, 's'))).toBe('5,2m');
    expect(inLanguage('de-DE', () => formatNumber(12.5, '.1f ms'))).toBe('12,5 ms');
  });

  it('writes durations with the language\'s own units', () => {
    expect(formatDuration(18, 'day')).toEqual({ short: '18d', long: '18 days' });
    expect(withLocale('de-DE', () => formatDuration(1, 'day').long)).toBe('1 Tag');
    expect(withLocale('de-DE', () => formatDuration(1.5, 'hour').long)).toBe('1,5 Stunden');
  });
});

describe('dates in a language', () => {
  it('puts named months and weekdays in the language\'s order', () => {
    expect(withLocale('en-GB', () => prettyDate(afternoon))).toBe('5 Jan 2024 14:30');
    expect(withLocale('de-DE', () => formatDate(afternoon, '%A, %B %e, %Y'))).toBe('Freitag, 5. Januar 2024');
    expect(withLocale('ja-JP', () => smartDate(afternoon, 31 * DAY))).toBe('2024年1月');
    expect(withLocale('fr-FR', () => formatDate(afternoon, '%B'))).toBe('janvier');
  });

  it('leaves numeric patterns as they are written', () => {
    expect(withLocale('de-DE', () => formatDate(afternoon, '%Y-%m-%d %H:%M'))).toBe('2024-01-05 14:30');
    expect(withLocale('de-DE', () => formatDate(afternoon, "%B '%y"))).toBe("Januar '24");
  });
});

describe('withLocale', () => {
  it('ends with the work it was set for, and nests', () => {
    withLocale('de-DE', () => {
      expect(withLocale(undefined, () => formatNumber(1234.5, ','))).toBe('1,234.5');
      expect(formatNumber(1234.5, ',')).toBe('1.234,5');
      expect(() => withLocale('fr', () => { throw new Error('stop'); })).toThrow('stop');
      expect(formatNumber(1234.5, ',')).toBe('1.234,5');
    });
    expect(formatNumber(1234.5, ',')).toBe('1,234.5');
  });

  it('travels with a callback', () => {
    const later = withLocale('de-DE', () => inLocale((value: number) => formatNumber(value)));
    expect(later(0.5)).toBe('0,5');
  });

  it.each(['german', 'en_US', 'not a tag', 'en-US'])('formats %j as English, never in the language of the machine', (tag) => {
    expect(withLocale(tag, () => `${formatNumber(1234.5, ',')} ${prettyDate(afternoon)}`)).toBe('1,234.5 Jan 5, 2024 14:30');
  });

  it('translates built-in words and fills in their placeholders', () => {
    withLocale({ words: { '+{n} more': '{n} weitere', true: 'ja' } }, () => {
      expect(word('+{n} more', { n: 3 })).toBe('3 weitere');
      expect(word('Total')).toBe('Total');
      expect(formatValue(true)).toBe('ja');
    });
  });
});
