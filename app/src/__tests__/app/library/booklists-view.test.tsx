import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MyBooksBook, MyBooksBooklist } from '@/services/mybooksService';

const mineSpy = vi.hoisted(() => vi.fn());
const publicSpy = vi.hoisted(() => vi.fn());
const likedSpy = vi.hoisted(() => vi.fn());
const detailSpy = vi.hoisted(() => vi.fn());
const bookDetailSpy = vi.hoisted(() => vi.fn());

const MockMyBooksApiError = vi.hoisted(() => {
  return class MockMyBooksApiError extends Error {
    err: string;
    constructor(err: string, message?: string) {
      super(message ?? err);
      this.err = err;
    }
  };
});

vi.mock('@/services/mybooksService', () => ({
  getMyBooklistsMine: mineSpy,
  getMyBooklistsPublic: publicSpy,
  getMyBooklistsLiked: likedSpy,
  getMyBooklistDetail: detailSpy,
  getBookDetail: bookDetailSpy,
  MyBooksApiError: MockMyBooksApiError,
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@/hooks/useTranslation', () => {
  const translate = (key: string, options?: Record<string, unknown>) =>
    options ? key.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(options[name])) : key;
  return { useTranslation: () => translate };
});

const navState = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navState.params,
}));

const routerSpy = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock('@/hooks/useAppRouter', () => ({
  useAppRouter: () => routerSpy,
}));

const authState = vi.hoisted(() => ({ status: 'logged_in' as 'logged_in' | 'logged_out' }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ status: authState.status }),
}));

vi.mock('@/store/mybooksStatusStore', () => ({
  useMyBooksConnectionStatus: () => 'connected',
}));

const viewState = vi.hoisted(() => ({ isEink: false }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (
    selector: (state: { settings: { globalViewSettings: { isEink: boolean } } }) => unknown,
  ) => selector({ settings: { globalViewSettings: { isEink: viewState.isEink } } }),
}));

const openBookSpy = vi.hoisted(() => vi.fn(async (_book: unknown) => undefined));
vi.mock('@/app/library/hooks/useOpenBook', () => ({
  useOpenBook: () => ({ openBook: openBookSpy, makeBookAvailable: vi.fn(async () => true) }),
}));

const sfxState = vi.hoisted(() => ({
  enabled: true,
  volume: 0.6,
  setEnabled: vi.fn(),
  setVolume: vi.fn(),
  preload: vi.fn(),
  unlock: vi.fn(),
  playTick: vi.fn(),
  playSnap: vi.fn(),
  playFlip: vi.fn(),
  playFastFlip: vi.fn(),
}));
vi.mock('@/services/booklistSfx', () => ({
  booklistSfx: {
    getSettings: () => ({ enabled: sfxState.enabled, volume: sfxState.volume }),
    setEnabled: (enabled: boolean) => {
      sfxState.enabled = enabled;
      sfxState.setEnabled(enabled);
    },
    setVolume: (volume: number) => {
      sfxState.volume = volume;
      sfxState.setVolume(volume);
    },
    preload: () => sfxState.preload(),
    unlock: () => sfxState.unlock(),
    playTick: (...args: unknown[]) => sfxState.playTick(...args),
    playSnap: () => sfxState.playSnap(),
    playFlip: () => sfxState.playFlip(),
    playFastFlip: () => sfxState.playFastFlip(),
  },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasHaptics: false } }),
}));

vi.mock('@tauri-apps/plugin-haptics', () => ({
  impactFeedback: vi.fn(async () => undefined),
}));

const dispatchSpy = vi.hoisted(() => vi.fn());
vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: dispatchSpy },
}));

vi.mock('@/hooks/useResolvedCoverUrl', () => ({
  useResolvedCoverUrlState: (url: string | null) => ({ url, loading: false, failed: false }),
}));

import BooklistsView from '@/app/library/components/booklists/BooklistsView';
import { clearBooklistMemoryCache, writeBooklistListCache } from '@/services/booklistCache';

