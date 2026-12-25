import { describe, expect, it } from 'vitest';
import { formatNumber, isNumberFormat } from './number';
import { formatDate, smartDate } from './date';
import { figurePrinter, formatFigure, formatStep, formatValue, formatCountUp, tickFormat } from './index';

describe('format/number', () => {
  it('groups thousands', () => {
    expect(formatNumber(1234567, ',d')).toBe('1,234,567');
    expect(formatNumber(1234.5, ',.1f')).toBe('1,234.5');
  });

  it('formats fixed and percent', () => {
    expect(formatNumber(3.14159, '.2f')).toBe('3.14');
    expect(formatNumber(0.426, '.0%')).toBe('43%');
    expect(formatNumber(0.426, '.1%')).toBe('42.6%');
  });

  it('formats SI suffixes', () => {
    expect(formatNumber(1200, '.1s')).toBe('1.2k');
    expect(formatNumber(3_400_000, '.1s')).toBe('3.4M');
    expect(formatNumber(950, 's')).toBe('950');
  });

  it('promotes SI suffixes after rounding at unit boundaries', () => {
    expect(formatNumber(999_950, '.1s')).toBe('1M');
    expect(formatNumber(-999_950, '.1s')).toBe('-1M');
    expect(formatNumber(999_950_000, '.1s')).toBe('1B');
    expect(formatNumber(0.000_999_95, '.1s')).toBe('1m');
    expect(formatNumber(0.000_000_999_95, '.1s')).toBe('1µ');
    expect(formatNumber(0.000_000_000_999_95, '.1s')).toBe('1n');
    expect(formatNumber(999.95, 's')).toBe('1k');
  });

  it('prefixes currency and keeps sign outside', () => {
    expect(formatNumber(1234.5, '$,.2f')).toBe('$1,234.50');
    expect(formatNumber(-1234.5, '$,.2f')).toBe('-$1,234.50');
  });

  it('smart default trims and handles integers', () => {
    expect(formatNumber(42)).toBe('42');
    expect(formatNumber(3.1400000000001)).toBe('3.14');
    expect(formatNumber(NaN)).toBe('');
  });

  it('keeps the decimals a value is written with, and five digits of a computed one', () => {
    expect([1.0845, 1013.2541, 151.23].map((value) => formatNumber(value))).toEqual(['1.0845', '1013.2541', '151.23']);
    expect([27.345678912, 1 / 3, 1234.56789, 0.00012345678].map((value) => formatNumber(value))).toEqual(['27.346', '0.33333', '1234.57', '0.00012346']);
  });

  it('rounds figures to the digits that matter', () => {
    expect([260750.07, 1234.567, 27.3456, 0.27349, 0, -12345.6].map((value) => formatFigure(value))).toEqual(['260,750', '1,234.57', '27.35', '0.273', '0', '-12,346']);
    expect(formatFigure(260750.07, '$,.2f')).toBe('$260,750.07');
    // Read side by side, they have the decimals of the largest one, but a small one keeps two digits.
    const labels = (values: number[], hint?: string): string[] => values.map(figurePrinter(values, hint));
    expect(labels([41015.25, 6533.5, 42.42, 6.25, 0.04, NaN])).toEqual(['41,015', '6,534', '42', '6.3', '0.04', '']);
    expect(labels([9294.7, 0.27349, -0.0534])).toEqual(['9,294.7', '0.27', '-0.053']);
    expect(labels([0.27349, 0.0213])).toEqual(['0.273', '0.021']);
    expect(labels([1e-300, 2e-301])).toEqual(['1e-300', '2e-301']);
    expect(labels([41015.25, 6533.5], ',.1f')).toEqual(['41,015.3', '6,533.5']);
  });

  it('writes ticks without decimals none of them has, unless the axis asks for them', () => {
    expect(tickFormat(undefined, '$,.2f', [0, 2000, 4000])).toBe('$,.0f');
    expect(tickFormat(undefined, '$,.2f', [0, 0.5, 1])).toBe('$,.2f');
    expect(tickFormat(undefined, '.1%', [0, 0.05, 0.1])).toBe('.0%');
    expect(tickFormat(undefined, '.1%', [0, 0.025, 0.05])).toBe('.1%');
    expect(tickFormat('$,.2f', '$,.0f', [0, 2000])).toBe('$,.2f');
    expect(tickFormat(undefined, '%b %Y', [0])).toBe('%b %Y');
    expect(tickFormat(undefined, undefined, [0])).toBeUndefined();
  });

  it('keeps tiny nonzero values visible without overriding explicit precision', () => {
    expect(formatNumber(1e-7)).toBe('1e-7');
    expect(formatNumber(-1.234567e-10)).toBe('-1.23457e-10');
    expect(formatNumber(1e-7, '.2f')).toBe('0.00');
    expect(formatNumber(1e-7, '.2')).toBe('0');
  });

  it('never trims zeros from a scientific exponent', () => {
    expect(formatNumber(1.2e-10, '.3g')).toBe('1.2e-10');
    expect(formatNumber(1.2e30, '.3g')).toBe('1.2e+30');
    expect(formatNumber(1.2e30, ',.3g')).toBe('1.2e+30');
  });

  it('avoids negative zero after rounding without losing nonzero signs', () => {
    expect(formatNumber(-0.0001, '.2f')).toBe('0.00');
    expect(formatNumber(-0.0001, '.0%')).toBe('0%');
    expect(formatNumber(-0.0001, '$.2f')).toBe('$0.00');
    expect(formatNumber(-0.01, '.2f')).toBe('-0.01');
  });

  it.each([
    [12.5, '+.1f', '+12.5'],
    [-1234.5, '(,.1f', '(1,234.5)'],
    [1234.5, '€,.2f', '€1,234.50'],
    [1234.5, 'US$,.0f', 'US$1,235'],
    [12.3401, '.3~f', '12.34'],
    [1500, '~s', '1.5k'],
    [12.5, '.1f ms', '12.5 ms'],
    [12.5, '.1f%', '12.5%'],
    [2.5, '.1fx', '2.5x'],
    [1145, '$,.0fK', '$1,145K'],
    [1234.5, '#,##0.00', '1,234.50'],
    [0.426, '0.0%', '42.6%'],
    [1234.5, '$0,0', '$1,235'],
    [1200, '0.0a', '1.2k'],
    [2.5, '0.0x', '2.5x'],
    [1145, '#,##0 "kg"', '1,145 kg'],
  ])('formats %s with "%s"', (value, format, expected) => {
    expect(formatNumber(value, format)).toBe(expected);
  });

  it('does not take words or calendar patterns for number formats', () => {
    expect(['fixed', 'day', 'decimal', 'd MMM yyyy', 'd/M/yy'].map(isNumberFormat)).toEqual([false, false, false, false, false]);
  });

  it('knows the smallest step a format can tell apart', () => {
    expect(['d', ',.0f', '.2f', '.0%', '0.0'].map(formatStep)).toEqual([1, 1, 0.01, 0.01, 0.1]);
    expect(formatStep('.2s')).toBe(0);
  });

  describe('formatCountUp', () => {
    it('mirrors an integer target under the smart default (no flashing decimals)', () => {
      // A tween frame between integers rounds to a whole number instead of
      // showing the raw interpolated float (e.g. 51.837948 → "52").
      expect(formatCountUp(51.837948, 47)).toBe('52');
      expect(formatCountUp(823.4491, 1284)).toBe('823');
      expect(formatCountUp(47, 47)).toBe('47');
    });

    it('mirrors a fractional target’s own decimal places', () => {
      expect(formatCountUp(3.14159, 2.5)).toBe('3.1');
      expect(formatCountUp(12.98, 51.83)).toBe('12.98');
    });

    it('defers to an explicit format (decimals already fixed)', () => {
      expect(formatCountUp(50, 100, ',.0f')).toBe('50');
      expect(formatCountUp(0.213, 0.42, '.0%')).toBe('21%');
      expect(formatCountUp(1234.5, 5000, '$,.0f')).toBe('$1,235');
    });

    it('reaches tiny targets without rounding the final value to zero', () => {
      expect(formatCountUp(1e-7, 1e-7)).toBe('1e-7');
      expect(formatCountUp(5.1234e-8, 1e-7)).toBe('5e-8');
      expect(formatCountUp(1.2e-200, 1.2e-200)).toBe('1.2e-200');
    });
  });

  it('clamps out-of-range precision instead of crashing (B12)', () => {
    // toPrecision needs 1..100: ".0g" would throw a RangeError unguarded.
    expect(() => formatNumber(1.23, '.0g')).not.toThrow();
    expect(formatNumber(1.23, '.0g')).toBe('1');
    expect(formatNumber(12345, '.0g')).toBe('10000');
    // toFixed/toExponential need 0..100: ".101f"/".200e" would throw unguarded.
    expect(() => formatNumber(1.23, '.101f')).not.toThrow();
    expect(formatNumber(1.23, '.101f').startsWith('1.2')).toBe(true);
    expect(() => formatNumber(1.23, '.200e')).not.toThrow();
    expect(formatNumber(1.23, '.200e').startsWith('1.2')).toBe(true);
    // Percent, SI, and the smart-default float path are all guarded too.
    expect(() => formatNumber(0.5, '.101%')).not.toThrow();
    expect(formatNumber(1500, '.101s')).toBe('1.5k');
    expect(() => formatNumber(3.14159, '.150')).not.toThrow();
  });
});

