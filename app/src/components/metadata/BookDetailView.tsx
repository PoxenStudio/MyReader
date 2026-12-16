import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import {
  MdOutlineCloudUpload,
  MdOutlineCloudDownload,
  MdOutlineDelete,
  MdOutlineEdit,
  MdOutlineThumbUpOffAlt,
  MdSaveAlt,
  MdExpandMore,
  MdExpandLess,
} from 'react-icons/md';

import { Book } from '@/types/book';
import { BookMetadata } from '@/libs/document';
import { useTranslation } from '@/hooks/useTranslation';
import { isTauriAppPlatform } from '@/services/environment';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useMyBooksBookReviewAllowed } from '@/store/mybooksStatusStore';
import { useEpubExtensionStore } from '@/store/epubExtensionStore';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import {
  formatAuthors,
  formatDate,
  formatBytes,
  formatLanguage,
  formatPublisher,
  formatTitle,
} from '@/utils/book';
import { saveSysSettings } from '@/helpers/settings';
import { getMyBooksId } from '@/utils/bookConverter';
import BookCover from '@/components/BookCover';
import StarRating from '@/components/StarRating';
import BookReviewList from '@/components/metadata/BookReviewList';
import BookReadingStatsBanner from '@/components/metadata/BookReadingStatsBanner';

interface BookDetailViewProps {
  book: Book;
  metadata: BookMetadata | null;
  fileSize: number | null;
  onEdit?: () => void;
  onDelete?: () => void;
  deleteDisabled?: boolean;
  onDownload?: () => void;
  onUpload?: () => void;
  onExport?: () => void;
  onReview?: () => void;
  extensionBookKey?: string;
  onOpenBottles?: () => void;
}

