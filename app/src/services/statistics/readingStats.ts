// Date/aggregation helpers for the reading-statistics dashboard.
//
// The dashboard is fed by MyBooks' `/user/reading_range`, whose keys are
// already site-timezone `YYYY-MM-DD` strings. Everything here treats those
// strings as calendar dates — never as epoch timestamps — so a client in a
// different timezone cannot shift a bucket into the previous/next day.
// Weeks start on Monday to match MyBooks' own `/history` page.

export type ReadingRange = 'week' | 'month' | 'year';

export interface ReadingBar {
  /** `YYYY-MM-DD` for a day, `YYYY-MM` for a month in the year view. */
  dateKey: string;
  /** Calendar date used only for labels/layout. */
  date: Date;
  seconds: number;
}

/** Parses a `YYYY-MM-DD` key as a *local* calendar date (no UTC shift). */
export const parseDateKey = (key: string): Date => {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
};

/** `YYYY-MM-DD` for a local calendar date. */
export const toDateKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;

export const addDays = (date: Date, days: number): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/** Monday-first start of the week containing `date`. */
export const startOfWeek = (date: Date): Date => {
  const offset = (date.getDay() + 6) % 7;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
};

/** Monday-first month grid, padded with nulls to complete weeks. */
export const getCalendarDays = (month: Date): (Date | null)[] => {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return Array.from({ length: Math.ceil((offset + length) / 7) * 7 }, (_, index) => {
    const day = index - offset + 1;
    return day < 1 || day > length ? null : new Date(month.getFullYear(), month.getMonth(), day);
  });
};

/** Start of the week/month/year `delta` periods from the one holding `date`. */
export const shiftPeriod = (range: ReadingRange, date: Date, delta: number): Date => {
  if (range === 'year') return new Date(date.getFullYear() + delta, 0, 1);
  if (range === 'month') return new Date(date.getFullYear(), date.getMonth() + delta, 1);
  return addDays(startOfWeek(date), 7 * delta);
};

const sumMonth = (daily: Map<string, number>, prefix: string): number => {
  let seconds = 0;
  for (const [key, value] of daily) {
    if (key.startsWith(prefix)) seconds += value;
  }
  return seconds;
};

/**
 * Bars for each day of the week/month holding `date`, or for each month of its
 * year. Month bars use the `YYYY-MM` prefix so callers can format them without
 * inventing a fake day.
 */
export const getReadingBars = (
  daily: Map<string, number>,
  range: ReadingRange,
  date: Date,
): ReadingBar[] => {
  const start = shiftPeriod(range, date, 0);
  if (range === 'year') {
    return Array.from({ length: 12 }, (_, index) => {
      const month = new Date(start.getFullYear(), index, 1);
      const dateKey = toDateKey(month).slice(0, 7);
      return { dateKey, date: month, seconds: sumMonth(daily, dateKey) };
    });
  }
  const end = shiftPeriod(range, start, 1);
  const bars: ReadingBar[] = [];
  for (let day = start; day < end; day = addDays(day, 1)) {
    const dateKey = toDateKey(day);
    bars.push({ dateKey, date: day, seconds: daily.get(dateKey) ?? 0 });
  }
  return bars;
};

/** Sums the daily map over an inclusive `[start, end]` date-key range. */
export const sumDailyRange = (
  daily: Map<string, number>,
  startKey: string,
  endKey: string,
): number => {
  let seconds = 0;
  for (let day = parseDateKey(startKey); toDateKey(day) <= endKey; day = addDays(day, 1)) {
    seconds += daily.get(toDateKey(day)) ?? 0;
  }
  return seconds;
};

/** Whole calendar days from `startKey` to `endKey` (end exclusive), DST-safe. */
export const daysBetween = (startKey: string, endKey: string): number => {
  const start = parseDateKey(startKey);
  const end = parseDateKey(endKey);
  return Math.round(
    (Date.UTC(end.getFullYear(), end.getMonth(), end.getDate()) -
      Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) /
      86400000,
  );
};