describe('format/date', () => {
  const d = new Date(2024, 0, 5, 14, 30, 0); // Jan 5 2024 14:30 local

  it('formats with strftime tokens', () => {
    expect(formatDate(d, '%Y-%m-%d')).toBe('2024-01-05');
    expect(formatDate(d, '%b %e, %Y')).toBe('Jan 5, 2024');
    expect(formatDate(d, '%H:%M')).toBe('14:30');
    expect(formatDate(d, '%I:%M %p')).toBe('02:30 PM');
    expect(formatDate(d, '%-m/%-d, %-I %p')).toBe('1/5, 2 PM');
    expect(formatDate(d, 'Q%q %Y, week %V')).toBe('Q1 2024, week 01');
  });

  it('smartDate picks granularity from the step', () => {
    expect(smartDate(d, 2 * 60 * 1000)).toBe('14:30');
    expect(smartDate(d, 5 * 24 * 60 * 60 * 1000)).toBe('Jan 5');
    expect(smartDate(d, 60 * 24 * 60 * 60 * 1000)).toBe('Jan 2024');
  });

  it('names the day at midnight on an hourly axis', () => {
    expect(smartDate(new Date(2024, 0, 6), 6 * 60 * 60 * 1000)).toBe('Jan 6');
  });
});

describe('format/formatValue', () => {
  it('routes by value type and hint', () => {
    expect(formatValue(1234, ',d')).toBe('1,234');
    expect(formatValue(0.5, '.0%')).toBe('50%');
    expect(formatValue(new Date(2024, 0, 1), '%Y')).toBe('2024');
    expect(formatValue('West')).toBe('West');
    expect(formatValue(null)).toBe('');
  });

  it('formats ISO date strings when given a date hint', () => {
    expect(formatValue('2024-01-15', '%Y')).toBe('2024');
    expect(formatValue('2024-01-15', '%b %Y')).toBe('Jan 2024');
    // Date-only ISO strings are parsed in local time, so the calendar day is
    // exact regardless of the host timezone (no UTC off-by-one).
    expect(formatValue('2024-05-03', '%b %e, %Y')).toBe('May 3, 2024');
    expect(formatValue('2024-12-31', '%Y-%m-%d')).toBe('2024-12-31');
    // Non-date strings with a date hint fall through unchanged.
    expect(formatValue('not-a-date', '%Y')).toBe('not-a-date');
    // Plain strings without a hint are untouched.
    expect(formatValue('2024-01-15')).toBe('2024-01-15');
  });

  it('honors explicit numeric formats for numeric strings without mistaking percentages for dates', () => {
    expect(formatValue('1234.5', '$,.2f')).toBe('$1,234.50');
    expect(formatValue('0.426', '.1%')).toBe('42.6%');
    expect(formatValue('42', '.0%')).toBe('4200%');
    expect(formatValue('0.426', ' .1% ')).toBe('42.6%');
    expect(formatValue('not a number', '.2f')).toBe('not a number');
    expect(formatValue('00123')).toBe('00123');
    expect(formatValue('2024-05-03', '%Y')).toBe('2024');
  });

  it('reads a four-digit number as a year when the format asks for one', () => {
    expect(formatValue(2024, '%Y')).toBe('2024');
    expect(formatValue(new Date(2024, 4, 1).getTime(), '%Y')).toBe('2024');
  });
});
