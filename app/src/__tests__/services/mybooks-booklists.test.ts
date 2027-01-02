import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: vi.fn(),
}));

import {
  getBookDetail,
  getMyBooklistDetail,
  getMyBooklistsLiked,
  getMyBooklistsMine,
  getMyBooklistsPublic,
  MyBooksApiError,
} from '@/services/mybooksService';
import { useMyBooksStatusStore } from '@/store/mybooksStatusStore';

const mockFetchJson = (payload: unknown) => {
  const fetchMock = vi.fn().mockResolvedValue({ json: async () => payload });
  vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch);
  return fetchMock;
};

describe('MyBooks booklist API', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    vi.restoreAllMocks();
    useMyBooksStatusStore.setState({ isOffline: false });
  });

  it('loads the current user booklists', async () => {
    const fetchMock = mockFetchJson({ err: 'ok', booklists: [{ id: 1, name: 'Liked' }] });
    await expect(getMyBooklistsMine()).resolves.toEqual([{ id: 1, name: 'Liked' }]);
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname).toBe('/api/mybooks/proxy/booklists/mine');
    expect(url.searchParams.get('host')).toBe('http://mybooks.local');
  });

  it('requests public booklists with pagination and falls back to a local total', async () => {
    const fetchMock = mockFetchJson({ err: 'ok', booklists: [{ id: 1 }, { id: 2 }] });
    await expect(getMyBooklistsPublic(3, 10)).resolves.toEqual({
      booklists: [{ id: 1 }, { id: 2 }],
      total: 2,
    });
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname).toBe('/api/mybooks/proxy/booklists/public');
    expect(url.searchParams.get('page')).toBe('3');
    expect(url.searchParams.get('page_size')).toBe('10');
  });

  it('uses the server-provided public total when present', async () => {
    mockFetchJson({ err: 'ok', booklists: [{ id: 1 }], total: 42 });
    await expect(getMyBooklistsPublic()).resolves.toEqual({
      booklists: [{ id: 1 }],
      total: 42,
    });
  });

  it('loads liked booklists', async () => {
    const fetchMock = mockFetchJson({ err: 'ok', booklists: [{ id: 3 }] });
    await expect(getMyBooklistsLiked()).resolves.toEqual([{ id: 3 }]);
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname).toBe('/api/mybooks/proxy/booklists/liked');
  });

  it('loads one page of a booklist detail', async () => {
    const fetchMock = mockFetchJson({
      err: 'ok',
      booklist: { id: 7, name: 'Shelf', books: [], books_total: 61 },
    });
    await expect(getMyBooklistDetail(7, 2, 60)).resolves.toMatchObject({
      id: 7,
      books_total: 61,
    });
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname).toBe('/api/mybooks/proxy/booklist/7');
    expect(url.searchParams.get('page')).toBe('2');
    expect(url.searchParams.get('page_size')).toBe('60');
  });

  it('returns null when the detail payload has no booklist', async () => {
    mockFetchJson({ err: 'ok' });
    await expect(getMyBooklistDetail(9)).resolves.toBeNull();
  });

  it('keeps default visit tracking on getBookDetail and lets the shelf opt out', async () => {
    const fetchMock = mockFetchJson({ err: 'ok', book: { id: 42, title: 'Dune' } });
    await expect(getBookDetail(42)).resolves.toMatchObject({ id: 42, title: 'Dune' });
    const defaultUrl = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(defaultUrl.searchParams.get('track')).toBeNull();
    await getBookDetail(42, { track: false });
    const shelfUrl = new URL(String(fetchMock.mock.calls[1]![0]));
    expect(shelfUrl.searchParams.get('track')).toBe('0');
  });

  it('surfaces MyBooksApiError for disabled modules', async () => {
    mockFetchJson({ err: 'module.disabled', msg: 'disabled' });
    const err = await getMyBooklistsMine().catch((error) => error);
    expect(err).toBeInstanceOf(MyBooksApiError);
    expect(err.err).toBe('module.disabled');
  });
});
