'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import BooklistCard from './BooklistCard';
import BooklistDetail from './BooklistDetail';
import { getBooklistErrorKey } from './booklistErrors';

const PUBLIC_PAGE_SIZE = 20;

type BooklistTab = 'mine' | 'public' | 'liked';

interface TabState {
  items: MyBooksBooklist[];
  total: number;
  page: number;
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

type TabsData = Record<BooklistTab, TabState>;

const createEmptyTab = (): TabState => ({
  items: [],
  total: 0,
  page: 1,
  loaded: false,
  loading: false,
  loadingMore: false,
  error: null,
});

const createInitialTabs = (): TabsData => ({
  mine: createEmptyTab(),
  public: createEmptyTab(),
  liked: createEmptyTab(),
});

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
  const { status } = useAuth();
  const connectionStatus = useMyBooksConnectionStatus();
  const isLoggedIn = status === 'logged_in';

  const listParam = searchParams?.get('list');
  const selectedListId = useMemo(() => {
    if (!listParam) return null;
    const parsed = Number(listParam);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }, [listParam]);

  const [selectedTab, setSelectedTab] = useState<BooklistTab | null>(null);
  const activeTab: BooklistTab =
    selectedTab && (selectedTab === 'public' || isLoggedIn)
      ? selectedTab
      : isLoggedIn
        ? 'mine'
        : 'public';

  const [tabsData, setTabsData] = useState<TabsData>(createInitialTabs);
  const tabsDataRef = useRef(tabsData);
  tabsDataRef.current = tabsData;
  const [resetNonce, setResetNonce] = useState(0);
  const requestSeqRef = useRef<Record<BooklistTab, number>>({ mine: 0, public: 0, liked: 0 });

  const patchTab = useCallback((tab: BooklistTab, patch: Partial<TabState>) => {
    setTabsData((prev) => ({ ...prev, [tab]: { ...prev[tab], ...patch } }));
  }, []);

  const loadTab = useCallback(
    async (tab: BooklistTab, options?: { force?: boolean }) => {
      const current = tabsDataRef.current[tab];
      if (current.loading) return;
      if (current.loaded && !options?.force) return;
      const seq = ++requestSeqRef.current[tab];
      patchTab(tab, { loading: true, error: null });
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
        patchTab(tab, { items, total, page: 1, loaded: true, loading: false, error: null });
      } catch (error) {
        if (requestSeqRef.current[tab] !== seq) return;
        console.error('Failed to load booklists:', error);
        patchTab(tab, {
          loading: false,
          loaded: false,
          error: getBooklistErrorKey(error, 'Failed to load booklists'),
        });
      }
    },
    [patchTab],
  );

  const loadMorePublic = useCallback(async () => {
    const current = tabsDataRef.current.public;
    if (current.loading || current.loadingMore) return;
    if (current.items.length >= current.total) return;
    const seq = requestSeqRef.current.public;
    const nextPage = current.page + 1;
    patchTab('public', { loadingMore: true });
    try {
      const page = await getMyBooklistsPublic(nextPage, PUBLIC_PAGE_SIZE);
      if (requestSeqRef.current.public !== seq) return;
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
      });
    } catch (error) {
      if (requestSeqRef.current.public !== seq) return;
      console.error('Failed to load more booklists:', error);
      patchTab('public', { loadingMore: false });
      eventDispatcher.dispatch('toast', {
        type: 'error',
        timeout: 2500,
        message: _('Failed to load more booklists'),
      });
    }
  }, [_, patchTab]);

  useEffect(() => {
    if (!tabsDataRef.current[activeTab].loaded) {
      void loadTab(activeTab);
    }
  }, [activeTab, loadTab, resetNonce]);

  // A login/logout changes which booklists are visible; drop cached tabs.
  // Bumping `resetNonce` re-runs the load effect after the reset state has
  // committed, including when the active tab itself did not change.
  const prevStatusRef = useRef(status);
  useEffect(() => {
    if (prevStatusRef.current === status) return;
    prevStatusRef.current = status;
    requestSeqRef.current.mine += 1;
    requestSeqRef.current.public += 1;
    requestSeqRef.current.liked += 1;
    setTabsData(createInitialTabs());
    setResetNonce((nonce) => nonce + 1);
  }, [status]);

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
      router.push(buildLibraryUrl(id));
    },
    [buildLibraryUrl, router],
  );

  const backToList = useCallback(() => {
    router.push(buildLibraryUrl(null));
  }, [buildLibraryUrl, router]);

  if (selectedListId !== null) {
    return (
      <BooklistDetail
        key={selectedListId}
        booklistId={selectedListId}
        onBack={backToList}
        handleBookDownload={handleBookDownload}
        bottomInset={bottomInset}
      />
    );
  }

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
    activeTab === 'public' && !isLoading && !data.error && data.items.length < data.total;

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

  return (
    <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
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
            <p className='text-base-content/70 mt-4 text-center text-xs'>{_('MyBooks Offline')}</p>
          ) : null}
        </div>
        <div aria-hidden style={{ height: bottomInset }} />
      </div>
    </div>
  );
};

export default BooklistsView;
