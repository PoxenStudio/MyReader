'use client';

import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import { MdChevronLeft, MdChevronRight } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { parseDateKey, toDateKey } from '@/services/statistics/readingStats';
import { getLocale } from '@/utils/misc';
import { formatDateKey, formatReadingDuration } from './format';

// Half a year spans at most 28 Monday-first weeks; both halves use the same
// column count so their cells line up.
const WEEKS = 28;
// Levels are expressed as the opacity of a solid `bg-base-content` layer,
// never as a color alpha. daisyUI's fallback palette (old Android WebView)
// and the e-ink override both drop color alpha, which would collapse every
// level into one solid block; element opacity survives both.
const LEVEL_OPACITY = [0, 0.18, 0.38, 0.62, 1];

interface ReadingHeatmapProps {
  daily: Map<string, number>;
  /** Site-timezone `YYYY-MM-DD`. */
  todayKey: string;
}

const getHalfYear = (year: number, startMonth: number) => {
  const first = new Date(year, startMonth, 1);
  const days: (Date | null)[] = Array.from({ length: (first.getDay() + 6) % 7 }, () => null);
  for (let d = first; d.getMonth() < startMonth + 6 && d.getFullYear() === year; ) {
    days.push(d);
    d = new Date(year, d.getMonth(), d.getDate() + 1);
  }
  return days;
};

