'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from '@/hooks/useTranslation';
import { INDEX_LETTERS, type BooklistIndexGroup, type IndexLetter } from './booklistIndex';

const BUBBLE_HIDE_DELAY_MS = 600;
const PREVIEW_THROTTLE_MS = 100;

/** Geometry of the curved index rail (all values in CSS px at the design scale). */
const NAV_WIDTH = 36;
const PANEL_RIGHT = NAV_WIDTH - 1;
const PANEL_BASE_LEFT = 6;
const PANEL_CAP_RADIUS = 10;
const PANEL_OVERFLOW_LEFT = 24;
const DOT_BASE_X = 9;
const FOCUS_SIGMA = 2.2;
const FOCUS_MAX_BULGE = 18;
const FOCUS_MAX_SCALE = 0.38;
const FOCUS_MAX_PUSH = 1.6;
const DOT_SHIFT = FOCUS_MAX_BULGE + (NAV_WIDTH / 2 - DOT_BASE_X) * FOCUS_MAX_SCALE;
/** Pointer farther than this outside the rail's vertical range stops bending it. */
const FOCUS_OUTSIDE_FADE_PX = 140;
const FOCUS_EPSILON = 0.001;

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

const clampValue = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const focusWeightAtDistance = (distance: number): number =>
  Math.exp(-(distance * distance) / (2 * FOCUS_SIGMA * FOCUS_SIGMA));