const BookDetailView: React.FC<BookDetailViewProps> = ({
  book,
  metadata,
  fileSize,
  onEdit,
  onDelete,
  deleteDisabled,
  onDownload,
  onUpload,
  onExport,
  onReview,
  extensionBookKey,
  onOpenBottles,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const reviewAllowed = useMyBooksBookReviewAllowed();
  const { user } = useAuth();
  const [localPendingReadingSeconds, setLocalPendingReadingSeconds] = useState(0);
  const getBookData = useBookDataStore((state) => state.getBookData);
  const extensionBookHash = extensionBookKey
    ? getBookData(extensionBookKey)?.book?.hash
    : undefined;
  const extensionEntry = useEpubExtensionStore((state) =>
    extensionBookHash ? state.entries[extensionBookHash] : undefined,
  );
  const bottleCount = extensionEntry?.status === 'ready' ? extensionEntry.bottles.length : 0;

  useEffect(() => {
    if (extensionBookHash && bottleCount > 0) {
      console.log(`[epub-ext] bottle entry render hash=${extensionBookHash} count=${bottleCount}`);
    }
  }, [extensionBookHash, bottleCount]);

  useEffect(() => {
    // Sums the local "active reading" timer's not-yet-synced seconds (see
    // activeReadingTracker.ts) so offline reading still shows up here even
    // before it reaches mybooks — read straight off disk since this view can
    // be opened for a book that isn't currently open in the reader.
    let cancelled = false;
    if (!appService) {
      setLocalPendingReadingSeconds(0);
      return;
    }
    appService
      .loadBookConfig(book, settings)
      .then((config) => {
        if (cancelled) return;
        const total = Object.values(config.pendingReadingSeconds ?? {}).reduce(
          (sum, seconds) => sum + seconds,
          0,
        );
        setLocalPendingReadingSeconds(total);
      })
      .catch(() => {
        if (!cancelled) setLocalPendingReadingSeconds(0);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, appService]);

  const toggleSeriesCollapse = () => {
    saveSysSettings(envConfig, 'metadataSeriesCollapsed', !settings.metadataSeriesCollapsed);
  };

  const toggleOthersCollapse = () => {
    saveSysSettings(envConfig, 'metadataOthersCollapsed', !settings.metadataOthersCollapsed);
  };

  const toggleDescriptionCollapse = () => {
    saveSysSettings(
      envConfig,
      'metadataDescriptionCollapsed',
      !settings.metadataDescriptionCollapsed,
    );
  };

  return (
    <div className='relative w-full rounded-lg'>
      <div className='mb-6 me-4 flex h-32 items-start'>
        <div className='me-6 aspect-[28/41] h-32 shadow-lg sm:me-10'>
          <BookCover mode='list' book={book} />
        </div>
        <div className='title-author flex h-32 flex-col justify-between'>
          <div>
            <p className='text-base-content mb-2 line-clamp-2 break-words text-lg font-bold'>
              {formatTitle(book.title).replace(/\u00A0/g, ' ') || _('Untitled')}
            </p>
            <p className='text-neutral-content line-clamp-1'>
              {formatAuthors(book.author, book.primaryLanguage) || _('Unknown')}
            </p>
            {typeof book.rating === 'number' && book.rating > 0 && (
              <StarRating rating={book.rating} className='mt-1 text-sm' />
            )}
          </div>
          <div className='flex flex-nowrap items-center gap-3 sm:gap-x-4'>
            {book.storageType !== 'cloud' && onEdit && (
              <button
                onClick={onEdit}
                className={!metadata ? 'btn-disabled opacity-50' : ''}
                title={_('Edit Metadata')}
              >
                <MdOutlineEdit className='hover:fill-blue-500' />
              </button>
            )}
            {onDelete && book.storageType !== 'cloud' && (
              <button
                onClick={deleteDisabled ? undefined : onDelete}
                className={deleteDisabled ? 'btn-disabled opacity-50' : ''}
                title={_('Delete Book')}
              >
                <MdOutlineDelete className='fill-red-500' />
              </button>
            )}
            {book.storageType !== 'cloud' && book.bookId === 0 && onUpload && (
              <button onClick={onUpload} title={_('Upload to MyBooks')}>
                <MdOutlineCloudUpload className='fill-base-content' />
              </button>
            )}
            {book.storageType === 'cloud' && !book.downloadedAt && onDownload && (
              <button onClick={onDownload} title={_('Download Book')}>
                <MdOutlineCloudDownload className='fill-base-content' />
              </button>
            )}
            {book.downloadedAt && onExport && (
              <button onClick={onExport} title={_('Export Book')}>
                <MdSaveAlt className='fill-base-content' />
              </button>
            )}
            {isTauriAppPlatform() &&
              !!user &&
              book.storageType === 'cloud' &&
              (book.bookId ?? 0) > 0 &&
              reviewAllowed &&
              onReview && (
                <button onClick={onReview} title={_('Write a Review')}>
                  <MdOutlineThumbUpOffAlt className='fill-base-content' />
                </button>
              )}
          </div>
        </div>
      </div>

      <div className='text-base-content my-4'>
        <BookReadingStatsBanner
          bookId={getMyBooksId(book)}
          format={book.format}
          localPendingSeconds={localPendingReadingSeconds}
        />
        <div className='metadata-others'>
          <button
            className={clsx(
              'flex w-full items-center justify-between px-4 py-3 text-left transition-colors',
              settings.metadataOthersCollapsed ? 'hover:bg-base-200 rounded-lg' : '',
            )}
            onClick={toggleOthersCollapse}
          >
            <span className='text-neutral-content/85 text-base font-semibold'>{_('Metadata')}</span>
            <div className='transition-transform duration-200'>
              {settings.metadataOthersCollapsed ? (
                <MdExpandMore className='h-5 w-5' />
              ) : (
                <MdExpandLess className='h-5 w-5' />
              )}
            </div>
          </button>
          {!settings.metadataOthersCollapsed && (
            <div className='px-4 py-1'>
              <div className='grid grid-cols-2 gap-4 sm:grid-cols-3'>
                <div className='overflow-hidden'>
                  <span className='font-bold'>{_('Publisher')}</span>
                  <p className='text-neutral-content text-sm'>
                    {formatPublisher(metadata?.publisher || '') || _('Unknown')}
                  </p>
                </div>
                <div className='overflow-hidden pe-1 text-end sm:text-start'>
                  <span className='font-bold'>{_('Published')}</span>
                  <p className='text-neutral-content text-sm'>
                    {formatDate(metadata?.published, true) || _('Unknown')}
                  </p>
                </div>
                <div className='overflow-hidden'>
                  <span className='font-bold'>{_('Updated')}</span>
                  <p className='text-neutral-content text-sm'>{formatDate(book.updatedAt) || ''}</p>
                </div>
                <div className='overflow-hidden pe-1 text-end sm:text-start'>
                  <span className='font-bold'>{_('Added')}</span>
                  <p className='text-neutral-content text-sm'>{formatDate(book.createdAt) || ''}</p>
                </div>
                <div className='overflow-hidden'>
                  <span className='font-bold'>{_('Language')}</span>
                  <p className='text-neutral-content text-sm'>
                    {formatLanguage(metadata?.language) || _('Unknown')}
                  </p>
                </div>
                <div className='overflow-hidden pe-1 text-end sm:text-start'>
                  <span className='font-bold'>{_('Subjects')}</span>
                  <p className='text-neutral-content line-clamp-3 text-sm'>
                    {formatAuthors(metadata?.subject || '') || _('Unknown')}
                  </p>
                </div>
                <div className='overflow-hidden'>
                  <span className='font-bold'>{_('Format')}</span>
                  <p className='text-neutral-content text-sm'>{book.format || _('Unknown')}</p>
                </div>
                <div className='overflow-hidden pe-1 text-end sm:text-start'>
                  <span className='font-bold'>{_('File Size')}</span>
                  <p className='text-neutral-content text-sm'>
                    {formatBytes(fileSize) || _('Unknown')}
                  </p>
                </div>
                <div className='col-span-2 overflow-hidden sm:col-span-1'>
                  <span className='font-bold'>{_('Identifier')}</span>
                  <p className='text-neutral-content line-clamp-1 text-sm'>
                    {metadata?.identifier || _('Unknown')}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
        <div className='metadata-series'>
          <button
            className={clsx(
              'flex w-full items-center justify-between px-4 py-3 text-left transition-colors',
              settings.metadataSeriesCollapsed ? 'hover:bg-base-200 rounded-lg' : '',
            )}
            onClick={toggleSeriesCollapse}
          >
            <span className='text-neutral-content/85 text-base font-semibold'>{_('Series')}</span>
            <div className='transition-transform duration-200'>
              {settings.metadataSeriesCollapsed ? (
                <MdExpandMore className='h-5 w-5' />
              ) : (
                <MdExpandLess className='h-5 w-5' />
              )}
            </div>
          </button>
          {!settings.metadataSeriesCollapsed && (
            <div className='px-4 py-1'>
              <div className='grid grid-cols-2 gap-4 sm:grid-cols-3'>
                <div className='overflow-hidden sm:col-span-2'>
                  <span className='font-bold'>{_('Series')}</span>
                  <p className='text-neutral-content text-sm'>{metadata?.series || _('Unknown')}</p>
                </div>
                <div className='overflow-hidden pe-1 text-end'>
                  <span className='font-bold'>{_('Series Index')}</span>
                  <p className='text-neutral-content text-sm'>
                    {metadata?.seriesIndex || _('Unknown')}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
        <div className='metadata-description'>
          <button
            className={clsx(
              'flex w-full items-center justify-between rounded-lg px-4 py-3 text-left transition-colors',
              settings.metadataDescriptionCollapsed ? 'hover:bg-base-200' : '',
            )}
            onClick={toggleDescriptionCollapse}
          >
            <span className='text-neutral-content/85 text-base font-semibold'>
              {_('Description')}
            </span>
            <div className='transition-transform duration-200'>
              {settings.metadataDescriptionCollapsed ? (
                <MdExpandMore className='h-5 w-5' />
              ) : (
                <MdExpandLess className='h-5 w-5' />
              )}
            </div>
          </button>
          {!settings.metadataDescriptionCollapsed && (
            <div className='px-4 py-1'>
              <p
                className='text-neutral-content prose prose-sm max-w-full whitespace-pre-line text-sm'
                dangerouslySetInnerHTML={{
                  __html: metadata?.description || _('No description available'),
                }}
              ></p>
            </div>
          )}
        </div>
      </div>

      {book.storageType === 'cloud' && <BookReviewList bookId={getMyBooksId(book)} />}

      {extensionBookKey && bottleCount > 0 && onOpenBottles && (
        <div className='book-bottles mt-4'>
          <button
            type='button'
            className='hover:bg-base-200 focus-visible:ring-base-content/15 flex w-full items-center justify-between rounded-lg px-4 py-3 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none'
            onClick={onOpenBottles}
          >
            <span className='text-neutral-content text-base font-semibold'>
              {_('Drift Bottles')}
            </span>
            <span className='text-neutral-content flex items-center gap-1 text-sm'>
              {bottleCount}
              <MdExpandMore className='h-5 w-5 -rotate-90' />
            </span>
          </button>
        </div>
      )}
    </div>
  );
};

export default BookDetailView;
