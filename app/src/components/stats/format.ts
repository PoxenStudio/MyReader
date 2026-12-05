import type { TranslationFunc } from '@/hooks/useTranslation';
import { parseDateKey } from '@/services/statistics/readingStats';

/** "45m", "2h", "1h 36m" — the same units MyBooks' history page uses. */
export const formatReadingDuration = (seconds: number, _: TranslationFunc): string => {
  const totalMinutes = Math.max(0, Math.floor(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return _('{{minutes}}m', { minutes });
  return minutes === 0
    ? _('{{hours}}h', { hours })
    : _('{{hours}}h {{minutes}}m', { hours, minutes });
};

/** "12%" — the change from `previous` to `current`, or null when undefined. */
export const formatRelativeChange = (current: number, previous: number): string | null => {
  if (previous <= 0) return null;
  const change = Math.max(-999, Math.min(999, Math.round(((current - previous) / previous) * 100)));
  if (change === 0) return null;
  return `${change > 0 ? '+' : ''}${change}%`;
};

/** Formats a `YYYY-MM-DD` key using the reader's locale. */
export const formatDateKey = (
  key: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string => parseDateKey(key).toLocaleDateString(locale, options);
