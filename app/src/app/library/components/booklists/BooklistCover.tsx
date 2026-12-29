'use client';

import React, { memo, useEffect, useState } from 'react';
import clsx from 'clsx';
import { MdMenuBook } from 'react-icons/md';
import { useResolvedCoverUrl } from '@/hooks/useResolvedCoverUrl';
import { resolveMyBooksCoverUrl } from '@/utils/bookConverter';
import type { MyBooksBooklistCover } from '@/services/mybooksService';

interface BooklistCoverProps {
  book: Pick<MyBooksBooklistCover, 'book_id' | 'title' | 'img' | 'thumb'>;
  className?: string;
  eager?: boolean;
  /** Prefer the 240x320 thumbnail (cards, e-ink grid, far side of the shelf). */
  preferThumb?: boolean;
  /** Hide the image from assistive tech when adjacent text already names it. */
  decorative?: boolean;
}

/**
 * Cover image for a booklist card. Reuses `resolveMyBooksCoverUrl` (proxy on
 * web, direct host on Tauri) and `useResolvedCoverUrl` (Tauri fetches remote
 * covers into a blob URL with the MyBooks cookies attached).
 */
const BooklistCover: React.FC<BooklistCoverProps> = memo(
  ({ book, className, eager, preferThumb = false, decorative = false }) => {
    const [candidateIndex, setCandidateIndex] = useState(0);
    const [failed, setFailed] = useState(false);

    const primary = book.img?.trim() ?? '';
    const thumb = book.thumb?.trim() ?? '';
    const ordered = preferThumb ? [thumb, primary] : [primary, thumb];
    const candidates = ordered.filter((value, index) => value && ordered.indexOf(value) === index);
    const candidatesKey = candidates.join('|');

    useEffect(() => {
      setCandidateIndex(0);
      setFailed(false);
    }, [book.book_id, candidatesKey]);

    const rawPath = candidates[candidateIndex] ?? null;
    const resolvedUrl = resolveMyBooksCoverUrl(rawPath);
    const url = useResolvedCoverUrl(resolvedUrl, book.title, String(book.book_id));

    return (
      <div
        aria-hidden={decorative || undefined}
        className={clsx(
          'bg-base-300 relative flex h-full w-full items-center justify-center overflow-hidden',
          className,
        )}
      >
        {url && !failed ? (
          <img
            src={url}
            alt={decorative ? '' : book.title}
            draggable={false}
            decoding='async'
            loading={eager ? 'eager' : 'lazy'}
            className='h-full w-full object-cover select-none'
            onError={() => {
              if (candidateIndex + 1 < candidates.length) setCandidateIndex(candidateIndex + 1);
              else setFailed(true);
            }}
          />
        ) : (
          <div
            aria-hidden={decorative || undefined}
            className='flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-center'
          >
            <MdMenuBook className='h-6 w-6 shrink-0' aria-hidden />
            <span className='line-clamp-3 text-[0.65rem] leading-tight break-words'>
              {book.title}
            </span>
          </div>
        )}
      </div>
    );
  },
);

BooklistCover.displayName = 'BooklistCover';

export default BooklistCover;
