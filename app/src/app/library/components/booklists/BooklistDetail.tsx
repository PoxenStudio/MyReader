'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  MdArrowBack,
  MdChevronLeft,
  MdChevronRight,
  MdClose,
  MdLockOutline,
  MdPlayArrow,
  MdRefresh,
  MdSearch,
  MdVolumeOff,
  MdVolumeUp,
} from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import SegmentedControl from '@/components/SegmentedControl';
import { useOpenBook } from '@/app/library/hooks/useOpenBook';
import { eventDispatcher } from '@/utils/event';
import { convertMyBooksToLocalBook } from '@/utils/bookConverter';
import { booklistSfx, type BooklistSfxSettings } from '@/services/booklistSfx';
import {
  getBookDetail,
  getMyBooklistDetail,
  MyBooksApiError,
  type MyBooksBook,
  type MyBooksBooklist,
  type MyBooksBooklistCover,
} from '@/services/mybooksService';
import {
  deleteBooklistDetailCache,
  getBooklistCacheContext,
  isBookSummaryCacheFresh,
  peekBooklistDetailCache,
  peekBookSummaryCache,
  readBooklistDetailCache,
  readBookSummaryCache,
  readBookSummaryCaches,
  summarizeMyBooksBook,
  writeBooklistDetailCache,
  writeBookSummaryCache,
  type BooklistCacheContext,
  type CachedBooklistDetail,
  type CachedBookSummary,
} from '@/services/booklistCache';
import type { Book } from '@/types/book';
import BookFlowShelf, {
  type BookFlowShelfHandle,
  type ShelfBackRenderOptions,
} from './BookFlowShelf';
import BooklistAlphabetIndex from './BooklistAlphabetIndex';
import BooklistCover from './BooklistCover';
import { getBooklistErrorKey } from './booklistErrors';
import {
  buildBooklistIndex,
  filterBooklistBooks,
  getBooklistLetter,
  sortBooklistBooks,
  type IndexLetter,
} from './booklistIndex';

const SHELF_PAGE_SIZE = 60;
const MAX_SHELF_PAGES = 12;
const PAGE_FETCH_CONCURRENCY = 4;
const SEARCH_RESULT_LIMIT = 12;
const SORT_MODE_STORAGE_KEY = 'readest:booklist-sort-mode';

type BooklistSortMode = 'default' | 'title';

const readSortModePreference = (): BooklistSortMode => {
  if (typeof window === 'undefined') return 'default';
  try {
    return window.localStorage.getItem(SORT_MODE_STORAGE_KEY) === 'title' ? 'title' : 'default';
  } catch {
    return 'default';
  }
};

const persistSortModePreference = (mode: BooklistSortMode): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SORT_MODE_STORAGE_KEY, mode);
  } catch {
    // Private mode / quota failures must never break sorting.
  }
};

const htmlToPlainText = (value: string | null | undefined): string => {
  if (!value) return '';
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
};

const formatPubdate = (value: string | null | undefined): string => {
  if (!value) return '';
  const text = String(value).trim();
  return text.length > 10 ? text.slice(0, 10) : text;
};

interface BooklistDetailProps {
  booklistId: number;
  onBack: () => void;
  handleBookDownload: (
    book: Book,
    options?: { redownload?: boolean; queued?: boolean },
  ) => Promise<boolean>;
  bottomInset?: number;
}

