'use client';

import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import clsx from 'clsx';
import { impactFeedback } from '@tauri-apps/plugin-haptics';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { booklistSfx } from '@/services/booklistSfx';
import type { MyBooksBooklistCover } from '@/services/mybooksService';
import BooklistCover from './BooklistCover';
import {
  clamp,
  clampPosition,
  computeBookSizeForRatio,
  computeShelfTransforms,
  computeShelfMetrics,
  isSettled,
  nearestIndex,
  snapTarget,
  stepSpring,
  visibleIndices,
  wheelDeltaToBooks,
  type ShelfBookSize,
  type ShelfMetrics,
} from './flowShelfMath';
import { peekCoverAspectRatio, rememberCoverAspectRatio } from './bookCoverAspect';

export interface BookFlowShelfGoToOptions {
  /** Open the target book's back face once the shelf has settled on it. */
  flipOnArrive?: boolean;
  /** Skip intermediate positions (no spring travel, ticks or prefetch storm). */
  fast?: boolean;
  /** Suppress sounds/haptics (used while scrubbing the alphabet index). */
  silent?: boolean;
  /** Play a landing sound/haptic even when the shelf is already on the target. */
  feedback?: boolean;
}

export interface BookFlowShelfHandle {
  goTo: (index: number, options?: BookFlowShelfGoToOptions) => void;
  /** Index-bar style jump: spring for nearby books, direct landing for long jumps. */
  jumpTo: (
    index: number,
    options?: Pick<BookFlowShelfGoToOptions, 'flipOnArrive' | 'feedback'>,
  ) => void;
  next: () => void;
  prev: () => void;
  toggleFlip: () => void;
  getActiveIndex: () => number;
  /** Move keyboard focus back to the shelf stage. */
  focus: () => void;
}

export interface ShelfBackRenderOptions {
  flipped: boolean;
  /** True when the centered cover is too small for the full metadata layout. */
  compact: boolean;
  /** False while the back face is hidden; controls must not be tabbable then. */
  interactive: boolean;
}

export interface BookFlowShelfProps {
  books: MyBooksBooklistCover[];
  initialIndex?: number;
  onActiveChange?: (index: number) => void;
  /** Fires as soon as a tap/search asks to open a book N stops away (index) or
   * when that intent is dropped (null), so metadata prefetch can start early. */
  onFlipIntent?: (index: number | null) => void;
  renderBack: (
    book: MyBooksBooklistCover,
    index: number,
    options: ShelfBackRenderOptions,
  ) => React.ReactNode;
  className?: string;
}

interface MotionState {
  position: number;
  velocity: number;
  target: number;
  lastFrameTime: number | null;
  snapAnnounced: boolean;
  /** Pointer is down on the stage (may still be an unmoved tap). */
  pointerActive: boolean;
  /** Pointer actually crossed the drag threshold. */
  dragging: boolean;
  pointerId: number | null;
  pointerX: number;
  pointerStartX: number;
  pointerStartY: number;
  dragStartPosition: number;
  dragStartTime: number;
  dragLastX: number;
  dragLastTime: number;
  dragVelocity: number;
  moved: boolean;
  downBookIndex: number | null;
  wheelSnapTimer: number | null;
}

const DRAG_THRESHOLD_PX = 6;
const TAP_MAX_MS = 500;
const WHEEL_SNAP_MS = 140;
const DRAG_VELOCITY_IDLE_MS = 80;
const COMPACT_BOOK_WIDTH = 160;
const COMPACT_BOOK_HEIGHT = 240;
const WHEEL_LINE_PX = 40;
const WHEEL_PAGE_PX = 300;
/** Jumps farther than this land directly instead of springing across. */
const FAST_JUMP_DISTANCE = 3;

const prefersReducedMotion = (): boolean => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
};