const coverBook = (id: number, title: string) => ({
  book_id: id,
  title,
  img: `/get/cover/${id}.jpg`,
  thumb: `/get/thumb_240_320/${id}.jpg?size=240x320`,
  href: `/book/${id}`,
});

const makeBooklist = (overrides: Partial<MyBooksBooklist> = {}): MyBooksBooklist => ({
  id: 7,
  name: 'My Shelf',
  description: 'Weekend reads',
  is_public: true,
  view_count: 12,
  like_count: 3,
  book_count: 2,
  owner: { id: 1, username: 'alice', avatar: '' },
  is_owner: true,
  liked_by_me: false,
  cover_books: [coverBook(42, 'Dune'), coverBook(43, 'Foundation')],
  ...overrides,
});

const detailBooklist = makeBooklist({
  books: [coverBook(42, 'Dune'), coverBook(43, 'Foundation')],
  books_total: 2,
  page: 1,
  page_size: 60,
});

const cloudBookDetail = {
  id: 42,
  title: 'Dune',
  author: 'Frank Herbert',
  pubdate: '1965-08-01',
  publisher: 'Chilton',
  isbn: '9780441172719',
  comments: '<p>Desert planet.</p>',
  img: '/get/cover/42.jpg',
  thumb: '/get/thumb_240_320/42.jpg?size=240x320',
  rating: 0,
  tags: [],
  languages: ['en'],
  files: [{ format: 'epub', size: 100, href: '/api/book/42.epub' }],
  state: {
    favorite: 0,
    favorite_date: null,
    wants: 0,
    wants_date: null,
    read_state: 0,
    read_date: null,
    online_read: 0,
    download: 0,
  },
} as unknown as MyBooksBook;

const handleBookDownload = vi.fn(async () => true);
const renderView = () => render(<BooklistsView handleBookDownload={handleBookDownload} />);

