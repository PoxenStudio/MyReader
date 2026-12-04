'use client';

import React, { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { MdInsights, MdRefresh } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import {
  getReadingDashboard,
  getReadingRange,
  type MyBooksReadingDashboard,
} from '@/services/mybooksService';
import { siteDateString } from '@/services/mybooks/activeReadingTracker';
import {
  addDays,
  daysBetween,
  parseDateKey,
  shiftPeriod,
  sumDailyRange,
  toDateKey,
} from '@/services/statistics/readingStats';
import { useMyBooksStatusStore } from '@/store/mybooksStatusStore';
import { formatDateKey, formatReadingDuration, formatRelativeChange } from './format';
import ReadingHeatmap from './ReadingHeatmap';
import ReadingMonthCalendar from './ReadingMonthCalendar';
import ReadingTimeChart from './ReadingTimeChart';
import { getLocale } from '@/utils/misc';

const StatCard: React.FC<{
  label: string;
  value: React.ReactNode;
  detail?: React.ReactNode;
}> = ({ label, value, detail }) => (
  <div className='bg-base-100 flex min-w-0 flex-col gap-1 rounded-xl p-3 shadow-sm'>
    <span className='text-base-content/60 truncate text-[0.7em]'>{label}</span>
    <span className='truncate text-xl font-semibold tabular-nums'>{value}</span>
    {detail && <span className='text-base-content/60 truncate text-[0.7em]'>{detail}</span>}
  </div>
);

const Section: React.FC<{
  title: string;
  children: React.ReactNode;
  className?: string;
}> = ({ title, children, className }) => (
  <section
    className={clsx('bg-base-100 flex min-w-0 flex-col gap-3 rounded-xl p-4 shadow-sm', className)}
  >
    <h2 className='text-sm font-semibold'>{title}</h2>
    {children}
  </section>
);

type LoadStatus = 'loading' | 'ready' | 'disabled' | 'unsupported' | 'error';

const ReadingStatsView: React.FC = () => {
  const _ = useTranslation();
  const locale = getLocale();
  const timezone = useMyBooksStatusStore((state) => state.sysInfo?.timezone);
  // Re-evaluate the site's "today" every minute so a page left open across
  // midnight eventually re-anchors its charts; setState with the same string
  // is a no-op, so the data effect only re-runs when the day actually changes.
  const [todayKey, setTodayKey] = useState(() => siteDateString(Date.now(), timezone));
  useEffect(() => {
    const tick = () => setTodayKey(siteDateString(Date.now(), timezone));
    tick();
    const timer = setInterval(tick, 60_000);
    return () => clearInterval(timer);
  }, [timezone]);

  const [status, setStatus] = useState<LoadStatus>('loading');
  const [dashboard, setDashboard] = useState<MyBooksReadingDashboard | null>(null);
  const [daily, setDaily] = useState<Map<string, number>>(new Map());
  const [rangeLoading, setRangeLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [dataError, setDataError] = useState<{
    stage: 'dashboard' | 'range';
    message: string | null;
  } | null>(null);
  const [rangeTruncated, setRangeTruncated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let dashboardLoaded = false;
    let stage: 'dashboard' | 'range' = 'dashboard';
    const hadDashboard = !!dashboard;
    setDataError(null);
    setRangeTruncated(false);
    if (!dashboard) setStatus('loading');
    setRefreshing(true);

    const load = async () => {
      const nextDashboard = await getReadingDashboard();
      if (cancelled) return;
      if (!nextDashboard) {
        setDashboard(null);
        setDaily(new Map());
        setStatus('disabled');
        return;
      }
      setDashboard(nextDashboard);
      dashboardLoaded = true;
      // The per-day range endpoint and these fields arrived together in
      // MyBooks 4.5; without them the overview would be a wall of zeros.
      if (
        !nextDashboard.period ||
        !nextDashboard.streak ||
        typeof nextDashboard.total_days !== 'number' ||
        typeof nextDashboard.total_books !== 'number'
      ) {
        setStatus('unsupported');
        return;
      }
      setStatus('ready');
      setRangeLoading(true);
      stage = 'range';

      const firstKey = nextDashboard.first_reading_date;
      const start = firstKey && firstKey <= todayKey ? firstKey : todayKey;
      let days: Awaited<ReturnType<typeof getReadingRange>>;
      try {
        days = await getReadingRange(start, todayKey);
      } catch (rangeError) {
        if (cancelled) return;
        // `/reading_range` failed but the dashboard's 13-week heatmap is
        // already in hand; use it only when no fuller range is cached, so a
        // failed refresh cannot shrink a previously loaded multi-year view.
        const heatmapDays = nextDashboard.heatmap?.days ?? [];
        if (heatmapDays.length > 0) {
          setDaily((previous) =>
            previous.size > 0
              ? previous
              : new Map(heatmapDays.map((day) => [day.date, day.reading_seconds])),
          );
          setDataError({
            stage: 'range',
            message: rangeError instanceof Error ? rangeError.message : null,
          });
          return;
        }
        throw rangeError;
      }
      if (cancelled) return;
      const firstReturned = days[0]?.date;
      // The server silently drops the oldest part of a >10-year range; tell
      // the user instead of pretending the missing years never existed.
      setRangeTruncated(
        !!firstKey && start !== todayKey && !!firstReturned && firstReturned > start,
      );
      setDaily(new Map(days.map((day) => [day.date, day.reading_seconds])));
    };

    load()
      .catch((error: unknown) => {
        if (cancelled) return;
        console.warn('Failed to load reading statistics:', error);
        const message = error instanceof Error ? error.message : null;
        if (stage === 'range' && (dashboardLoaded || hadDashboard)) {
          // A failed range request must not blank out an overview that
          // already loaded successfully.
          setDataError({ stage: 'range', message });
          setStatus('ready');
        } else if (hadDashboard) {
          // Keep whatever view the cached dashboard supports (ready or
          // unsupported) and report the refresh failure separately.
          setDataError({ stage: 'dashboard', message });
        } else {
          setStatus('error');
        }
      })
      .finally(() => {
        if (cancelled) return;
        setRangeLoading(false);
        setRefreshing(false);
      });

    return () => {
      cancelled = true;
    };
    // `dashboard` is intentionally not a dependency: a manual refresh must not
    // turn into a second request just because the first one filled it in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadToken, todayKey]);

  const weekStartKey = toDateKey(shiftPeriod('week', parseDateKey(todayKey), 0));
  const prevWeekStartKey = toDateKey(shiftPeriod('week', parseDateKey(todayKey), -1));
  const weekFallback = useMemo(
    () => sumDailyRange(daily, weekStartKey, todayKey),
    [daily, weekStartKey, todayKey],
  );
  const prevWeekFallback = useMemo(() => {
    const spanDays = daysBetween(weekStartKey, todayKey);
    return sumDailyRange(
      daily,
      prevWeekStartKey,
      toDateKey(addDays(parseDateKey(prevWeekStartKey), spanDays)),
    );
  }, [daily, prevWeekStartKey, weekStartKey, todayKey]);
  const last7Fallback = useMemo(
    () => sumDailyRange(daily, toDateKey(addDays(parseDateKey(todayKey), -6)), todayKey),
    [daily, todayKey],
  );
  const last30Fallback = useMemo(
    () => sumDailyRange(daily, toDateKey(addDays(parseDateKey(todayKey), -29)), todayKey),
    [daily, todayKey],
  );

  const period = dashboard?.period;
  const streak = dashboard?.streak;
  const totalSeconds = dashboard?.totals.total_reading_seconds ?? 0;
  const totalDays = dashboard?.total_days ?? 0;
  const totalBooks = dashboard?.total_books ?? 0;
  const weekSeconds = period?.week_to_date_seconds ?? weekFallback;
  const prevWeekSeconds = period?.prev_week_same_span_seconds ?? prevWeekFallback;
  const last7Seconds = period?.last7_seconds ?? last7Fallback;
  const last30Seconds = period?.last30_seconds ?? last30Fallback;
  const weekChange = formatRelativeChange(weekSeconds, prevWeekSeconds);
  const weekDetail = weekChange
    ? _('{{change}} vs last week', { change: weekChange })
    : prevWeekSeconds > 0
      ? _('Same as last week')
      : weekSeconds > 0
        ? _('No reading last week')
        : undefined;
  const time = (seconds: number) => formatReadingDuration(seconds, _);

  const firstReadingDate = dashboard?.first_reading_date;
  const hasData = totalSeconds > 0 || totalDays > 0 || !!firstReadingDate;
  // The server clamps its range to the site's today, but a device clock that
  // runs ahead must not leak future buckets into any of the three views.
  const visibleDaily = useMemo(
    () => new Map([...daily].filter(([key]) => key <= todayKey)),
    [daily, todayKey],
  );
  const chartsUnavailable = dataError?.stage === 'range' && daily.size === 0;

  return (
    <div className='mx-auto flex w-full max-w-4xl flex-col gap-4'>
      <div className='flex items-start justify-between gap-3'>
        <div className='min-w-0'>
          <h1 className='text-lg font-semibold'>{_('Reading Statistics')}</h1>
          <p className='text-base-content/60 text-[0.8em]'>
            {_('Cloud library reading time from Web, App, and KOReader')}
          </p>
        </div>
        <button
          type='button'
          onClick={() => setReloadToken((token) => token + 1)}
          disabled={refreshing}
          aria-label={_('Refresh')}
          title={_('Refresh')}
          className='btn btn-ghost btn-circle h-9 min-h-9 w-9 p-0 disabled:bg-transparent'
        >
          <MdRefresh className={clsx('h-5 w-5', refreshing && 'animate-spin')} />
        </button>
      </div>

      {status === 'loading' && (
        <div className='flex flex-col gap-3' aria-busy='true'>
          <div className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className='bg-base-100 h-20 animate-pulse rounded-xl' />
            ))}
          </div>
          <div className='bg-base-100 h-64 animate-pulse rounded-xl' />
        </div>
      )}

      {status === 'disabled' && (
        <div className='bg-base-100 flex flex-col items-center gap-2 rounded-xl p-10 text-center'>
          <MdInsights className='text-base-content/40 h-10 w-10' />
          <p className='text-sm font-medium'>
            {_('Reading statistics are disabled on this server')}
          </p>
        </div>
      )}

      {status === 'unsupported' && (
        <div className='bg-base-100 flex flex-col items-center gap-2 rounded-xl p-10 text-center'>
          <MdInsights className='text-base-content/40 h-10 w-10' />
          <p className='text-sm font-medium'>
            {_('Please upgrade MyBooks to view reading statistics')}
          </p>
        </div>
      )}

      {status === 'error' && (
        <div className='bg-base-100 flex flex-col items-center gap-3 rounded-xl p-10 text-center'>
          <MdInsights className='text-base-content/40 h-10 w-10' />
          <p className='text-sm font-medium'>{_('Unable to load reading statistics')}</p>
          <button
            type='button'
            className='btn btn-sm btn-primary'
            onClick={() => setReloadToken((token) => token + 1)}
          >
            {_('Retry')}
          </button>
        </div>
      )}

      {status === 'ready' && dashboard && (
        <>
          <div className='grid grid-cols-2 gap-3 sm:grid-cols-3'>
            <StatCard
              label={_('Total Reading')}
              value={time(totalSeconds)}
              detail={_('Cloud library only')}
            />
            <StatCard
              label={_('Reading Days')}
              value={totalDays}
              detail={
                firstReadingDate
                  ? _('Since {{date}}', {
                      date: formatDateKey(firstReadingDate, locale, {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                      }),
                    })
                  : undefined
              }
            />
            <StatCard label={_('Books Started')} value={totalBooks} />
            <StatCard
              label={_('Current Streak')}
              value={_('{{days}} day(s)', { days: streak?.current ?? 0 })}
              detail={streak ? _('Best {{days}} day(s)', { days: streak.best }) : undefined}
            />
            <StatCard label={_('This Week')} value={time(weekSeconds)} detail={weekDetail} />
            <StatCard
              label={_('Last 7 Days')}
              value={time(last7Seconds)}
              detail={_('{{time}} in the last 30 days', { time: time(last30Seconds) })}
            />
          </div>

          {!hasData && (
            <div className='bg-base-100 rounded-xl p-4 text-center text-sm'>
              {_('No reading statistics yet')}
            </div>
          )}

          {dataError && (
            <div className='bg-base-100 flex flex-wrap items-center justify-between gap-3 rounded-xl p-3 text-sm'>
              <span>
                {dataError.stage === 'dashboard'
                  ? _('Unable to refresh reading statistics')
                  : _('Unable to load reading activity')}
              </span>
              <button
                type='button'
                className='btn btn-sm btn-primary'
                onClick={() => setReloadToken((token) => token + 1)}
              >
                {_('Retry')}
              </button>
            </div>
          )}

          {rangeTruncated && (
            <div className='bg-base-100 rounded-xl p-3 text-sm'>
              {_('Only the last 10 years are shown')}
            </div>
          )}

          <Section title={_('Reading Time')}>
            {rangeLoading && daily.size === 0 ? (
              <div className='bg-base-200 h-56 animate-pulse rounded-lg' />
            ) : chartsUnavailable ? (
              <p className='text-base-content/60 text-sm'>{_('Reading activity is unavailable')}</p>
            ) : (
              <ReadingTimeChart daily={visibleDaily} todayKey={todayKey} />
            )}
          </Section>

          <div className='grid gap-3 lg:grid-cols-2'>
            <Section title={_('Reading Activity')}>
              {rangeLoading && daily.size === 0 ? (
                <div className='bg-base-200 h-48 animate-pulse rounded-lg' />
              ) : chartsUnavailable ? (
                <p className='text-base-content/60 text-sm'>
                  {_('Reading activity is unavailable')}
                </p>
              ) : (
                <ReadingHeatmap daily={visibleDaily} todayKey={todayKey} />
              )}
            </Section>
            <Section title={_('Reading Calendar')}>
              {rangeLoading && daily.size === 0 ? (
                <div className='bg-base-200 h-48 animate-pulse rounded-lg' />
              ) : chartsUnavailable ? (
                <p className='text-base-content/60 text-sm'>
                  {_('Reading activity is unavailable')}
                </p>
              ) : (
                <ReadingMonthCalendar daily={visibleDaily} todayKey={todayKey} />
              )}
            </Section>
          </div>

          <Section title={_('Reading Status')}>
            <div className='grid grid-cols-3 gap-2 text-center'>
              <div className='bg-base-200 rounded-lg px-2 py-3'>
                <div className='text-lg font-semibold tabular-nums'>
                  {dashboard.book_status.reading}
                </div>
                <div className='text-base-content/60 text-[0.7em]'>{_('Currently Reading')}</div>
              </div>
              <div className='bg-base-200 rounded-lg px-2 py-3'>
                <div className='text-lg font-semibold tabular-nums'>
                  {dashboard.book_status.to_read}
                </div>
                <div className='text-base-content/60 text-[0.7em]'>{_('Want to Read')}</div>
              </div>
              <div className='bg-base-200 rounded-lg px-2 py-3'>
                <div className='text-lg font-semibold tabular-nums'>
                  {dashboard.book_status.finished}
                </div>
                <div className='text-base-content/60 text-[0.7em]'>{_('Finished')}</div>
              </div>
            </div>
          </Section>
        </>
      )}
    </div>
  );
};

export default ReadingStatsView;
