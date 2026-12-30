'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  MdArrowBack,
  MdChevronLeft,
  MdChevronRight,
  MdLockOutline,
  MdPlayArrow,
  MdRefresh,
  MdVolumeOff,
  MdVolumeUp,
} from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useOpenBook } from '@/app/library/hooks/useOpenBook';
import { eventDispatcher } from '@/utils/event';
import { convertMyBooksToLocalBook } from '@/utils/bookConverter';
import { booklistSfx, type BooklistSfxSettings } from '@/services/booklistSfx';
import {
  getBookDetail,
  getMyBooklistDetail,
  type MyBooksBook,
  type MyBooksBooklist,
  type MyBooksBooklistCover,
} from '@/services/mybooksService';
import type { Book } from '@/types/book';
import BookFlowShelf, {
  type BookFlowShelfHandle,
  type ShelfBackRenderOptions,
} from './BookFlowShelf';
import BooklistCover from './BooklistCover';
import { getBooklistErrorKey } from './booklistErrors';

const SHELF_PAGE_SIZE = 60;
const MAX_SHELF_PAGES = 12;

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

  const [booklist, setBooklist] = useState<MyBooksBooklist | null>(null);
  const [books, setBooks] = useState<MyBooksBooklistCover[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [details, setDetails] = useState<Map<number, MyBooksBook>>(() => new Map());
  const [failedIds, setFailedIds] = useState<ReadonlySet<number>>(() => new Set());
  const [openingId, setOpeningId] = useState<number | null>(null);
  const [, setDownloadLoading] = useState(false);
  const [sfx, setSfx] = useState<BooklistSfxSettings>(() => booklistSfx.getSettings());

  const shelfRef = useRef<BookFlowShelfHandle | null>(null);
  const detailCacheRef = useRef<Map<number, MyBooksBook | 'pending'>>(new Map());
  const openingIdRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);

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
    const seq = ++loadSeqRef.current;
    detailCacheRef.current.clear();
    openingIdRef.current = null;
    setBooklist(null);
    setBooks([]);
    setDetails(new Map());
    setFailedIds(new Set());
    setActiveIndex(0);
    setError(null);
    setLoading(true);

    const load = async () => {
      try {
        const first = await getMyBooklistDetail(booklistId, 1, SHELF_PAGE_SIZE);
        if (seq !== loadSeqRef.current) return;
        if (!first) {
          setError('This booklist no longer exists');
          setLoading(false);
          return;
        }
        setBooklist(first);
        const firstBooks = first.books ?? [];
        setBooks(firstBooks);
        setLoading(false);

        // Fetch remaining pages in the background. A failure here must never
        // replace the already-usable first page with a fatal error screen.
        try {
          const total = Math.max(first.books_total ?? firstBooks.length, firstBooks.length);
          const pages = Math.min(Math.ceil(total / SHELF_PAGE_SIZE), MAX_SHELF_PAGES);
          const seen = new Set(firstBooks.map((book) => book.book_id));
          for (let page = 2; page <= pages; page++) {
            const next = await getMyBooklistDetail(booklistId, page, SHELF_PAGE_SIZE);
            if (seq !== loadSeqRef.current) return;
            const batch = next?.books ?? [];
            const fresh = batch.filter((book) => !seen.has(book.book_id));
            if (fresh.length === 0) break;
            fresh.forEach((book) => seen.add(book.book_id));
            setBooks((prev) => [...prev, ...fresh]);
          }
        } catch (pageError) {
          console.error('Failed to load remaining booklist pages:', pageError);
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        console.error('Failed to load booklist detail:', err);
        setError(getBooklistErrorKey(err, 'Failed to load this booklist'));
        setLoading(false);
      }
    };
    void load();

    return () => {
      // Invalidate this load if the component unmounts or reloads before the
      // background page loop finishes.
      if (loadSeqRef.current === seq) loadSeqRef.current += 1;
    };
  }, [booklistId, reloadToken]);

  const requestBookDetail = useCallback(async (bookId: number, track: boolean) => {
    const cached = detailCacheRef.current.get(bookId);
    if (cached && cached !== 'pending' && !track) return cached;
    if (cached === 'pending' && !track) return null;
    const generation = loadSeqRef.current;
    if (!track) detailCacheRef.current.set(bookId, 'pending');
    const markFailed = (failed: boolean) => {
      setFailedIds((prev) => {
        if (failed === prev.has(bookId)) return prev;
        const next = new Set(prev);
        if (failed) next.add(bookId);
        else next.delete(bookId);
        return next;
      });
    };
    try {
      const detail = await getBookDetail(bookId, { track });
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
        return detail;
      }
      detailCacheRef.current.delete(bookId);
      markFailed(true);
      return cached && cached !== 'pending' ? cached : null;
    } catch {
      if (loadSeqRef.current === generation) detailCacheRef.current.delete(bookId);
      markFailed(true);
      return cached && cached !== 'pending' ? cached : null;
    }
  }, []);

  // Lazily fetch the focused book's metadata for the back face, plus its
  // immediate neighbours so the next flip is already populated.
  useEffect(() => {
    if (isEink || books.length === 0) return;
    const current = books[activeIndex];
    if (!current) return;
    const primaryTimer = window.setTimeout(() => {
      void requestBookDetail(current.book_id, false);
    }, 80);
    const neighborTimer = window.setTimeout(() => {
      const next = books[activeIndex + 1];
      const prev = books[activeIndex - 1];
      if (next) void requestBookDetail(next.book_id, false);
      if (prev) void requestBookDetail(prev.book_id, false);
    }, 350);
    return () => {
      window.clearTimeout(primaryTimer);
      window.clearTimeout(neighborTimer);
    };
  }, [activeIndex, books, isEink, requestBookDetail]);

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
  }, []);

  const renderBack = useCallback(
    (book: MyBooksBooklistCover, _index: number, options: ShelfBackRenderOptions) => {
      const detail = details.get(book.book_id);
      // Treat "not loaded yet" as pending so the back never flashes
      // "Unknown author" before the metadata request settles.
      const pending = !detail && !failedIds.has(book.book_id);
      const opening = openingId === book.book_id;
      const description = htmlToPlainText(detail?.comments);
      const published = formatPubdate(detail?.pubdate);
      const author = detail?.author?.trim();
      const title = detail?.title || book.title;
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
                {detail?.publisher ? <div className='truncate'>{detail.publisher}</div> : null}
                {published ? <div>{published}</div> : null}
                {detail?.isbn ? <div className='truncate'>ISBN {detail.isbn}</div> : null}
                {description ? (
                  <p className={compact ? 'line-clamp-1' : 'line-clamp-2 sm:line-clamp-4'}>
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
    [_, details, failedIds, handleOpen, openingId],
  );

  const activeBook = books[activeIndex];
  const activeDetail = activeBook ? details.get(activeBook.book_id) : undefined;
  const totalBooks = Math.max(booklist?.book_count ?? 0, books.length);
  const unit = totalBooks === 1 ? _('book') : _('books');
  // If the list is longer than what we paged in (or still loading pages),
  // show "loaded / total" so the footer's loaded count stays consistent.
  const bookCountLabel =
    books.length < totalBooks ? `${books.length} / ${totalBooks} ${unit}` : `${totalBooks} ${unit}`;
  const showSfxControls = !isEink && books.length > 0;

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
            books={books}
            onActiveChange={handleActiveChange}
            renderBack={renderBack}
          />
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
            <div className='truncate text-sm font-medium'>{activeBook?.title ?? ''}</div>
            <div className='text-base-content/70 truncate text-xs'>
              {[
                activeDetail?.author,
                formatPubdate(activeDetail?.pubdate),
                `${activeIndex + 1} / ${books.length}`,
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
            disabled={activeIndex >= books.length - 1}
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
            </div>
          ) : null}
        </div>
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
      </div>
      {renderBody()}
      <div aria-hidden style={{ height: bottomInset }} />
    </div>
  );
};

export default BooklistDetail;