describe('BooklistsView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearBooklistMemoryCache();
    localStorage.clear();
    navState.params = new URLSearchParams();
    authState.status = 'logged_in';
    viewState.isEink = false;
    sfxState.enabled = true;
    sfxState.volume = 0.6;
    mineSpy.mockResolvedValue([makeBooklist()]);
    publicSpy.mockResolvedValue({
      booklists: [makeBooklist({ id: 9, name: 'Public Shelf' })],
      total: 1,
    });
    likedSpy.mockResolvedValue([]);
    detailSpy.mockResolvedValue(detailBooklist);
    bookDetailSpy.mockResolvedValue(cloudBookDetail);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the logged-in user booklists and opens a list without a route transition', async () => {
    renderView();

    expect(await screen.findByText('My Shelf')).toBeTruthy();
    expect(mineSpy).toHaveBeenCalledTimes(1);
    expect(publicSpy).not.toHaveBeenCalled();

    window.history.replaceState(null, '', '/library?source=cloud&type=booklists');
    fireEvent.click(screen.getByText('My Shelf'));

    expect(window.location.search).toContain('list=7');
    expect(routerSpy.push).not.toHaveBeenCalled();
    expect(await screen.findByTestId('booklist-detail-panel')).toBeTruthy();
    // The list stays mounted underneath the detail overlay.
    const listPanel = screen.getByTestId('booklist-list-panel');
    expect(listPanel.getAttribute('aria-hidden')).toBe('true');
    expect(listPanel.hasAttribute('inert')).toBe(true);
  });

  it('returns to the mounted list instantly without refetching or remounting covers', async () => {
    const backSpy = vi.spyOn(window.history, 'back').mockImplementation(() => undefined);
    renderView();
    expect(await screen.findByText('My Shelf')).toBeTruthy();
    window.history.replaceState(null, '', '/library?source=cloud&type=booklists');
    fireEvent.click(screen.getByText('My Shelf'));
    expect(await screen.findByTestId('booklist-detail-panel')).toBeTruthy();
    await screen.findByRole('region', { name: 'Book Flow Shelf' });
    expect(mineSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Back to Booklists' }));

    expect(screen.queryByTestId('booklist-detail-panel')).toBeNull();
    const listPanel = screen.getByTestId('booklist-list-panel');
    expect(listPanel.getAttribute('aria-hidden')).toBeNull();
    expect(listPanel.hasAttribute('inert')).toBe(false);
    expect(screen.getByText('My Shelf')).toBeTruthy();
    expect(mineSpy).toHaveBeenCalledTimes(1);
    expect(backSpy).toHaveBeenCalled();
    backSpy.mockRestore();
  });

  it('cancels a hung view transition after a query-only popstate', async () => {
    const skipTransition = vi.fn();
    const startViewTransition = vi.fn(() => ({ skipTransition }));
    Object.defineProperty(document, 'startViewTransition', {
      value: startViewTransition,
      configurable: true,
    });
    try {
      renderView();
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(startViewTransition).not.toHaveBeenCalled();
      await act(async () => {
        await Promise.resolve();
      });
      expect(startViewTransition).toHaveBeenCalledTimes(1);
      expect(skipTransition).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(document, 'startViewTransition');
    }
  });

  it('keeps route view transitions when a popstate changes pathname', async () => {
    const startViewTransition = vi.fn(() => ({ skipTransition: vi.fn() }));
    Object.defineProperty(document, 'startViewTransition', {
      value: startViewTransition,
      configurable: true,
    });
    const originalUrl = window.location.href;
    try {
      renderView();
      window.history.replaceState(null, '', '/another-route');
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(startViewTransition).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, '', originalUrl);
      Reflect.deleteProperty(document, 'startViewTransition');
    }
  });

  it('continues public pagination from the cached page count', async () => {
    authState.status = 'logged_out';
    const cachedItems = Array.from({ length: 40 }, (_, index) =>
      makeBooklist({ id: index + 1, name: `Cached Shelf ${index + 1}` }),
    );
    await writeBooklistListCache('public', cachedItems, 45);
    publicSpy.mockResolvedValue({
      booklists: [makeBooklist({ id: 41, name: 'Third Page Shelf' })],
      total: 45,
    });

    renderView();
    expect(await screen.findByText('Cached Shelf 1')).toBeTruthy();
    expect(publicSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    await waitFor(() => expect(publicSpy).toHaveBeenCalledWith(3, 20));
    expect(await screen.findByText('Third Page Shelf')).toBeTruthy();
  });

  it('shows only public booklists when logged out', async () => {
    authState.status = 'logged_out';
    renderView();

    expect(await screen.findByText('Public Shelf')).toBeTruthy();
    expect(publicSpy).toHaveBeenCalledWith(1, 20);
    expect(mineSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('Mine')).toBeNull();
  });

  it('reloads the public tab after logging out while the mine tab was active', async () => {
    const view = renderView();
    expect(await screen.findByText('My Shelf')).toBeTruthy();

    authState.status = 'logged_out';
    view.rerender(<BooklistsView handleBookDownload={handleBookDownload} />);

    expect(await screen.findByText('Public Shelf')).toBeTruthy();
    expect(publicSpy).toHaveBeenCalledWith(1, 20);
  });

  it('refetches the public tab after logging out while public is selected', async () => {
    localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 9, is_login: true }));
    const view = renderView();
    expect(await screen.findByText('My Shelf')).toBeTruthy();
    fireEvent.click(screen.getByText('Public'));
    expect(await screen.findByText('Public Shelf')).toBeTruthy();
    expect(publicSpy).toHaveBeenCalledTimes(1);

    authState.status = 'logged_out';
    localStorage.removeItem('mybooks_user_info');
    view.rerender(<BooklistsView handleBookDownload={handleBookDownload} />);

    // Public tab responses are viewer-filtered by the server, so logging out
    // must not reuse the signed-in viewer's cached copy.
    expect(await screen.findByText('Public Shelf')).toBeTruthy();
    await waitFor(() => expect(publicSpy).toHaveBeenCalledTimes(2));
  });

  it('shows a module-disabled message with a retry button', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mineSpy.mockRejectedValue(new MockMyBooksApiError('module.disabled', 'disabled'));

    renderView();

    expect(
      await screen.findByText('Booklists are not enabled on this MyBooks server'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeTruthy();
    errorSpy.mockRestore();
  });

  it('loads a list detail into the flow shelf and opens the active book', async () => {
    navState.params = new URLSearchParams('source=cloud&type=booklists&list=7');
    renderView();

    expect(await screen.findByText('My Shelf')).toBeTruthy();
    expect((await screen.findAllByText('Frank Herbert')).length).toBeGreaterThan(0);

    // The back face (and its Read button) is inert until the center book is flipped.
    expect(screen.queryByRole('button', { name: /Read Now/ })).toBeNull();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const activeBook = stage.querySelector('[data-book-index="0"]') as HTMLElement;
    fireEvent.pointerDown(activeBook, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(activeBook, { pointerId: 1, clientX: 500, clientY: 300 });

    const readButtons = await screen.findAllByRole('button', { name: 'Read Now: Dune' });
    fireEvent.click(readButtons[0]!);

    await waitFor(() => expect(openBookSpy).toHaveBeenCalledTimes(1));
    expect(bookDetailSpy).toHaveBeenCalledWith(42, expect.objectContaining({ track: true }));
    expect(openBookSpy.mock.calls[0]![0]).toMatchObject({
      hash: 'cloud-42-epub',
      title: 'Dune',
      bookId: 42,
    });
  });

  it('keeps the first page when a background page fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    detailSpy.mockImplementation(async (_id: number, page: number) => {
      if (page === 1) return { ...detailBooklist, books_total: 61 };
      throw new Error('page 2 broke');
    });
    navState.params = new URLSearchParams('source=cloud&type=booklists&list=7');
    renderView();

    expect(await screen.findByText('My Shelf')).toBeTruthy();
    expect((await screen.findAllByText('Frank Herbert')).length).toBeGreaterThan(0);
    await waitFor(() => expect(detailSpy).toHaveBeenCalledWith(7, 2, 60, expect.any(AbortSignal)));
    expect(screen.queryByText('Failed to load this booklist')).toBeNull();
    errorSpy.mockRestore();
  });

  it('toggles sound effects from the detail header', async () => {
    navState.params = new URLSearchParams('source=cloud&type=booklists&list=7');
    renderView();

    const muteButton = await screen.findByRole('button', { name: 'Mute sound effects' });
    fireEvent.click(muteButton);

    expect(sfxState.setEnabled).toHaveBeenCalledWith(false);
    expect(await screen.findByRole('button', { name: 'Enable sound effects' })).toBeTruthy();
  });

  it('preloads sound clips and keeps hidden back-face controls untabbable', async () => {
    navState.params = new URLSearchParams('source=cloud&type=booklists&list=7');
    renderView();

    await screen.findByRole('button', { name: 'Mute sound effects' });
    expect(sfxState.preload).toHaveBeenCalled();

    const hiddenFaces = Array.from(document.querySelectorAll('.bookflow-back[aria-hidden="true"]'));
    expect(hiddenFaces.length).toBeGreaterThan(0);
    for (const face of hiddenFaces) {
      expect(face.hasAttribute('inert')).toBe(true);
      expect(face.querySelector('button')?.getAttribute('tabindex')).toBe('-1');
    }
  });

  it('falls back to a flat cover grid in e-ink mode', async () => {
    viewState.isEink = true;
    navState.params = new URLSearchParams('source=cloud&type=booklists&list=7');
    renderView();

    expect(await screen.findByText('Dune')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Book Flow Shelf' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Alphabet index' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Search books' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'A–Z' })).toBeNull();
  });
});
