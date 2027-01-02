import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MyBooksBook, MyBooksBooklist, MyBooksBooklistCover } from '@/services/mybooksService';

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

const authState = vi.hoisted(() => ({
  status: 'logged_in' as 'logged_in' | 'logged_out',
  host: 'http://mybooks.local' as string | null,
  user: null as { id?: string } | null,
}));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => authState,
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

vi.mock('@/app/library/hooks/useOpenBook', () => ({
  useOpenBook: () => ({ openBook: vi.fn(async () => undefined), makeBookAvailable: vi.fn() }),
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

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: vi.fn() },
}));

vi.mock('@/hooks/useResolvedCoverUrl', () => ({
  useResolvedCoverUrlState: (url: string | null) => ({ url, loading: false, failed: false }),
}));

import BooklistsView from '@/app/library/components/booklists/BooklistsView';
import {
  BOOKLIST_LIST_TTL_MS,
  clearBooklistMemoryCache,
  getBooklistCacheContext,
  readBooklistDetailCache,
  setBooklistCachePersistenceForTests,
  writeBooklistDetailCache,
  writeBooklistListCache,
  writeBookSummaryCache,
  type BooklistCachePersistence,
  type BooklistCacheStoreName,
  type CachedBooklistList,
} from '@/services/booklistCache';

class MemoryPersistence implements BooklistCachePersistence {
  stores: Record<BooklistCacheStoreName, Map<string, unknown>> = {
    lists: new Map(),
    details: new Map(),
    summaries: new Map(),
  };

  async get<T>(store: BooklistCacheStoreName, key: string): Promise<T | null> {
    const value = this.stores[store].get(key);
    return value === undefined ? null : (structuredClone(value) as T);
  }

  async put<T>(store: BooklistCacheStoreName, value: T): Promise<void> {
    const key = (value as { key?: unknown }).key;
    if (typeof key !== 'string') return;
    this.stores[store].set(key, structuredClone(value));
  }

  async getAll<T>(store: BooklistCacheStoreName): Promise<T[]> {
    return [...this.stores[store].values()].map((value) => structuredClone(value) as T);
  }

  async delete(store: BooklistCacheStoreName, key: string): Promise<void> {
    this.stores[store].delete(key);
  }
}

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const coverBook = (id: number, title: string): MyBooksBooklistCover => ({
  book_id: id,
  title,
  img: `/get/cover/${id}.jpg`,
  thumb: `/get/thumb_240_320/${id}.jpg?size=240x320`,
  href: `/book/${id}`,
});

const shelfBooks = [
  coverBook(1, '三体'),
  coverBook(2, 'Dune'),
  coverBook(3, '百年孤独'),
  coverBook(4, '基督山伯爵'),
  coverBook(5, 'Apple'),
];

const makeCoverRange = (from: number, to: number, prefix = 'Book'): MyBooksBooklistCover[] => {
  const list: MyBooksBooklistCover[] = [];
  for (let id = from; id <= to; id++) {
    list.push(coverBook(id, `${prefix} ${id - from + 1}`));
  }
  return list;
};

const makeBooklist = (overrides: Partial<MyBooksBooklist> = {}): MyBooksBooklist => ({
  id: 7,
  name: 'My Shelf',
  description: '',
  is_public: true,
  view_count: 12,
  like_count: 3,
  book_count: shelfBooks.length,
  owner: { id: 1, username: 'alice', avatar: '' },
  is_owner: true,
  liked_by_me: false,
  books: shelfBooks,
  books_total: shelfBooks.length,
  page: 1,
  page_size: 60,
  update_time: '2026-01-01T00:00:00Z',
  ...overrides,
});

const bookMeta: Record<number, { title: string; author: string }> = {
  1: { title: '三体', author: '刘慈欣' },
  2: { title: 'Dune', author: 'Frank Herbert' },
  3: { title: '百年孤独', author: '加西亚·马尔克斯' },
  4: { title: '基督山伯爵', author: '大仲马' },
  5: { title: 'Apple', author: 'Writer Five' },
};

