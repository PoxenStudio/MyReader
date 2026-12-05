'use client';

import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import { MdChevronLeft, MdChevronRight } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { getCalendarDays, parseDateKey, toDateKey } from '@/services/statistics/readingStats';
import { getLocale } from '@/utils/misc';
import { formatReadingDuration } from './format';

// Opacity of a solid `bg-base-content` layer. Element opacity survives the
// daisyUI fallback palette (old Android WebView) and the e-ink override,
// while color alpha does not.
const LEVEL_OPACITY = [0, 0.18, 0.38, 0.62, 1];

interface ReadingMonthCalendarProps {
  daily: Map<string, number>;
  /** Site-timezone `YYYY-MM-DD`. */
  todayKey: string;
}

const levelFor = (seconds: number): number => {
  if (seconds <= 0) return 0;
  if (seconds < 15 * 60) return 1;
  if (seconds < 30 * 60) return 2;
  if (seconds < 60 * 60) return 3;
  return 4;
};

const ReadingMonthCalendar: React.FC<ReadingMonthCalendarProps> = ({ daily, todayKey }) => {
  const _ = useTranslation();
  const locale = getLocale();
  const today = parseDateKey(todayKey);
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));

  useEffect(() => {
    const nextToday = parseDateKey(todayKey);
    setMonth(new Date(nextToday.getFullYear(), nextToday.getMonth(), 1));
  }, [todayKey]);

  const monthKey = toDateKey(month).slice(0, 7);
  const currentMonthKey = todayKey.slice(0, 7);
  const isCurrentMonth = monthKey === currentMonthKey;
  const days = getCalendarDays(month);
  const monthTotal = [...daily].reduce(
    (sum, [key, seconds]) => (key <= todayKey && key.startsWith(monthKey) ? sum + seconds : sum),
    0,
  );
  const time = (seconds: number) => formatReadingDuration(seconds, _);

  // A known Monday (2024-01-01) gives locale-correct weekday headers while
  // keeping the grid Monday-first.
  const weekdayLabels = Array.from({ length: 7 }, (_, index) =>
    new Date(2024, 0, 1 + index).toLocaleDateString(locale, { weekday: 'narrow' }),
  );

  const changeMonth = (delta: number) => {
    setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1));
  };

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between'>
        <span className='font-medium tabular-nums'>
          {month.toLocaleDateString(locale, { month: 'long', year: 'numeric' })}
        </span>
        <div className='flex items-center gap-1'>
          <button
            type='button'
            aria-label={_('Previous Month')}
            onClick={() => changeMonth(-1)}
            className='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0'
          >
            <MdChevronLeft className='h-5 w-5 rtl:rotate-180' />
          </button>
          <button
            type='button'
            aria-label={_('Next Month')}
            disabled={isCurrentMonth}
            onClick={() => changeMonth(1)}
            className='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0 disabled:bg-transparent'
          >
            <MdChevronRight className='h-5 w-5 rtl:rotate-180' />
          </button>
        </div>
      </div>

      <div className='text-base-content/60 grid grid-cols-7 gap-1 text-center text-[0.7em]'>
        {weekdayLabels.map((label, index) => (
          <span key={`${label}-${index}`}>{label}</span>
        ))}
      </div>
      <div className='grid grid-cols-7 gap-1'>
        {days.map((day, index) => {
          if (!day) return <span key={`pad-${index}`} className='aspect-square' />;
          const key = toDateKey(day);
          const seconds = daily.get(key) ?? 0;
          const level = levelFor(seconds);
          return (
            <span
              key={key}
              title={`${day.toLocaleDateString(locale, {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
              })} · ${time(seconds)}`}
              className={clsx(
                'relative flex aspect-square items-center justify-center overflow-hidden rounded-[4px] text-[0.7em] tabular-nums',
                level === 0 && 'bg-base-200',
                level >= 4 ? 'text-base-100' : 'text-base-content',
                key > todayKey && 'opacity-40',
              )}
            >
              {level > 0 && (
                <span
                  aria-hidden='true'
                  className='bg-base-content absolute inset-0'
                  style={{ opacity: LEVEL_OPACITY[level] }}
                />
              )}
              <span className='relative'>{day.getDate()}</span>
            </span>
          );
        })}
      </div>

      <div className='text-base-content/70 text-[0.85em] tabular-nums'>
        {_('{{time}} this month', { time: time(monthTotal) })}
      </div>
    </div>
  );
};

export default ReadingMonthCalendar;
