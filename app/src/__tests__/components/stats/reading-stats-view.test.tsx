import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ReadingStatsView from '@/components/stats/ReadingStatsView';
import { getReadingDashboard, getReadingRange } from '@/services/mybooksService';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    Object.entries(options ?? {}).reduce(
      (text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
      key,
    ),
}));

vi.mock('@/store/mybooksStatusStore', () => ({
  useMyBooksStatusStore: (selector: (state: unknown) => unknown) =>
    selector({ sysInfo: { timezone: 'Asia/Shanghai' } }),
}));

vi.mock('@/services/mybooks/activeReadingTracker', () => ({
  siteDateString: () => '2026-11-30',
}));

vi.mock('@/services/mybooksService', () => ({
  getReadingDashboard: vi.fn(),
  getReadingRange: vi.fn(),
}));

const dashboard = {
  totals: { total_reading_seconds: 3 * 3600 + 5 * 60, download_count: 0, push_count: 0 },
  weekly: [],
  book_status: { reading: 1, to_read: 2, finished: 3 },
  first_reading_date: '2026-11-01',
  total_days: 5,
  total_books: 3,
  streak: { current: 2, best: 4 },
  period: {
    last7_seconds: 600,
    prev7_seconds: 300,
    last30_seconds: 1200,
    week_to_date_seconds: 900,
    prev_week_same_span_seconds: 450,
  },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ReadingStatsView', () => {
  it('renders the account dashboard and the date views', async () => {
    vi.mocked(getReadingDashboard).mockResolvedValue(dashboard);
    vi.mocked(getReadingRange).mockResolvedValue([
      { date: '2026-11-01', reading_seconds: 600, download_count: 0, push_count: 0 },
      { date: '2026-11-30', reading_seconds: 900, download_count: 0, push_count: 0 },
    ]);

    render(<ReadingStatsView />);

    expect(await screen.findByText('Reading Statistics')).toBeTruthy();
    expect(await screen.findByText('3h 5m')).toBeTruthy();
    expect(screen.getByText('Reading Days')).toBeTruthy();
    expect(screen.getByText('Reading Activity')).toBeTruthy();
    expect(screen.getByText('Reading Calendar')).toBeTruthy();
    expect(screen.getByText('Reading Status')).toBeTruthy();
    expect(getReadingRange).toHaveBeenCalledWith('2026-11-01', '2026-11-30');
  });

  it('shows the server-disabled state when the dashboard is turned off', async () => {
    vi.mocked(getReadingDashboard).mockResolvedValue(null);

    render(<ReadingStatsView />);

    expect(await screen.findByText('Reading statistics are disabled on this server')).toBeTruthy();
    expect(getReadingRange).not.toHaveBeenCalled();
  });

  it('asks for a MyBooks upgrade when the dashboard lacks the 4.5 fields', async () => {
    vi.mocked(getReadingDashboard).mockResolvedValue({
      ...dashboard,
      period: undefined,
      streak: undefined,
    });

    render(<ReadingStatsView />);

    expect(
      await screen.findByText('Please upgrade MyBooks to view reading statistics'),
    ).toBeTruthy();
    expect(getReadingRange).not.toHaveBeenCalled();
  });

  it('keeps the overview and shows an inline error when the range request fails', async () => {
    vi.mocked(getReadingDashboard).mockResolvedValue(dashboard);
    vi.mocked(getReadingRange).mockRejectedValue(new Error('network down'));

    render(<ReadingStatsView />);

    expect(await screen.findByText('3h 5m')).toBeTruthy();
    expect(await screen.findByText('Unable to load reading activity')).toBeTruthy();
    expect((await screen.findAllByText('Reading activity is unavailable')).length).toBe(3);
  });
});
