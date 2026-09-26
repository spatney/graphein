import { describe, expect, it } from 'vitest';
import { formatNumber } from './number';
import { formatDate, smartDate } from './date';
import { formatValue, formatCountUp } from './index';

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
  });

  it('smartDate picks granularity from the step', () => {
    expect(smartDate(d, 2 * 60 * 1000)).toBe('14:30');
    expect(smartDate(d, 5 * 24 * 60 * 60 * 1000)).toBe('Jan 5');
    expect(smartDate(d, 60 * 24 * 60 * 60 * 1000)).toBe('Jan 2024');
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
});
