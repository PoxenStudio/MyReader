'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from '@/hooks/useTranslation';
import { INDEX_LETTERS, type BooklistIndexGroup, type IndexLetter } from './booklistIndex';

const BUBBLE_HIDE_DELAY_MS = 600;
const PREVIEW_THROTTLE_MS = 100;

export interface BooklistAlphabetIndexProps {
  groups: BooklistIndexGroup[];
  activeLetter: IndexLetter | null;
  /** True while background pages are still arriving (shown in the bubble). */
  loadingMore?: boolean;
  /** Final selection: click/tap release/keyboard. */
  onSelect: (letter: IndexLetter, group: BooklistIndexGroup) => void;
  /** Throttled drag preview while scrubbing the bar. */
  onPreview?: (letter: IndexLetter, group: BooklistIndexGroup) => void;
  className?: string;
}

interface ActivePointer {
  pointerId: number;
  letter: IndexLetter;
  /** Last letter under the pointer that actually has books. */
  lastValidLetter: IndexLetter;
}

/**
 * Right-side A–Z index bar for the 3D book flow shelf.
 *
 * Desktop hover shows the floating bubble; press-and-drag scrubs with a
 * throttled shelf preview; release commits one jump. Keyboard users move focus
 * with Arrow/Home/End (which also commits) and activate letters with Enter.
 */
