import { afterEach, describe, expect, it } from 'vitest';
import { timeTickFormat, timeTicks } from './index';

/**
 * Calendar ticks are computed in LOCAL time so they line up with `toDate`'s
 * local parsing of bare ISO dates and `formatDate`'s local rendering. Tests use
 * local date constructors on both sides so they stay timezone-independent.
 */
const local = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number =>
  new Date(y, mo, d, h, mi, s).getTime();

describe('time ticks', () => {
  it('selects and aligns sub-day intervals', () => {
    const values = timeTicks(local(2024, 0, 1, 0, 7), local(2024, 0, 1, 1, 0), 4);

    expect(values).toEqual([
      local(2024, 0, 1, 0, 0),
      local(2024, 0, 1, 0, 15),
      local(2024, 0, 1, 0, 30),
      local(2024, 0, 1, 0, 45),
      local(2024, 0, 1, 1, 0),
    ]);
  });

  it('supports reversed ranges', () => {
    expect(timeTicks(local(2024, 0, 1, 0, 1), local(2024, 0, 1, 0, 0), 2)).toEqual([
      local(2024, 0, 1, 0, 1),
      local(2024, 0, 1, 0, 0, 30),
      local(2024, 0, 1, 0, 0),
    ]);
  });

  it('selects month intervals and aligns to calendar boundaries', () => {
    expect(timeTicks(local(2024, 0, 15), local(2024, 4, 10), 4)).toEqual([
      local(2024, 0, 1),
      local(2024, 1, 1),
      local(2024, 2, 1),
      local(2024, 3, 1),
      local(2024, 4, 1),
      local(2024, 5, 1),
    ]);
  });

  it('formats labels based on tick spacing', () => {
    const minuteTicks = [local(2024, 0, 1, 0, 0), local(2024, 0, 1, 0, 15)];
    const dayTicks = [local(2024, 0, 1), local(2024, 0, 2)];
    const monthTicks = [local(2024, 0, 1), local(2024, 1, 1)];
    const yearTicks = [local(2024, 0, 1), local(2025, 0, 1)];

    expect(timeTickFormat(minuteTicks)(minuteTicks[1])).toBe('00:15');
    expect(timeTickFormat(dayTicks)(dayTicks[0])).toBe('Jan 1');
    expect(timeTickFormat(monthTicks)(monthTicks[1])).toBe('Feb');
    expect(timeTickFormat(yearTicks)(yearTicks[0])).toBe('2024');
  });

  it('keeps ticks distinct across spans from milliseconds to millennia', () => {
    const start = local(2024, 0, 1, 12);
    const brief = timeTicks(start, start + 400, 5);
    expect(brief.length).toBeGreaterThan(2);
    expect(new Set(brief).size).toBe(brief.length);
    const long = timeTicks(local(1000, 0, 1), local(2900, 0, 1), 5);
    expect(long.length).toBeLessThanOrEqual(10);
    expect(long.every((tick) => new Date(tick).getMonth() === 0)).toBe(true);
  });
});

describe('time ticks — timezone alignment (regression)', () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it('aligns calendar ticks to local month starts west of UTC', () => {
    // Pacific is UTC-7/-8: flooring month boundaries in UTC lands a tick on the
    // last day of the previous month locally, mislabeling and mispositioning it.
    process.env.TZ = 'America/Los_Angeles';

    // Mirrors how `toDate` parses bare "YYYY-MM" data: local midnight on the 1st.
    const jan = new Date(2025, 0, 1).getTime();
    const dec = new Date(2025, 11, 1).getTime();
    const ticks = timeTicks(jan, dec, 7);

    expect(ticks.length).toBeGreaterThan(1);
    for (const t of ticks) {
      const d = new Date(t);
      expect(d.getDate()).toBe(1);
      expect(d.getHours()).toBe(0);
      expect(d.getMinutes()).toBe(0);
    }

    // The April datum (local Apr 1) coincides exactly with a generated tick, so
    // its gridline sits on April's point — not on the next month's.
    expect(ticks).toContain(new Date(2025, 3, 1).getTime());
  });

  it.each(['America/New_York', 'Asia/Kolkata'])('keeps hourly ticks on round local hours in %s', (zone) => {
    process.env.TZ = zone;
    // March 10, 2024 is 23 hours long in New York; Kolkata is 5.5 hours off UTC.
    const hours = timeTicks(new Date(2024, 2, 9).getTime(), new Date(2024, 2, 12).getTime(), 12).map((tick) => new Date(tick));
    expect(hours.length).toBeGreaterThan(8);
    for (const tick of hours) {
      expect(tick.getMinutes()).toBe(0);
      expect(tick.getHours() % 6).toBe(0);
    }
  });
});
