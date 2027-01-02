import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MyBooksBook, MyBooksBooklist, MyBooksBooklistCover } from '@/services/mybooksService';
import {
  BOOKLIST_CACHE_SCHEMA_VERSION,
  BOOKLIST_DETAIL_LRU_LIMIT,
  BOOKLIST_LIST_TTL_MS,
  BOOKLIST_SUMMARY_DESCRIPTION_MAX,
  BOOKLIST_SUMMARY_LRU_LIMIT,
  BOOKLIST_SUMMARY_TTL_MS,
  type BooklistCacheContext,
  type BooklistCachePersistence,
  type BooklistCacheStoreName,
  type BooklistTab,
  type CachedBooklistDetail,
  type CachedBooklistList,
  type CachedBookSummary,
  clearBooklistMemoryCache,
  deleteBooklistDetailCache,
  getBooklistCacheContext,
  isBooklistListCacheFresh,
  isBookSummaryCacheFresh,
  peekBooklistListCache,
  peekBookSummaryCache,
  readBooklistDetailCache,
  readBooklistListCache,
  readBookSummaryCache,
  readBookSummaryCaches,
  setBooklistCachePersistenceForTests,
  summarizeMyBooksBook,
  type WriteBooklistDetailInput,
  writeBooklistDetailCache,
  writeBooklistListCache,
  writeBookSummaryCache,
} from '@/services/booklistCache';

class MemoryPersistence implements BooklistCachePersistence {
  readonly stores: Record<BooklistCacheStoreName, Map<string, unknown>> = {
    lists: new Map(),
    details: new Map(),
    summaries: new Map(),
  };

  failing = false;

  has(store: BooklistCacheStoreName, key: string): boolean {
    return this.stores[store].has(key);
  }

  setEntry(store: BooklistCacheStoreName, key: string, value: unknown): void {
    this.stores[store].set(key, value);
  }

  private assertAvailable(): void {
    if (this.failing) throw new Error('persistence unavailable');
  }

  async get<T>(store: BooklistCacheStoreName, key: string): Promise<T | null> {
    this.assertAvailable();
    return (this.stores[store].get(key) ?? null) as T | null;
  }

  async put<T>(store: BooklistCacheStoreName, value: T): Promise<void> {
    this.assertAvailable();
    const candidate: unknown = value;
    const key =
      typeof candidate === 'object' && candidate !== null
        ? (candidate as { key?: unknown }).key
        : undefined;
    if (typeof key !== 'string') throw new Error('cache entry missing key');
    this.stores[store].set(key, value);
  }

  async getAll<T>(store: BooklistCacheStoreName): Promise<T[]> {
    this.assertAvailable();
    return [...this.stores[store].values()] as T[];
  }

  async delete(store: BooklistCacheStoreName, key: string): Promise<void> {
    this.assertAvailable();
    this.stores[store].delete(key);
  }
}

const rejecting = (method: string): Promise<never> => Promise.reject(new Error(`${method} failed`));

const createRejectingPersistence = (): BooklistCachePersistence => ({
  get: () => rejecting('get'),
  put: () => rejecting('put'),
  getAll: () => rejecting('getAll'),
  delete: () => rejecting('delete'),
});

const throwing = (method: string): never => {
  throw new Error(`${method} failed`);
};

const createThrowingPersistence = (): BooklistCachePersistence => ({
  get: () => throwing('get'),
  put: () => throwing('put'),
  getAll: () => throwing('getAll'),
  delete: () => throwing('delete'),
});

const hostA = 'https://mybooks.test';
const hostB = 'https://other-books.test';

const guestContext: BooklistCacheContext = { host: hostA, userScope: null };
const aliceContext: BooklistCacheContext = { host: hostA, userScope: 'user:9' };
const bobContext: BooklistCacheContext = { host: hostA, userScope: 'user:10' };
const aliceOtherHostContext: BooklistCacheContext = { host: hostB, userScope: 'user:9' };

const makeBooklist = (id: number, overrides: Partial<MyBooksBooklist> = {}): MyBooksBooklist => ({
  id,
  name: `Booklist ${id}`,
  description: `Description ${id}`,
  is_public: true,
  view_count: 0,
  like_count: 0,
  book_count: 2,
  ...overrides,
});

const makeCover = (bookId: number): MyBooksBooklistCover => ({
  book_id: bookId,
  title: `Book ${bookId}`,
  img: `/img/${bookId}.jpg`,
  thumb: `/thumb/${bookId}.jpg`,
  href: `/book/${bookId}`,
});

const makeDetailInput = (booklistId: number): WriteBooklistDetailInput => ({
  booklistId,
  booklist: makeBooklist(booklistId),
  books: [makeCover(booklistId * 100 + 1), makeCover(booklistId * 100 + 2)],
  booksTotal: 61,
  updateTime: '2026-12-30 10:00:00',
});

const makeBookDetail = (overrides: Partial<MyBooksBook> = {}): MyBooksBook => ({
  id: 1001,
  title: 'Dune',
  rating: 9,
  timestamp: '2026-01-01',
  pubdate: '1965-08-01',
  author: 'Frank Herbert',
  authors: ['Frank Herbert'],
  author_sort: 'Herbert, Frank',
  tag: 'sci-fi',
  tags: ['sci-fi'],
  publisher: 'Chilton',
  comments: '<p>Desert planet.</p>',
  series: '',
  series_index: 1,
  languages: ['eng'],
  isbn: '9780441172719',
  img: '',
  thumb: '',
  collector: '',
  count_visit: 0,
  count_download: 0,
  sole: false,
  has_audio: 0,
  book_type: 0,
  book_count: 1,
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
  category: '',
  ext_link: '',
  files: [],
  dynamic_cover: 0,
  ...overrides,
});