const BookFlowShelf = forwardRef<BookFlowShelfHandle, BookFlowShelfProps>(
  ({ books, initialIndex = 0, onActiveChange, onFlipIntent, renderBack, className }, ref) => {
    const _ = useTranslation();
    const { appService } = useEnv();
    const hapticsAvailableRef = useRef(!!appService?.hasHaptics);
    hapticsAvailableRef.current = !!appService?.hasHaptics;

    const startIndex = Math.max(0, Math.min(books.length - 1, Math.round(initialIndex)));
    const initialMetrics = useMemo(() => computeShelfMetrics(1024, 560), []);
    const [metrics, setMetrics] = useState<ShelfMetrics>(initialMetrics);
    const [ready, setReady] = useState(false);
    const [activeIndex, setActiveIndex] = useState(startIndex);
    const [flippedId, setFlippedId] = useState<number | null>(null);
    const [range, setRange] = useState<[number, number]>(() =>
      visibleIndices(startIndex, initialMetrics.radius, books.length),
    );
    const [coverRatios, setCoverRatios] = useState<ReadonlyMap<number, number>>(() => new Map());

    const stageRef = useRef<HTMLDivElement | null>(null);
    const booksRef = useRef(books);
    const countRef = useRef(books.length);
    const metricsRef = useRef(initialMetrics);
    const bookSizes = useMemo<ShelfBookSize[]>(() => {
      return books.map((book) => {
        const ratio =
          coverRatios.get(book.book_id) ??
          peekCoverAspectRatio(book.img) ??
          peekCoverAspectRatio(book.thumb);
        return computeBookSizeForRatio(ratio, metrics);
      });
    }, [books, coverRatios, metrics]);
    const bookSizesRef = useRef(bookSizes);
    bookSizesRef.current = bookSizes;
    const rangeRef = useRef<[number, number]>(range);
    const activeRef = useRef(startIndex);
    const flippedIdRef = useRef<number | null>(null);
    const pendingFlipRef = useRef<{ index: number; bookId: number } | null>(null);
    const onActiveChangeRef = useRef(onActiveChange);
    const onFlipIntentRef = useRef(onFlipIntent);
    const bookElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
    const bookRefCallbacksRef = useRef<Map<number, (el: HTMLDivElement | null) => void>>(new Map());
    const lastStyleRef = useRef<
      Map<number, { transform: string; opacity: string; zIndex: string; pointerEvents: string }>
    >(new Map());
    const rafRef = useRef<number | null>(null);
    const frameRef = useRef<((time: number) => void) | null>(null);
    const motionRef = useRef<MotionState>({
      position: startIndex,
      velocity: 0,
      target: startIndex,
      lastFrameTime: null,
      snapAnnounced: true,
      pointerActive: false,
      dragging: false,
      pointerId: null,
      pointerX: 0,
      pointerStartX: 0,
      pointerStartY: 0,
      dragStartPosition: startIndex,
      dragStartTime: 0,
      dragLastX: 0,
      dragLastTime: 0,
      dragVelocity: 0,
      moved: false,
      downBookIndex: null,
      wheelSnapTimer: null,
    });

    booksRef.current = books;
    countRef.current = books.length;
    rangeRef.current = range;
    onActiveChangeRef.current = onActiveChange;
    onFlipIntentRef.current = onFlipIntent;

    const triggerHaptic = useCallback(() => {
      if (!hapticsAvailableRef.current || typeof navigator === 'undefined') return;
      try {
        void impactFeedback('light').catch(() => {});
      } catch {
        // Haptics are best-effort; never let them break the shelf.
      }
    }, []);

    const scheduleFrame = useCallback(() => {
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame((time) => {
        frameRef.current?.(time);
      });
    }, []);

    const clearWheelTimer = useCallback((motion: MotionState) => {
      if (motion.wheelSnapTimer !== null) {
        window.clearTimeout(motion.wheelSnapTimer);
        motion.wheelSnapTimer = null;
      }
    }, []);

    const clearFlipped = useCallback(() => {
      const current = flippedIdRef.current;
      if (current === null) return;
      flippedIdRef.current = null;
      setFlippedId(null);
    }, []);

    const clearPendingFlip = useCallback(() => {
      if (pendingFlipRef.current === null) return;
      pendingFlipRef.current = null;
      onFlipIntentRef.current?.(null);
    }, []);

    const armPendingFlip = useCallback((index: number) => {
      const book = booksRef.current[index];
      if (!book) return;
      pendingFlipRef.current = { index, bookId: book.book_id };
      onFlipIntentRef.current?.(index);
    }, []);

    const applyFlipped = useCallback(
      (bookId: number | null, options?: { silent?: boolean; haptic?: boolean }) => {
        if (flippedIdRef.current === bookId) return;
        flippedIdRef.current = bookId;
        setFlippedId(bookId);
        if (options?.silent) return;
        booklistSfx.unlock();
        booklistSfx.playFlip();
        if (options?.haptic !== false) triggerHaptic();
      },
      [triggerHaptic],
    );

    const openBookFlip = useCallback(
      (index: number, options?: { silent?: boolean; haptic?: boolean }) => {
        const book = booksRef.current[index];
        if (!book) return;
        applyFlipped(book.book_id, options);
      },
      [applyFlipped],
    );

    const applyPosition = useCallback((position: number) => {
      const metricsNow = metricsRef.current;
      const booksNow = booksRef.current;
      const sizesNow = bookSizesRef.current;
      const [start, end] = rangeRef.current;
      const transforms = computeShelfTransforms(position, sizesNow, metricsNow, start, end);
      for (let index = start; index <= end; index++) {
        const book = booksNow[index];
        if (!book) continue;
        const el = bookElsRef.current.get(book.book_id);
        if (!el) continue;
        const t = transforms[index - start];
        if (!t) continue;
        const next = {
          transform: `translate3d(${t.x.toFixed(2)}px, ${t.y.toFixed(2)}px, ${t.z.toFixed(2)}px) rotateY(${t.rotateY.toFixed(2)}deg) scale(${t.scale.toFixed(4)})`,
          opacity: t.opacity.toFixed(3),
          zIndex: String(t.zIndex),
          pointerEvents: t.opacity < 0.05 ? 'none' : '',
        };
        const last = lastStyleRef.current.get(book.book_id);
        if (
          last &&
          last.transform === next.transform &&
          last.opacity === next.opacity &&
          last.zIndex === next.zIndex &&
          last.pointerEvents === next.pointerEvents
        ) {
          continue;
        }
        if (!last || last.transform !== next.transform) el.style.transform = next.transform;
        if (!last || last.opacity !== next.opacity) el.style.opacity = next.opacity;
        if (!last || last.zIndex !== next.zIndex) el.style.zIndex = next.zIndex;
        if (!last || last.pointerEvents !== next.pointerEvents) {
          el.style.pointerEvents = next.pointerEvents;
        }
        lastStyleRef.current.set(book.book_id, next);
      }
    }, []);

    const syncActive = useCallback(
      (position: number, options?: { silent?: boolean; speed?: number }) => {
        const count = countRef.current;
        if (count <= 0) return;
        const index = nearestIndex(position, count);
        if (index === activeRef.current) return;
        activeRef.current = index;
        setActiveIndex(index);
        clearFlipped();
        const nextRange = visibleIndices(index, metricsRef.current.radius, count);
        if (nextRange[0] !== rangeRef.current[0] || nextRange[1] !== rangeRef.current[1]) {
          rangeRef.current = nextRange;
          setRange(nextRange);
        }
        onActiveChangeRef.current?.(index);
        if (!options?.silent) {
          const speed = options?.speed ?? Math.abs(motionRef.current.velocity);
          booklistSfx.playTick(clamp(speed / 5, 0.35, 1));
        }
      },
      [clearFlipped],
    );

    const applyPositionRef = useRef(applyPosition);
    const syncActiveRef = useRef(syncActive);
    const clearFlippedRef = useRef(clearFlipped);
    const clearPendingFlipRef = useRef(clearPendingFlip);
    const openBookFlipRef = useRef(openBookFlip);
    applyPositionRef.current = applyPosition;
    syncActiveRef.current = syncActive;
    clearFlippedRef.current = clearFlipped;
    clearPendingFlipRef.current = clearPendingFlip;
    openBookFlipRef.current = openBookFlip;

    // rAF driver: spring physics while settling, direct pointer mapping while dragging.
    useEffect(() => {
      frameRef.current = (time: number) => {
        rafRef.current = null;
        const motion = motionRef.current;
        const count = countRef.current;
        if (count <= 0) return;
        const metricsNow = metricsRef.current;
        const dt =
          motion.lastFrameTime === null
            ? 1 / 60
            : Math.min(Math.max((time - motion.lastFrameTime) / 1000, 0), 1 / 30);
        motion.lastFrameTime = time;

        if (motion.dragging) {
          const raw =
            motion.dragStartPosition - (motion.pointerX - motion.pointerStartX) / metricsNow.gap;
          motion.position = clampPosition(raw, count);
          motion.velocity = 0;
          motion.target = nearestIndex(motion.position, count);
          syncActiveRef.current(motion.position, { speed: Math.abs(motion.dragVelocity) });
          applyPositionRef.current(motion.position);
          scheduleFrame();
          return;
        }

        const next = stepSpring(
          { position: motion.position, velocity: motion.velocity },
          motion.target,
          dt,
        );
        motion.position = next.position;
        motion.velocity = next.velocity;
        syncActiveRef.current(motion.position);
        applyPositionRef.current(motion.position);

        if (isSettled(motion.position, motion.target, motion.velocity)) {
          motion.position = motion.target;
          motion.velocity = 0;
          applyPositionRef.current(motion.position);
          if (!motion.snapAnnounced) {
            motion.snapAnnounced = true;
            booklistSfx.playSnap();
            triggerHaptic();
          }
          const pending = pendingFlipRef.current;
          if (pending !== null && pending.index === motion.target) {
            const pendingBook = booksRef.current[pending.index];
            if (pendingBook && pendingBook.book_id === pending.bookId) {
              pendingFlipRef.current = null;
              onFlipIntentRef.current?.(null);
              openBookFlipRef.current(pending.index);
            } else {
              clearPendingFlipRef.current();
            }
          }
          return;
        }
        scheduleFrame();
      };
      return () => {
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        frameRef.current = null;
      };
    }, [scheduleFrame, triggerHaptic]);

    // Measure + keep the metrics in sync with the stage size.
    useLayoutEffect(() => {
      const stage = stageRef.current;
      if (!stage) return;
      const measure = () => {
        const rect = stage.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const next = computeShelfMetrics(rect.width, rect.height);
          const prev = metricsRef.current;
          const changed =
            next.bookWidth !== prev.bookWidth ||
            next.bookHeight !== prev.bookHeight ||
            next.thickness !== prev.thickness ||
            next.gap !== prev.gap ||
            next.perspective !== prev.perspective ||
            next.radius !== prev.radius ||
            next.stageWidth !== prev.stageWidth ||
            next.stageHeight !== prev.stageHeight;
          if (changed) {
            metricsRef.current = next;
            setMetrics(next);
            const count = countRef.current;
            if (count > 0) {
              const nextRange = visibleIndices(
                nearestIndex(motionRef.current.position, count),
                next.radius,
                count,
              );
              if (nextRange[0] !== rangeRef.current[0] || nextRange[1] !== rangeRef.current[1]) {
                rangeRef.current = nextRange;
                setRange(nextRange);
              }
            }
          }
        }
        setReady(true);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(stage);
      return () => observer.disconnect();
    }, []);

    // Any re-render (new books, new range, new metrics) must re-apply the
    // imperative transforms to freshly mounted nodes.
    useLayoutEffect(() => {
      applyPositionRef.current(motionRef.current.position);
    });

    // Wheel → continuous position, then snap once the wheel goes quiet.
    useEffect(() => {
      const stage = stageRef.current;
      if (!stage) return;
      const onWheel = (event: WheelEvent) => {
        const count = countRef.current;
        if (count <= 1) return;
        // Leave Ctrl/Cmd+wheel (browser zoom) and trackpad pinch alone.
        if (event.ctrlKey || event.metaKey) return;
        const motion = motionRef.current;
        if (motion.dragging) return;
        event.preventDefault();
        const dominant =
          Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        const unit =
          event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
        const deltaPixels = dominant * unit;
        if (!deltaPixels) return;
        // A wheel gesture takes over from any running spring; cancel the
        // frame so it cannot announce a snap in the middle of scrolling.
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        const deltaBooks = wheelDeltaToBooks(deltaPixels);
        const next = clampPosition(motion.position + deltaBooks, count);
        if (Math.abs(next - motion.position) < 0.0005) return;
        motion.position = next;
        motion.velocity = 0;
        motion.target = next;
        motion.snapAnnounced = false;
        motion.lastFrameTime = null;
        clearPendingFlipRef.current();
        if (flippedIdRef.current !== null) {
          clearFlippedRef.current();
          booklistSfx.playFlip();
        }
        syncActiveRef.current(next, { speed: Math.abs(deltaBooks) * 6 });
        applyPositionRef.current(next);
        clearWheelTimer(motion);
        motion.wheelSnapTimer = window.setTimeout(() => {
          motion.wheelSnapTimer = null;
          const target = snapTarget(motion.position, 0, countRef.current);
          if (prefersReducedMotion()) {
            motion.position = target;
            motion.target = target;
            motion.velocity = 0;
            syncActiveRef.current(target);
            applyPositionRef.current(target);
            if (!motion.snapAnnounced) {
              motion.snapAnnounced = true;
              booklistSfx.playSnap();
            }
            return;
          }
          if (Math.abs(motion.position - target) < 0.0005) {
            motion.position = target;
            motion.target = target;
            applyPositionRef.current(target);
            if (!motion.snapAnnounced) {
              motion.snapAnnounced = true;
              booklistSfx.playSnap();
            }
            return;
          }
          motion.target = target;
          motion.snapAnnounced = false;
          motion.lastFrameTime = null;
          scheduleFrame();
        }, WHEEL_SNAP_MS);
      };
      stage.addEventListener('wheel', onWheel, { passive: false });
      return () => stage.removeEventListener('wheel', onWheel);
    }, [clearWheelTimer, scheduleFrame]);

    useEffect(() => {
      return () => {
        clearWheelTimer(motionRef.current);
      };
    }, [clearWheelTimer]);

    // If the books array grows/shrinks, clamp the shelf and keep React state
    // (active index, rendered range, transforms) in sync with the new bounds.
    useEffect(() => {
      const motion = motionRef.current;
      const count = books.length;
      if (count <= 0) {
        motion.position = 0;
        motion.target = 0;
        motion.velocity = 0;
        motion.snapAnnounced = true;
        activeRef.current = 0;
        setActiveIndex(0);
        clearFlippedRef.current();
        clearPendingFlipRef.current();
        if (rangeRef.current[0] !== 0 || rangeRef.current[1] !== -1) {
          rangeRef.current = [0, -1];
          setRange([0, -1]);
        }
        return;
      }
      const max = count - 1;
      const hadPosition = motion.position;
      motion.position = clamp(motion.position, 0, max);
      motion.target = clamp(motion.target, 0, max);
      if (motion.position !== hadPosition) motion.velocity = 0;
      const nextActive = nearestIndex(motion.position, count);
      if (nextActive !== activeRef.current) {
        activeRef.current = nextActive;
        setActiveIndex(nextActive);
        clearFlippedRef.current();
        onActiveChangeRef.current?.(nextActive);
      }
      const nextRange = visibleIndices(activeRef.current, metricsRef.current.radius, count);
      if (nextRange[0] !== rangeRef.current[0] || nextRange[1] !== rangeRef.current[1]) {
        rangeRef.current = nextRange;
        setRange(nextRange);
      }
      applyPositionRef.current(motion.position);
    }, [books.length]);

    // A reorder/replacement can move the book we promised to open; follow the
    // same book to its new index instead of dropping the pending flip.
    useEffect(() => {
      const pending = pendingFlipRef.current;
      if (!pending) return;
      const sameSlot = books[pending.index];
      if (sameSlot && sameSlot.book_id === pending.bookId) return;
      const movedIndex = books.findIndex((book) => book.book_id === pending.bookId);
      if (movedIndex >= 0) {
        const motion = motionRef.current;
        if (motion.target === pending.index) motion.target = movedIndex;
        pendingFlipRef.current = { index: movedIndex, bookId: pending.bookId };
      } else {
        clearPendingFlipRef.current();
      }
    }, [books]);

    const setBookEl = useCallback((bookId: number, el: HTMLDivElement | null) => {
      if (el) {
        bookElsRef.current.set(bookId, el);
      } else {
        bookElsRef.current.delete(bookId);
        lastStyleRef.current.delete(bookId);
      }
    }, []);

    // Stable per-book ref callback so re-renders don't detach/reattach every
    // book and wipe the lastStyleRef cache.
    const getBookRef = useCallback(
      (bookId: number) => {
        let callback = bookRefCallbacksRef.current.get(bookId);
        if (!callback) {
          callback = (el: HTMLDivElement | null) => setBookEl(bookId, el);
          bookRefCallbacksRef.current.set(bookId, callback);
        }
        return callback;
      },
      [setBookEl],
    );

    const goToInternal = useCallback(
      (index: number, options?: BookFlowShelfGoToOptions) => {
        const count = countRef.current;
        if (count <= 0) return;
        const motion = motionRef.current;
        const target = clamp(Math.round(index), 0, count - 1);
        clearWheelTimer(motion);
        motion.dragging = false;
        motion.pointerActive = false;
        motion.pointerId = null;
        // A new navigation supersedes any earlier "flip when you arrive".
        clearPendingFlip();
        const alreadyThere =
          Math.abs(motion.position - target) < 0.0005 &&
          Math.abs(motion.velocity) < 0.02 &&
          motion.target === target;
        if (!alreadyThere) {
          clearFlippedRef.current();
        }
        if (alreadyThere) {
          if (options?.flipOnArrive) {
            onFlipIntentRef.current?.(target);
            onFlipIntentRef.current?.(null);
            openBookFlip(target);
          } else if (options?.feedback && !options.silent) {
            booklistSfx.playFastFlip();
            triggerHaptic();
          }
          return;
        }
        if (options?.fast) {
          if (rafRef.current !== null) {
            window.cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
          }
          motion.position = target;
          motion.velocity = 0;
          motion.target = target;
          motion.snapAnnounced = true;
          motion.lastFrameTime = null;
          syncActiveRef.current(target, { silent: true });
          applyPositionRef.current(target);
          if (!options.silent) {
            booklistSfx.playFastFlip();
            triggerHaptic();
          }
          if (options.flipOnArrive) {
            onFlipIntentRef.current?.(target);
            onFlipIntentRef.current?.(null);
            // Keep the slow cover-flip sound audible (the fast riffle already
            // played above); skip the duplicate haptic pulse.
            openBookFlip(target, { silent: options.silent, haptic: false });
          }
          return;
        }
        if (options?.flipOnArrive) {
          armPendingFlip(target);
        }
        if (prefersReducedMotion()) {
          motion.position = target;
          motion.velocity = 0;
          motion.target = target;
          motion.snapAnnounced = true;
          syncActiveRef.current(target, { silent: options?.silent });
          applyPositionRef.current(target);
          if (options?.flipOnArrive) {
            clearPendingFlip();
            openBookFlip(target, { silent: options?.silent });
          } else if (options?.feedback && !options?.silent) {
            booklistSfx.playFastFlip();
            triggerHaptic();
          }
          return;
        }
        motion.target = target;
        motion.snapAnnounced = false;
        motion.lastFrameTime = null;
        scheduleFrame();
      },
      [
        armPendingFlip,
        clearPendingFlip,
        clearWheelTimer,
        openBookFlip,
        scheduleFrame,
        triggerHaptic,
      ],
    );

    const toggleFlipInternal = useCallback(() => {
      const count = countRef.current;
      if (count <= 0) return;
      const motion = motionRef.current;
      if (motion.dragging) return;
      const index = nearestIndex(motion.position, count);
      const targetIndex = clamp(Math.round(motion.target), 0, count - 1);
      // Ignore flips while a spring is still heading to a different book;
      // otherwise clicking/Entering before the first frame flips the old cover.
      if (targetIndex !== index || Math.abs(motion.position - index) > 0.08) return;
      const book = booksRef.current[index];
      if (!book) return;
      const next = flippedIdRef.current === book.book_id ? null : book.book_id;
      if (next === null) clearPendingFlip();
      applyFlipped(next);
    }, [applyFlipped, clearPendingFlip]);

    useImperativeHandle(
      ref,
      () => ({
        goTo: (index: number, options?: BookFlowShelfGoToOptions) => goToInternal(index, options),
        jumpTo: (
          index: number,
          options?: Pick<BookFlowShelfGoToOptions, 'flipOnArrive' | 'feedback'>,
        ) => {
          const count = countRef.current;
          if (count <= 0) return;
          const target = clamp(Math.round(index), 0, count - 1);
          const fast = Math.abs(target - motionRef.current.position) > FAST_JUMP_DISTANCE;
          goToInternal(target, { ...options, fast });
        },
        next: () => {
          const count = countRef.current;
          if (count <= 0) return;
          const motion = motionRef.current;
          const base = motion.dragging
            ? nearestIndex(motion.position, count)
            : Math.round(motion.target);
          goToInternal(base + 1);
        },
        prev: () => {
          const count = countRef.current;
          if (count <= 0) return;
          const motion = motionRef.current;
          const base = motion.dragging
            ? nearestIndex(motion.position, count)
            : Math.round(motion.target);
          goToInternal(base - 1);
        },
        toggleFlip: toggleFlipInternal,
        getActiveIndex: () => nearestIndex(motionRef.current.position, countRef.current),
        focus: () => {
          try {
            stageRef.current?.focus({ preventScroll: true });
          } catch {
            stageRef.current?.focus();
          }
        },
      }),
      [goToInternal, toggleFlipInternal],
    );

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('button, a, input, [data-shelf-nodrag]')) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const motion = motionRef.current;
      if (motion.pointerActive) return;
      booklistSfx.unlock();
      try {
        event.currentTarget.focus({ preventScroll: true });
      } catch {
        // Focus options aren't supported in every environment.
      }
      motion.pointerActive = true;
      motion.pointerId = event.pointerId;
      motion.pointerX = event.clientX;
      motion.pointerStartX = event.clientX;
      motion.pointerStartY = event.clientY;
      motion.dragLastX = event.clientX;
      motion.dragStartTime = performance.now();
      motion.dragLastTime = motion.dragStartTime;
      motion.dragVelocity = 0;
      motion.moved = false;
      const bookEl = target.closest('[data-book-index]') as HTMLElement | null;
      const rawIndex = bookEl?.dataset['bookIndex'];
      motion.downBookIndex = rawIndex !== undefined ? Number(rawIndex) : null;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture isn't available in every environment (e.g. jsdom).
      }
    };

    const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
      const motion = motionRef.current;
      if (!motion.pointerActive || event.pointerId !== motion.pointerId) return;
      const now = performance.now();
      motion.pointerX = event.clientX;
      const dx = event.clientX - motion.pointerStartX;
      const dy = event.clientY - motion.pointerStartY;
      if (!motion.moved && (Math.abs(dx) > DRAG_THRESHOLD_PX || Math.abs(dy) > DRAG_THRESHOLD_PX)) {
        motion.moved = true;
      }
      if (!motion.dragging) {
        if (Math.abs(dx) <= DRAG_THRESHOLD_PX) return;
        // Start the drag from wherever the (possibly still settling) shelf
        // currently is, so pressing and holding never freezes a spring.
        motion.dragging = true;
        clearWheelTimer(motion);
        motion.dragStartPosition = motion.position;
        motion.pointerStartX = event.clientX;
        motion.dragLastX = event.clientX;
        motion.dragLastTime = now;
        motion.dragVelocity = 0;
        motion.velocity = 0;
        clearPendingFlipRef.current();
        clearFlippedRef.current();
        scheduleFrame();
        return;
      }
      const dt = (now - motion.dragLastTime) / 1000;
      if (dt > 0.001) {
        const instant = -(event.clientX - motion.dragLastX) / dt / metricsRef.current.gap;
        motion.dragVelocity = motion.dragVelocity * 0.65 + instant * 0.35;
      }
      motion.dragLastX = event.clientX;
      motion.dragLastTime = now;
    };

    const finishDrag = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const motion = motionRef.current;
      if (!motion.pointerActive || event.pointerId !== motion.pointerId) return;
      motion.pointerActive = false;
      const wasDragging = motion.dragging;
      motion.dragging = false;
      motion.pointerId = null;
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore: capture may not have been acquired.
      }
      const count = countRef.current;
      if (count <= 0) return;
      const now = performance.now();
      const elapsed = now - motion.dragStartTime;
      const wasTap = !cancelled && !motion.moved && elapsed < TAP_MAX_MS;

      if (!wasDragging) {
        if (cancelled) return;
        if (wasTap) {
          const index = motion.downBookIndex;
          const active = nearestIndex(motion.position, count);
          if (index === null) {
            // A tap on empty stage cancels any pending flip but leaves an
            // in-flight navigation alone.
            clearPendingFlipRef.current();
          } else if (index !== active) {
            goToInternal(index, { flipOnArrive: true });
          } else if (isSettled(motion.position, active, motion.velocity)) {
            toggleFlipInternal();
          }
        }
        // A tap on the stage while a spring/wheel snap is in flight leaves
        // that navigation alone; it only acts once settled.
        return;
      }

      if (prefersReducedMotion()) {
        motion.position = snapTarget(motion.position, 0, count);
        motion.target = motion.position;
        motion.velocity = 0;
        motion.snapAnnounced = true;
        syncActiveRef.current(motion.position);
        applyPositionRef.current(motion.position);
        return;
      }
      const idleMs = now - motion.dragLastTime;
      const velocity =
        cancelled || idleMs > DRAG_VELOCITY_IDLE_MS ? 0 : clamp(motion.dragVelocity, -12, 12);
      motion.target = snapTarget(motion.position, velocity, count);
      motion.velocity = velocity;
      motion.snapAnnounced = false;
      motion.lastFrameTime = null;
      scheduleFrame();
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
      // Escape closes a flipped cover even when focus is inside its back-face
      // controls (e.g. the Read Now button).
      if (event.key === 'Escape') {
        event.preventDefault();
        clearPendingFlipRef.current();
        if (flippedIdRef.current !== null) clearFlipped();
        return;
      }
      // Let focused descendants (e.g. the back-face Read button) handle their
      // own keys instead of flipping the book underneath them.
      if (event.target !== event.currentTarget) return;
      const count = countRef.current;
      if (count <= 0) return;
      const motion = motionRef.current;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        if (motion.dragging) return;
        booklistSfx.unlock();
        const base = Math.round(motion.target);
        goToInternal(event.key === 'ArrowLeft' ? base - 1 : base + 1);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggleFlipInternal();
      }
    };

    const handleCoverNaturalSize = useCallback(
      (bookId: number, width: number, height: number, sourcePath: string) => {
        if (width <= 0 || height <= 0) return;
        const ratio = width / height;
        if (!Number.isFinite(ratio) || ratio <= 0) return;
        if (sourcePath) rememberCoverAspectRatio(sourcePath, width, height);
        setCoverRatios((prev) => {
          const existing = prev.get(bookId);
          if (existing !== undefined && Math.abs(existing - ratio) < 0.0005) return prev;
          const next = new Map(prev);
          next.set(bookId, ratio);
          return next;
        });
      },
      [],
    );

    const renderedBooks = useMemo(() => {
      const items: { book: MyBooksBooklistCover; index: number }[] = [];
      for (let index = range[0]; index <= range[1]; index++) {
        const book = books[index];
        if (book) items.push({ book, index });
      }
      return items;
    }, [books, range]);

    const activeBook = books[activeIndex];
    const stageStyle = {
      perspective: `${metrics.perspective}px`,
      '--bf-h': `${metrics.bookHeight}px`,
    } as React.CSSProperties;

    return (
      <div
        ref={stageRef}
        dir='ltr'
        className={clsx(
          'bookflow-stage relative flex h-full w-full items-center justify-center overflow-hidden outline-none',
          className,
        )}
        style={stageStyle}
        tabIndex={0}
        role='region'
        aria-roledescription={_('Book Flow Shelf')}
        aria-label={_('Book Flow Shelf')}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishDrag(event, false)}
        onPointerCancel={(event) => finishDrag(event, true)}
        onLostPointerCapture={(event) => finishDrag(event, true)}
      >
        <div className='bookflow-floor' aria-hidden />
        <div className={clsx('bookflow-track', !ready && 'opacity-0')}>
          {renderedBooks.map(({ book, index }) => {
            const flipped = flippedId === book.book_id;
            const size = bookSizes[index] ?? bookSizes[bookSizes.length - 1];
            const width = size?.width ?? metrics.bookWidth;
            const height = size?.height ?? metrics.bookHeight;
            const thickness = size?.thickness ?? metrics.thickness;
            const compactBack = width < COMPACT_BOOK_WIDTH || height < COMPACT_BOOK_HEIGHT;
            return (
              <div
                key={book.book_id}
                data-book-index={index}
                ref={getBookRef(book.book_id)}
                className={clsx('bookflow-book', index === activeIndex && 'is-active')}
                style={
                  {
                    width: `${width}px`,
                    height: `${height}px`,
                    marginLeft: `${-width / 2}px`,
                    marginTop: `${-height / 2}px`,
                    '--bf-t': `${thickness}px`,
                  } as React.CSSProperties
                }
              >
                <div className='bookflow-book-shadow' aria-hidden />
                <div className={clsx('bookflow-flip', flipped && 'is-flipped')}>
                  <div className='bookflow-face bookflow-front'>
                    <BooklistCover
                      book={book}
                      eager
                      decorative
                      fit='contain'
                      className='bookflow-cover'
                      onNaturalSize={(naturalWidth, naturalHeight, sourcePath) =>
                        handleCoverNaturalSize(
                          book.book_id,
                          naturalWidth,
                          naturalHeight,
                          sourcePath,
                        )
                      }
                    />
                  </div>
                  <div
                    className='bookflow-face bookflow-back'
                    aria-hidden={!flipped}
                    inert={!flipped}
                  >
                    {renderBack(book, index, {
                      flipped,
                      compact: compactBack,
                      interactive: flipped,
                    })}
                  </div>
                  <div className='bookflow-edge bookflow-spine' aria-hidden />
                  <div className='bookflow-edge bookflow-pages' aria-hidden />
                </div>
              </div>
            );
          })}
        </div>
        <div className='sr-only' aria-live='polite'>
          {activeBook ? activeBook.title : ''}
        </div>

        <style jsx>{`
          .bookflow-stage {
            background-color: oklch(var(--b2));
            background-image: radial-gradient(oklch(var(--bc) / 0.13) 1px, transparent 1.3px);
            background-size: 18px 18px;
            user-select: none;
            -webkit-user-select: none;
            touch-action: pan-y;
            cursor: grab;
          }
          .bookflow-stage:active {
            cursor: grabbing;
          }
          .bookflow-stage:focus-visible {
            outline: none;
            box-shadow: inset 0 0 0 2px oklch(var(--bc) / 0.18);
          }
          .bookflow-floor {
            position: absolute;
            left: 50%;
            top: calc(50% + var(--bf-h) * 0.5);
            width: min(76%, 720px);
            height: 76px;
            transform: translate(-50%, -50%);
            background: radial-gradient(
              ellipse at center,
              rgba(0, 0, 0, 0.22) 0%,
              rgba(0, 0, 0, 0.11) 36%,
              rgba(0, 0, 0, 0) 72%
            );
            pointer-events: none;
            transition: opacity 300ms ease;
          }
          .bookflow-track {
            position: absolute;
            inset: 0;
            transform-style: preserve-3d;
            -webkit-transform-style: preserve-3d;
            transition: opacity 220ms ease;
            /* Side books sit at negative Z behind this full-stage plane.
               Chromium hit-tests the z=0 transparent track above them, so
               without this the stage itself receives side-book taps. */
            pointer-events: none;
          }
          .bookflow-book {
            position: absolute;
            left: 50%;
            top: 50%;
            transform-style: preserve-3d;
            -webkit-transform-style: preserve-3d;
            transform-origin: center center;
            will-change: transform;
            backface-visibility: visible;
            pointer-events: auto;
          }
          .bookflow-book-shadow {
            position: absolute;
            left: 4%;
            right: 4%;
            bottom: -7%;
            height: 20%;
            border-radius: 50%;
            background: radial-gradient(
              ellipse at center,
              rgba(0, 0, 0, 0.42) 0%,
              rgba(0, 0, 0, 0.2) 42%,
              rgba(0, 0, 0, 0) 74%
            );
            transform: translateZ(calc(var(--bf-t) * -0.65));
            pointer-events: none;
          }
          .bookflow-book.is-active .bookflow-book-shadow {
            background: radial-gradient(
              ellipse at center,
              rgba(0, 0, 0, 0.5) 0%,
              rgba(0, 0, 0, 0.22) 45%,
              rgba(0, 0, 0, 0) 76%
            );
          }
          .bookflow-flip {
            position: relative;
            width: 100%;
            height: 100%;
            transform-style: preserve-3d;
            -webkit-transform-style: preserve-3d;
            transition: transform 480ms cubic-bezier(0.2, 0.78, 0.26, 1);
          }
          .bookflow-flip.is-flipped {
            transform: rotateY(180deg);
          }
          .bookflow-face {
            position: absolute;
            inset: 0;
            backface-visibility: hidden;
            -webkit-backface-visibility: hidden;
            overflow: hidden;
            border-radius: 2px 6px 6px 2px;
          }
          .bookflow-front {
            transform: translateZ(calc(var(--bf-t) / 2));
            background-color: oklch(var(--b3));
            box-shadow:
              0 22px 34px -16px rgba(0, 0, 0, 0.58),
              0 8px 14px -8px rgba(0, 0, 0, 0.32),
              0 2px 5px rgba(0, 0, 0, 0.24),
              inset 7px 0 12px -8px rgba(0, 0, 0, 0.55),
              inset 0 0 0 1px rgba(255, 255, 255, 0.07);
          }
          .bookflow-front :global(.bookflow-cover) {
            border-radius: 0;
          }
          .bookflow-front::after {
            content: '';
            position: absolute;
            inset: 0;
            background: linear-gradient(
              90deg,
              rgba(0, 0, 0, 0.24) 0%,
              rgba(0, 0, 0, 0) 7%,
              rgba(255, 255, 255, 0.06) 82%,
              rgba(255, 255, 255, 0.14) 100%
            );
            pointer-events: none;
          }
          .bookflow-back {
            transform: rotateY(180deg) translateZ(calc(var(--bf-t) / 2));
            /* After the 180° flip the spine edge sits on the right; the back
               face's own rotation cancels the flip, so square that side here. */
            border-radius: 6px 2px 2px 6px;
            background-color: oklch(var(--b1));
            color: oklch(var(--bc));
            box-shadow:
              0 22px 34px -16px rgba(0, 0, 0, 0.58),
              0 8px 14px -8px rgba(0, 0, 0, 0.32),
              inset 0 0 0 1px oklch(var(--bc) / 0.12),
              inset -7px 0 12px -8px rgba(0, 0, 0, 0.35);
          }
          .bookflow-back[aria-hidden='true'] {
            pointer-events: none;
          }
          .bookflow-edge {
            position: absolute;
            top: 0;
            height: 100%;
            pointer-events: none;
            backface-visibility: hidden;
            -webkit-backface-visibility: hidden;
          }
          .bookflow-spine {
            left: 0;
            width: var(--bf-t);
            transform-origin: 0 50%;
            transform: translateZ(calc(var(--bf-t) * -0.5)) rotateY(-90deg);
            background-color: oklch(var(--b3));
            background-color: color-mix(
              in oklab,
              oklch(var(--b3)) 42%,
              oklch(var(--bc)) 58%
            );
            background-image: linear-gradient(
              90deg,
              rgba(0, 0, 0, 0.5) 0%,
              rgba(255, 255, 255, 0.22) 24%,
              rgba(255, 255, 255, 0.07) 42%,
              rgba(0, 0, 0, 0.32) 74%,
              rgba(0, 0, 0, 0.5) 100%
            );
            border-radius: 2px 0 0 2px;
            overflow: hidden;
            box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.05);
          }
          .bookflow-spine::before,
          .bookflow-spine::after {
            content: '';
            position: absolute;
            left: 0;
            right: 0;
            height: 12px;
            background: linear-gradient(
              180deg,
              rgba(255, 255, 255, 0.22) 0,
              rgba(255, 255, 255, 0.22) 2px,
              rgba(0, 0, 0, 0.5) 2px,
              rgba(0, 0, 0, 0.5) 5px,
              rgba(0, 0, 0, 0) 5px
            );
          }
          .bookflow-spine::before {
            top: 14%;
          }
          .bookflow-spine::after {
            bottom: 14%;
            transform: scaleY(-1);
          }
          .bookflow-pages {
            right: 0;
            top: 3px;
            width: var(--bf-t);
            height: calc(100% - 6px);
            transform-origin: 100% 50%;
            transform: translateZ(calc(var(--bf-t) * -0.5)) rotateY(90deg);
            background: repeating-linear-gradient(
              90deg,
              oklch(var(--b1)) 0px,
              oklch(var(--b1)) 1px,
              oklch(var(--bc) / 0.22) 1.5px,
              oklch(var(--b2)) 2.5px
            );
            border-radius: 0 2px 2px 0;
            box-shadow: inset 1px 0 3px rgba(0, 0, 0, 0.22);
          }
          .bookflow-book.is-active .bookflow-front {
            box-shadow:
              0 28px 46px -16px rgba(0, 0, 0, 0.6),
              0 10px 18px -8px rgba(0, 0, 0, 0.34),
              0 3px 6px rgba(0, 0, 0, 0.24),
              inset 7px 0 12px -8px rgba(0, 0, 0, 0.55),
              inset 0 0 0 1px rgba(255, 255, 255, 0.09);
          }
          @media (max-width: 640px) {
            .bookflow-stage {
              background-size: 14px 14px;
            }
          }
          @media (prefers-reduced-motion: reduce) {
            .bookflow-flip {
              transition: none;
            }
            .bookflow-floor,
            .bookflow-track {
              transition: none;
            }
          }
          :global(html[data-eink='true']) .bookflow-stage {
            background-image: none;
          }
          :global(html[data-eink='true']) .bookflow-front,
          :global(html[data-eink='true']) .bookflow-back {
            box-shadow: none;
          }
          :global(html[data-eink='true']) .bookflow-book-shadow {
            display: none;
          }
          :global(html[data-eink='true']) .bookflow-spine::before,
          :global(html[data-eink='true']) .bookflow-spine::after {
            display: none;
          }
        `}</style>
      </div>
    );
  },
);

BookFlowShelf.displayName = 'BookFlowShelf';

export default memo(BookFlowShelf);
