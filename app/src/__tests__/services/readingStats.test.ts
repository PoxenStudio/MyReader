import { describe, expect, test } from 'vitest';
import {
  addDays,
  daysBetween,
  getCalendarDays,
  getReadingBars,
  parseDateKey,
  shiftPeriod,
  startOfWeek,
  sumDailyRange,
  toDateKey,
} from '@/services/statistics/readingStats';
import { formatReadingDuration, formatRelativeChange } from '@/components/stats/format';

describe('readingStats date helpers', () => {
  test('round-trips a date key without a timezone shift', () => {
    expect(toDateKey(parseDateKey('2026-02-01'))).toBe('2026-02-01');
    expect(toDateKey(addDays(parseDateKey('2026-12-31'), 1))).toBe('2027-01-01');
  });

  test('weeks start on Monday', () => {
    // 2026-01-01 is a Thursday, so its week starts on 2025-12-29.
    expect(toDateKey(startOfWeek(parseDateKey('2026-01-01')))).toBe('2025-12-29');
    expect(toDateKey(shiftPeriod('week', parseDateKey('2026-01-01'), -1))).toBe('2025-12-22');
    expect(toDateKey(shiftPeriod('week', parseDateKey('2026-01-01'), 1))).toBe('2026-01-05');
  });

  test('month grids are Monday-first and padded to full weeks', () => {
    const days = getCalendarDays(parseDateKey('2026-02-01'));
    // 2026-02-01 is a Sunday: six leading blanks, 28 days, 35 cells total.
    expect(days).toHaveLength(35);
    expect(days.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(days[6] && toDateKey(days[6])).toBe('2026-02-01');
    expect(days[33] && toDateKey(days[33])).toBe('2026-02-28');
    expect(days.slice(34)).toEqual([null]);
  });

  test('week and year bars use the daily map', () => {
    const daily = new Map([
      ['2026-01-05', 60],
      ['2026-02-01', 120],
    ]);
    const week = getReadingBars(daily, 'week', parseDateKey('2026-01-05'));
    expect(week).toHaveLength(7);
    expect(week[0]!.dateKey).toBe('2026-01-05');
    expect(week[0]!.seconds).toBe(60);
    expect(week[6]!.dateKey).toBe('2026-01-11');

    const year = getReadingBars(daily, 'year', parseDateKey('2026-06-15'));
    expect(year).toHaveLength(12);
    expect(year[0]!.dateKey).toBe('2026-01');
    expect(year[0]!.seconds).toBe(60);
    expect(year[1]!.dateKey).toBe('2026-02');
    expect(year[1]!.seconds).toBe(120);
    expect(year.reduce((sum, bar) => sum + bar.seconds, 0)).toBe(180);
  });

  test('sumDailyRange includes both ends', () => {
    const daily = new Map([
      ['2026-11-28', 60],
      ['2026-11-29', 120],
      ['2026-11-30', 180],
    ]);
    expect(sumDailyRange(daily, '2026-11-28', '2026-11-29')).toBe(180);
    expect(sumDailyRange(daily, '2026-11-29', '2026-11-30')).toBe(300);
  });

  test('daysBetween counts calendar days across month/year boundaries', () => {
    expect(daysBetween('2026-11-01', '2026-11-30')).toBe(29);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysBetween('2026-01-01', '2027-01-01')).toBe(365);
  });
});

describe('readingStats formatting', () => {
  const t = (key: string, options?: Record<string, string | number>) =>
    Object.entries(options ?? {}).reduce(
      (text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
      key,
    );

  test('formats minutes, hours and mixed durations', () => {
    expect(formatReadingDuration(0, t)).toBe('0m');
    expect(formatReadingDuration(45 * 60, t)).toBe('45m');
    expect(formatReadingDuration(2 * 3600, t)).toBe('2h');
    expect(formatReadingDuration(2 * 3600 + 36 * 60, t)).toBe('2h 36m');
  });

  test('reports relative week-over-week change when comparable', () => {
    expect(formatRelativeChange(120, 100)).toBe('+20%');
    expect(formatRelativeChange(80, 100)).toBe('-20%');
    expect(formatRelativeChange(100, 100)).toBeNull();
    expect(formatRelativeChange(120, 0)).toBeNull();
    expect(formatRelativeChange(0, 0)).toBeNull();
    expect(formatRelativeChange(1_000_000, 100)).toBe('+999%');
  });
});