const listKey = (context: BooklistCacheContext, tab: BooklistTab): string => {
  const scope = tab === 'public' ? 'public' : (context.userScope ?? 'none');
  return `${context.host}|${scope}|list:${tab}`;
};

const detailKey = (context: BooklistCacheContext, booklistId: number): string =>
  `${context.host}|${context.userScope ?? 'public'}|booklist:${booklistId}`;

const summaryKey = (context: BooklistCacheContext, bookId: number): string =>
  `${context.host}|${context.userScope ?? 'public'}|book:${bookId}`;

describe('booklistCache', () => {
  let persistence: MemoryPersistence;

  beforeEach(() => {
    persistence = new MemoryPersistence();
    setBooklistCachePersistenceForTests(persistence);
    localStorage.clear();
  });

  afterEach(() => {
    setBooklistCachePersistenceForTests(null);
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('getBooklistCacheContext', () => {
    it('defaults when localStorage has no host or user info', () => {
      expect(getBooklistCacheContext()).toEqual({ host: 'default', userScope: null });
    });

    it('normalizes the stored host by trimming and stripping trailing slashes', () => {
      localStorage.setItem('mybooks_host', '  http://mybooks.local///  ');
      expect(getBooklistCacheContext()).toEqual({
        host: 'http://mybooks.local',
        userScope: null,
      });
    });

    it('falls back to the default host when the stored value is blank', () => {
      localStorage.setItem('mybooks_host', '   ');
      expect(getBooklistCacheContext()).toEqual({ host: 'default', userScope: null });
    });

    it('derives userScope from a logged-in non-guest user with a valid id', () => {
      localStorage.setItem('mybooks_host', 'http://mybooks.local/');
      localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 9, is_login: true }));
      expect(getBooklistCacheContext()).toEqual({
        host: 'http://mybooks.local',
        userScope: 'user:9',
      });

      localStorage.setItem(
        'mybooks_user_info',
        JSON.stringify({ id: 9, is_login: true, is_guest: false }),
      );
      expect(getBooklistCacheContext().userScope).toBe('user:9');
    });

    it('returns null userScope for guests, logged-out users and invalid ids', () => {
      const invalidInfos: unknown[] = [
        { id: 9, is_login: true, is_guest: true },
        { id: 9, is_login: false },
        { id: 9 },
        { id: 0, is_login: true },
        { id: -3, is_login: true },
        { id: 1.5, is_login: true },
        { id: '9', is_login: true },
        null,
        'guest',
      ];
      for (const info of invalidInfos) {
        localStorage.setItem('mybooks_user_info', JSON.stringify(info));
        expect(getBooklistCacheContext().userScope).toBeNull();
      }
    });

    it('swallows malformed user info JSON', () => {
      localStorage.setItem('mybooks_user_info', '{not valid json');
      expect(() => getBooklistCacheContext()).not.toThrow();
      expect(getBooklistCacheContext()).toEqual({ host: 'default', userScope: null });
    });

    it('swallows localStorage read failures and returns the defaults', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('storage blocked');
      });
      expect(() => getBooklistCacheContext()).not.toThrow();
      expect(getBooklistCacheContext()).toEqual({ host: 'default', userScope: null });
    });

    it('is safe when window is unavailable (SSR)', () => {
      localStorage.setItem('mybooks_host', 'http://mybooks.local');
      localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 9, is_login: true }));
      vi.stubGlobal('window', undefined);
      try {
        expect(getBooklistCacheContext()).toEqual({ host: 'default', userScope: null });
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('booklist list cache', () => {
    it('writes to memory and persistence and reads back with total and metadata', async () => {
      const booklists = [makeBooklist(1), makeBooklist(2)];
      await writeBooklistListCache('mine', booklists, 7, aliceContext);

      const cached = await readBooklistListCache('mine', aliceContext);
      expect(cached).toMatchObject({
        key: `${hostA}|user:9|list:mine`,
        tab: 'mine',
        total: 7,
        schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION,
      });
      expect(cached?.booklists).toEqual(booklists);
      expect(typeof cached?.fetchedAt).toBe('number');
      expect(persistence.has('lists', listKey(aliceContext, 'mine'))).toBe(true);
    });

    it('serves memory hits even when persistence fails', async () => {
      await writeBooklistListCache('mine', [makeBooklist(1)], 3, aliceContext);
      persistence.failing = true;
      expect((await readBooklistListCache('mine', aliceContext))?.total).toBe(3);
    });

    it('falls back to persistence after memory is cleared and backfills memory', async () => {
      await writeBooklistListCache('mine', [makeBooklist(1)], 3, aliceContext);
      clearBooklistMemoryCache();

      const fromPersistence = await readBooklistListCache('mine', aliceContext);
      expect(fromPersistence?.booklists.map((booklist) => booklist.id)).toEqual([1]);
      expect(fromPersistence?.total).toBe(3);

      persistence.failing = true;
      expect((await readBooklistListCache('mine', aliceContext))?.total).toBe(3);
    });

    it('allows the public tab without a logged-in user and isolates it per viewer', async () => {
      await writeBooklistListCache('public', [makeBooklist(5)], 12, guestContext);
      expect((await readBooklistListCache('public', guestContext))?.total).toBe(12);
      expect(await readBooklistListCache('public', guestContext)).toMatchObject({
        key: `${hostA}|public|list:public`,
      });
      // Logged-in responses are viewer-filtered by the server, so one
      // viewer's cached public tab must never leak to another viewer.
      expect(await readBooklistListCache('public', aliceContext)).toBeNull();

      await writeBooklistListCache('public', [makeBooklist(6)], 6, aliceContext);
      expect(
        (await readBooklistListCache('public', aliceContext))?.booklists.map(
          (booklist) => booklist.id,
        ),
      ).toEqual([6]);
      expect(await readBooklistListCache('public', bobContext)).toBeNull();

      clearBooklistMemoryCache();
      expect((await readBooklistListCache('public', guestContext))?.total).toBe(12);
      expect((await readBooklistListCache('public', aliceContext))?.total).toBe(6);
      expect(await readBooklistListCache('public', aliceOtherHostContext)).toBeNull();
    });

    it('ignores mine and liked caches when there is no logged-in user scope', async () => {
      await writeBooklistListCache('mine', [makeBooklist(1)], 1, guestContext);
      await writeBooklistListCache('liked', [makeBooklist(2)], 2, guestContext);

      expect(persistence.stores.lists.size).toBe(0);
      expect(await readBooklistListCache('mine', guestContext)).toBeNull();
      expect(await readBooklistListCache('liked', guestContext)).toBeNull();
    });

    it('isolates mine, liked and public caches between users', async () => {
      await writeBooklistListCache('mine', [makeBooklist(1)], 1, aliceContext);
      await writeBooklistListCache('liked', [makeBooklist(2)], 2, aliceContext);
      await writeBooklistListCache('public', [makeBooklist(3)], 3, aliceContext);

      expect(await readBooklistListCache('mine', bobContext)).toBeNull();
      expect(await readBooklistListCache('liked', bobContext)).toBeNull();
      expect(await readBooklistListCache('public', bobContext)).toBeNull();
      expect((await readBooklistListCache('mine', aliceContext))?.total).toBe(1);
      expect((await readBooklistListCache('liked', aliceContext))?.total).toBe(2);
      expect((await readBooklistListCache('public', aliceContext))?.total).toBe(3);
    });

    it('isolates caches per host even for the same user', async () => {
      await writeBooklistListCache('mine', [makeBooklist(1)], 1, aliceContext);

      expect(await readBooklistListCache('mine', aliceOtherHostContext)).toBeNull();
      expect(persistence.has('lists', listKey(aliceOtherHostContext, 'mine'))).toBe(false);
      expect((await readBooklistListCache('mine', aliceContext))?.total).toBe(1);
    });

    it('resolves the context from localStorage on every call so account and host switches isolate automatically', async () => {
      localStorage.setItem('mybooks_host', 'http://mybooks.local/');
      localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 9, is_login: true }));
      await writeBooklistListCache('mine', [makeBooklist(1)], 1);
      expect((await readBooklistListCache('mine'))?.total).toBe(1);

      localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 10, is_login: true }));
      expect(await readBooklistListCache('mine')).toBeNull();

      localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 9, is_login: true }));
      localStorage.setItem('mybooks_host', 'http://other.local');
      expect(await readBooklistListCache('mine')).toBeNull();
    });

    it('evaluates the 5 minute TTL including the boundary and future timestamps', async () => {
      vi.useFakeTimers();
      const base = 1_000_000_000;
      vi.setSystemTime(base);
      await writeBooklistListCache('public', [makeBooklist(1)], 1, guestContext);
      const entry = await readBooklistListCache('public', guestContext);
      expect(entry).not.toBeNull();
      const cached = entry!;

      expect(isBooklistListCacheFresh(cached)).toBe(true);
      vi.setSystemTime(base + BOOKLIST_LIST_TTL_MS - 1);
      expect(isBooklistListCacheFresh(cached)).toBe(true);
      vi.setSystemTime(base + BOOKLIST_LIST_TTL_MS);
      expect(isBooklistListCacheFresh(cached)).toBe(false);
      vi.setSystemTime(base + BOOKLIST_LIST_TTL_MS + 1);
      expect(isBooklistListCacheFresh(cached)).toBe(false);
      vi.setSystemTime(base - 1);
      expect(isBooklistListCacheFresh(cached)).toBe(true);
      expect(isBooklistListCacheFresh({ ...cached, schemaVersion: 0 })).toBe(false);
    });

    it('drops persisted entries written with a different schema version', async () => {
      const key = listKey(aliceContext, 'mine');
      persistence.setEntry('lists', key, {
        key,
        tab: 'mine',
        booklists: [makeBooklist(1)],
        total: 1,
        fetchedAt: Date.now(),
        schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION - 1,
      } satisfies CachedBooklistList);

      expect(await readBooklistListCache('mine', aliceContext)).toBeNull();
      expect(persistence.has('lists', key)).toBe(false);
    });

    it('drops a memory entry whose schema version no longer matches', async () => {
      await writeBooklistListCache('public', [makeBooklist(1)], 1, guestContext);
      const entry = (await readBooklistListCache('public', guestContext))!;
      entry.schemaVersion = BOOKLIST_CACHE_SCHEMA_VERSION - 1;

      expect(await readBooklistListCache('public', guestContext)).toBeNull();
      expect(persistence.has('lists', listKey(guestContext, 'public'))).toBe(false);
    });
  });

  describe('booklist detail cache', () => {
    it('round-trips booklist, books, totals and update time through memory and persistence', async () => {
      const input = makeDetailInput(7);
      await writeBooklistDetailCache(input, aliceContext);

      const expectedKey = `${hostA}|user:9|booklist:7`;
      const fromMemory = await readBooklistDetailCache(7, aliceContext);
      expect(fromMemory).toMatchObject({
        key: expectedKey,
        booklistId: 7,
        booklist: input.booklist,
        books: input.books,
        booksTotal: 61,
        updateTime: input.updateTime,
        schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION,
      });
      expect(typeof fromMemory?.fetchedAt).toBe('number');
      expect(persistence.has('details', expectedKey)).toBe(true);

      clearBooklistMemoryCache();
      const fromPersistence = await readBooklistDetailCache(7, aliceContext);
      expect(fromPersistence?.booklist).toEqual(input.booklist);
      expect(fromPersistence?.books).toEqual(input.books);
      expect(fromPersistence?.booksTotal).toBe(61);
      expect(fromPersistence?.updateTime).toBe(input.updateTime);
    });

    it('deletes details from both memory and persistence', async () => {
      await writeBooklistDetailCache(makeDetailInput(7), aliceContext);
      await deleteBooklistDetailCache(7, aliceContext);

      expect(persistence.has('details', detailKey(aliceContext, 7))).toBe(false);
      expect(await readBooklistDetailCache(7, aliceContext)).toBeNull();
      clearBooklistMemoryCache();
      expect(await readBooklistDetailCache(7, aliceContext)).toBeNull();
    });

    it('scopes details by account and uses the public scope for guests', async () => {
      await writeBooklistDetailCache(makeDetailInput(7), aliceContext);
      expect(await readBooklistDetailCache(7, bobContext)).toBeNull();
      expect(await readBooklistDetailCache(7, guestContext)).toBeNull();
      expect((await readBooklistDetailCache(7, aliceContext))?.booklistId).toBe(7);

      await writeBooklistDetailCache(makeDetailInput(8), guestContext);
      expect(persistence.has('details', `${hostA}|public|booklist:8`)).toBe(true);
      expect(await readBooklistDetailCache(8, bobContext)).toBeNull();
      expect((await readBooklistDetailCache(8, guestContext))?.booklistId).toBe(8);
    });

    it(`keeps the newest ${BOOKLIST_DETAIL_LRU_LIMIT} details in memory and persistence`, async () => {
      const base = Date.now();
      let tick = 0;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => base + tick++);
      try {
        for (let id = 1; id <= BOOKLIST_DETAIL_LRU_LIMIT + 1; id++) {
          await writeBooklistDetailCache(makeDetailInput(id), aliceContext);
        }
      } finally {
        nowSpy.mockRestore();
      }

      expect(persistence.stores.details.size).toBe(BOOKLIST_DETAIL_LRU_LIMIT);
      expect(persistence.has('details', detailKey(aliceContext, 1))).toBe(false);
      expect(persistence.has('details', detailKey(aliceContext, 2))).toBe(true);
      expect(
        persistence.has('details', detailKey(aliceContext, BOOKLIST_DETAIL_LRU_LIMIT + 1)),
      ).toBe(true);

      persistence.failing = true;
      expect(await readBooklistDetailCache(1, aliceContext)).toBeNull();
      for (let id = 2; id <= BOOKLIST_DETAIL_LRU_LIMIT + 1; id++) {
        expect((await readBooklistDetailCache(id, aliceContext))?.booklistId).toBe(id);
      }
    });

    it('enforces the detail LRU across the whole store regardless of account scope', async () => {
      const base = Date.now();
      let tick = 0;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => base + tick++);
      try {
        await writeBooklistDetailCache(makeDetailInput(1), aliceContext);
        for (let id = 2; id <= BOOKLIST_DETAIL_LRU_LIMIT; id++) {
          await writeBooklistDetailCache(makeDetailInput(id), bobContext);
        }
        await writeBooklistDetailCache(makeDetailInput(100), bobContext);
      } finally {
        nowSpy.mockRestore();
      }

      expect(persistence.stores.details.size).toBe(BOOKLIST_DETAIL_LRU_LIMIT);
      expect(persistence.has('details', detailKey(aliceContext, 1))).toBe(false);
      expect(await readBooklistDetailCache(1, aliceContext)).toBeNull();
      expect((await readBooklistDetailCache(2, bobContext))?.booklistId).toBe(2);
      expect((await readBooklistDetailCache(100, bobContext))?.booklistId).toBe(100);
    });

    it('ignores and deletes detail entries with a stale schema version', async () => {
      const key = detailKey(bobContext, 42);
      persistence.setEntry('details', key, {
        ...makeDetailInput(42),
        key,
        fetchedAt: Date.now(),
        schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION - 1,
      } satisfies CachedBooklistDetail);

      expect(await readBooklistDetailCache(42, bobContext)).toBeNull();
      expect(persistence.has('details', key)).toBe(false);
    });
  });

  describe('book summary cache', () => {
    describe('summarizeMyBooksBook', () => {
      it('extracts metadata and cleans HTML comments into a compact description', () => {
        const detail = makeBookDetail({
          id: 42,
          title: '  Dune  ',
          author: ' Frank Herbert ',
          pubdate: '1965',
          publisher: 'Chilton',
          isbn: '9780441172719',
          comments:
            '<p>Hello&nbsp;<b>world</b> &amp; friends</p><p>Line   two &lt;x&gt; &quot;q&quot; &#39;s&#39;</p>',
        });

        expect(summarizeMyBooksBook(detail)).toEqual({
          bookId: 42,
          title: '  Dune  ',
          author: ' Frank Herbert ',
          pubdate: '1965',
          publisher: 'Chilton',
          isbn: '9780441172719',
          description: `Hello world & friends Line two <x> "q" 's'`,
        });
      });

      it('omits missing or blank optional fields and empty descriptions', () => {
        const detail = makeBookDetail({
          id: 7,
          title: 'Plain',
          author: '',
          pubdate: '   ',
          publisher: '',
          isbn: '',
          comments: '<p> &nbsp; </p>',
        });
        const summary = summarizeMyBooksBook(detail);

        expect(summary).toEqual({ bookId: 7, title: 'Plain' });
        expect(summary).not.toHaveProperty('author');
        expect(summary).not.toHaveProperty('pubdate');
        expect(summary).not.toHaveProperty('publisher');
        expect(summary).not.toHaveProperty('isbn');
        expect(summary).not.toHaveProperty('description');
      });

      it('keeps an empty title as an empty string', () => {
        const summary = summarizeMyBooksBook(
          makeBookDetail({
            id: 8,
            title: '',
            author: '',
            pubdate: '',
            publisher: '',
            isbn: '',
            comments: '',
          }),
        );
        expect(summary).toEqual({ bookId: 8, title: '' });
      });

      it('truncates long descriptions to the max length and trims the cut tail', () => {
        const long = summarizeMyBooksBook(
          makeBookDetail({ id: 9, comments: `<p>${'a'.repeat(400)}</p>` }),
        );
        expect(long.description?.length).toBe(BOOKLIST_SUMMARY_DESCRIPTION_MAX);
        expect(long.description).toBe('a'.repeat(BOOKLIST_SUMMARY_DESCRIPTION_MAX));

        const cutWhitespace = summarizeMyBooksBook(
          makeBookDetail({
            id: 10,
            comments: `${'b'.repeat(BOOKLIST_SUMMARY_DESCRIPTION_MAX - 1)}   rest`,
          }),
        );
        expect(cutWhitespace.description).toBe('b'.repeat(BOOKLIST_SUMMARY_DESCRIPTION_MAX - 1));
        expect(cutWhitespace.description?.length).toBeLessThanOrEqual(
          BOOKLIST_SUMMARY_DESCRIPTION_MAX,
        );
      });
    });

    it('writes summaries that can be peeked synchronously from memory', async () => {
      await writeBookSummaryCache(
        {
          bookId: 42,
          title: 'Dune',
          author: 'Frank Herbert',
          pubdate: '1965',
          publisher: 'Chilton',
          isbn: '9780441172719',
          description: 'Desert planet.',
        },
        aliceContext,
      );
      expect(persistence.has('summaries', summaryKey(aliceContext, 42))).toBe(true);

      persistence.failing = true;
      const peeked = peekBookSummaryCache(42, aliceContext);
      expect(peeked).toMatchObject({
        key: `${hostA}|user:9|book:42`,
        bookId: 42,
        title: 'Dune',
        author: 'Frank Herbert',
        pubdate: '1965',
        publisher: 'Chilton',
        isbn: '9780441172719',
        description: 'Desert planet.',
        schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION,
      });
      expect(typeof peeked?.fetchedAt).toBe('number');
      expect(peekBookSummaryCache(999, aliceContext)).toBeNull();
    });

    it('peek only reads memory and never touches persistence', async () => {
      const getSpy = vi.spyOn(persistence, 'get');
      await writeBookSummaryCache({ bookId: 5, title: 'Peek' }, aliceContext);
      clearBooklistMemoryCache();

      expect(peekBookSummaryCache(5, aliceContext)).toBeNull();
      expect(getSpy).not.toHaveBeenCalled();
    });

    it('reads fresh summaries from memory, then from persistence after memory is cleared', async () => {
      await writeBookSummaryCache(
        { bookId: 42, title: 'Dune', author: 'Frank Herbert' },
        aliceContext,
      );

      const memoryHit = await readBookSummaryCache(42, { context: aliceContext });
      expect(memoryHit?.title).toBe('Dune');

      clearBooklistMemoryCache();
      const persistedHit = await readBookSummaryCache(42, { context: aliceContext });
      expect(persistedHit?.author).toBe('Frank Herbert');

      persistence.failing = true;
      expect(peekBookSummaryCache(42, aliceContext)?.title).toBe('Dune');
    });

    it('enforces the 24 hour TTL and allows ignoreTtl to return stale values', async () => {
      vi.useFakeTimers();
      const base = 1_700_000_000_000;
      vi.setSystemTime(base);
      await writeBookSummaryCache(
        { bookId: 42, title: 'Dune', description: 'Old summary' },
        aliceContext,
      );

      vi.setSystemTime(base + BOOKLIST_SUMMARY_TTL_MS - 1);
      const fresh = await readBookSummaryCache(42, { context: aliceContext });
      expect(fresh?.title).toBe('Dune');
      expect(isBookSummaryCacheFresh(fresh!)).toBe(true);

      vi.setSystemTime(base + BOOKLIST_SUMMARY_TTL_MS);
      expect(await readBookSummaryCache(42, { context: aliceContext })).toBeNull();
      expect(persistence.has('summaries', summaryKey(aliceContext, 42))).toBe(true);

      const stale = await readBookSummaryCache(42, { context: aliceContext, ignoreTtl: true });
      expect(stale?.description).toBe('Old summary');
      expect(peekBookSummaryCache(42, aliceContext)?.title).toBe('Dune');

      expect(isBookSummaryCacheFresh(fresh!, base + BOOKLIST_SUMMARY_TTL_MS - 1)).toBe(true);
      expect(isBookSummaryCacheFresh(fresh!, base - 1)).toBe(true);
      expect(isBookSummaryCacheFresh(fresh!, base + BOOKLIST_SUMMARY_TTL_MS)).toBe(false);
      expect(isBookSummaryCacheFresh({ ...fresh!, schemaVersion: 0 }, base)).toBe(false);
    });

    it('serves expired summaries from persistence when ignoreTtl is true', async () => {
      vi.useFakeTimers();
      const base = 1_700_000_000_000;
      vi.setSystemTime(base);
      await writeBookSummaryCache({ bookId: 43, title: 'Old', description: 'Stale' }, aliceContext);
      vi.setSystemTime(base + BOOKLIST_SUMMARY_TTL_MS + 1);
      clearBooklistMemoryCache();

      expect(await readBookSummaryCache(43, { context: aliceContext })).toBeNull();
      expect(peekBookSummaryCache(43, aliceContext)).toBeNull();

      const stale = await readBookSummaryCache(43, { context: aliceContext, ignoreTtl: true });
      expect(stale?.description).toBe('Stale');
      expect(peekBookSummaryCache(43, aliceContext)?.title).toBe('Old');
      expect(persistence.has('summaries', summaryKey(aliceContext, 43))).toBe(true);
    });

    it('batch reads return only fresh entries and ignore unknown ids', async () => {
      vi.useFakeTimers();
      const base = 1_700_000_000_000;
      vi.setSystemTime(base);
      await writeBookSummaryCache({ bookId: 1, title: 'Stale' }, aliceContext);
      vi.setSystemTime(base + BOOKLIST_SUMMARY_TTL_MS + 100);
      await writeBookSummaryCache({ bookId: 2, title: 'Fresh A' }, aliceContext);
      await writeBookSummaryCache({ bookId: 3, title: 'Fresh B' }, aliceContext);

      const fresh = await readBookSummaryCaches([1, 2, 3, 999, 2], { context: aliceContext });
      expect([...fresh.keys()]).toEqual([2, 3]);
      expect(fresh.get(2)?.title).toBe('Fresh A');
      expect(fresh.get(3)?.title).toBe('Fresh B');
      expect(fresh.has(1)).toBe(false);
      expect(fresh.has(999)).toBe(false);

      const withStale = await readBookSummaryCaches([1, 2, 3], {
        context: aliceContext,
        ignoreTtl: true,
      });
      expect([...withStale.keys()]).toEqual([1, 2, 3]);
      expect(withStale.get(1)?.title).toBe('Stale');
    });

    it('batch reads hydrate from persistence after memory is cleared', async () => {
      await writeBookSummaryCache({ bookId: 1, title: 'One' }, aliceContext);
      await writeBookSummaryCache({ bookId: 2, title: 'Two' }, aliceContext);
      clearBooklistMemoryCache();

      const result = await readBookSummaryCaches([2, 1, 404], { context: aliceContext });
      expect([...result.keys()]).toEqual([2, 1]);
      expect(result.get(1)?.title).toBe('One');
      expect(result.get(2)?.title).toBe('Two');

      persistence.failing = true;
      expect(peekBookSummaryCache(1, aliceContext)?.title).toBe('One');
      expect(peekBookSummaryCache(404, aliceContext)).toBeNull();
    });

    it('batch reads drop persisted entries with a stale schema version', async () => {
      const key = summaryKey(aliceContext, 5);
      persistence.setEntry('summaries', key, {
        key,
        bookId: 5,
        title: 'Old schema',
        fetchedAt: Date.now(),
        schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION - 1,
      } satisfies CachedBookSummary);

      const result = await readBookSummaryCaches([5], { context: aliceContext });
      expect(result.size).toBe(0);
      expect(persistence.has('summaries', key)).toBe(false);
    });

    it('isolates summary caches by account scope and shares the public scope for guests', async () => {
      await writeBookSummaryCache({ bookId: 42, title: 'Alice copy' }, aliceContext);
      expect(await readBookSummaryCache(42, { context: bobContext })).toBeNull();
      expect(peekBookSummaryCache(42, bobContext)).toBeNull();
      expect((await readBookSummaryCaches([42], { context: bobContext })).size).toBe(0);
      expect((await readBookSummaryCache(42, { context: aliceContext }))?.title).toBe('Alice copy');

      await writeBookSummaryCache({ bookId: 42, title: 'Public copy' }, guestContext);
      expect((await readBookSummaryCache(42, { context: guestContext }))?.title).toBe(
        'Public copy',
      );
      expect((await readBookSummaryCache(42, { context: aliceContext }))?.title).toBe('Alice copy');
      expect(persistence.has('summaries', `${hostA}|public|book:42`)).toBe(true);
      expect(persistence.has('summaries', `${hostA}|user:9|book:42`)).toBe(true);
      expect(
        await readBookSummaryCache(42, { context: { host: hostB, userScope: null } }),
      ).toBeNull();
    });

    it(`evicts the oldest summary beyond the ${BOOKLIST_SUMMARY_LRU_LIMIT} entry limit`, async () => {
      const base = Date.now();
      let tick = 0;
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => base + tick++);
      try {
        for (let id = 1; id <= BOOKLIST_SUMMARY_LRU_LIMIT + 1; id++) {
          await writeBookSummaryCache({ bookId: id, title: `Book ${id}` }, aliceContext);
        }
      } finally {
        nowSpy.mockRestore();
      }

      expect(persistence.stores.summaries.size).toBe(BOOKLIST_SUMMARY_LRU_LIMIT);
      expect(persistence.has('summaries', summaryKey(aliceContext, 1))).toBe(false);
      expect(persistence.has('summaries', summaryKey(aliceContext, 2))).toBe(true);
      expect(persistence.has('summaries', summaryKey(aliceContext, 301))).toBe(true);

      persistence.failing = true;
      expect(peekBookSummaryCache(1, aliceContext)).toBeNull();
      expect(peekBookSummaryCache(2, aliceContext)?.title).toBe('Book 2');
      expect(peekBookSummaryCache(301, aliceContext)?.title).toBe('Book 301');
      expect(await readBookSummaryCache(1, { context: aliceContext })).toBeNull();
    });
  });

  describe('fault tolerance', () => {
    it('never throws when persistence methods reject', async () => {
      setBooklistCachePersistenceForTests(createRejectingPersistence());
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(
        writeBooklistListCache('public', [makeBooklist(1)], 1, guestContext),
      ).resolves.toBeUndefined();
      await expect(
        writeBooklistDetailCache(makeDetailInput(7), aliceContext),
      ).resolves.toBeUndefined();
      await expect(
        writeBookSummaryCache({ bookId: 42, title: 'Dune' }, aliceContext),
      ).resolves.toBeUndefined();
      await expect(deleteBooklistDetailCache(7, aliceContext)).resolves.toBeUndefined();

      expect((await readBooklistListCache('public', guestContext))?.total).toBe(1);
      expect(peekBookSummaryCache(42, aliceContext)?.title).toBe('Dune');
      expect(await readBooklistListCache('mine', aliceContext)).toBeNull();

      clearBooklistMemoryCache();
      expect(await readBooklistListCache('public', guestContext)).toBeNull();
      expect(await readBooklistDetailCache(7, aliceContext)).toBeNull();
      expect(await readBookSummaryCache(42, { context: aliceContext })).toBeNull();
      expect((await readBookSummaryCaches([42], { context: aliceContext })).size).toBe(0);
      expect(peekBookSummaryCache(42, aliceContext)).toBeNull();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('never throws when persistence methods throw synchronously', async () => {
      setBooklistCachePersistenceForTests(createThrowingPersistence());

      await expect(
        writeBooklistListCache('public', [makeBooklist(1)], 1, guestContext),
      ).resolves.toBeUndefined();
      await expect(
        writeBooklistDetailCache(makeDetailInput(7), aliceContext),
      ).resolves.toBeUndefined();
      await expect(
        writeBookSummaryCache({ bookId: 42, title: 'Dune' }, aliceContext),
      ).resolves.toBeUndefined();
      await expect(deleteBooklistDetailCache(7, aliceContext)).resolves.toBeUndefined();

      clearBooklistMemoryCache();
      expect(await readBooklistListCache('public', guestContext)).toBeNull();
      expect(await readBooklistDetailCache(7, aliceContext)).toBeNull();
      expect(await readBookSummaryCache(42, { context: aliceContext })).toBeNull();
      expect((await readBookSummaryCaches([42], { context: aliceContext })).size).toBe(0);
    });

    it('clearBooklistMemoryCache({ keepPublic: true }) keeps public entries and drops user-scoped ones', async () => {
      await writeBooklistListCache('public', [makeBooklist(1)], 1, guestContext);
      await writeBooklistListCache('mine', [makeBooklist(2)], 2, aliceContext);
      await writeBooklistDetailCache(makeDetailInput(7), aliceContext);
      await writeBooklistDetailCache(makeDetailInput(8), guestContext);
      await writeBookSummaryCache({ bookId: 42, title: 'Alice book' }, aliceContext);
      await writeBookSummaryCache({ bookId: 43, title: 'Public book' }, guestContext);

      const listStoreSize = persistence.stores.lists.size;
      const detailStoreSize = persistence.stores.details.size;
      const summaryStoreSize = persistence.stores.summaries.size;

      persistence.failing = true;
      clearBooklistMemoryCache({ keepPublic: true });

      expect((await readBooklistListCache('public', guestContext))?.total).toBe(1);
      expect(await readBooklistListCache('public', aliceContext)).toBeNull();
      expect(await readBooklistListCache('mine', aliceContext)).toBeNull();
      expect(await readBooklistDetailCache(7, aliceContext)).toBeNull();
      expect((await readBooklistDetailCache(8, guestContext))?.booklistId).toBe(8);
      expect(peekBookSummaryCache(42, aliceContext)).toBeNull();
      expect(peekBookSummaryCache(43, guestContext)?.title).toBe('Public book');

      expect(persistence.stores.lists.size).toBe(listStoreSize);
      expect(persistence.stores.details.size).toBe(detailStoreSize);
      expect(persistence.stores.summaries.size).toBe(summaryStoreSize);

      clearBooklistMemoryCache({ keepPublic: false });
      expect(await readBooklistListCache('public', guestContext)).toBeNull();
      expect(peekBookSummaryCache(43, guestContext)).toBeNull();
    });

    it('clearBooklistMemoryCache() without options clears all entries', async () => {
      await writeBooklistListCache('public', [makeBooklist(1)], 1, aliceContext);
      await writeBooklistDetailCache(makeDetailInput(8), guestContext);
      await writeBookSummaryCache({ bookId: 43, title: 'Public book' }, guestContext);

      persistence.failing = true;
      clearBooklistMemoryCache();

      expect(await readBooklistListCache('public', aliceContext)).toBeNull();
      expect(await readBooklistDetailCache(8, guestContext)).toBeNull();
      expect(peekBookSummaryCache(43, guestContext)).toBeNull();
    });
  });

  describe('scope safety while the reader id is unresolved', () => {
    it('skips detail, summary and viewer-scoped public list caching while a non-guest token has no resolved reader id', async () => {
      localStorage.setItem('mybooks_host', hostA);
      localStorage.setItem('token', 'mybooks:9:123');
      expect(getBooklistCacheContext()).toEqual({ host: hostA, userScope: null });

      await writeBooklistDetailCache(makeDetailInput(7));
      expect(persistence.stores.details.size).toBe(0);
      expect(await readBooklistDetailCache(7)).toBeNull();

      await writeBookSummaryCache({ bookId: 42, title: 'Pending' });
      expect(persistence.stores.summaries.size).toBe(0);
      expect(await readBookSummaryCache(42)).toBeNull();

      await writeBooklistListCache('public', [makeBooklist(1)], 1);
      expect(persistence.stores.lists.size).toBe(0);
      expect(await readBooklistListCache('public')).toBeNull();
    });

    it('never stores or returns private detail entries in the public scope', async () => {
      localStorage.setItem('mybooks_host', hostA);
      const privateInput = {
        ...makeDetailInput(7),
        booklist: makeBooklist(7, { is_public: false }),
      };
      await writeBooklistDetailCache(privateInput, guestContext);
      expect(persistence.stores.details.size).toBe(0);

      // A forged/legacy private entry under the public scope is ignored and
      // deleted instead of being shown to a logged-out reader.
      const key = `${hostA}|public|booklist:7`;
      persistence.setEntry('details', key, {
        key,
        booklistId: 7,
        booklist: makeBooklist(7, { is_public: false }),
        books: [],
        booksTotal: 0,
        updateTime: null,
        fetchedAt: Date.now(),
        schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION,
      });
      expect(await readBooklistDetailCache(7, guestContext)).toBeNull();
      expect(persistence.has('details', key)).toBe(false);
    });

    it('falls back after a blocked IndexedDB open times out', async () => {
      vi.useFakeTimers();
      const open = vi.fn(() => ({}) as IDBOpenDBRequest);
      vi.stubGlobal('indexedDB', { open });
      setBooklistCachePersistenceForTests(null);

      const pending = readBooklistDetailCache(7, guestContext);
      await vi.advanceTimersByTimeAsync(1300);

      await expect(pending).resolves.toBeNull();
      expect(open).toHaveBeenCalledTimes(1);
    });
  });

  describe('synchronous list mirror', () => {
    it('restores list tabs synchronously after the memory layer is cleared', async () => {
      setBooklistCachePersistenceForTests(null);
      localStorage.setItem('mybooks_host', hostA);
      localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 9, is_login: true }));

      const covers = Array.from({ length: 6 }, (_, index) => makeCover(index + 1));
      const booklist: MyBooksBooklist = {
        ...makeBooklist(7),
        cover_books: covers,
        books: [makeCover(99)],
      };
      await writeBooklistListCache('mine', [booklist], 1);

      clearBooklistMemoryCache();
      const restored = peekBooklistListCache('mine');
      expect(restored?.booklists[0]?.id).toBe(7);
      expect(restored?.booklists[0]?.name).toBe('Booklist 7');
      // The mirror keeps only the card-sized preview payload.
      expect(restored?.booklists[0]?.cover_books).toHaveLength(4);
      expect(restored?.booklists[0]?.books).toBeUndefined();

      // Scoped to the signed-in account.
      localStorage.setItem('mybooks_user_info', JSON.stringify({ id: 10, is_login: true }));
      expect(peekBooklistListCache('mine')).toBeNull();
    });

    it('ignores and removes corrupt mirror entries instead of throwing', () => {
      setBooklistCachePersistenceForTests(null);
      const key = 'default|public|list:public';
      const mirrorKey = `myreader:booklist-list-cache:v1:${key}`;
      localStorage.setItem(mirrorKey, '{not json');

      expect(peekBooklistListCache('public')).toBeNull();
      expect(localStorage.getItem(mirrorKey)).toBeNull();
    });
  });
});
