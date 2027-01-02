'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { MdBookmarks, MdRefresh } from 'react-icons/md';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useMyBooksConnectionStatus } from '@/store/mybooksStatusStore';
import { eventDispatcher } from '@/utils/event';
import SegmentedControl from '@/components/SegmentedControl';
import type { Book } from '@/types/book';
import {
  getMyBooklistsLiked,
  getMyBooklistsMine,
  getMyBooklistsPublic,
  type MyBooksBooklist,
} from '@/services/mybooksService';
import {
  BOOKLIST_LIST_TTL_MS,
  clearBooklistMemoryCache,
  isBooklistListCacheFresh,
  peekBooklistListCache,
  readBooklistListCache,
  writeBooklistListCache,
  type CachedBooklistList,
} from '@/services/booklistCache';
import BooklistCard from './BooklistCard';
import BooklistDetail from './BooklistDetail';
import { getBooklistErrorKey } from './booklistErrors';

const PUBLIC_PAGE_SIZE = 20;

const publicPageForCount = (count: number): number =>
  Math.max(1, Math.ceil(count / PUBLIC_PAGE_SIZE));

/**
 * Work around a next-view-transitions deadlock on query-only history
 * traversal: its popstate listener calls `document.startViewTransition` with
 * an update callback that awaits a promise resolved only when `pathname` or
 * `hash` changes. Query-only back/forward leaves both unchanged, so the
 * callback never settles and Chromium suppresses rendering (~4s timeout)
 * until the transition is aborted. Cancelling the hung transition by starting
 * and immediately skipping a fresh one in a microtask wakes the frame
 * pipeline after all popstate listeners have run, without a visible animation.
 */
const wakeRendererAfterHistoryTraversal = (): void => {
  if (typeof document === 'undefined') return;
  const cancelHungTransition = () => {
    const doc = document as Document & {
      startViewTransition?: (callback: () => void) => { skipTransition?: () => void } | undefined;
    };
    if (typeof doc.startViewTransition !== 'function') return;
    try {
      const transition = doc.startViewTransition(() => {});
      transition?.skipTransition?.();
    } catch {
      // Best-effort only; never let the workaround break navigation.
    }
  };
  // Defer to a microtask so every popstate listener (including
  // next-view-transitions, registered earlier at app startup) has started its
  // transition before we cancel it, regardless of listener registration order.
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(cancelHungTransition);
  } else {
    window.setTimeout(cancelHungTransition, 0);
  }
};

type BooklistTab = 'mine' | 'public' | 'liked';

interface TabState {
  items: MyBooksBooklist[];
  total: number;
  page: number;
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  error: string | null;
  refreshError: string | null;
  fetchedAt: number | null;
}

type TabsData = Record<BooklistTab, TabState>;