const BooklistDetail: React.FC<BooklistDetailProps> = ({
  booklistId,
  onBack,
  handleBookDownload,
  bottomInset = 0,
}) => {
  const _ = useTranslation();
  const isEink = useSettingsStore((state) => !!state.settings?.globalViewSettings?.isEink);

  const [initialCachedDetail] = useState<CachedBooklistDetail | null>(() =>
    typeof window === 'undefined' ? null : peekBooklistDetailCache(booklistId),
  );
  const [booklist, setBooklist] = useState<MyBooksBooklist | null>(
    () => initialCachedDetail?.booklist ?? null,
  );
  const [books, setBooks] = useState<MyBooksBooklistCover[]>(
    () => initialCachedDetail?.books ?? [],
  );
  const [loading, setLoading] = useState(() => initialCachedDetail === null);
  const [refreshing, setRefreshing] = useState(() => initialCachedDetail !== null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [paginationLoading, setPaginationLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [details, setDetails] = useState<Map<number, MyBooksBook>>(() => new Map());
  const [summaries, setSummaries] = useState<Map<number, CachedBookSummary>>(() => new Map());
  const [failedIds, setFailedIds] = useState<ReadonlySet<number>>(() => new Set());
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [, setDownloadLoading] = useState(false);
  const [sfx, setSfx] = useState<BooklistSfxSettings>(() => booklistSfx.getSettings());
  const [sortMode, setSortMode] = useState<BooklistSortMode>(() => readSortModePreference());
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedResult, setSearchResultsHighlight] = useState(0);

  const shelfRef = useRef<BookFlowShelfHandle | null>(null);
  const detailCacheRef = useRef<Map<number, MyBooksBook | 'pending'>>(new Map());
  const openingIdRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  /** Aborts in-flight page/metadata requests when leaving the booklist. */
  const requestAbortRef = useRef<AbortController | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const composingSearchRef = useRef(false);
  const pendingCenterBookIdRef = useRef<number | null>(null);
  const flipIntentBookIdRef = useRef<number | null>(null);
  const hydratedSummaryIdsRef = useRef<Set<number>>(new Set());
  /** Cache scope captured when the current load starts, so logout/account
   * switches during cleanup cannot misattribute late reads or writes. */
  const cacheContextRef = useRef<BooklistCacheContext | null>(null);
  const visibleBooklistRef = useRef<MyBooksBooklist | null>(booklist);
  visibleBooklistRef.current = booklist;
  const prevBooklistIdRef = useRef(booklistId);
  const activeBookIdRef = useRef<number | null>(null);
  const orderedBooksRef = useRef<MyBooksBooklistCover[]>([]);

  const orderedBooks = useMemo(
    () => (sortMode === 'title' ? sortBooklistBooks(books) : books),
    [books, sortMode],
  );
  orderedBooksRef.current = orderedBooks;
  const titleIndexGroups = useMemo(
    () => (sortMode === 'title' ? buildBooklistIndex(orderedBooks) : []),
    [orderedBooks, sortMode],
  );
  // Filtering <=720 titles is cheap enough to run synchronously with the
  // input, so results / Enter selection never lag behind the typed query.
  const searchResults = useMemo(
    () => (searchQuery.trim() ? filterBooklistBooks(orderedBooks, searchQuery) : []),
    [orderedBooks, searchQuery],
  );
  const visibleSearchResults = useMemo(
    () => searchResults.slice(0, SEARCH_RESULT_LIMIT),
    [searchResults],
  );
  const resultsOpen = searchOpen && searchQuery.trim().length > 0;
  const activeBook = orderedBooks[activeIndex];
  const activeLetter: IndexLetter | null =
    sortMode === 'title' && activeBook ? getBooklistLetter(activeBook.title) : null;

  const { openBook } = useOpenBook({ setLoading: setDownloadLoading, handleBookDownload });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Any first gesture in the detail view creates/resumes the shared audio
  // context, so a later pure-wheel gesture can still produce tick sounds.
  useEffect(() => {
    const unlock = () => booklistSfx.unlock();
    window.addEventListener('pointerdown', unlock, { capture: true, once: true });
    window.addEventListener('keydown', unlock, { capture: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock, { capture: true });
      window.removeEventListener('keydown', unlock, { capture: true });
    };
  }, []);

  // Fetch the audio clips while the detail view mounts so the first gesture
  // only pays decode time (and never drops its first flip sound).
  useEffect(() => {
    if (!isEink) booklistSfx.preload();
  }, [isEink]);

  useEffect(() => {
    const cacheContext = getBooklistCacheContext();
    cacheContextRef.current = cacheContext;
    const seq = ++loadSeqRef.current;
    const abortController = new AbortController();
    const requestSignal = abortController.signal;
    requestAbortRef.current?.abort();
    requestAbortRef.current = abortController;
    let pendingPersist: (() => void) | null = null;
    const isBooklistSwitch = prevBooklistIdRef.current !== booklistId;
    prevBooklistIdRef.current = booklistId;
    detailCacheRef.current.clear();
    hydratedSummaryIdsRef.current = new Set();
    openingIdRef.current = null;
    setError(null);
    setRefreshError(null);
    setPaginationLoading(false);
    if (isBooklistSwitch) {
      setBooklist(null);
      setBooks([]);
      setSummaries(new Map());
      setDetails(new Map());
      setFailedIds(new Set());
      setActiveIndex(0);
      setLoading(true);
      setRefreshing(false);
      setSearchOpen(false);
      setSearchInput('');
      setSearchQuery('');
      setSearchResultsHighlight(0);
      composingSearchRef.current = false;
    } else if (visibleBooklistRef.current) {
      // Seeded from the session cache on mount, or keeping visible content
      // during a retry: never flash the full-screen spinner.
      setLoading(false);
      setRefreshing(true);
    } else {
      setLoading(true);
      setRefreshing(false);
    }

    const isCurrent = () => seq === loadSeqRef.current && mountedRef.current;

    const mergeSummaries = (entries: Iterable<CachedBookSummary>) => {
      const incoming = [...entries];
      if (incoming.length === 0) return;
      setSummaries((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const summary of incoming) {
          if (!next.has(summary.bookId)) {
            next.set(summary.bookId, summary);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };

    const hydrateSummaries = (list: MyBooksBooklistCover[]) => {
      if (list.length === 0) return;
      const peeked: CachedBookSummary[] = [];
      const pendingIds: number[] = [];
      for (const book of list) {
        if (hydratedSummaryIdsRef.current.has(book.book_id)) continue;
        hydratedSummaryIdsRef.current.add(book.book_id);
        const peek = peekBookSummaryCache(book.book_id, cacheContext);
        if (peek) peeked.push(peek);
        else pendingIds.push(book.book_id);
      }
      mergeSummaries(peeked);
      if (pendingIds.length === 0) return;
      void (async () => {
        const loaded = await readBookSummaryCaches(pendingIds, {
          ignoreTtl: true,
          context: cacheContext,
        });
        if (!isCurrent() || loaded.size === 0) return;
        mergeSummaries(loaded.values());
      })();
    };

    const writeDetailCache = (
      currentBooklist: MyBooksBooklist,
      currentBooks: MyBooksBooklistCover[],
      booksTotal: number,
      updateTime: string | null,
      persist = true,
    ) => {
      void writeBooklistDetailCache(
        {
          booklistId,
          booklist: currentBooklist,
          books: currentBooks,
          booksTotal,
          updateTime,
        },
        cacheContext,
        { persist },
      );
      if (persist) {
        pendingPersist = null;
      } else {
        pendingPersist = () =>
          writeDetailCache(currentBooklist, currentBooks, booksTotal, updateTime);
      }
    };

    const load = async () => {
      // Kick off page 1 immediately; the cache read runs in parallel so a
      // slow/unavailable IndexedDB never delays the network request.
      const page1Promise = getMyBooklistDetail(booklistId, 1, SHELF_PAGE_SIZE, requestSignal);
      page1Promise.catch(() => undefined);
      // 1. Paint any cached shelf immediately, then revalidate page 1 (SWR).
      let cachedDetail: CachedBooklistDetail | null = null;
      try {
        cachedDetail = await readBooklistDetailCache(booklistId, cacheContext);
      } catch {
        cachedDetail = null;
      }
      if (!isCurrent()) return;
      if (cachedDetail) {
        const cachedBooks = cachedDetail.books ?? [];
        setBooklist(cachedDetail.booklist);
        setBooks(cachedBooks);
        setLoading(false);
        setRefreshing(true);
        hydrateSummaries(cachedBooks);
      }

      try {
        const first = await page1Promise;
        if (!isCurrent()) return;
        if (!first) {
          await deleteBooklistDetailCache(booklistId, cacheContext);
          if (!isCurrent()) return;
          setError('This booklist no longer exists');
          setLoading(false);
          setRefreshing(false);
          setPaginationLoading(false);
          return;
        }
        const firstBooks = first.books ?? [];
        const total = Math.max(first.books_total ?? 0, first.book_count ?? 0, firstBooks.length);
        const updateTime = first.update_time ?? null;
        const pages = Math.min(Math.ceil(total / SHELF_PAGE_SIZE), MAX_SHELF_PAGES);
        const expectedBooks = Math.min(total, pages * SHELF_PAGE_SIZE);
        const cachedBooks = cachedDetail?.books ?? [];
        const cachedMatches =
          cachedDetail !== null &&
          cachedDetail.booksTotal === total &&
          (cachedDetail.updateTime ?? null) === updateTime &&
          cachedBooks.length >= expectedBooks;

        if (cachedMatches) {
          // update_time and book_count unchanged: cached pages stay valid.
          setBooklist(first);
          setLoading(false);
          setRefreshing(false);
          setPaginationLoading(false);
          setError(null);
          setRefreshError(null);
          writeDetailCache(first, cachedBooks, total, updateTime);
          return;
        }

        setBooklist(first);
        setBooks(firstBooks);
        setLoading(false);
        setRefreshing(false);
        setError(null);
        setRefreshError(null);
        setDetails(new Map());
        hydrateSummaries(firstBooks);
        writeDetailCache(first, firstBooks, total, updateTime);

        if (pages <= 1) {
          setPaginationLoading(false);
          return;
        }

        setPaginationLoading(true);
        const seen = new Set(firstBooks.map((book) => book.book_id));
        let loadedBooks = [...firstBooks];
        let nextPageToCommit = 2;
        let nextPageToFetch = 2;
        let failed = false;
        const pageResults = new Map<number, MyBooksBooklistCover[]>();

        const commitReadyPages = () => {
          while (!failed && pageResults.has(nextPageToCommit)) {
            const batch = pageResults.get(nextPageToCommit) ?? [];
            pageResults.delete(nextPageToCommit);
            nextPageToCommit += 1;
            const fresh = batch.filter((book) => !seen.has(book.book_id));
            if (fresh.length === 0) continue;
            fresh.forEach((book) => seen.add(book.book_id));
            loadedBooks = [...loadedBooks, ...fresh];
            if (!isCurrent()) return;
            setBooks(loadedBooks);
            hydrateSummaries(fresh);
            // Update the in-memory cache immediately, but only persist the
            // full growing array once pagination settles (or on exit).
            writeDetailCache(first, loadedBooks, total, updateTime, false);
          }
          if (!failed && nextPageToCommit > pages && isCurrent()) {
            writeDetailCache(first, loadedBooks, total, updateTime, true);
            setPaginationLoading(false);
          }
        };

        const worker = async () => {
          while (!failed && isCurrent()) {
            const page = nextPageToFetch;
            nextPageToFetch += 1;
            if (page > pages) return;
            try {
              const next = await getMyBooklistDetail(
                booklistId,
                page,
                SHELF_PAGE_SIZE,
                requestSignal,
              );
              if (!isCurrent() || failed) return;
              pageResults.set(page, next?.books ?? []);
              commitReadyPages();
            } catch (pageError) {
              if (!isCurrent()) return;
              console.error('Failed to load remaining booklist pages:', pageError);
              failed = true;
              pageResults.clear();
              pendingPersist?.();
              setPaginationLoading(false);
              return;
            }
          }
        };

        const workers = Math.min(PAGE_FETCH_CONCURRENCY, pages - 1);
        void Promise.all(Array.from({ length: workers }, () => worker()));
      } catch (err) {
        if (!isCurrent()) return;
        console.error('Failed to load booklist detail:', err);
        const cacheInvalid =
          err instanceof MyBooksApiError &&
          (err.err === 'booklist.not_found' || err.err === 'permission.denied');
        if (cacheInvalid) {
          await deleteBooklistDetailCache(booklistId, cacheContext);
          if (!isCurrent()) return;
          setError(getBooklistErrorKey(err, 'Failed to load this booklist'));
          setLoading(false);
          setRefreshing(false);
          setPaginationLoading(false);
          return;
        }
        if (cachedDetail) {
          setLoading(false);
          setRefreshing(false);
          setRefreshError('Unable to refresh');
          return;
        }
        setError(getBooklistErrorKey(err, 'Failed to load this booklist'));
        setLoading(false);
        setRefreshing(false);
        setPaginationLoading(false);
      }
    };
    void load();

    return () => {
      // Invalidate this load if the component unmounts or reloads before the
      // background page workers finish, and abort any in-flight HTTP requests
      // so they do not saturate the connection pool for the next booklist.
      abortController.abort();
      if (requestAbortRef.current === abortController) {
        requestAbortRef.current = null;
      }
      if (loadSeqRef.current === seq) loadSeqRef.current += 1;
      // Persist any fully-committed pages that were only kept in memory.
      pendingPersist?.();
    };
  }, [booklistId, reloadToken]);

  const requestBookDetail = useCallback(async (bookId: number, track: boolean) => {
    const cacheContext = cacheContextRef.current ?? getBooklistCacheContext();
    const cached = detailCacheRef.current.get(bookId);
    if (cached && cached !== 'pending' && !track) return cached;
    if (cached === 'pending' && !track) return null;
    const generation = loadSeqRef.current;
    const markFailed = (failed: boolean) => {
      setFailedIds((prev) => {
        if (failed === prev.has(bookId)) return prev;
        const next = new Set(prev);
        if (failed) next.add(bookId);
        else next.delete(bookId);
        return next;
      });
    };
    const applySummary = (summary: CachedBookSummary) => {
      setSummaries((prev) => {
        const existing = prev.get(bookId);
        if (existing && existing.fetchedAt >= summary.fetchedAt) return prev;
        const next = new Map(prev);
        next.set(bookId, summary);
        return next;
      });
    };

    let fallbackSummary: CachedBookSummary | null = null;
    if (!track) {
      const peek = peekBookSummaryCache(bookId, cacheContext);
      const cachedSummary =
        peek ?? (await readBookSummaryCache(bookId, { ignoreTtl: true, context: cacheContext }));
      if (loadSeqRef.current !== generation || !mountedRef.current) return null;
      const fullNow = detailCacheRef.current.get(bookId);
      if (fullNow && fullNow !== 'pending') return fullNow;
      if (fullNow === 'pending') return null;
      if (cachedSummary) {
        applySummary(cachedSummary);
        if (isBookSummaryCacheFresh(cachedSummary)) {
          markFailed(false);
          return null;
        }
        fallbackSummary = cachedSummary;
      }
    }

    const currentAfterCache = detailCacheRef.current.get(bookId);
    if (!track) {
      if (currentAfterCache && currentAfterCache !== 'pending') return currentAfterCache;
      if (currentAfterCache === 'pending') return null;
      detailCacheRef.current.set(bookId, 'pending');
    }
    // A retry should show the skeleton again instead of the empty failed state.
    markFailed(false);

    try {
      const abortSignal = requestAbortRef.current?.signal;
      const detail = await getBookDetail(
        bookId,
        abortSignal ? { track, signal: abortSignal } : { track },
      );
      if (loadSeqRef.current !== generation || !mountedRef.current) {
        if (!track && detailCacheRef.current.get(bookId) === 'pending') {
          detailCacheRef.current.delete(bookId);
        }
        return null;
      }
      if (detail) {
        detailCacheRef.current.set(bookId, detail);
        setDetails((prev) => {
          const next = new Map(prev);
          next.set(bookId, detail);
          return next;
        });
        markFailed(false);
        void writeBookSummaryCache(summarizeMyBooksBook(detail), cacheContext);
        return detail;
      }
      detailCacheRef.current.delete(bookId);
      markFailed(!fallbackSummary);
      return cached && cached !== 'pending' ? cached : null;
    } catch {
      if (loadSeqRef.current !== generation || !mountedRef.current) return null;
      detailCacheRef.current.delete(bookId);
      markFailed(!fallbackSummary);
      return cached && cached !== 'pending' ? cached : null;
    }
  }, []);

  // Lazily fetch the focused book's metadata for the back face, plus its
  // immediate neighbours so the next flip is already populated.
  useEffect(() => {
    if (isEink || orderedBooks.length === 0) return;
    const current = orderedBooks[activeIndex];
    if (!current) return;
    const primaryTimer = window.setTimeout(() => {
      void requestBookDetail(current.book_id, false);
    }, 80);
    const neighborTimer = window.setTimeout(() => {
      const next = orderedBooks[activeIndex + 1];
      const prev = orderedBooks[activeIndex - 1];
      if (next) void requestBookDetail(next.book_id, false);
      if (prev) void requestBookDetail(prev.book_id, false);
    }, 350);
    return () => {
      window.clearTimeout(primaryTimer);
      window.clearTimeout(neighborTimer);
    };
  }, [activeIndex, orderedBooks, isEink, reloadToken, requestBookDetail]);

  useEffect(() => {
    setSfx(booklistSfx.getSettings());
  }, []);

  const handleOpen = useCallback(
    async (bookId: number) => {
      if (openingIdRef.current !== null) return;
      const generation = loadSeqRef.current;
      openingIdRef.current = bookId;
      setOpeningId(bookId);
      try {
        const detail = await requestBookDetail(bookId, true);
        if (!mountedRef.current || loadSeqRef.current !== generation) return;
        if (!detail) {
          eventDispatcher.dispatch('toast', {
            type: 'error',
            timeout: 3000,
            message: _('Failed to load book details'),
          });
          return;
        }
        const book = convertMyBooksToLocalBook(detail);
        await openBook(book);
      } catch (err) {
        console.error('Failed to open book from booklist:', err);
        if (mountedRef.current && loadSeqRef.current === generation) {
          eventDispatcher.dispatch('toast', {
            type: 'error',
            timeout: 3000,
            message: _('Failed to open book'),
          });
        }
      } finally {
        openingIdRef.current = null;
        if (mountedRef.current) setOpeningId(null);
      }
    },
    [_, openBook, requestBookDetail],
  );

  const toggleSfx = useCallback(() => {
    const current = booklistSfx.getSettings();
    booklistSfx.setEnabled(!current.enabled);
    setSfx(booklistSfx.getSettings());
  }, []);

  const changeVolume = useCallback((value: number) => {
    booklistSfx.setVolume(value / 100);
    setSfx(booklistSfx.getSettings());
  }, []);

  const handleActiveChange = useCallback((index: number) => {
    setActiveIndex(index);
    activeBookIdRef.current = orderedBooksRef.current[index]?.book_id ?? null;
  }, []);

  const handleFlipIntent = useCallback(
    (index: number | null) => {
      if (index === null) {
        flipIntentBookIdRef.current = null;
        return;
      }
      const book = orderedBooksRef.current[index];
      if (!book) return;
      flipIntentBookIdRef.current = book.book_id;
      // Start the metadata request immediately when a tap/search promises to
      // open this book, instead of waiting for the 80ms active-index delay.
      void requestBookDetail(book.book_id, false);
    },
    [requestBookDetail],
  );

  const changeSortMode = useCallback(
    (mode: BooklistSortMode) => {
      if (mode === sortMode) return;
      const current = orderedBooks[activeIndex];
      pendingCenterBookIdRef.current = current ? current.book_id : null;
      setSortMode(mode);
      persistSortModePreference(mode);
    },
    [activeIndex, orderedBooks, sortMode],
  );

  // Keep the book that was centered centered after a reorder (sort switch or
  // newly loaded pages inserting before it): find its new index in the
  // freshly ordered list and teleport the shelf there.
  useLayoutEffect(() => {
    const pendingBookId = pendingCenterBookIdRef.current;
    pendingCenterBookIdRef.current = null;
    const flipBookId = flipIntentBookIdRef.current;
    const targetId = pendingBookId ?? flipBookId ?? activeBookIdRef.current;
    if (targetId !== null) {
      const nextIndex = orderedBooks.findIndex((book) => book.book_id === targetId);
      if (nextIndex >= 0) {
        activeBookIdRef.current = targetId;
        if (nextIndex !== activeIndex) {
          setActiveIndex(nextIndex);
          if (flipBookId !== null) {
            // Keep a pending "tap a side book" flip alive when pages land
            // before it in A–Z order.
            shelfRef.current?.goTo(nextIndex, { fast: true, flipOnArrive: true });
          } else {
            shelfRef.current?.goTo(nextIndex, { fast: true, silent: true });
          }
        }
        return;
      }
    }
    const fallbackIndex = Math.min(activeIndex, Math.max(0, orderedBooks.length - 1));
    activeBookIdRef.current = orderedBooks[fallbackIndex]?.book_id ?? null;
  }, [orderedBooks]);

  const focusSearchInput = useCallback(() => {
    searchInputRef.current?.focus();
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchInput('');
    setSearchQuery('');
    setSearchResultsHighlight(0);
    composingSearchRef.current = false;
  }, []);

  const clearSearch = useCallback(() => {
    setSearchInput('');
    setSearchQuery('');
    setSearchResultsHighlight(0);
    searchInputRef.current?.focus();
  }, []);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
  }, []);

  const toggleSearch = useCallback(() => {
    if (searchOpen) closeSearch();
    else openSearch();
  }, [closeSearch, openSearch, searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    focusSearchInput();
  }, [focusSearchInput, searchOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.('[data-booklist-search]')) return;
      closeSearch();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [closeSearch, searchOpen]);

  useEffect(() => {
    if (visibleSearchResults.length === 0) {
      setSearchResultsHighlight(0);
      return;
    }
    setSearchResultsHighlight((prev) => Math.min(prev, visibleSearchResults.length - 1));
  }, [visibleSearchResults]);

  useEffect(() => {
    if (!resultsOpen) return;
    const target = visibleSearchResults[highlightedResult];
    if (!target) return;
    const element = document.getElementById(`booklist-search-option-${target.index}`);
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightedResult, resultsOpen, visibleSearchResults]);

  const selectSearchResult = useCallback(
    (index: number, bookId?: number) => {
      let targetIndex = index;
      if (bookId !== undefined) {
        const currentIndex = orderedBooksRef.current.findIndex((book) => book.book_id === bookId);
        if (currentIndex >= 0) targetIndex = currentIndex;
      }
      closeSearch();
      shelfRef.current?.jumpTo(targetIndex, { flipOnArrive: true });
      shelfRef.current?.focus();
    },
    [closeSearch],
  );

  const handleSearchKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || composingSearchRef.current) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        if (visibleSearchResults.length === 0) return;
        setSearchResultsHighlight((prev) => Math.min(visibleSearchResults.length - 1, prev + 1));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        setSearchResultsHighlight((prev) => Math.max(0, prev - 1));
      } else if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        const target =
          visibleSearchResults[Math.min(highlightedResult, visibleSearchResults.length - 1)];
        if (target) selectSearchResult(target.index, target.book.book_id);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (searchInput.length > 0 || searchQuery.length > 0) {
          clearSearch();
        } else {
          closeSearch();
          shelfRef.current?.focus();
        }
      }
    },
    [
      clearSearch,
      closeSearch,
      highlightedResult,
      searchInput,
      searchQuery,
      selectSearchResult,
      visibleSearchResults,
    ],
  );

  const renderBack = useCallback(
    (book: MyBooksBooklistCover, _index: number, options: ShelfBackRenderOptions) => {
      const detail = details.get(book.book_id);
      const summary = summaries.get(book.book_id);
      // Treat "not loaded yet" as pending so the back never flashes
      // "Unknown author" before the metadata request settles.
      const pending = !detail && !summary && !failedIds.has(book.book_id);
      const opening = openingId === book.book_id;
      const description = detail ? htmlToPlainText(detail.comments) : (summary?.description ?? '');
      const published = formatPubdate(detail?.pubdate ?? summary?.pubdate);
      const author = (detail?.author ?? summary?.author)?.trim();
      const publisher = detail?.publisher ?? summary?.publisher;
      const isbn = detail?.isbn ?? summary?.isbn;
      const title = detail?.title || summary?.title || book.title;
      const compact = options.compact;
      const interactive = options.interactive;

      return (
        <div
          className={clsx(
            'flex h-full w-full flex-col overflow-hidden',
            compact ? 'p-1.5' : 'p-2 sm:p-3',
          )}
        >
          <div
            className={clsx(
              'leading-tight font-semibold',
              compact
                ? 'line-clamp-2 text-[0.68rem]'
                : 'line-clamp-2 text-[0.78rem] sm:line-clamp-3 sm:text-sm',
            )}
          >
            {title}
          </div>
          <div
            className={clsx(
              'text-base-content/70 mt-1 truncate',
              compact ? 'text-[0.6rem]' : 'text-[0.68rem] sm:text-xs',
            )}
          >
            {author || _('Unknown author')}
          </div>
          <div
            className={clsx(
              'text-base-content/70 min-h-0 flex-1 overflow-hidden leading-snug',
              compact
                ? 'mt-1 space-y-0.5 text-[0.58rem]'
                : 'mt-1.5 space-y-0.5 text-[0.64rem] sm:space-y-1 sm:text-[0.72rem]',
            )}
          >
            {pending && !detail ? (
              <>
                <div className='bg-base-300 h-2 w-3/4 rounded' />
                <div className='bg-base-300 h-2 w-1/2 rounded' />
                <div className='bg-base-300 mt-1.5 h-2 w-full rounded' />
                <div className='bg-base-300 h-2 w-5/6 rounded' />
              </>
            ) : (
              <>
                {publisher ? <div className='truncate'>{publisher}</div> : null}
                {published ? <div>{published}</div> : null}
                {isbn ? <div className='truncate'>ISBN {isbn}</div> : null}
                {description ? (
                  <p className={compact ? 'line-clamp-2' : 'line-clamp-3 sm:line-clamp-4'}>
                    {description}
                  </p>
                ) : null}
              </>
            )}
          </div>
          <button
            type='button'
            disabled={openingId !== null}
            tabIndex={interactive ? undefined : -1}
            aria-label={_('Read Now: {{title}}', { title })}
            onClick={(event) => {
              event.stopPropagation();
              void handleOpen(book.book_id);
            }}
            className='btn btn-contrast btn-xs eink-bordered mt-1.5 h-8 min-h-8 w-full shrink-0 gap-1 text-[0.68rem] sm:text-xs'
          >
            {opening ? (
              <span className='loading loading-spinner loading-xs' aria-hidden></span>
            ) : (
              <MdPlayArrow className='h-3.5 w-3.5 shrink-0' aria-hidden />
            )}
            {_('Read Now')}
          </button>
        </div>
      );
    },
    [_, details, failedIds, handleOpen, openingId, summaries],
  );

  const activeDetail = activeBook ? details.get(activeBook.book_id) : undefined;
  const activeSummary = activeBook ? summaries.get(activeBook.book_id) : undefined;
  const activeAuthor = activeDetail?.author ?? activeSummary?.author;
  const activePubdate = activeDetail?.pubdate ?? activeSummary?.pubdate;
  const totalBooks = Math.max(booklist?.book_count ?? 0, books.length);
  const unit = totalBooks === 1 ? _('book') : _('books');
  // If the list is longer than what we paged in (or still loading pages),
  // show "loaded / total" so the footer's loaded count stays consistent.
  const bookCountLabel =
    books.length < totalBooks ? `${books.length} / ${totalBooks} ${unit}` : `${totalBooks} ${unit}`;
  const showSfxControls = !isEink && books.length > 0;
  const showShelfControls = !isEink && books.length > 0;
  const emptySearchText = _('No matching books found');

  const renderBody = () => {
    if (loading) {
      return (
        <div className='flex flex-1 items-center justify-center'>
          <span
            className='loading loading-spinner loading-md'
            role='status'
            aria-label={_('Loading...')}
          ></span>
        </div>
      );
    }
    if (error) {
      return (
        <div className='flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center'>
          <p>{_(error)}</p>
          <div className='flex flex-wrap items-center justify-center gap-2'>
            <button
              type='button'
              className='btn btn-ghost btn-sm eink-bordered gap-1'
              onClick={() => setReloadToken((token) => token + 1)}
            >
              <MdRefresh className='h-4 w-4' aria-hidden />
              {_('Retry')}
            </button>
            <button type='button' className='btn btn-ghost btn-sm eink-bordered' onClick={onBack}>
              {_('Back to Booklists')}
            </button>
          </div>
        </div>
      );
    }
    if (books.length === 0) {
      return (
        <div className='flex flex-1 items-center justify-center p-4 text-center'>
          <p className='text-base-content/70'>{_('This booklist is empty')}</p>
        </div>
      );
    }
    if (isEink) {
      return (
        <div className='min-h-0 flex-1 overflow-y-auto p-4 sm:p-6'>
          <div className='grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6'>
            {books.map((book) => {
              const opening = openingId === book.book_id;
              return (
                <button
                  key={book.book_id}
                  type='button'
                  disabled={openingId !== null}
                  aria-busy={opening || undefined}
                  onClick={() => void handleOpen(book.book_id)}
                  className={clsx(
                    'eink-bordered bg-base-100 border-base-200 hover:bg-base-200 relative flex flex-col gap-2 rounded-lg border p-2 text-start transition-colors',
                    openingId !== null && !opening && 'opacity-60',
                  )}
                >
                  <div className='aspect-[2/3] w-full overflow-hidden rounded'>
                    <BooklistCover book={book} preferThumb decorative />
                  </div>
                  <span className='line-clamp-2 text-xs font-medium'>
                    {opening ? (
                      <span className='loading loading-spinner loading-xs me-1' aria-hidden></span>
                    ) : null}
                    {book.title}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      );
    }
    return (
      <div className='flex min-h-0 flex-1 flex-col'>
        <div className='relative min-h-0 flex-1'>
          <BookFlowShelf
            ref={shelfRef}
            books={orderedBooks}
            onActiveChange={handleActiveChange}
            onFlipIntent={handleFlipIntent}
            renderBack={renderBack}
          />
          {sortMode === 'title' && titleIndexGroups.length > 0 ? (
            <BooklistAlphabetIndex
              groups={titleIndexGroups}
              activeLetter={activeLetter}
              loadingMore={paginationLoading}
              onSelect={(_letter: IndexLetter, group) => {
                if (group.count <= 0) return;
                shelfRef.current?.jumpTo(group.startIndex, { feedback: true });
              }}
              onPreview={(_letter: IndexLetter, group) => {
                if (group.count <= 0) return;
                shelfRef.current?.goTo(group.startIndex, { fast: true, silent: true });
              }}
            />
          ) : null}
          {searchOpen ? (
            <div
              data-testid='booklist-search-backdrop'
              data-booklist-search
              aria-hidden='true'
              className='absolute inset-0 z-10'
              onPointerDown={(event) => {
                event.preventDefault();
                closeSearch();
              }}
            />
          ) : null}
          {resultsOpen ? (
            <div
              data-booklist-search
              className='absolute inset-x-0 top-0 z-30 mx-auto w-full max-w-2xl px-3 pt-1 sm:px-6'
            >
              <div className='border-base-300 bg-base-100/95 overflow-hidden rounded-xl border shadow-xl backdrop-blur'>
                <div className='text-base-content/60 flex items-center justify-between gap-2 px-3 py-1.5 text-[0.7rem]'>
                  <span>
                    {paginationLoading
                      ? _('Searching {{loaded}} / {{total}} books…', {
                          loaded: books.length,
                          total: totalBooks,
                        })
                      : `${searchResults.length} / ${totalBooks} ${unit}`}
                  </span>
                  {paginationLoading ? (
                    <span className='loading loading-spinner loading-xs' aria-hidden />
                  ) : null}
                </div>
                {visibleSearchResults.length > 0 ? (
                  <ul
                    id='booklist-search-results'
                    role='listbox'
                    aria-label={_('Search results')}
                    className='max-h-[min(30rem,60vh)] overflow-y-auto py-1'
                  >
                    {visibleSearchResults.map(({ book, index }, position) => {
                      const detail = details.get(book.book_id);
                      const summary = summaries.get(book.book_id);
                      const author = (detail?.author ?? summary?.author)?.trim();
                      const highlighted = position === highlightedResult;
                      return (
                        <li
                          key={`${book.book_id}-${index}`}
                          id={`booklist-search-option-${index}`}
                          role='option'
                          aria-selected={highlighted}
                          onMouseEnter={() => setSearchResultsHighlight(position)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => selectSearchResult(index, book.book_id)}
                          className={clsx(
                            'flex cursor-pointer items-center gap-2.5 px-3 py-1.5',
                            highlighted ? 'bg-base-200' : 'hover:bg-base-200/60',
                          )}
                        >
                          <div className='aspect-[2/3] w-8 shrink-0 overflow-hidden rounded'>
                            <BooklistCover book={book} preferThumb decorative />
                          </div>
                          <div className='min-w-0 flex-1'>
                            <div className='truncate text-sm font-medium'>{book.title}</div>
                            <div className='text-base-content/60 truncate text-xs'>
                              {[author, `${index + 1} / ${totalBooks}`].filter(Boolean).join(' · ')}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div
                    id='booklist-search-results'
                    role='status'
                    className='px-3 py-5 text-center text-sm'
                  >
                    <div>{emptySearchText}</div>
                    {paginationLoading ? (
                      <div className='text-base-content/60 mt-1 text-xs'>
                        {_('Still loading more books…')}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </div>
        <div className='flex shrink-0 items-center gap-3 px-3 pt-1 pb-2 sm:px-6 sm:pb-4'>
          <button
            type='button'
            className='btn btn-ghost btn-circle btn-sm touch-target h-9 min-h-9 w-9'
            disabled={activeIndex <= 0}
            onClick={() => shelfRef.current?.prev()}
            aria-label={_('Previous book')}
          >
            <MdChevronLeft className='h-5 w-5' aria-hidden />
          </button>
          <div className='min-w-0 flex-1 text-center'>
            <div data-testid='booklist-active-title' className='truncate text-sm font-medium'>
              {activeBook?.title ?? ''}
            </div>
            <div className='text-base-content/70 truncate text-xs'>
              {[
                activeAuthor,
                formatPubdate(activePubdate),
                `${activeIndex + 1} / ${orderedBooks.length}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
            <div className='text-base-content/60 mt-0.5 hidden text-[0.7rem] sm:block'>
              {_('Drag to browse · Tap the cover to flip · Arrow keys work too')}
            </div>
          </div>
          <button
            type='button'
            className='btn btn-ghost btn-circle btn-sm touch-target h-9 min-h-9 w-9'
            disabled={activeIndex >= orderedBooks.length - 1}
            onClick={() => shelfRef.current?.next()}
            aria-label={_('Next book')}
          >
            <MdChevronRight className='h-5 w-5' aria-hidden />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
      <div className='border-base-300 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2 sm:px-6'>
        <button
          type='button'
          onClick={onBack}
          className='btn btn-ghost btn-sm touch-target h-8 min-h-8 gap-1 px-2'
          aria-label={_('Back to Booklists')}
        >
          <MdArrowBack className='h-4 w-4' aria-hidden />
          <span className='hidden sm:inline'>{_('Booklists')}</span>
        </button>
        <div className='min-w-0 flex-1'>
          <div className='flex items-center gap-1.5'>
            <h1 className='truncate text-base font-semibold sm:text-lg'>
              {booklist?.name ?? _('Booklist')}
            </h1>
            {booklist && !booklist.is_public && (
              <MdLockOutline className='h-4 w-4 shrink-0' aria-label={_('Private')} />
            )}
          </div>
          {booklist ? (
            <div className='text-base-content/70 flex flex-wrap items-center gap-x-1.5 text-xs'>
              <span>{bookCountLabel}</span>
              {booklist.owner?.username ? <span>· {booklist.owner.username}</span> : null}
              {booklist.description ? (
                <span className='hidden max-w-[32ch] truncate md:inline'>
                  · {booklist.description}
                </span>
              ) : null}
              {refreshError ? (
                <span className='text-warning inline-flex items-center gap-1'>
                  <span>{_(refreshError)}</span>
                  <span aria-hidden>·</span>
                  <button
                    type='button'
                    onClick={() => setReloadToken((token) => token + 1)}
                    className='link link-hover font-medium'
                  >
                    {_('Retry')}
                  </button>
                </span>
              ) : refreshing ? (
                <span className='inline-flex items-center gap-1'>
                  <span className='loading loading-spinner loading-xs' aria-hidden />
                  {_('Syncing…')}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        {showShelfControls && (
          <div className='flex items-center gap-1.5'>
            <SegmentedControl<BooklistSortMode>
              options={[
                { value: 'default', label: _('Default order') },
                { value: 'title', label: _('A–Z') },
              ]}
              value={sortMode}
              onChange={changeSortMode}
              ariaLabel={_('Sort order')}
            />
            <button
              type='button'
              data-booklist-search
              onClick={toggleSearch}
              aria-label={searchOpen ? _('Close search') : _('Search books')}
              title={searchOpen ? _('Close search') : _('Search books')}
              aria-expanded={searchOpen}
              className='btn btn-ghost btn-sm touch-target focus-visible:ring-base-content/15 h-8 min-h-8 w-8 p-0 focus-visible:ring-2 focus-visible:outline-none'
            >
              {searchOpen ? (
                <MdClose className='h-4 w-4' aria-hidden />
              ) : (
                <MdSearch className='h-4 w-4' aria-hidden />
              )}
            </button>
          </div>
        )}
        {showSfxControls && (
          <div className='flex items-center gap-1.5'>
            <button
              type='button'
              onClick={toggleSfx}
              aria-label={sfx.enabled ? _('Mute sound effects') : _('Enable sound effects')}
              title={sfx.enabled ? _('Mute sound effects') : _('Enable sound effects')}
              className={clsx(
                'btn btn-ghost btn-sm touch-target focus-visible:ring-base-content/15 h-8 min-h-8 w-8 p-0 focus-visible:ring-2 focus-visible:outline-none',
                !sfx.enabled && 'opacity-60',
              )}
            >
              {sfx.enabled ? (
                <MdVolumeUp className='h-4 w-4' aria-hidden />
              ) : (
                <MdVolumeOff className='h-4 w-4' aria-hidden />
              )}
            </button>
            <input
              type='range'
              min={0}
              max={100}
              step={5}
              value={Math.round(sfx.volume * 100)}
              disabled={!sfx.enabled}
              onChange={(event) => changeVolume(Number(event.target.value))}
              aria-label={_('Sound effects volume')}
              className='range range-xs hidden w-20 sm:block'
            />
          </div>
        )}
        {searchOpen && showShelfControls ? (
          <div className='w-full' data-booklist-search>
            <div className='relative flex items-center'>
              <MdSearch
                className='text-base-content/50 pointer-events-none absolute start-2.5 h-4 w-4'
                aria-hidden
              />
              <input
                ref={searchInputRef}
                type='text'
                inputMode='search'
                enterKeyHint='search'
                autoComplete='off'
                spellCheck={false}
                role='combobox'
                aria-label={_('Search books')}
                aria-expanded={resultsOpen}
                aria-controls={resultsOpen ? 'booklist-search-results' : undefined}
                aria-autocomplete='list'
                aria-activedescendant={
                  resultsOpen && visibleSearchResults[highlightedResult]
                    ? `booklist-search-option-${visibleSearchResults[highlightedResult].index}`
                    : undefined
                }
                placeholder={_('Search by title or pinyin initials')}
                value={searchInput}
                onChange={(event) => {
                  const value = event.target.value;
                  setSearchInput(value);
                  if (!composingSearchRef.current) {
                    setSearchQuery(value);
                    setSearchResultsHighlight(0);
                  }
                }}
                onCompositionStart={() => {
                  composingSearchRef.current = true;
                }}
                onCompositionEnd={(event) => {
                  composingSearchRef.current = false;
                  const value = event.currentTarget.value;
                  setSearchInput(value);
                  setSearchQuery(value);
                  setSearchResultsHighlight(0);
                }}
                onKeyDown={handleSearchKeyDown}
                className='input input-sm input-bordered w-full ps-8 pe-9'
              />
              {searchInput ? (
                <button
                  type='button'
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={clearSearch}
                  aria-label={_('Clear search')}
                  className='btn btn-ghost btn-xs btn-circle absolute end-1 h-6 min-h-6 w-6 p-0'
                >
                  <MdClose className='h-3.5 w-3.5' aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      {renderBody()}
      <div aria-hidden style={{ height: bottomInset }} />
    </div>
  );
};

export default BooklistDetail;