/**
 * Right-side A–Z index bar for the 3D book flow shelf.
 *
 * The rail is a fisheye-style curved panel: its vertical focus follows the
 * global mouse Y coordinate (not only hovering the bar), and the letters near
 * the cursor glide left and scale up to form a smooth arc. Desktop hover shows
 * the floating bubble; press-and-drag scrubs with a throttled shelf preview;
 * release commits one jump. Keyboard users move focus with Arrow/Home/End
 * (which also commits) and activate letters with Enter.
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
  const [focusPosition, setFocusPosition] = useState<number | null>(null);
  const [railHeight, setRailHeight] = useState(500);

  const navRef = useRef<HTMLElement | null>(null);
  const focusPositionRef = useRef<number | null>(null);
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

  const setFocus = useCallback((next: number | null) => {
    const previous = focusPositionRef.current;
    if (previous === null && next === null) return;
    if (previous !== null && next !== null && Math.abs(previous - next) < 0.008) return;
    focusPositionRef.current = next;
    setFocusPosition(next);
  }, []);

  const focusFromClientY = useCallback((clientY: number): number | null => {
    const nav = navRef.current;
    if (!nav) return null;
    const rect = nav.getBoundingClientRect();
    if (!(rect.height > 0)) return null;
    const overshoot =
      clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
    if (overshoot > FOCUS_OUTSIDE_FADE_PX) return null;
    const ratio = clampValue((clientY - rect.top) / rect.height, 0, 1);
    return clampValue(ratio * INDEX_LETTERS.length - 0.5, 0, INDEX_LETTERS.length - 1);
  }, []);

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

  // Measure the actual rail height so the SVG arc matches its rendered box.
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const height = nav.getBoundingClientRect().height;
      if (height > 0) {
        setRailHeight((previous) => (Math.abs(previous - height) > 0.5 ? height : previous));
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    return () => observer.disconnect();
  }, []);

  // Track the global mouse Y so the arc follows the cursor even while it is
  // over the book covers, not just when hovering the index itself.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      if (activePointerRef.current) return;
      setFocus(focusFromClientY(event.clientY));
    };
    const onPointerOut = (event: PointerEvent) => {
      if (event.relatedTarget === null) setFocus(null);
    };
    const onBlur = () => setFocus(null);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerout', onPointerOut);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerout', onPointerOut);
      window.removeEventListener('blur', onBlur);
    };
  }, [focusFromClientY, setFocus]);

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
    setFocus(focusFromClientY(event.clientY));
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
    setFocus(focusFromClientY(event.clientY));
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
    // A mouse/pen cursor is still resting at the released position, so keep
    // the curve anchored there until it moves or leaves. Touch has no hover
    // cursor after release, so gently return the rail to flat.
    if (event.pointerType === 'touch' || cancelled) setFocus(null);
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
  const bubbleWeight =
    focusPosition !== null && bubbleIndex >= 0
      ? focusWeightAtDistance(bubbleIndex - focusPosition)
      : 0;
  const bubbleInlineEndMargin = 9 + bubbleWeight * (FOCUS_MAX_BULGE - 4);
  const liveText = bubbleLetter ? `${bubbleLetter} · ${bubbleCountLabel}` : '';

  const focusActive = focusPosition !== null;

  const { panelPath, railLinePath } = useMemo(() => {
    const height = Math.max(1, railHeight);
    const rowHeight = height / INDEX_LETTERS.length;
    const sigmaSquared = 2 * FOCUS_SIGMA * FOCUS_SIGMA;
    const offsetX = PANEL_OVERFLOW_LEFT;
    const weightAtY = (y: number): number => {
      if (focusPosition === null) return 0;
      const coordinate = y / rowHeight - 0.5;
      const distance = coordinate - focusPosition;
      return Math.exp(-(distance * distance) / sigmaSquared);
    };
    const leftEdgeAt = (y: number): number => PANEL_BASE_LEFT - DOT_SHIFT * weightAtY(y);

    const radius = Math.min(PANEL_CAP_RADIUS, height / 2);
    const right = PANEL_RIGHT + offsetX;
    const leftTop = leftEdgeAt(0) + offsetX;
    const leftBottom = leftEdgeAt(height) + offsetX;
    const step = Math.max(4, height / 96);
    const path: string[] = [];
    path.push(`M ${right.toFixed(2)} ${radius.toFixed(2)}`);
    path.push(`Q ${right.toFixed(2)} 0 ${(right - radius).toFixed(2)} 0`);
    path.push(`L ${(leftTop + radius).toFixed(2)} 0`);
    path.push(`Q ${leftTop.toFixed(2)} 0 ${leftTop.toFixed(2)} ${radius.toFixed(2)}`);
    for (let y = radius + step; y < height - radius; y += step) {
      path.push(`L ${(leftEdgeAt(y) + offsetX).toFixed(2)} ${y.toFixed(2)}`);
    }
    path.push(`L ${leftBottom.toFixed(2)} ${(height - radius).toFixed(2)}`);
    path.push(
      `Q ${leftBottom.toFixed(2)} ${height.toFixed(2)} ${(leftBottom + radius).toFixed(2)} ${height.toFixed(2)}`,
    );
    path.push(`L ${(right - radius).toFixed(2)} ${height.toFixed(2)}`);
    path.push(
      `Q ${right.toFixed(2)} ${height.toFixed(2)} ${right.toFixed(2)} ${(height - radius).toFixed(2)}`,
    );
    path.push('Z');

    const line: string[] = [];
    const lineStep = Math.max(3, height / 120);
    const startY = rowHeight / 2;
    const endY = height - rowHeight / 2;
    for (let y = startY; y <= endY + 0.01; y += lineStep) {
      const weight = weightAtY(y);
      const x = DOT_BASE_X + offsetX - DOT_SHIFT * weight;
      line.push(`${line.length === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`);
    }
    return { panelPath: path.join(' '), railLinePath: line.join(' ') };
  }, [focusPosition, railHeight]);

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
        className='booklist-alphabet-index pointer-events-auto relative flex w-9 flex-col select-none'
        style={{ height: 'min(100%, 500px)', touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishPointer(event, false)}
        onPointerCancel={(event) => finishPointer(event, true)}
      >
        <svg
          aria-hidden='true'
          className='pointer-events-none absolute top-0 z-0'
          style={{
            left: `${-PANEL_OVERFLOW_LEFT}px`,
            width: `${NAV_WIDTH + PANEL_OVERFLOW_LEFT}px`,
            height: '100%',
            overflow: 'visible',
          }}
        >
          <path
            d={panelPath}
            style={{
              fill: 'oklch(var(--b1) / 0.88)',
              filter: 'drop-shadow(0 8px 18px oklch(var(--bc) / 0.14))',
            }}
          />
          <path
            d={railLinePath}
            fill='none'
            style={{
              stroke: 'oklch(var(--bc) / 0.16)',
              strokeWidth: 1,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            }}
          />
        </svg>
        {INDEX_LETTERS.map((letter, letterIndex) => {
          const group = groupByLetter.get(letter);
          const count = group?.count ?? 0;
          const isActive = letter === activeLetter && count > 0;
          const isHovered = bubbleLetter === letter && count > 0;
          const weight = focusActive
            ? focusWeightAtDistance(letterIndex - (focusPosition ?? 0))
            : 0;
          const hasCurve = weight >= FOCUS_EPSILON;
          const isFocusHot = hasCurve && weight > 0.55 && count > 0;
          const bulge = FOCUS_MAX_BULGE * weight;
          const scale = 1 + FOCUS_MAX_SCALE * weight;
          const pushY =
            Math.sign(letterIndex - (focusPosition ?? letterIndex)) * FOCUS_MAX_PUSH * weight;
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
                'group relative z-10 flex min-h-0 w-full flex-1 items-center outline-none',
                count <= 0 ? 'cursor-default' : 'cursor-pointer',
              )}
            >
              <span
                data-index-inner='true'
                className='alphabet-index-item flex w-full items-center gap-[3px] ps-[7px] pe-[4px]'
                style={
                  hasCurve
                    ? {
                        transform: `translate3d(${(-bulge).toFixed(2)}px, ${pushY.toFixed(2)}px, 0) scale(${scale.toFixed(3)})`,
                        transformOrigin: 'center center',
                      }
                    : undefined
                }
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
                            : isFocusHot
                              ? 'bg-primary/70 h-[4px] w-[4px]'
                              : 'h-[3px] w-[3px] bg-base-content/35 group-hover:scale-125 group-hover:bg-base-content/60',
                    )}
                  />
                </span>
                <span
                  className={clsx(
                    'flex h-full max-h-[1.08rem] min-w-[1.08rem] flex-1 items-center justify-center rounded-full text-[0.64rem] leading-none tracking-tight transition-all duration-150',
                    count <= 0
                      ? 'text-base-content/20 font-medium'
                      : isActive
                        ? 'bg-primary/15 text-primary ring-primary/20 font-bold ring-1'
                        : isHovered
                          ? 'text-base-content font-semibold'
                          : isFocusHot
                            ? 'text-primary font-semibold'
                            : 'text-base-content/65 font-medium group-hover:text-base-content',
                  )}
                >
                  {letter}
                </span>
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
              marginInlineEnd: `${bubbleInlineEndMargin.toFixed(1)}px`,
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
          .alphabet-index-item {
            will-change: transform;
            transition:
              transform 130ms cubic-bezier(0.22, 0.61, 0.36, 1),
              opacity 130ms ease;
          }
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
            .alphabet-index-item {
              transition: none;
            }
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