const makeBookDetail = (id: number): MyBooksBook =>
  ({
    id,
    title: bookMeta[id]?.title ?? `Book ${id}`,
    author: bookMeta[id]?.author ?? 'Unknown',
    pubdate: '2020-01-01',
    publisher: 'Publisher',
    isbn: '',
    comments: '<p>Description</p>',
    rating: 0,
    tags: [],
    languages: ['en'],
    files: [{ format: 'epub', size: 100, href: `/api/book/${id}.epub` }],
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
  }) as unknown as MyBooksBook;

const renderView = () => render(<BooklistsView handleBookDownload={vi.fn(async () => true)} />);

const renderDetail = () => {
  navState.params = new URLSearchParams('source=cloud&type=booklists&list=7');
  return renderView();
};

let persistence: MemoryPersistence;

describe('Booklist cache integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navState.params = new URLSearchParams();
    localStorage.clear();
    authState.status = 'logged_in';
    authState.host = 'http://mybooks.local';
    authState.user = null;
    localStorage.setItem('mybooks_host', authState.host);
    localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 9, is_login: true }));
    viewState.isEink = false;
    sfxState.enabled = true;
    sfxState.volume = 0.6;
    persistence = new MemoryPersistence();
    setBooklistCachePersistenceForTests(persistence);
    mineSpy.mockResolvedValue([]);
    publicSpy.mockResolvedValue({ booklists: [], total: 0 });
    likedSpy.mockResolvedValue([]);
    detailSpy.mockImplementation(async (_id: number, page: number) => ({
      ...makeBooklist(),
      page,
    }));
    bookDetailSpy.mockImplementation(async (id: number) => makeBookDetail(id));
  });

  afterEach(() => {
    cleanup();
    setBooklistCachePersistenceForTests(null);
    clearBooklistMemoryCache();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders a fresh cached booklist tab without refetching', async () => {
    await writeBooklistListCache('mine', [makeBooklist({ id: 11, name: 'Cached Shelf' })], 1);
    clearBooklistMemoryCache();
    mineSpy.mockResolvedValue([makeBooklist({ id: 12, name: 'Network Shelf' })]);

    renderView();

    expect(await screen.findByText('Cached Shelf')).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mineSpy).not.toHaveBeenCalled();
  });

  it('paints memory-cached tab and detail on the first frame after a same-session remount', async () => {
    mineSpy.mockResolvedValue([makeBooklist({ id: 11, name: 'Memory Shelf' })]);
    const listView = renderView();
    expect(await screen.findByText('Memory Shelf')).toBeTruthy();
    listView.unmount();
    mineSpy.mockClear();

    const secondListView = renderView();
    // Synchronously rendered from the memory cache — no loading state.
    expect(screen.getByText('Memory Shelf')).toBeTruthy();
    expect(mineSpy).not.toHaveBeenCalled();
    secondListView.unmount();

    // Same for a booklist detail: the cached shelf is visible on first paint
    // while page 1 revalidates in the background.
    const firstDetail = renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );
    firstDetail.unmount();

    const pendingPage = createDeferred<MyBooksBooklist>();
    detailSpy.mockReturnValue(pendingPage.promise);
    const secondDetail = renderDetail();
    expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体');
    expect(screen.queryByRole('status', { name: 'Loading...' })).toBeNull();
    expect(screen.getByText('Syncing…')).toBeTruthy();
    secondDetail.unmount();
    pendingPage.resolve(makeBooklist());
  });

  it('remounts an open detail when auth changes so private content does not linger', async () => {
    const view = renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    detailSpy.mockRejectedValue(new MockMyBooksApiError('permission.denied', 'denied'));
    authState.status = 'logged_out';
    view.rerender(<BooklistsView handleBookDownload={vi.fn(async () => true)} />);

    expect(
      await screen.findByText('You do not have permission to view this booklist'),
    ).toBeTruthy();
    expect(screen.queryByTestId('booklist-active-title')).toBeNull();
    errorSpy.mockRestore();
  });

  it('resets tabs when the account changes within the same host and status', async () => {
    authState.user = { id: '9' };
    mineSpy.mockResolvedValue([makeBooklist({ id: 11, name: 'User Nine Shelf' })]);
    const view = renderView();
    expect(await screen.findByText('User Nine Shelf')).toBeTruthy();

    authState.user = { id: '10' };
    localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 10, is_login: true }));
    mineSpy.mockResolvedValue([makeBooklist({ id: 12, name: 'User Ten Shelf' })]);
    view.rerender(<BooklistsView handleBookDownload={vi.fn(async () => true)} />);

    expect(await screen.findByText('User Ten Shelf')).toBeTruthy();
    expect(screen.queryByText('User Nine Shelf')).toBeNull();
    expect(mineSpy).toHaveBeenCalledTimes(2);
  });

  it('resets tabs and drops the old host cache when the host changes', async () => {
    mineSpy.mockResolvedValue([makeBooklist({ id: 11, name: 'Old Host Shelf' })]);
    const view = renderView();
    expect(await screen.findByText('Old Host Shelf')).toBeTruthy();

    authState.host = 'http://new-books.local';
    localStorage.setItem('mybooks_host', authState.host);
    mineSpy.mockResolvedValue([makeBooklist({ id: 12, name: 'New Host Shelf' })]);
    view.rerender(<BooklistsView handleBookDownload={vi.fn(async () => true)} />);

    expect(await screen.findByText('New Host Shelf')).toBeTruthy();
    expect(screen.queryByText('Old Host Shelf')).toBeNull();
    expect(mineSpy).toHaveBeenCalledTimes(2);
  });

  it('shows a stale cached tab while revalidating and keeps cache on refresh failure', async () => {
    const host = 'http://mybooks.local';
    const key = `${host}|user:9|list:mine`;
    const staleEntry: CachedBooklistList = {
      key,
      tab: 'mine',
      booklists: [makeBooklist({ id: 11, name: 'Cached Shelf' })],
      total: 1,
      fetchedAt: Date.now() - BOOKLIST_LIST_TTL_MS - 1000,
      schemaVersion: 1,
    };
    await persistence.put('lists', staleEntry);

    const pending = createDeferred<MyBooksBooklist[]>();
    mineSpy.mockReturnValue(pending.promise);
    const view = renderView();

    expect(await screen.findByText('Cached Shelf')).toBeTruthy();
    expect(await screen.findByText('Syncing…')).toBeTruthy();
    expect(mineSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve([makeBooklist({ id: 12, name: 'Fresh Shelf' })]);
    });
    expect(await screen.findByText('Fresh Shelf')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Syncing…')).toBeNull());
    const stored = await persistence.get<CachedBooklistList>('lists', key);
    expect(stored?.booklists?.[0]?.name).toBe('Fresh Shelf');
    expect(stored?.fetchedAt).toBeGreaterThan(Date.now() - 5000);
    view.unmount();

    // Refresh failure keeps the cached content and offers Retry.
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await persistence.put('lists', staleEntry);
    clearBooklistMemoryCache();
    mineSpy.mockReset();
    mineSpy.mockRejectedValue(new Error('offline'));
    renderView();

    expect(await screen.findByText('Cached Shelf')).toBeTruthy();
    expect(await screen.findByText('Unable to refresh booklists')).toBeTruthy();
    mineSpy.mockResolvedValue([makeBooklist({ id: 13, name: 'Recovered Shelf' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Recovered Shelf')).toBeTruthy();
    errorSpy.mockRestore();
  });

  it('isolates cached mine lists between accounts', async () => {
    await writeBooklistListCache('mine', [makeBooklist({ id: 11, name: 'User Nine Shelf' })], 1);
    clearBooklistMemoryCache();
    localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 10, is_login: true }));
    mineSpy.mockResolvedValue([makeBooklist({ id: 12, name: 'User Ten Shelf' })]);

    renderView();

    expect(await screen.findByText('User Ten Shelf')).toBeTruthy();
    expect(screen.queryByText('User Nine Shelf')).toBeNull();
    expect(mineSpy).toHaveBeenCalledTimes(1);
  });

  it('paints cached detail immediately and reuses cached pages when update_time is unchanged', async () => {
    const books120 = makeCoverRange(1, 120);
    const list120 = makeBooklist({ book_count: 120, books_total: 120, books: books120 });
    await writeBooklistDetailCache({
      booklistId: 7,
      booklist: list120,
      books: books120,
      booksTotal: 120,
      updateTime: '2026-01-01T00:00:00Z',
    });
    clearBooklistMemoryCache();

    const firstPage = createDeferred<MyBooksBooklist>();
    detailSpy.mockImplementation((_id: number, page: number) => {
      if (page === 1) return firstPage.promise;
      return Promise.resolve({ ...list120, books: [], page });
    });

    renderDetail();

    expect(await screen.findByTestId('booklist-active-title')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('Book 1'),
    );
    expect(screen.getByText('Syncing…')).toBeTruthy();
    expect(detailSpy).toHaveBeenCalledWith(7, 1, 60, expect.any(AbortSignal));

    await act(async () => {
      firstPage.resolve({ ...list120, name: 'My Shelf Renamed', books: books120.slice(0, 60) });
    });

    await waitFor(() => expect(screen.queryByText('Syncing…')).toBeNull());
    expect(screen.getByText('My Shelf Renamed')).toBeTruthy();
    expect(screen.getByTestId('booklist-active-title').textContent).toBe('Book 1');
    expect(detailSpy).toHaveBeenCalledTimes(1);
    const footerText = document.body.textContent ?? '';
    expect(footerText).toContain('1 / 120');
  });

  it('refetches remaining pages when update_time changes or the cache is incomplete', async () => {
    const books120 = makeCoverRange(1, 120);
    const freshPage1 = makeCoverRange(1, 60, 'New');
    const list120 = makeBooklist({ book_count: 120, books_total: 120, books: books120 });
    await writeBooklistDetailCache({
      booklistId: 7,
      booklist: list120,
      books: books120,
      booksTotal: 120,
      updateTime: 'old',
    });
    clearBooklistMemoryCache();
    detailSpy.mockImplementation(async (_id: number, page: number) => ({
      ...list120,
      update_time: 'new',
      books: page === 1 ? freshPage1 : freshPage1.map((b) => ({ ...b, book_id: b.book_id + 60 })),
      page,
    }));

    renderDetail();

    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('New 1'),
    );
    await waitFor(() => expect(detailSpy).toHaveBeenCalledWith(7, 2, 60, expect.any(AbortSignal)));
    await waitFor(async () => {
      const cached = await readBooklistDetailCache(7);
      expect(cached?.books.length).toBe(120);
      expect(cached?.updateTime).toBe('new');
      expect(cached?.books[0]?.title).toBe('New 1');
    });

    // Now an incomplete cache with unchanged metadata must also refetch.
    cleanup();
    clearBooklistMemoryCache();
    detailSpy.mockClear();
    const incomplete = createDeferred<MyBooksBooklist>();
    detailSpy.mockImplementation((_id: number, page: number) => {
      if (page === 1) return incomplete.promise;
      return Promise.resolve({
        ...list120,
        update_time: 'new',
        books: freshPage1.map((b) => ({ ...b, book_id: b.book_id + 60 })),
        page,
      });
    });
    await writeBooklistDetailCache({
      booklistId: 7,
      booklist: { ...list120, update_time: 'new' },
      books: freshPage1.slice(0, 60),
      booksTotal: 120,
      updateTime: 'new',
    });
    clearBooklistMemoryCache();
    renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('New 1'),
    );

    await act(async () => {
      incomplete.resolve({ ...list120, update_time: 'new', books: freshPage1, page: 1 });
    });
    await waitFor(() => expect(detailSpy).toHaveBeenCalledWith(7, 2, 60, expect.any(AbortSignal)));
    await waitFor(async () => {
      const cached = await readBooklistDetailCache(7);
      expect(cached?.books.length).toBe(120);
    });
  });

  it.each([
    ['booklist.not_found', 'This booklist no longer exists'],
    ['permission.denied', 'You do not have permission to view this booklist'],
  ])('clears cached detail on %s', async (errCode, message) => {
    await writeBooklistDetailCache({
      booklistId: 7,
      booklist: makeBooklist(),
      books: shelfBooks,
      booksTotal: 5,
      updateTime: '2026-01-01T00:00:00Z',
    });
    clearBooklistMemoryCache();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    detailSpy.mockRejectedValue(new MockMyBooksApiError(errCode, 'denied'));

    renderDetail();

    expect(await screen.findByText(message)).toBeTruthy();
    await waitFor(() => expect(persistence.stores.details.size).toBe(0));
    errorSpy.mockRestore();
  });

  it('keeps cached content on refresh failure and recovers via Retry', async () => {
    await writeBooklistDetailCache({
      booklistId: 7,
      booklist: makeBooklist(),
      books: shelfBooks,
      booksTotal: 5,
      updateTime: '2026-01-01T00:00:00Z',
    });
    clearBooklistMemoryCache();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    detailSpy.mockImplementation(async () => ({
      ...makeBooklist({ name: 'Recovered Shelf' }),
    }));
    detailSpy.mockRejectedValueOnce(new Error('offline'));

    renderDetail();

    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );
    expect(await screen.findByText('Unable to refresh')).toBeTruthy();
    expect(screen.queryByText('Failed to load this booklist')).toBeNull();
    expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Recovered Shelf')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Unable to refresh')).toBeNull());
    expect(detailSpy).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });

  it('keeps the centered book when later pages insert before it in A–Z order', async () => {
    localStorage.setItem('readest:booklist-sort-mode', 'title');
    const firstPageBooks = makeCoverRange(1, 60);
    const base = makeBooklist({ book_count: 61, books_total: 61, books: firstPageBooks });
    const page2 = createDeferred<MyBooksBooklist>();
    detailSpy.mockImplementation((_id: number, page: number) => {
      if (page === 1) return Promise.resolve({ ...base, books: firstPageBooks, page: 1 });
      return page2.promise;
    });

    renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('Book 1'),
    );
    expect(
      document.querySelector('.bookflow-book.is-active')?.getAttribute('data-book-index'),
    ).toBe('0');

    await act(async () => {
      page2.resolve({ ...base, books: [coverBook(61, 'AAA')], page: 2 });
    });

    // 'AAA' sorts before 'Book 1', so the centered book moves to index 1 and
    // stays centered instead of silently switching to 'AAA'.
    await waitFor(() =>
      expect(
        document.querySelector('.bookflow-book.is-active')?.getAttribute('data-book-index'),
      ).toBe('1'),
    );
    expect(screen.getByTestId('booklist-active-title').textContent).toBe('Book 1');
  });

  it('loads remaining pages in parallel and commits them in page order', async () => {
    const all240 = makeCoverRange(1, 240);
    const pageDeferreds = new Map<number, ReturnType<typeof createDeferred<MyBooksBooklist>>>();
    const base = makeBooklist({ book_count: 240, books_total: 240, books: all240, page_size: 60 });
    detailSpy.mockImplementation((_id: number, page: number) => {
      if (page === 1) {
        return Promise.resolve({ ...base, books: all240.slice(0, 60), page: 1 });
      }
      const deferred = createDeferred<MyBooksBooklist>();
      pageDeferreds.set(page, deferred);
      return deferred.promise;
    });

    renderDetail();

    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('Book 1'),
    );
    await waitFor(() => expect(new Set(pageDeferreds.keys())).toEqual(new Set([2, 3, 4])));

    fireEvent.click(screen.getByRole('button', { name: 'Search books' }));
    const input = screen.getByRole('combobox', { name: 'Search books' });
    fireEvent.change(input, { target: { value: 'Book' } });
    expect(await screen.findByText('Searching 60 / 240 books…')).toBeTruthy();

    // Page 3 arrives first; it must wait for page 2 before being committed.
    await act(async () => {
      pageDeferreds.get(3)!.resolve({ ...base, books: all240.slice(120, 180), page: 3 });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('Searching 60 / 240 books…')).toBeTruthy();

    await act(async () => {
      pageDeferreds.get(2)!.resolve({ ...base, books: all240.slice(60, 120), page: 2 });
    });
    expect(await screen.findByText('Searching 180 / 240 books…')).toBeTruthy();

    await act(async () => {
      pageDeferreds.get(4)!.resolve({ ...base, books: all240.slice(180, 240), page: 4 });
    });
    await waitFor(() => expect(screen.queryByText(/Searching /)).toBeNull());
    expect(await screen.findByText('240 / 240 books')).toBeTruthy();

    const cached = await readBooklistDetailCache(7);
    expect(cached?.books.map((book) => book.book_id)).toEqual(all240.map((book) => book.book_id));
  });

  it('cancels in-flight pagination on unmount without committing late pages', async () => {
    const books120 = makeCoverRange(1, 120);
    const base = makeBooklist({ book_count: 120, books_total: 120, books: books120 });
    const page2 = createDeferred<MyBooksBooklist>();
    const signals: AbortSignal[] = [];
    detailSpy.mockImplementation(
      (_id: number, page: number, _size: number, signal?: AbortSignal) => {
        if (signal) signals.push(signal);
        if (page === 1) return Promise.resolve({ ...base, books: books120.slice(0, 60), page: 1 });
        return page2.promise;
      },
    );
    bookDetailSpy.mockImplementation(async (id: number, options?: { signal?: AbortSignal }) => {
      if (options?.signal) signals.push(options.signal);
      return makeBookDetail(id);
    });

    const view = renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('Book 1'),
    );
    await waitFor(() => expect(persistence.stores.details.size).toBe(1));
    await waitFor(() => expect(bookDetailSpy).toHaveBeenCalled());
    const key = [...persistence.stores.details.keys()][0]!;
    const firstCached = await persistence.get<{ books: MyBooksBooklistCover[] }>('details', key);
    expect(firstCached?.books.length).toBe(60);
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.some((signal) => signal.aborted)).toBe(false);

    view.unmount();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await act(async () => {
      page2.resolve({ ...base, books: books120.slice(60, 120), page: 2 });
      await Promise.resolve();
    });

    const afterUnmount = await persistence.get<{ books: MyBooksBooklistCover[] }>('details', key);
    expect(afterUnmount?.books.length).toBe(60);
    expect(afterUnmount?.books.some((book) => book.book_id > 60)).toBe(false);
  });

  it('persists committed pages under the initiating scope after logout', async () => {
    const books180 = makeCoverRange(1, 180);
    const base = makeBooklist({ book_count: 180, books_total: 180, books: books180 });
    const page2 = createDeferred<MyBooksBooklist>();
    const page3 = createDeferred<MyBooksBooklist>();
    detailSpy.mockImplementation((_id: number, page: number) => {
      if (page === 1) return Promise.resolve({ ...base, books: books180.slice(0, 60), page: 1 });
      if (page === 2) return page2.promise;
      return page3.promise;
    });

    const view = renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('Book 1'),
    );
    await waitFor(() => expect(detailSpy).toHaveBeenCalledWith(7, 2, 60, expect.any(AbortSignal)));
    await act(async () => {
      page2.resolve({ ...base, books: books180.slice(60, 120), page: 2 });
      await Promise.resolve();
    });
    await waitFor(async () => {
      expect((await readBooklistDetailCache(7))?.books.length).toBe(120);
    });

    // Account switch/logout happens before the component cleans up its
    // pending persist: the write must stay in the initiator's scope.
    localStorage.removeItem('mybooks_user_info');
    view.unmount();
    await act(async () => {
      page3.resolve({ ...base, books: books180.slice(120, 180), page: 3 });
      await Promise.resolve();
    });

    const keys = [...persistence.stores.details.keys()];
    expect(keys.some((key) => key.includes('|user:9|'))).toBe(true);
    expect(keys.some((key) => key.includes('|public|'))).toBe(false);
    const stored = await persistence.get<{ books: MyBooksBooklistCover[] }>(
      'details',
      `${authState.host}|user:9|booklist:7`,
    );
    expect(stored?.books.length).toBe(120);
  });

  it('keeps a stale summary cache visible when the refresh fails', async () => {
    await writeBookSummaryCache({
      bookId: 2,
      title: 'Dune',
      author: 'Cached Author',
      description: 'Cached description',
    });
    // Make the stored summary stale for the second phase.
    const context = getBooklistCacheContext();
    const summaryKey = `${context.host}|${context.userScope}|book:2`;
    const stored = await persistence.get<{ fetchedAt: number }>('summaries', summaryKey);
    expect(stored).toBeTruthy();
    await persistence.put('summaries', {
      ...stored,
      fetchedAt: Date.now() - 25 * 60 * 60 * 1000,
    });
    clearBooklistMemoryCache();

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    bookDetailSpy.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error('detail offline');
      return makeBookDetail(id);
    });

    renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );
    await waitFor(() => {
      const back = document.querySelector('[data-book-index="1"] .bookflow-back');
      expect(back?.textContent).toContain('Cached Author');
    });

    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });

    await waitFor(() =>
      expect(bookDetailSpy).toHaveBeenCalledWith(2, expect.objectContaining({ track: false })),
    );
    await waitFor(() => {
      const back = document.querySelector('[data-book-index="1"] .bookflow-back');
      expect(back?.textContent).toContain('Cached Author');
    });
    errorSpy.mockRestore();
  });

  it('skips the network for a fresh summary cache', async () => {
    await writeBookSummaryCache({
      bookId: 2,
      title: 'Dune',
      author: 'Cached Author',
      description: 'Cached description',
    });
    clearBooklistMemoryCache();

    renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });

    await waitFor(() => {
      const back = document.querySelector('[data-book-index="1"] .bookflow-back');
      expect(back?.textContent).toContain('Cached Author');
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(bookDetailSpy.mock.calls.some(([id]) => id === 2)).toBe(false);
  });

  it('refreshes a stale summary cache when the network recovers', async () => {
    await writeBookSummaryCache({
      bookId: 2,
      title: 'Dune',
      author: 'Old Author',
      description: 'Old description',
    });
    const context = getBooklistCacheContext();
    const summaryKey = `${context.host}|${context.userScope}|book:2`;
    const stored = await persistence.get<{ fetchedAt: number }>('summaries', summaryKey);
    await persistence.put('summaries', {
      ...stored,
      fetchedAt: Date.now() - 25 * 60 * 60 * 1000,
    });
    clearBooklistMemoryCache();

    renderDetail();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });

    await waitFor(() =>
      expect(bookDetailSpy).toHaveBeenCalledWith(2, expect.objectContaining({ track: false })),
    );
    await waitFor(() => {
      const back = document.querySelector('[data-book-index="1"] .bookflow-back');
      expect(back?.textContent).toContain('Frank Herbert');
    });
    await waitFor(async () => {
      const persisted = await persistence.get<{ author?: string; fetchedAt: number }>(
        'summaries',
        summaryKey,
      );
      expect(persisted?.author).toBe('Frank Herbert');
      expect(persisted?.fetchedAt).toBeGreaterThan(Date.now() - 5000);
    });
  });
});