const parseListParam = (
  searchParams: { get(name: string): string | null } | null | undefined,
): number | null => {
  const listParam = searchParams?.get('list');
  if (!listParam) return null;
  const parsed = Number(listParam);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const createEmptyTab = (): TabState => ({
  items: [],
  total: 0,
  page: 1,
  loaded: false,
  loading: false,
  loadingMore: false,
  refreshing: false,
  error: null,
  refreshError: null,
  fetchedAt: null,
});

const createInitialTabs = (): TabsData => ({
  mine: createEmptyTab(),
  public: createEmptyTab(),
  liked: createEmptyTab(),
});

const ALL_TABS: BooklistTab[] = ['mine', 'public', 'liked'];

/**
 * Seed tab state synchronously from the session memory cache so remounts
 * paint cached lists on the very first frame (no loading flash).
 */
const createSeededTabs = (includePrivate: boolean): TabsData => {
  const tabs = createInitialTabs();
  if (typeof window === 'undefined') return tabs;
  for (const tab of ALL_TABS) {
    if (tab !== 'public' && !includePrivate) continue;
    const cached = peekBooklistListCache(tab);
    if (!cached) continue;
    const items = cached.booklists ?? [];
    tabs[tab] = {
      ...tabs[tab],
      items,
      total: cached.total ?? items.length,
      page: tab === 'public' ? publicPageForCount(items.length) : 1,
      loaded: true,
      fetchedAt: cached.fetchedAt,
    };
  }
  return tabs;
};

interface BooklistsViewProps {
  handleBookDownload: (
    book: Book,
    options?: { redownload?: boolean; queued?: boolean },
  ) => Promise<boolean>;
  bottomInset?: number;
}

const BooklistsView: React.FC<BooklistsViewProps> = ({ handleBookDownload, bottomInset = 0 }) => {
  const _ = useTranslation();
  const searchParams = useSearchParams();
  const router = useAppRouter();
  const { status, host, user } = useAuth();
  const connectionStatus = useMyBooksConnectionStatus();
  const isLoggedIn = status === 'logged_in';
  const authUserId = user?.id ?? null;

  const initialListId = parseListParam(searchParams);
  // Keep the list/detail switch in local state so opening a booklist and
  // returning are immediate (no waiting for the route/searchParams update or
  // a Suspense fallback). The URL stays shareable/back-button friendly.
  const [selectedListId, setSelectedListId] = useState<number | null>(initialListId);
  const lastProgrammaticListRef = useRef<number | null>(initialListId);
  const detailPushedRef = useRef(false);
  const lastPathHashRef = useRef<string>('');

  useEffect(() => {
    const paramListId = parseListParam(searchParams);
    if (paramListId === lastProgrammaticListRef.current) return;
    lastProgrammaticListRef.current = paramListId;
    setSelectedListId(paramListId);
  }, [searchParams]);

  // Browser/hardware back (including Android system back) changes the URL
  // without a React Router transition; mirror it into local state at once so
  // the cached list appears immediately.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    lastPathHashRef.current = `${window.location.pathname}${window.location.hash}`;
    const onPopState = () => {
      const paramListId = parseListParam(new URLSearchParams(window.location.search));
      lastProgrammaticListRef.current = paramListId;
      detailPushedRef.current = paramListId !== null;
      setSelectedListId(paramListId);
      // Only query-only traversals deadlock next-view-transitions; pathname or
      // hash changes resolve its pending transition normally and keep their
      // route-transition animation.
      const nextPathHash = `${window.location.pathname}${window.location.hash}`;
      const pathHashUnchanged = nextPathHash === lastPathHashRef.current;
      lastPathHashRef.current = nextPathHash;
      if (pathHashUnchanged) wakeRendererAfterHistoryTraversal();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const [selectedTab, setSelectedTab] = useState<BooklistTab | null>(null);
  const activeTab: BooklistTab =
    selectedTab && (selectedTab === 'public' || isLoggedIn)
      ? selectedTab
      : isLoggedIn
        ? 'mine'
        : 'public';

  const [tabsData, setTabsData] = useState<TabsData>(() => createSeededTabs(isLoggedIn));
  const tabsDataRef = useRef(tabsData);
  tabsDataRef.current = tabsData;
  const [resetNonce, setResetNonce] = useState(0);
  const requestSeqRef = useRef<Record<BooklistTab, number>>({ mine: 0, public: 0, liked: 0 });
  const inflightRef = useRef<Record<BooklistTab, number>>({ mine: 0, public: 0, liked: 0 });
  const hydrationEpochRef = useRef(0);

  const patchTab = useCallback((tab: BooklistTab, patch: Partial<TabState>) => {
    setTabsData((prev) => ({ ...prev, [tab]: { ...prev[tab], ...patch } }));
  }, []);

  const applyCachedTab = useCallback(
    (tab: BooklistTab, entry: CachedBooklistList) => {
      const items = entry.booklists ?? [];
      patchTab(tab, {
        items,
        total: entry.total ?? items.length,
        page: tab === 'public' ? publicPageForCount(items.length) : 1,
        loaded: true,
        loading: false,
        loadingMore: false,
        refreshing: false,
        error: null,
        refreshError: null,
        fetchedAt: entry.fetchedAt,
      });
    },
    [patchTab],
  );

  const loadTab = useCallback(
    async (tab: BooklistTab, options?: { force?: boolean; background?: boolean }) => {
      const current = tabsDataRef.current[tab];
      if (current.loading || current.refreshing) return;
      if (inflightRef.current[tab] !== 0) return;
      if (current.loaded && !options?.force && !options?.background) return;
      const seq = ++requestSeqRef.current[tab];
      inflightRef.current[tab] = seq;
      const showRefreshing = options?.background === true || current.loaded;
      patchTab(
        tab,
        showRefreshing
          ? {
              refreshing: true,
              loading: false,
              loadingMore: false,
              error: null,
              refreshError: null,
            }
          : {
              loading: true,
              loadingMore: false,
              refreshing: false,
              error: null,
              refreshError: null,
            },
      );
      try {
        let items: MyBooksBooklist[];
        let total: number;
        if (tab === 'mine') {
          items = await getMyBooklistsMine();
          total = items.length;
        } else if (tab === 'liked') {
          items = await getMyBooklistsLiked();
          total = items.length;
        } else {
          const page = await getMyBooklistsPublic(1, PUBLIC_PAGE_SIZE);
          items = page.booklists;
          total = Math.max(page.total, items.length);
        }
        if (requestSeqRef.current[tab] !== seq) return;
        patchTab(tab, {
          items,
          total,
          page: 1,
          loaded: true,
          loading: false,
          loadingMore: false,
          refreshing: false,
          error: null,
          refreshError: null,
          fetchedAt: Date.now(),
        });
        void writeBooklistListCache(tab, items, total);
      } catch (error) {
        if (requestSeqRef.current[tab] !== seq) return;
        console.error('Failed to load booklists:', error);
        const latest = tabsDataRef.current[tab];
        if (showRefreshing || latest.loaded) {
          patchTab(tab, {
            loading: false,
            loadingMore: false,
            refreshing: false,
            refreshError: getBooklistErrorKey(error, 'Unable to refresh booklists'),
          });
        } else {
          patchTab(tab, {
            loading: false,
            loadingMore: false,
            refreshing: false,
            loaded: false,
            error: getBooklistErrorKey(error, 'Failed to load booklists'),
          });
        }
      } finally {
        if (inflightRef.current[tab] === seq) inflightRef.current[tab] = 0;
      }
    },
    [patchTab],
  );

  const hydrateCacheOnly = useCallback(
    async (tab: BooklistTab) => {
      const current = tabsDataRef.current[tab];
      if (current.loaded || current.loading || current.refreshing) return;
      const epoch = hydrationEpochRef.current;
      const cached = await readBooklistListCache(tab);
      if (epoch !== hydrationEpochRef.current) return;
      const latest = tabsDataRef.current[tab];
      if (latest.loaded || latest.loading || latest.refreshing) return;
      if (cached) applyCachedTab(tab, cached);
    },
    [applyCachedTab],
  );

  const hydrateTab = useCallback(
    async (tab: BooklistTab) => {
      const current = tabsDataRef.current[tab];
      if (current.loading || current.refreshing) return;
      if (current.loaded) {
        const fetchedAt = current.fetchedAt;
        if (fetchedAt !== null && Date.now() - fetchedAt < BOOKLIST_LIST_TTL_MS) return;
        void loadTab(tab, { force: true, background: true });
        return;
      }
      const epoch = hydrationEpochRef.current;
      const cached = await readBooklistListCache(tab);
      if (epoch !== hydrationEpochRef.current) return;
      const latest = tabsDataRef.current[tab];
      if (latest.loaded || latest.loading || latest.refreshing) return;
      if (cached) {
        applyCachedTab(tab, cached);
        if (!isBooklistListCacheFresh(cached)) {
          void loadTab(tab, { force: true, background: true });
        }
        return;
      }
      void loadTab(tab);
    },
    [applyCachedTab, loadTab],
  );

  const loadMorePublic = useCallback(async () => {
    const current = tabsDataRef.current.public;
    if (current.loading || current.loadingMore || current.refreshing) return;
    if (current.items.length >= current.total) return;
    const seq = requestSeqRef.current.public;
    const nextPage = current.page + 1;
    patchTab('public', { loadingMore: true });
    try {
      const page = await getMyBooklistsPublic(nextPage, PUBLIC_PAGE_SIZE);
      if (requestSeqRef.current.public !== seq) {
        if (tabsDataRef.current.public.loadingMore) patchTab('public', { loadingMore: false });
        return;
      }
      const prev = tabsDataRef.current.public;
      const seen = new Set(prev.items.map((item) => item.id));
      const fresh = page.booklists.filter((item) => !seen.has(item.id));
      const merged = [...prev.items, ...fresh];
      // An empty page means the server has no more; stop trusting a larger
      // reported total instead of leaving the button stuck forever.
      const total =
        page.booklists.length === 0 ? merged.length : Math.max(page.total, merged.length);
      patchTab('public', {
        items: merged,
        total,
        page: nextPage,
        loadingMore: false,
        fetchedAt: Date.now(),
      });
      void writeBooklistListCache('public', merged, total);
    } catch (error) {
      if (requestSeqRef.current.public !== seq) {
        if (tabsDataRef.current.public.loadingMore) patchTab('public', { loadingMore: false });
        return;
      }
      console.error('Failed to load more booklists:', error);
      patchTab('public', { loadingMore: false });
      eventDispatcher.dispatch('toast', {
        type: 'error',
        timeout: 2500,
        message: _('Failed to load more booklists'),
      });
    }
  }, [_, patchTab]);

  // Hydrate the active tab (from cache or network) and warm only the cached
  // state of the other tabs so switching tabs later is instant and offline-safe.
  useEffect(() => {
    void hydrateTab(activeTab);
    for (const tab of ALL_TABS) {
      if (tab === activeTab) continue;
      if (tab !== 'public' && !isLoggedIn) continue;
      void hydrateCacheOnly(tab);
    }
  }, [activeTab, hydrateCacheOnly, hydrateTab, isLoggedIn, resetNonce]);

  // A login/logout or host switch changes which booklists are visible; drop
  // private tabs and restart hydration. Public tabs survive account changes
  // (per host) and are cleared when the host changes.
  const prevAuthRef = useRef({ status, host, userId: authUserId });
  useEffect(() => {
    const prev = prevAuthRef.current;
    if (prev.status === status && prev.host === host && prev.userId === authUserId) return;
    const hostChanged = prev.host !== host;
    prevAuthRef.current = { status, host, userId: authUserId };
    hydrationEpochRef.current += 1;
    requestSeqRef.current.mine += 1;
    requestSeqRef.current.public += 1;
    requestSeqRef.current.liked += 1;
    inflightRef.current = { mine: 0, public: 0, liked: 0 };
    clearBooklistMemoryCache({ keepPublic: !hostChanged });
    setTabsData(createSeededTabs(status === 'logged_in'));
    setResetNonce((nonce) => nonce + 1);
  }, [authUserId, host, status]);

  useEffect(() => {
    return () => {
      hydrationEpochRef.current += 1;
      requestSeqRef.current.mine += 1;
      requestSeqRef.current.public += 1;
      requestSeqRef.current.liked += 1;
      inflightRef.current = { mine: 0, public: 0, liked: 0 };
    };
  }, []);

  const buildLibraryUrl = useCallback(
    (nextListId: number | null) => {
      const params = new URLSearchParams(searchParams?.toString() ?? '');
      params.set('source', 'cloud');
      params.set('type', 'booklists');
      if (nextListId === null) {
        params.delete('list');
      } else {
        params.set('list', String(nextListId));
      }
      return `/library?${params.toString()}`;
    },
    [searchParams],
  );

  const openBooklist = useCallback(
    (id: number) => {
      lastProgrammaticListRef.current = id;
      setSelectedListId(id);
      const url = buildLibraryUrl(id);
      if (
        typeof window !== 'undefined' &&
        window.history &&
        typeof window.history.pushState === 'function'
      ) {
        try {
          // Shallow history update: Next.js syncs searchParams without a
          // navigation transition, avoiding Suspense white flashes and
          // keeping the list subtree mounted underneath the detail view.
          // State stays null so Next's internal history state is untouched.
          window.history.pushState(null, '', url);
          detailPushedRef.current = true;
          return;
        } catch {
          // Fall back to the router if history manipulation is unavailable.
        }
      }
      detailPushedRef.current = false;
      router.push(url);
    },
    [buildLibraryUrl, router],
  );

  const backToList = useCallback(() => {
    lastProgrammaticListRef.current = null;
    setSelectedListId(null);
    const canPop = detailPushedRef.current;
    detailPushedRef.current = false;
    const url = buildLibraryUrl(null);
    if (typeof window !== 'undefined' && window.history) {
      if (canPop) {
        // The detail entry was pushed by openBooklist: pop it so browser /
        // Android back does not bounce straight back into the detail view.
        window.history.back();
        return;
      }
      if (typeof window.history.replaceState === 'function') {
        try {
          // Deep-linked detail had no pushed entry of its own; replace it with
          // the list URL so browser Back does not reopen the detail view.
          window.history.replaceState(null, '', url);
          return;
        } catch {
          // Fall through to router.
        }
      }
    }
    router.push(url);
  }, [buildLibraryUrl, router]);

  const tabOptions: { value: BooklistTab; label: string }[] = isLoggedIn
    ? [
        { value: 'mine', label: _('Mine') },
        { value: 'public', label: _('Public') },
        { value: 'liked', label: _('Liked') },
      ]
    : [{ value: 'public', label: _('Public') }];

  const data = tabsData[activeTab];
  const isLoading = data.loading || (!data.loaded && !data.error);
  const showLoadMore =
    activeTab === 'public' &&
    !isLoading &&
    !data.refreshing &&
    !data.error &&
    data.items.length < data.total;

  const renderTabContent = () => {
    if (isLoading) {
      return (
        <div className='flex items-center justify-center py-16'>
          <span
            className='loading loading-spinner loading-md'
            role='status'
            aria-label={_('Loading...')}
          ></span>
        </div>
      );
    }
    if (data.error) {
      return (
        <div className='flex flex-col items-center justify-center gap-3 py-16 text-center'>
          <p>{_(data.error)}</p>
          <button
            type='button'
            className='btn btn-ghost btn-sm eink-bordered gap-1'
            onClick={() => void loadTab(activeTab, { force: true })}
          >
            <MdRefresh className='h-4 w-4' aria-hidden />
            {_('Retry')}
          </button>
        </div>
      );
    }
    if (data.items.length === 0) {
      return (
        <div className='flex flex-col items-center justify-center gap-2 py-16 text-center'>
          <MdBookmarks className='h-8 w-8' aria-hidden />
          <p className='text-base-content/70'>
            {activeTab === 'public'
              ? _('No public booklists yet')
              : activeTab === 'liked'
                ? _('No liked booklists yet')
                : _('No booklists yet')}
          </p>
        </div>
      );
    }
    return (
      <>
        {data.refreshing ? (
          <div className='text-base-content/60 mb-2 flex items-center gap-1.5 text-xs'>
            <span className='loading loading-spinner loading-xs' aria-hidden />
            {_('Syncing…')}
          </div>
        ) : null}
        {data.refreshError ? (
          <div className='text-warning mb-2 flex flex-wrap items-center gap-2 text-xs'>
            <span>{_(data.refreshError)}</span>
            <button
              type='button'
              className='link link-hover font-medium'
              onClick={() => void loadTab(activeTab, { force: true })}
            >
              {_('Retry')}
            </button>
          </div>
        ) : null}
        <div className='grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3'>
          {data.items.map((booklist) => (
            <BooklistCard key={booklist.id} booklist={booklist} onOpen={openBooklist} />
          ))}
        </div>
        {showLoadMore && (
          <div className='mt-4 flex justify-center'>
            <button
              type='button'
              className='btn btn-ghost btn-sm eink-bordered gap-2'
              disabled={data.loadingMore}
              onClick={() => void loadMorePublic()}
            >
              {data.loadingMore && (
                <span className='loading loading-spinner loading-xs' aria-hidden></span>
              )}
              {_('Load More')}
            </button>
          </div>
        )}
      </>
    );
  };

  const detailOpen = selectedListId !== null;
  const listWasVisibleRef = useRef(initialListId === null);
  if (!detailOpen) listWasVisibleRef.current = true;
  const showList = !detailOpen || listWasVisibleRef.current;

  return (
    <div className='relative flex min-h-0 flex-1 flex-col overflow-hidden'>
      {/* Keep the list (and its decoded cover images / scroll offset) mounted
          underneath the detail overlay so going back never flashes gray cover
          placeholders or refetches the list. Deep-linked detail entries skip
          mounting the list until the user navigates back. */}
      {showList ? (
        <div
          data-testid='booklist-list-panel'
          className='flex min-h-0 flex-1 flex-col overflow-hidden'
          aria-hidden={detailOpen || undefined}
          inert={detailOpen}
        >
          <div className='min-h-0 flex-1 overflow-y-auto px-4 pb-10 sm:px-6'>
            <div className='mx-auto w-full max-w-5xl pt-1'>
              <div className='mb-4 flex flex-wrap items-center justify-between gap-3'>
                <div>
                  <h1 className='text-xl font-semibold'>{_('Booklists')}</h1>
                  <p className='text-base-content/70 mt-0.5 text-sm'>
                    {_('Browse reading lists shared on MyBooks.')}
                  </p>
                </div>
                <SegmentedControl<BooklistTab>
                  options={tabOptions}
                  value={activeTab}
                  onChange={setSelectedTab}
                  ariaLabel={_('Booklist Categories')}
                />
              </div>
              {renderTabContent()}
              {connectionStatus === 'unreachable' ? (
                <p className='text-base-content/70 mt-4 text-center text-xs'>
                  {_('MyBooks Offline')}
                </p>
              ) : null}
            </div>
            <div aria-hidden style={{ height: bottomInset }} />
          </div>
        </div>
      ) : null}
      {selectedListId !== null ? (
        <div
          data-testid='booklist-detail-panel'
          className='bg-base-100 absolute inset-0 z-30 flex min-h-0 flex-col'
        >
          <BooklistDetail
            key={`${selectedListId}:${status}:${host ?? ''}:${authUserId ?? ''}`}
            booklistId={selectedListId}
            onBack={backToList}
            handleBookDownload={handleBookDownload}
            bottomInset={bottomInset}
          />
        </div>
      ) : null}
    </div>
  );
};

export default BooklistsView;
