'use client';

import React, { memo } from 'react';
import clsx from 'clsx';
import { MdBookmarks, MdChevronRight, MdLockOutline, MdPushPin } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import type { MyBooksBooklist } from '@/services/mybooksService';
import BooklistCover from './BooklistCover';

interface BooklistCardProps {
  booklist: MyBooksBooklist;
  onOpen: (id: number) => void;
}

const BooklistCard: React.FC<BooklistCardProps> = memo(({ booklist, onOpen }) => {
  const _ = useTranslation();
  const covers = (booklist.cover_books ?? []).slice(0, 4);
  const owner = booklist.owner?.username?.trim();
  const bookCount = booklist.book_count ?? 0;
  const countLabel = `${bookCount} ${bookCount === 1 ? _('book') : _('books')}`;

  return (
    <button
      type='button'
      onClick={() => onOpen(booklist.id)}
      className='eink-bordered bg-base-100 border-base-200 hover:bg-base-200 focus-visible:ring-base-content/15 group flex w-full items-stretch gap-3 rounded-xl border p-3 text-start transition-colors focus-visible:ring-2 focus-visible:outline-none'
    >
      <div className='bg-base-300 relative grid h-[96px] w-[72px] shrink-0 grid-cols-2 grid-rows-2 gap-[2px] overflow-hidden rounded-md'>
        {covers.length > 0 ? (
          covers.map((cover) => (
            <div
              key={cover.book_id}
              className={clsx(
                'h-full w-full overflow-hidden',
                covers.length === 1 && 'col-span-2 row-span-2',
              )}
            >
              <BooklistCover book={cover} preferThumb decorative />
            </div>
          ))
        ) : (
          <div className='col-span-2 row-span-2 flex items-center justify-center'>
            <MdBookmarks className='h-6 w-6' aria-hidden />
          </div>
        )}
      </div>

      <div className='flex min-w-0 flex-1 flex-col'>
        <div className='flex items-center gap-1.5'>
          <span className='truncate font-semibold'>{booklist.name}</span>
          {!booklist.is_public && (
            <MdLockOutline className='h-3.5 w-3.5 shrink-0' aria-label={_('Private')} />
          )}
          {booklist.is_sticky && (
            <MdPushPin className='h-3.5 w-3.5 shrink-0' aria-label={_('Pinned')} />
          )}
        </div>
        {booklist.description ? (
          <p className='text-base-content/70 mt-0.5 line-clamp-2 text-sm'>{booklist.description}</p>
        ) : null}
        <div className='text-base-content/70 mt-auto flex flex-wrap items-center gap-x-2 pt-1 text-xs'>
          <span>{countLabel}</span>
          {owner ? <span className='truncate'>· {owner}</span> : null}
          {booklist.like_count > 0 ? <span>· ♥ {booklist.like_count}</span> : null}
        </div>
      </div>

      <MdChevronRight className='text-base-content/40 h-5 w-5 shrink-0 self-center' aria-hidden />
    </button>
  );
});

BooklistCard.displayName = 'BooklistCard';

export default BooklistCard;