const ReadingHeatmap: React.FC<ReadingHeatmapProps> = ({ daily, todayKey }) => {
  const _ = useTranslation();
  const currentYear = parseDateKey(todayKey).getFullYear();
  const [year, setYear] = useState(currentYear);
  const [selected, setSelected] = useState<string | null>(null);
  const pointerFocus = useRef(false);

  useEffect(() => {
    setYear(parseDateKey(todayKey).getFullYear());
    setSelected(null);
  }, [todayKey]);

  const locale = getLocale();
  const firstYear = Math.min(
    currentYear,
    ...[...daily.keys()].map((key) => Number(key.slice(0, 4))),
  );
  const yearDays = [...daily].filter(
    ([key, seconds]) => key <= todayKey && key.startsWith(`${year}-`) && seconds > 0,
  );
  const yearTotal = yearDays.reduce((sum, [, seconds]) => sum + seconds, 0);
  const sorted = yearDays.map(([, seconds]) => seconds).sort((a, b) => a - b);
  // A year with only a few reading days has degenerate quartiles (every
  // threshold equals the same value), which would paint all of them at level
  // 4; fall back to fixed 15/30/60-minute bands in that case.
  const quartiles =
    sorted.length >= 4
      ? [0.25, 0.5, 0.75].map((q) => sorted[Math.floor(q * sorted.length)] ?? 0)
      : [15 * 60, 30 * 60, 60 * 60];
  const time = (seconds: number) => formatReadingDuration(seconds, _);

  const getLevel = (seconds: number) =>
    seconds <= 0 ? 0 : 1 + quartiles.filter((threshold) => seconds >= threshold).length;

  const formatDay = (key: string) =>
    formatDateKey(key, locale, { weekday: 'short', month: 'short', day: 'numeric' });

  // Hover only outlines the day under the pointer (with a tooltip); the status
  // line changes on a deliberate click, tap or arrow key.
  const handleClick = (event: React.MouseEvent) => {
    pointerFocus.current = false;
    const date = (event.target as HTMLElement).closest<HTMLElement>('[data-date]')?.dataset['date'];
    if (date) setSelected(selected === date ? null : date);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const steps: Record<string, number> = {
      ArrowUp: -1,
      ArrowDown: 1,
      ArrowLeft: rtl ? 7 : -7,
      ArrowRight: rtl ? -7 : 7,
    };
    const step = steps[event.key];
    if (!step || !selected) return;
    event.preventDefault();
    const date = parseDateKey(selected);
    date.setDate(date.getDate() + step);
    const nextKey = toDateKey(date);
    if (date.getFullYear() === year && nextKey <= todayKey) setSelected(nextKey);
  };

  const handleFocus = () => {
    if (!pointerFocus.current && !selected) {
      setSelected(year === currentYear ? todayKey : `${year}-01-01`);
    }
    pointerFocus.current = false;
  };

  const changeYear = (delta: number) => {
    setYear(year + delta);
    setSelected(null);
  };

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between'>
        <span className='font-medium tabular-nums'>{year}</span>
        <div className='flex items-center gap-1'>
          <button
            type='button'
            aria-label={_('Previous Year')}
            disabled={year <= firstYear}
            onClick={() => changeYear(-1)}
            className='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0 disabled:bg-transparent'
          >
            <MdChevronLeft className='h-5 w-5 rtl:rotate-180' />
          </button>
          <button
            type='button'
            aria-label={_('Next Year')}
            disabled={year >= currentYear}
            onClick={() => changeYear(1)}
            className='btn btn-ghost btn-circle h-8 min-h-8 w-8 p-0 disabled:bg-transparent'
          >
            <MdChevronRight className='h-5 w-5 rtl:rotate-180' />
          </button>
        </div>
      </div>

      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
      <div
        role='group'
        tabIndex={0}
        aria-label={_('Reading Activity')}
        className='focus-visible:ring-base-content/20 flex flex-col gap-3 rounded-sm focus-visible:outline-none focus-visible:ring-2'
        onPointerDown={() => (pointerFocus.current = true)}
        onClick={handleClick}
        onFocus={handleFocus}
        onBlur={() => setSelected(null)}
        onKeyDown={handleKeyDown}
      >
        {[0, 6].map((startMonth) => {
          const days = getHalfYear(year, startMonth);
          const columns = { gridTemplateColumns: `repeat(${WEEKS}, minmax(0, 1fr))` };
          return (
            <div key={startMonth} className='flex flex-col gap-1'>
              <div className='text-base-content/70 grid text-[0.75em]' style={columns}>
                {days.map((day, index) =>
                  day?.getDate() === 1 ? (
                    <span
                      key={day.getMonth()}
                      className='col-span-4 whitespace-nowrap'
                      style={{ gridColumnStart: Math.floor(index / 7) + 1 }}
                    >
                      {day.toLocaleDateString(locale, { month: 'short' })}
                    </span>
                  ) : null,
                )}
              </div>
              <div
                aria-hidden='true'
                className='grid grid-flow-col grid-rows-[repeat(7,minmax(0,1fr))] gap-[3px]'
                style={columns}
              >
                {days.map((day, index) => {
                  if (!day) return <span key={`pad-${startMonth}-${index}`} />;
                  const key = toDateKey(day);
                  const level = getLevel(daily.get(key) ?? 0);
                  const isFuture = key > todayKey;
                  return (
                    <span
                      key={key}
                      data-date={isFuture ? undefined : key}
                      title={
                        isFuture ? undefined : `${formatDay(key)} · ${time(daily.get(key) ?? 0)}`
                      }
                      className={clsx(
                        'relative aspect-square cursor-pointer overflow-hidden rounded-[2px] outline-offset-1',
                        level === 0 && 'bg-base-200',
                        isFuture && 'opacity-40',
                        selected === key
                          ? 'outline-base-content outline outline-1'
                          : 'hover:outline-base-content/40 hover:outline hover:outline-1',
                      )}
                    >
                      {level > 0 && (
                        <span
                          aria-hidden='true'
                          className='bg-base-content absolute inset-0'
                          style={{ opacity: LEVEL_OPACITY[level] }}
                        />
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className='text-base-content/70 flex items-center justify-between gap-2 text-[0.85em]'>
        <span role='status' className='truncate tabular-nums'>
          {selected
            ? `${formatDay(selected)} · ${time(daily.get(selected) ?? 0)}`
            : _('{{time}} in {{year}}', { time: time(yearTotal), year })}
        </span>
        <div className='flex shrink-0 items-center gap-1 text-[0.85em]'>
          <span>{_('Less')}</span>
          {LEVEL_OPACITY.map((opacity, level) => (
            <span
              key={level}
              className='bg-base-200 relative h-2.5 w-2.5 overflow-hidden rounded-[2px]'
            >
              {level > 0 && (
                <span
                  aria-hidden='true'
                  className='bg-base-content absolute inset-0'
                  style={{ opacity }}
                />
              )}
            </span>
          ))}
          <span>{_('More')}</span>
        </div>
      </div>
    </div>
  );
};

export default ReadingHeatmap;