const BooklistAlphabetIndex: React.FC<BooklistAlphabetIndexProps> = ({
  groups,
  activeLetter,
  loadingMore = false,
  onSelect,
  onPreview,
  className,
}) => {
  const _ = useTranslation();
  const [bubbleLetter, setBubbleLetter] = useState<IndexLetter | null>(null);

  const navRef = useRef<HTMLElement | null>(null);
  const buttonRefsRef = useRef<Map<IndexLetter, HTMLButtonElement>>(new Map());
  const activePointerRef = useRef<ActivePointer | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const previewTimerRef = useRef<number | null>(null);
  const previewLastAtRef = useRef(0);
  const previewPendingRef = useRef<IndexLetter | null>(null);

  const groupByLetter = useMemo(() => {
    const map = new Map<IndexLetter, BooklistIndexGroup>();
    for (const group of groups) map.set(group.letter, group);
    return map;
  }, [groups]);
  const groupByLetterRef = useRef(groupByLetter);
  groupByLetterRef.current = groupByLetter;
  const onPreviewRef = useRef(onPreview);
  onPreviewRef.current = onPreview;

  const cancelHideBubble = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const showBubble = useCallback(
    (letter: IndexLetter) => {
      cancelHideBubble();
      setBubbleLetter(letter);
    },
    [cancelHideBubble],
  );

  const scheduleHideBubble = useCallback(() => {
    cancelHideBubble();
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setBubbleLetter(null);
    }, BUBBLE_HIDE_DELAY_MS);
  }, [cancelHideBubble]);

  const cancelPendingPreview = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    previewPendingRef.current = null;
  }, []);

  const emitPreview = useCallback((letter: IndexLetter) => {
    if (!onPreviewRef.current) return;
    const group = groupByLetterRef.current.get(letter);
    if (!group || group.count <= 0) return;
    const now = Date.now();
    const elapsed = now - previewLastAtRef.current;
    if (elapsed >= PREVIEW_THROTTLE_MS) {
      previewLastAtRef.current = now;
      previewPendingRef.current = null;
      onPreviewRef.current(letter, group);
      return;
    }
    previewPendingRef.current = letter;
    if (previewTimerRef.current === null) {
      previewTimerRef.current = window.setTimeout(
        () => {
          previewTimerRef.current = null;
          const pending = previewPendingRef.current;
          previewPendingRef.current = null;
          if (!pending) return;
          const fresh = groupByLetterRef.current.get(pending);
          if (fresh && fresh.count > 0) {
            previewLastAtRef.current = Date.now();
            onPreviewRef.current?.(pending, fresh);
          }
        },
        Math.max(16, PREVIEW_THROTTLE_MS - elapsed),
      );
    }
  }, []);

  useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
      if (previewTimerRef.current !== null) window.clearTimeout(previewTimerRef.current);
    };
  }, []);

  const commit = useCallback(
    (letter: IndexLetter, group: BooklistIndexGroup) => {
      if (group.count <= 0) return;
      cancelPendingPreview();
      showBubble(letter);
      onSelect(letter, group);
      scheduleHideBubble();
    },
    [cancelPendingPreview, onSelect, scheduleHideBubble, showBubble],
  );

  const letterFromTarget = (target: EventTarget | null): IndexLetter | null => {
    const element = target as HTMLElement | null;
    const raw = element?.closest?.('[data-index-letter]')?.getAttribute('data-index-letter');
    if (!raw) return null;
    return (INDEX_LETTERS as readonly string[]).includes(raw) ? (raw as IndexLetter) : null;
  };

  const letterFromPoint = (clientY: number): IndexLetter | null => {
    const nav = navRef.current;
    if (!nav) return null;
    const rect = nav.getBoundingClientRect();
    if (!(rect.height > 0)) return null;
    if (clientY < rect.top || clientY > rect.bottom) return null;
    const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    const index = Math.min(INDEX_LETTERS.length - 1, Math.floor(ratio * INDEX_LETTERS.length));
    return INDEX_LETTERS[index] ?? null;
  };

  const resolvePointerLetter = (event: React.PointerEvent<HTMLElement>): IndexLetter | null =>
    letterFromTarget(event.target) ??
    letterFromPoint(event.clientY) ??
    activePointerRef.current?.letter ??
    null;

  const handlePointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // Ignore additional fingers while another pointer is scrubbing the bar.
    if (activePointerRef.current) return;
    const letter = resolvePointerLetter(event);
    if (!letter) return;
    const group = groupByLetter.get(letter);
    if (!group || group.count <= 0) return;
    event.stopPropagation();
    activePointerRef.current = {
      pointerId: event.pointerId,
      letter,
      lastValidLetter: letter,
    };
    cancelPendingPreview();
    previewLastAtRef.current = 0;
    showBubble(letter);
    try {
      navRef.current?.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort (missing in jsdom / older engines).
    }
    // Touch/pen users expect the shelf to preview as soon as they press;
    // mouse users only preview once they actually drag across letters.
    if (event.pointerType !== 'mouse') emitPreview(letter);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const active = activePointerRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const letter = resolvePointerLetter(event);
    if (!letter || letter === active.letter) return;
    active.letter = letter;
    showBubble(letter);
    const group = groupByLetter.get(letter);
    if (group && group.count > 0) {
      active.lastValidLetter = letter;
      emitPreview(letter);
    }
  };

  const finishPointer = (event: React.PointerEvent<HTMLElement>, cancelled: boolean) => {
    const active = activePointerRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    activePointerRef.current = null;
    try {
      navRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore: capture may not have been acquired.
    }
    cancelPendingPreview();
    if (!cancelled) {
      const rawLetter = letterFromTarget(event.target) ?? letterFromPoint(event.clientY);
      const rawGroup = rawLetter ? groupByLetter.get(rawLetter) : undefined;
      const fallbackLetter = active.lastValidLetter;
      const fallbackGroup = groupByLetter.get(fallbackLetter);
      if (rawLetter && rawGroup && rawGroup.count > 0) {
        showBubble(rawLetter);
        onSelect(rawLetter, rawGroup);
      } else if (fallbackGroup && fallbackGroup.count > 0) {
        showBubble(fallbackLetter);
        onSelect(fallbackLetter, fallbackGroup);
      }
    }
    scheduleHideBubble();
  };

  const focusEnabledLetter = (from: IndexLetter, direction: -1 | 1 | 'home' | 'end') => {
    const enabled = INDEX_LETTERS.filter((letter) => (groupByLetter.get(letter)?.count ?? 0) > 0);
    if (enabled.length === 0) return;
    let next: IndexLetter;
    if (direction === 'home') {
      next = enabled[0]!;
    } else if (direction === 'end') {
      next = enabled[enabled.length - 1]!;
    } else {
      const position = enabled.indexOf(from);
      const base = position === -1 ? (direction > 0 ? -1 : enabled.length) : position;
      next = enabled[Math.min(enabled.length - 1, Math.max(0, base + direction))]!;
    }
    buttonRefsRef.current.get(next)?.focus();
    const group = groupByLetter.get(next);
    if (group) commit(next, group);
  };

  const focusedLetter = useMemo<IndexLetter>(() => {
    if (activeLetter && (groupByLetter.get(activeLetter)?.count ?? 0) > 0) return activeLetter;
    const first = INDEX_LETTERS.find((letter) => (groupByLetter.get(letter)?.count ?? 0) > 0);
    return first ?? 'A';
  }, [activeLetter, groupByLetter]);

  const bubbleGroup = bubbleLetter ? groupByLetter.get(bubbleLetter) : undefined;
  const bubbleCount = bubbleGroup?.count ?? 0;
  const bubbleCountLabel = `${bubbleCount} ${bubbleCount === 1 ? _('book') : _('books')}`;
  const bubbleIndex = bubbleLetter ? INDEX_LETTERS.indexOf(bubbleLetter) : -1;
  const bubbleTopPercent =
    bubbleIndex >= 0 ? ((bubbleIndex + 0.5) / INDEX_LETTERS.length) * 100 : 0;
  const liveText = bubbleLetter ? `${bubbleLetter} · ${bubbleCountLabel}` : '';

  return (
    <div
      className={clsx(
        'pointer-events-none absolute inset-y-1 end-0 z-20 flex items-center pe-1 sm:pe-2',
        className,
      )}
    >
      <nav
        ref={navRef}
        aria-label={_('Alphabet index')}
        data-shelf-nodrag
        className='booklist-alphabet-index bg-base-100/75 ring-base-200/60 pointer-events-auto relative flex w-9 flex-col rounded-full shadow-lg ring-1 backdrop-blur-md select-none'
        style={{ height: 'min(100%, 468px)', touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishPointer(event, false)}
        onPointerCancel={(event) => finishPointer(event, true)}
      >
        <span
          aria-hidden='true'
          className='pointer-events-none absolute start-[9px] top-2 bottom-2 w-px'
          style={{
            background:
              'linear-gradient(to bottom, transparent, oklch(var(--bc) / 0.2) 10%, oklch(var(--bc) / 0.2) 90%, transparent)',
          }}
        />
        {INDEX_LETTERS.map((letter) => {
          const group = groupByLetter.get(letter);
          const count = group?.count ?? 0;
          const isActive = letter === activeLetter && count > 0;
          const isHovered = bubbleLetter === letter && count > 0;
          const label =
            count > 0
              ? `${letter} · ${count} ${count === 1 ? _('book') : _('books')}`
              : `${letter} · ${_('No books')}`;
          return (
            <button
              key={letter}
              ref={(element) => {
                if (element) buttonRefsRef.current.set(letter, element);
                else buttonRefsRef.current.delete(letter);
              }}
              type='button'
              data-index-letter={letter}
              disabled={count <= 0}
              tabIndex={letter === focusedLetter ? 0 : -1}
              aria-label={label}
              aria-current={isActive ? 'true' : undefined}
              onPointerEnter={(event) => {
                if (event.pointerType && event.pointerType !== 'mouse') return;
                if (count <= 0 || activePointerRef.current) return;
                showBubble(letter);
              }}
              onPointerLeave={(event) => {
                if (event.pointerType && event.pointerType !== 'mouse') return;
                if (activePointerRef.current) return;
                scheduleHideBubble();
              }}
              onClick={(event) => {
                // Pointer activation is committed on pointerup; detail === 0
                // means keyboard / assistive-technology activation.
                if (event.detail !== 0) return;
                if (group) commit(letter, group);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'ArrowDown' ||
                  event.key === 'ArrowUp' ||
                  event.key === 'Home' ||
                  event.key === 'End'
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  focusEnabledLetter(
                    letter,
                    event.key === 'ArrowDown'
                      ? 1
                      : event.key === 'ArrowUp'
                        ? -1
                        : event.key === 'Home'
                          ? 'home'
                          : 'end',
                  );
                } else if (event.key === 'Escape') {
                  scheduleHideBubble();
                }
              }}
              className={clsx(
                'group relative flex min-h-0 w-full flex-1 items-center gap-[3px] ps-[7px] pe-[5px] outline-none',
                count <= 0 ? 'cursor-default' : 'cursor-pointer',
              )}
            >
              <span
                aria-hidden='true'
                className='relative z-10 flex h-2 w-1 shrink-0 items-center justify-center'
              >
                <span
                  className={clsx(
                    'block rounded-full transition-all duration-150',
                    count <= 0
                      ? 'h-[2px] w-[2px] bg-base-content/10'
                      : isActive
                        ? 'bg-primary ring-primary/15 h-[5px] w-[5px] ring-4'
                        : isHovered
                          ? 'h-[4px] w-[4px] bg-base-content/60'
                          : 'h-[3px] w-[3px] bg-base-content/35 group-hover:scale-125 group-hover:bg-base-content/60',
                  )}
                />
              </span>
              <span
                className={clsx(
                  'flex h-full max-h-[1.05rem] min-w-[1.05rem] flex-1 items-center justify-center rounded-full text-[0.62rem] leading-none tracking-tight transition-all duration-150',
                  count <= 0
                    ? 'text-base-content/20 font-medium'
                    : isActive
                      ? 'bg-primary/15 text-primary ring-primary/20 font-bold ring-1'
                      : isHovered
                        ? 'text-base-content font-semibold'
                        : 'text-base-content/65 font-medium group-hover:text-base-content',
                )}
              >
                {letter}
              </span>
            </button>
          );
        })}
        {bubbleLetter && bubbleGroup ? (
          <div
            data-testid='alphabet-index-bubble'
            aria-hidden='true'
            className='alphabet-index-bubble border-base-200/70 bg-base-100/95 text-base-content pointer-events-none absolute z-30 w-max max-w-[min(14rem,calc(100vw-4.5rem))] overflow-hidden rounded-2xl border shadow-2xl backdrop-blur-md'
            style={{
              insetInlineEnd: '100%',
              marginInlineEnd: '0.55rem',
              top: `clamp(62px, ${bubbleTopPercent.toFixed(2)}%, calc(100% - 62px))`,
              transform: 'translateY(-50%)',
            }}
          >
            <span
              aria-hidden='true'
              className='bg-primary absolute start-3 top-3 bottom-3 w-[3px] rounded-full'
            />
            <div className='flex flex-col gap-1 py-2.5 ps-7 pe-3.5'>
              <div className='flex items-baseline gap-1.5'>
                <span className='text-primary text-[1.35rem] leading-none font-bold tracking-tight'>
                  {bubbleLetter}
                </span>
                <span className='text-base-content/55 text-[0.68rem] leading-none font-medium'>
                  {bubbleCountLabel}
                </span>
              </div>
              {bubbleGroup.titles.length > 0 ? (
                <div className='flex max-w-[11.5rem] flex-col gap-0.5'>
                  {bubbleGroup.titles.slice(0, 2).map((title, index) => (
                    <div
                      key={`${index}-${title}`}
                      className='text-base-content/80 truncate text-[0.68rem] leading-snug'
                    >
                      《{title}》
                    </div>
                  ))}
                </div>
              ) : null}
              {loadingMore ? (
                <div className='text-base-content/50 flex items-center gap-1 text-[0.62rem] leading-snug'>
                  <span className='loading loading-spinner loading-xs' aria-hidden />
                  {_('Loading...')}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        <style jsx>{`
          .alphabet-index-bubble {
            animation: booklist-bubble-in 140ms ease-out;
          }
          @keyframes booklist-bubble-in {
            from {
              opacity: 0;
              transform: translateY(-50%) scale(0.96);
            }
            to {
              opacity: 1;
              transform: translateY(-50%) scale(1);
            }
          }
          @media (prefers-reduced-motion: reduce) {
            .alphabet-index-bubble {
              animation: none;
            }
          }
        `}</style>
      </nav>
      <div className='sr-only' aria-live='polite'>
        {liveText}
      </div>
    </div>
  );
};

export default BooklistAlphabetIndex;
