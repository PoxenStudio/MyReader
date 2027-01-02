import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ status: 'logged_in', host: 'http://mybooks.local' }),
}));

vi.mock('@/store/mybooksStatusStore', () => ({
  useMyBooksConnectionStatus: () => 'connected',
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: (
    selector: (state: { settings: { globalViewSettings: { isEink: boolean } } }) => unknown,
  ) => selector({ settings: { globalViewSettings: { isEink: false } } }),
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
import { clearBooklistMemoryCache } from '@/services/booklistCache';

const coverBook = (id: number, title: string) => ({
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

const detailBooklist: MyBooksBooklist = {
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
};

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

const renderDetail = () => {
  navState.params = new URLSearchParams('source=cloud&type=booklists&list=7');
  return render(<BooklistsView handleBookDownload={vi.fn(async () => true)} />);
};

const activeBookEl = () => document.querySelector('.bookflow-book.is-active') as HTMLElement | null;

describe('BooklistDetail sorting, index and search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearBooklistMemoryCache();
    localStorage.clear();
    sfxState.enabled = true;
    sfxState.volume = 0.6;
    mineSpy.mockResolvedValue([]);
    publicSpy.mockResolvedValue({ booklists: [], total: 0 });
    likedSpy.mockResolvedValue([]);
    detailSpy.mockResolvedValue(detailBooklist);
    bookDetailSpy.mockImplementation(async (id: number) => makeBookDetail(id));
  });

  afterEach(() => {
    cleanup();
  });

  it('toggles A–Z sorting, shows the index bar and keeps the active book centered', async () => {
    renderDetail();
    expect(await screen.findByTestId('booklist-active-title')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );
    expect(screen.queryByRole('navigation', { name: 'Alphabet index' })).toBeNull();
    expect(activeBookEl()?.getAttribute('data-book-index')).toBe('0');

    fireEvent.click(screen.getByRole('radio', { name: 'A–Z' }));

    expect(localStorage.getItem('readest:booklist-sort-mode')).toBe('title');
    expect(await screen.findByRole('navigation', { name: 'Alphabet index' })).toBeTruthy();
    await waitFor(() => expect(activeBookEl()?.getAttribute('data-book-index')).toBe('4'));
    expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体');

    fireEvent.click(screen.getByRole('radio', { name: 'Default order' }));
    await waitFor(() => expect(activeBookEl()?.getAttribute('data-book-index')).toBe('0'));
    expect(screen.queryByRole('navigation', { name: 'Alphabet index' })).toBeNull();
  });

  it('jumps to a letter group from the index without flipping the cover', async () => {
    localStorage.setItem('readest:booklist-sort-mode', 'title');
    renderDetail();
    const nav = await screen.findByRole('navigation', { name: 'Alphabet index' });
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('Apple'),
    );
    expect(activeBookEl()?.getAttribute('data-book-index')).toBe('0');

    const sButton = nav.querySelector('[data-index-letter="S"]') as HTMLButtonElement;
    fireEvent.click(sButton);

    await waitFor(() => expect(activeBookEl()?.getAttribute('data-book-index')).toBe('4'));
    expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体');
    expect(document.querySelector('.bookflow-flip.is-flipped')).toBeNull();
    expect(sfxState.playFastFlip).toHaveBeenCalledTimes(1);
    expect(sfxState.playFlip).not.toHaveBeenCalled();
  });

  it('searches by title, shows the result position, and centers + flips the selection', async () => {
    renderDetail();
    await screen.findByTestId('booklist-active-title');

    fireEvent.click(screen.getByRole('button', { name: 'Search books' }));
    const input = screen.getByRole('combobox', { name: 'Search books' });
    fireEvent.change(input, { target: { value: 'App' } });

    const option = await screen.findByRole('option');
    expect(option.textContent).toContain('Apple');
    expect(option.textContent).toContain('5 / 5');
    fireEvent.click(option);

    await waitFor(() => expect(activeBookEl()?.getAttribute('data-book-index')).toBe('4'));
    expect(screen.getByTestId('booklist-active-title').textContent).toBe('Apple');
    expect(activeBookEl()?.querySelector('.bookflow-flip')?.className).toContain('is-flipped');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(sfxState.playFastFlip).toHaveBeenCalledTimes(1);
  });

  it('matches pinyin initials and supports keyboard highlight and escape clearing', async () => {
    renderDetail();
    await screen.findByTestId('booklist-active-title');
    fireEvent.click(screen.getByRole('button', { name: 'Search books' }));
    const input = screen.getByRole('combobox', { name: 'Search books' });

    fireEvent.change(input, { target: { value: 'jds' } });
    const option = await screen.findByRole('option');
    expect(option.textContent).toContain('基督山伯爵');
    expect(option.textContent).toContain('4 / 5');
    expect(screen.getAllByRole('option')).toHaveLength(1);

    fireEvent.change(input, { target: { value: 'n' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    let options = screen.getAllByRole('option');
    expect(options[0]?.textContent).toContain('Dune');
    expect(options[1]?.textContent).toContain('百年孤独');
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    await waitFor(() => {
      options = screen.getAllByRole('option');
      expect(options[1]?.getAttribute('aria-selected')).toBe('true');
    });

    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(''));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Search books' })).toBeTruthy();
  });

  it('shows the empty state and selects the highlighted result with Enter', async () => {
    renderDetail();
    await screen.findByTestId('booklist-active-title');
    fireEvent.click(screen.getByRole('button', { name: 'Search books' }));
    const input = screen.getByRole('combobox', { name: 'Search books' });

    fireEvent.change(input, { target: { value: 'zzz' } });
    expect(await screen.findByText('No matching books found')).toBeTruthy();

    fireEvent.change(input, { target: { value: 'apple' } });
    await screen.findByRole('option');
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(activeBookEl()?.getAttribute('data-book-index')).toBe('4'));
    expect(document.querySelector('.bookflow-flip.is-flipped')).not.toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('selects from the latest query when Enter arrives immediately after typing', async () => {
    renderDetail();
    await screen.findByTestId('booklist-active-title');
    fireEvent.click(screen.getByRole('button', { name: 'Search books' }));
    const input = screen.getByRole('combobox', { name: 'Search books' });

    fireEvent.change(input, { target: { value: 'n' } });
    fireEvent.change(input, { target: { value: 'App' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('Apple'),
    );
    expect(document.querySelector('.bookflow-flip.is-flipped')).not.toBeNull();
  });

  it('waits for IME composition to finish before filtering', async () => {
    renderDetail();
    await screen.findByTestId('booklist-active-title');
    fireEvent.click(screen.getByRole('button', { name: 'Search books' }));
    const input = screen.getByRole('combobox', { name: 'Search books' });

    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: 'App' } });
    expect((input as HTMLInputElement).value).toBe('App');
    expect(screen.queryByRole('option')).toBeNull();

    fireEvent.compositionEnd(input, { target: { value: 'App' } });
    expect(await screen.findByRole('option')).toBeTruthy();
    expect(screen.getByRole('option').textContent).toContain('Apple');
  });

  it('closes search from the backdrop without flipping or navigating the shelf', async () => {
    renderDetail();
    await screen.findByTestId('booklist-active-title');
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search books' }));
    const input = screen.getByRole('combobox', { name: 'Search books' });
    fireEvent.change(input, { target: { value: 'App' } });
    await screen.findByRole('option');

    const backdrop = screen.getByTestId('booklist-search-backdrop');
    fireEvent.pointerDown(backdrop, { pointerId: 3, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(backdrop, { pointerId: 3, clientX: 100, clientY: 100 });

    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体');
    expect(document.querySelector('.bookflow-flip.is-flipped')).toBeNull();
  });

  it('searches in the current A–Z order', async () => {
    localStorage.setItem('readest:booklist-sort-mode', 'title');
    renderDetail();
    await screen.findByRole('navigation', { name: 'Alphabet index' });
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('Apple'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Search books' }));
    const input = screen.getByRole('combobox', { name: 'Search books' });
    fireEvent.change(input, { target: { value: 'n' } });

    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    const options = screen.getAllByRole('option');
    expect(options[0]?.textContent).toContain('百年孤独');
    expect(options[0]?.textContent).toContain('2 / 5');
    expect(options[1]?.textContent).toContain('Dune');
    expect(options[1]?.textContent).toContain('3 / 5');
  });

  it('closes the search bar from its toggle without reopening', async () => {
    renderDetail();
    await screen.findByTestId('booklist-active-title');

    const openButton = screen.getByRole('button', { name: 'Search books' });
    fireEvent.pointerDown(openButton, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.click(openButton);
    expect(screen.getByRole('combobox', { name: 'Search books' })).toBeTruthy();

    const closeButton = screen.getByRole('button', { name: 'Close search' });
    fireEvent.pointerDown(closeButton, { pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.click(closeButton);
    expect(screen.queryByRole('combobox', { name: 'Search books' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Search books' })).toBeTruthy();
  });

  it('prefetches metadata immediately when a side book is tapped', async () => {
    renderDetail();
    await screen.findByTestId('booklist-active-title');
    await waitFor(() =>
      expect(screen.getByTestId('booklist-active-title').textContent).toBe('三体'),
    );
    bookDetailSpy.mockClear();

    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });

    await waitFor(() =>
      expect(bookDetailSpy).toHaveBeenCalledWith(2, expect.objectContaining({ track: false })),
    );
  });
});
