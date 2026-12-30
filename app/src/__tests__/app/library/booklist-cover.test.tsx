import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const coverState = vi.hoisted(() => ({
  url: null as string | null,
  loading: false,
  failed: false,
}));
vi.mock('@/hooks/useResolvedCoverUrl', () => ({
  useResolvedCoverUrlState: (url: string | null) => ({
    url: coverState.loading || coverState.failed ? null : (coverState.url ?? url),
    loading: coverState.loading,
    failed: coverState.failed,
  }),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

import BooklistCover from '@/app/library/components/booklists/BooklistCover';

const book = {
  book_id: 5,
  title: 'Dune',
  img: '/get/cover/5.jpg',
  thumb: '/get/thumb_240_320/5.jpg?size=240x320',
};

describe('BooklistCover', () => {
  afterEach(() => {
    cleanup();
    coverState.url = null;
    coverState.loading = false;
    coverState.failed = false;
  });

  it('prefers the full image by default', () => {
    render(<BooklistCover book={book} />);
    const img = screen.getByRole('img', { name: 'Dune' });
    expect(img.getAttribute('src')).toBe('/get/cover/5.jpg');
  });

  it('prefers the thumbnail when asked and falls back to the full image on error', () => {
    render(<BooklistCover book={book} preferThumb />);
    const img = screen.getByRole('img', { name: 'Dune' });
    expect(img.getAttribute('src')).toBe('/get/thumb_240_320/5.jpg?size=240x320');

    fireEvent.error(img);
    expect(screen.getByRole('img', { name: 'Dune' }).getAttribute('src')).toBe('/get/cover/5.jpg');

    fireEvent.error(screen.getByRole('img', { name: 'Dune' }));
    expect(screen.getByText('Dune')).toBeTruthy();
  });

  it('hides decorative covers from assistive tech', () => {
    const { container } = render(<BooklistCover book={book} decorative preferThumb />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows only the neutral surface while a remote cover is resolving', () => {
    coverState.url = null;
    coverState.loading = true;
    const { container } = render(<BooklistCover book={book} />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText('Dune')).toBeNull();
    expect(container.querySelector('.bg-base-300')).toBeTruthy();
  });

  it('shows the placeholder once resolving the cover fails', () => {
    coverState.url = null;
    coverState.loading = false;
    coverState.failed = true;
    render(<BooklistCover book={book} />);
    expect(screen.getByText('Dune')).toBeTruthy();
  });
});
