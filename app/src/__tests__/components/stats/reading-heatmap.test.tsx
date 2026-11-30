import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ReadingHeatmap from '@/components/stats/ReadingHeatmap';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    Object.entries(options ?? {}).reduce(
      (text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
      key,
    ),
}));

afterEach(cleanup);

describe('ReadingHeatmap', () => {
  it('selects a day when its filled background layer is clicked', () => {
    const { container } = render(
      <ReadingHeatmap daily={new Map([['2026-11-30', 3600]])} todayKey='2026-11-30' />,
    );

    const status = screen.getByRole('status');
    const before = status.textContent;
    const cell = container.querySelector<HTMLElement>('[data-date="2026-11-30"]');
    expect(cell).toBeTruthy();
    // The level-4 fill is an absolutely positioned child; a click lands on it.
    const fill = cell!.querySelector<HTMLElement>('span');
    expect(fill).toBeTruthy();

    fireEvent.click(fill!);

    expect(status.textContent).not.toBe(before);
    expect(status.textContent).toContain('1h');
  });

  it('does not expose future days as selectable cells', () => {
    const { container } = render(<ReadingHeatmap daily={new Map()} todayKey='2026-11-30' />);

    expect(container.querySelector('[data-date="2026-12-01"]')).toBeNull();
    expect(container.querySelector('[data-date="2026-11-30"]')).toBeTruthy();
  });
});
