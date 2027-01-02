'use client';

import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { MdMenuBook } from 'react-icons/md';
import { useResolvedCoverUrlState } from '@/hooks/useResolvedCoverUrl';
import { resolveMyBooksCoverUrl } from '@/utils/bookConverter';
import type { MyBooksBooklistCover } from '@/services/mybooksService';
import { rememberCoverAspectRatio } from './bookCoverAspect';

interface BooklistCoverProps {
  book: Pick<MyBooksBooklistCover, 'book_id' | 'title' | 'img' | 'thumb'>;
  className?: string;
  eager?: boolean;
  /** Prefer the 240x320 thumbnail (cards, e-ink grid). Keep this prop static per instance. */
  preferThumb?: boolean;
  /** Hide the image from assistive tech when adjacent text already names it. */
  decorative?: boolean;
  /**
   * How the image fits its box. `contain` keeps the complete cover visible
   * (used by the flow shelf, where the box itself adopts the cover ratio);
   * `cover` fills the box for fixed aspect-ratio thumbnails.
   */
  fit?: 'contain' | 'cover';
  /** Reports the decoded image's natural dimensions for aspect-aware layouts. */
  onNaturalSize?: (width: number, height: number, sourcePath: string) => void;
}

/**
 * Cover image for a booklist card. Reuses `resolveMyBooksCoverUrl` (proxy on
 * web, direct host on Tauri) and `useResolvedCoverUrl` (Tauri fetches remote
 * covers into a blob URL with the MyBooks cookies attached).
 */
const BooklistCover: React.FC<BooklistCoverProps> = memo(
  ({
    book,
    className,
    eager,
    preferThumb = false,
    decorative = false,
    fit = 'contain',
    onNaturalSize,
  }) => {
    const primary = book.img?.trim() ?? '';
    const thumb = book.thumb?.trim() ?? '';
    const ordered = preferThumb ? [thumb, primary] : [primary, thumb];
    const candidates = ordered.filter((value, index) => value && ordered.indexOf(value) === index);
    const candidatesKey = `${book.book_id}|${candidates.join('|')}`;

    const [selection, setSelection] = useState(() => ({
      key: candidatesKey,
      index: 0,
      failed: false,
    }));
    const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const onNaturalSizeRef = useRef(onNaturalSize);
    onNaturalSizeRef.current = onNaturalSize;

    // Reset candidate state during render when the book or candidate list
    // changes so we never paint a frame with state from the previous one.
    const current =
      selection.key === candidatesKey ? selection : { key: candidatesKey, index: 0, failed: false };
    const rawPath = candidates[current.index] ?? null;
    const resolvedUrl = resolveMyBooksCoverUrl(rawPath);
    const resolved = useResolvedCoverUrlState(resolvedUrl, book.title, String(book.book_id));
    const url = current.failed || resolved.failed ? null : resolved.url;
    const hasSource = rawPath !== null;
    const hasFallback = current.index + 1 < candidates.length;

    const reportNaturalSize = useCallback((img: HTMLImageElement, sourcePath: string | null) => {
      const { naturalWidth, naturalHeight } = img;
      if (naturalWidth <= 0 || naturalHeight <= 0) return;
      if (sourcePath) rememberCoverAspectRatio(sourcePath, naturalWidth, naturalHeight);
      onNaturalSizeRef.current?.(naturalWidth, naturalHeight, sourcePath ?? '');
    }, []);

    const advanceCandidate = useCallback(() => {
      setSelection((prev) => {
        const base =
          prev.key === candidatesKey ? prev : { key: candidatesKey, index: 0, failed: false };
        if (base.index + 1 < candidates.length) {
          return { key: candidatesKey, index: base.index + 1, failed: false };
        }
        return { key: candidatesKey, index: base.index, failed: true };
      });
    }, [candidates.length, candidatesKey]);

    useEffect(() => {
      if (resolved.failed && hasFallback) {
        advanceCandidate();
      }
    }, [advanceCandidate, hasFallback, resolved.failed]);

    // Cached/hydrated images can finish before React's onLoad is attached.
    useEffect(() => {
      const img = imgRef.current;
      if (!url || !img || !img.complete || img.naturalWidth === 0) return;
      const absoluteUrl =
        typeof window !== 'undefined' ? new URL(url, window.location.href).href : url;
      if (img.currentSrc === absoluteUrl || img.src === absoluteUrl) {
        setLoadedUrl(url);
        reportNaturalSize(img, rawPath);
      }
    }, [rawPath, reportNaturalSize, url]);

    // While a remote cover URL is resolving (or a fallback candidate is about
    // to be tried), show only the neutral surface instead of flashing the
    // placeholder icon/title. The placeholder is reserved for a real failure.
    const showPlaceholder =
      !url && (!hasSource || current.failed || (resolved.failed && !hasFallback));
    const loaded = !!url && loadedUrl === url;

    return (
      <div
        aria-hidden={decorative || undefined}
        className={clsx(
          'bg-base-300 relative flex h-full w-full items-center justify-center overflow-hidden',
          className,
        )}
      >
        {url ? (
          <img
            ref={imgRef}
            src={url}
            alt={decorative ? '' : book.title}
            draggable={false}
            decoding='async'
            loading={eager ? 'eager' : 'lazy'}
            className={clsx(
              'h-full w-full select-none transition-opacity duration-150 motion-reduce:transition-none',
              fit === 'contain' ? 'object-contain' : 'object-cover',
              loaded ? 'opacity-100' : 'opacity-0',
            )}
            onLoad={(event) => {
              setLoadedUrl(url);
              reportNaturalSize(event.currentTarget, rawPath);
            }}
            onError={advanceCandidate}
          />
        ) : showPlaceholder ? (
          <div
            aria-hidden={decorative || undefined}
            className='flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-center'
          >
            <MdMenuBook className='h-6 w-6 shrink-0' aria-hidden />
            <span className='line-clamp-3 text-[0.65rem] leading-tight break-words'>
              {book.title}
            </span>
          </div>
        ) : null}
      </div>
    );
  },
);

BooklistCover.displayName = 'BooklistCover';

export default BooklistCover;
