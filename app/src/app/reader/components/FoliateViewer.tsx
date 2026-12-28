import clsx from 'clsx';
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import { convertBlobUrlToDataUrl, BookDoc, getDirection } from '@/libs/document';
import { BOOK_IDS_SEPARATOR } from '@/services/constants';
import { BookConfig, PageInfo, ProgressSource } from '@/types/book';
import { FoliateView, wrappedFoliateView } from '@/types/view';
import { Insets } from '@/types/misc';
import { useEnv } from '@/context/EnvContext';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomFontStore } from '@/store/customFontStore';
import { useParallelViewStore } from '@/store/parallelViewStore';
import { useMouseEvent, useTouchEvent, useOpenMediaEvent } from '../hooks/useIframeEvents';
import { useCapturedTurn, applyPageTurnAttributes } from '../hooks/useCapturedTurn';
import { useBrightnessGesture } from '../hooks/useBrightnessGesture';
import BrightnessOverlay from './BrightnessOverlay';
import { usePagination, viewPagination } from '../hooks/usePagination';
import { useFoliateEvents } from '../hooks/useFoliateEvents';
import { useProgressAutoSave } from '../hooks/useProgressAutoSave';
import { useBackgroundTexture } from '@/hooks/useBackgroundTexture';
import { useAutoFocus } from '@/hooks/useAutoFocus';
import { useTranslation } from '@/hooks/useTranslation';
import { useEinkMode } from '@/hooks/useEinkMode';
import { useWebDAVSync } from '../hooks/useWebDAVSync';
import { useNativeSync } from '../hooks/useNativeSync';
import { useMyBooksSyncReady } from '../hooks/useMyBooksSyncReady';
import {
  buildRawAnchorForRange,
  isCfiWithinRange,
  resetLocationCaches,
  resolveRawAnchorToCfi,
  sectionFractionOf,
} from '@/services/mybooks/rawLocation';
import { userRelocateSource } from '../utils/progressSource';
import {
  applyFixedlayoutStyles,
  applyImageStyle,
  applyMediaCursorStyle,
  applyScrollbarStyle,
  applyScrollModeClass,
  applyThemeModeClass,
  applyTranslationStyle,
  getStyles,
  getThemeCode,
  keepTextAlignment,
  transformStylesheet,
} from '@/utils/style';
import { applyScrollableStyle, applyTableTouchScroll } from '@/utils/scrollable';
import { mountAdditionalFonts, mountCustomFont } from '@/styles/fonts';
import { layoutWarichu, relayoutWarichu } from '@/utils/warichu';
import { refreshSectionGlosses } from '@/app/reader/utils/wordlensSection';
import { applyWordWiseDoc, hideWordWiseSections } from '@/app/reader/utils/wordwise';
import { KNOWN_WORDS_CHANGED } from '@/services/wordlens/knownWords';
import { getBookDirFromLanguage, getBookDirFromWritingMode, getBookHash } from '@/utils/book';
import { getIndexFromCfi } from '@/utils/cfi';
import { useUICSS } from '@/hooks/useUICSS';
import {
  handleKeydown,
  handleKeyup,
  handlePointerDown,
  handleMousedown,
  handleMouseup,
  handleMousemove,
  handleAuxclick,
  handleClick,
  handleClickCapture,
  handleWheel,
  handleTouchStart,
  handleTouchMove,
  handleTouchEnd,
  handleTouchCancel,
} from '../utils/iframeEventHandlers';
import { getMaxInlineSize } from '@/utils/config';
import { getDirFromUILanguage } from '@/utils/rtl';
import { isTauriAppPlatform } from '@/services/environment';
import { transformBookContent } from '@/libs/bookContentTransform';
import { consumeTtsNavigation, isPreviewSettle, relocateTargetOf } from '@/services/tts/ttsContent';
import { lockScreenOrientation, setTextSelectionSuppressed } from '@/utils/bridge';
import { useTextTranslation } from '../hooks/useTextTranslation';
import { manageSyntaxHighlighting } from '@/utils/highlightjs';
import { getViewInsets } from '@/utils/insets';
import { footerReservesBand } from '../utils/footerBand';
import { handleA11yNavigation } from '@/utils/a11y';
import { isCJKLang } from '@/utils/lang';
import { getLocale } from '@/utils/misc';
import { isMetered } from '@/utils/network';
import { eventDispatcher } from '@/utils/event';
import { isFontType } from '@/utils/font';
import { getScrollGapAttr } from '@/utils/webtoon';
import { useMiddleClickAutoscroll } from '../hooks/useMiddleClickAutoscroll';
import { useAutoScroll } from '../hooks/useAutoScroll';
import { useAutoScrollSpeedGesture } from '../hooks/useAutoScrollSpeedGesture';
import { ParagraphControl } from './paragraph';
import AutoscrollIndicator from './AutoscrollIndicator';
import AutoScrollControl from './AutoScrollControl';
import AutoScrollSpeedOverlay from './AutoScrollSpeedOverlay';
import Spinner from '@/components/Spinner';
import ImageViewer from './ImageViewer';
import TableViewer from './TableViewer';
import { getDrawingDockClearance } from '../utils/drawingDock';

declare global {
  interface Window {
    eval(script: string): void;
  }
}

const FoliateViewer: React.FC<{
  bookKey: string;
  bookDoc: BookDoc;
  config: BookConfig;
  gridInsets: Insets;
  contentInsets: Insets;
}> = ({ bookKey, bookDoc, config, gridInsets, contentInsets: insets }) => {
  const _ = useTranslation();
  const searchParams = useSearchParams();
  const { appService, envConfig } = useEnv();
  const { themeCode, isDarkMode } = useThemeStore();
  const { settings } = useSettingsStore();
  const { loadFont, loadCustomFonts, getLoadedFonts, getAvailableFonts } = useCustomFontStore();
  // Per-field selectors — see store/readerProgressStore.ts header for the
  // "destructure-subscribes-the-whole-store" rationale.
  const getView = useReaderStore((s) => s.getView);
  const setFoliateView = useReaderStore((s) => s.setView);
  const setViewInited = useReaderStore((s) => s.setViewInited);
  const setProgress = useReaderStore((s) => s.setProgress);
  const setProgressPageInfo = useReaderStore((s) => s.setProgressPageInfo);
  const setPreviewMode = useReaderStore((s) => s.setPreviewMode);
  const getViewState = useReaderStore((s) => s.getViewState);
  const getProgress = useReaderStore((s) => s.getProgress);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const setViewSettings = useReaderStore((s) => s.setViewSettings);
  const getParallels = useParallelViewStore((s) => s.getParallels);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const { applyBackgroundTexture } = useBackgroundTexture();
  const { applyEinkMode } = useEinkMode();
  const { registerBrightnessListeners, overlayVisible, overlayLevel } =
    useBrightnessGesture(bookKey);
  const bookData = getBookData(bookKey);
  const viewState = getViewState(bookKey);
  const viewSettings = getViewSettings(bookKey);
  // Raw anchors only exist for MyBooks sync; parsing/normalizing every section
  // for readers who are not logged in is pure overhead. Event handlers are
  // registered once per view (useFoliateEvents depends on [view]), so they
  // must read this through a ref instead of a captured render value.
  const isSyncReady = useMyBooksSyncReady();
  const syncReadyRef = useRef(isSyncReady);
  useEffect(() => {
    syncReadyRef.current = isSyncReady;
  }, [isSyncReady]);

  const viewRef = useRef<FoliateView | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isViewCreated = useRef(false);
  const disposedRef = useRef(false);
  const initialRestoreDoneRef = useRef(false);
  const programmaticNavigationRef = useRef(false);
  const doubleClickDisabled = useRef(!!viewSettings?.disableDoubleClick);
  const [toastMessage, setToastMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const navSpinnerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scrollMargins, setScrollMargins] = useState({ top: 0, bottom: 0 });
  const docLoaded = useRef(false);
  const rendererRelocateReasonRef = useRef<string | undefined>(undefined);
  // Set when a navigation-ish renderer relocate arrives before the rAF commit;
  // an anchor commit that swallowed it may then drop a leftover TTS guard.
  const sawNavRelocateRef = useRef(false);
  // A preview seek's page flip settles with a debounced 'container-scroll'
  // relocate after the immediate (consumed) navigation one; swallow that
  // settle too, or the preview position becomes real progress.
  const pendingPreviewSettleRef = useRef<{ at: number } | null>(null);

  // The book document outlives this view: bookDataStore keeps it for the next
  // open, so listeners left on its transformTarget would keep the closed view,
  // its iframes and their listeners alive, one more set per open (#6710).
  const removeTransformListenersRef = useRef<(() => void) | null>(null);
  const unmountedRef = useRef(false);

  const autoScroll = useAutoScroll(bookKey, viewRef);
  const { registerSpeedListeners, overlayVisible: speedOverlayVisible } =
    useAutoScrollSpeedGesture(autoScroll);

  // A pending anti-flash timer must not fire setNavigating on an unmounted component.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      removeTransformListenersRef.current?.();
      removeTransformListenersRef.current = null;
      if (navSpinnerTimerRef.current) clearTimeout(navSpinnerTimerRef.current);
    };
  }, []);

  useAutoFocus<HTMLDivElement>({ ref: containerRef });

  useEffect(() => {
    const timer = setTimeout(() => setToastMessage(''), 2000);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  useUICSS(bookKey);

  // Iframe input events do not bubble out, so docRelocateHandler is the
  // primary source signal; these listeners cover controls rendered inside
  // the reader container (TOC drawers, toolbars) and keyboard use.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const markUserInput = () => {
      const state = useReaderStore.getState().getViewState(bookKey);
      if (state?.progressSource === 'restore' || state?.progressSource === 'remote') {
        useReaderStore.getState().setProgressSource(bookKey, 'user');
      }
    };
    const options: AddEventListenerOptions = { capture: true, passive: true };
    container.addEventListener('pointerdown', markUserInput, options);
    container.addEventListener('touchstart', markUserInput, options);
    container.addEventListener('wheel', markUserInput, options);
    container.addEventListener('keydown', markUserInput, { capture: true });
    return () => {
      container.removeEventListener('pointerdown', markUserInput, { capture: true });
      container.removeEventListener('touchstart', markUserInput, { capture: true });
      container.removeEventListener('wheel', markUserInput, { capture: true });
      container.removeEventListener('keydown', markUserInput, { capture: true });
    };
  }, [bookKey]);

  useProgressAutoSave(bookKey);
  useWebDAVSync(bookKey);
  useNativeSync(bookKey);
  useTextTranslation(bookKey, viewRef.current);

  // Coalesce setProgress writes within a single animation frame.
  //
  // Why: foliate fires `relocate` multiple times during a swipe burst
  // (one per snap step / intermediate stabilize). Each call ends up in
  // `setProgress`, which writes to readerProgressStore + bookDataStore.
  // Even after we split progress into its own store, running the writes
  // back-to-back on the same frame is still wasted work — only the
  // last detail in the burst is what the user sees on screen.
  //
  // Earlier this used requestIdleCallback to defer the commit further,
  // but profiling on Android showed Fire Idle Callback ballooning to
  // 2.0+ seconds of total time per ~28 s session: rIC backed up under
  // sustained pressure and dumped the whole queue into the post-swipe
  // pause, producing exactly the "feels sluggish right after I let go"
  // jank we were trying to fix. rAF runs once per frame, gets scheduled
  // by the browser's normal vsync loop, and doesn't accumulate when
  // the page is busy — which is the behaviour we want here.
  const pendingRelocateRef = useRef<CustomEvent | null>(null);
  const relocateRafRef = useRef<number | null>(null);
  const cancelRelocateScheduled = useCallback(() => {
    const id = relocateRafRef.current;
    if (id == null) return;
    relocateRafRef.current = null;
    cancelAnimationFrame(id);
  }, []);
  const rawAnchorKey = (anchor?: BookConfig['rawAnchor']): string =>
    anchor ? `${anchor.index}:${anchor.rawOffset}:${anchor.sectionHash}:${anchor.precision}` : '';
  const scheduleIdle = (callback: () => void) => {
    const requestIdle = (
      globalThis as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
    if (requestIdle) requestIdle(callback, { timeout: 2000 });
    else setTimeout(callback, 0);
  };
  const commitRelocate = useCallback(() => {
    relocateRafRef.current = null;
    const event = pendingRelocateRef.current;
    pendingRelocateRef.current = null;
    if (!event) return;
    const detail = event.detail;
    // view.js's emitted relocate drops the renderer's `reason`; the renderer
    // event handler latches it before this rAF/microtask commit runs.
    const reason = rendererRelocateReasonRef.current;
    rendererRelocateReasonRef.current = undefined;
    const sawNavRelocate = sawNavRelocateRef.current;
    sawNavRelocateRef.current = false;
    // TTS-driven goTo/section-change relocates must not overwrite the sentence
    // CFI with the page-start position. Only the relocate that matches the
    // requested target is consumed; a user page turn still commits progress.
    // Anchor relocates are reflows and belong to the anchor handling.
    // Consume before the location check below: a leftover guard would
    // otherwise swallow a later user move.
    const target = relocateTargetOf(detail);
    const consumed = reason !== 'anchor' ? consumeTtsNavigation(bookKey, target) : null;
    // A book format without section progress has no `location`; nothing to
    // commit (and the old code never reached the destructure on the early
    // return paths).
    if (!detail.location) return;
    const atEnd = viewRef.current?.renderer.atEnd || false;
    const { current, next, total } = detail.location as PageInfo;
    const currentPage = atEnd && total > 0 ? total - 1 : current;
    const pageInfo = { current: currentPage, next, total };
    if (consumed) {
      // A scrubber preview only previews the position: it must not count as
      // reading (or dragging to the end would promote the book to "finished").
      // Its page flip still settles with a debounced 'container-scroll'
      // relocate later; remember the target so that settle is swallowed too.
      if (consumed.preview) {
        pendingPreviewSettleRef.current = { at: Date.now() };
      }
      // The sentence CFI stays the location authority, but this relocate was
      // measured on the rendered document like a normal page turn: take its
      // page/section data so page info and the library percent keep advancing
      // while listening, without re-deriving progress from a raw section copy.
      if (getViewState(bookKey)?.ttsEnabled && !consumed.preview && total > 0) {
        setProgressPageInfo(bookKey, detail.section, pageInfo, detail.time, detail.fraction);
      }
      return;
    }
    if (reason === 'anchor') {
      // Resizing / re-pagination re-anchors to the same text position; its
      // page-start CFI must not become the synced progress. While listening,
      // sentence marks own progress.
      if (getViewState(bookKey)?.ttsEnabled) {
        // A TTS goTo's navigation relocate can coalesce with this follow-up
        // anchor reflow; drop the guard only when a navigation relocate was
        // seen first — an anchor that arrives before it must leave the guard
        // for the pending navigation commit.
        if (sawNavRelocate) consumeTtsNavigation(bookKey, relocateTargetOf(detail));
        return;
      }
    }
    const previewSettle = pendingPreviewSettleRef.current;
    if (isPreviewSettle(previewSettle, reason)) {
      // The debounced settle of a preview page flip — not a reading position.
      pendingPreviewSettleRef.current = null;
      return;
    }
    const viewState = useReaderStore.getState().getViewState(bookKey);
    const baseSource: ProgressSource = viewState?.progressSource ?? 'user';
    // TTS follow relocates otherwise stay `restore` until a pointer event that
    // never comes; treat them as TTS progress while playback is enabled.
    // Manual page turns remain `user`.
    const source: ProgressSource =
      baseSource === 'restore' && viewState?.ttsEnabled ? 'tts' : baseSource;
    setProgress(
      bookKey,
      detail.cfi,
      detail.tocItem,
      detail.pageItem,
      detail.section,
      pageInfo,
      detail.time,
      detail.range,
      detail.fraction,
      source,
    );

    if (!syncReadyRef.current || (source !== 'user' && source !== 'tts')) return;
    const view = viewRef.current;
    const index = getIndexFromCfi(detail.cfi);
    if (!view || index == null || !detail.range) return;
    const fraction = sectionFractionOf(view, index, detail.fraction);
    // Snapshot the config pair this relocate wrote (setProgress runs above).
    // The idle build must only land on that exact pair: another writer
    // (WebDAV pull, RSVP exit) can replace the location while it is pending.
    const capturedCfi = detail.cfi;
    const snapshot = useBookDataStore.getState().getConfig(bookKey);
    const capturedClock = snapshot?.locationUpdatedAt;
    scheduleIdle(() => {
      void buildRawAnchorForRange(
        bookKey,
        view,
        index,
        detail.range,
        fraction,
        getViewSettings(bookKey),
        capturedClock,
      )
        .then((anchor) => {
          if (!anchor || disposedRef.current) return;
          const current = useBookDataStore.getState().getConfig(bookKey);
          if (
            !current ||
            current.location !== capturedCfi ||
            (current.locationUpdatedAt ?? 0) !== (capturedClock ?? 0)
          ) {
            // A burst of page turns, a WebDAV apply or an RSVP exit moved the
            // pair while this anchor was building; the anchor would describe
            // a position the config no longer holds.
            return;
          }
          setConfig(bookKey, { rawAnchor: anchor, rawAnchorCleared: false });
        })
        .catch((error) => console.warn('[sync] failed to build raw anchor', error));
    });
  }, [bookKey, getViewState, setProgress, setConfig, getViewSettings]);

  const progressRelocateHandler = (event: Event) => {
    // Always stash the latest detail; if another rAF is already pending
    // it'll pick this up and the intermediate states are skipped.
    pendingRelocateRef.current = event as CustomEvent;
    // requestAnimationFrame is paused while the WebView is backgrounded, so the
    // rAF-coalesced commit below would never run during background TTS - which
    // freezes book.progress (and readerProgressStore, and the home-screen
    // widget that reads them). Commit synchronously when hidden so progress
    // stays current. The page-follow relocate still fires; only the commit was
    // being deferred.
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (relocateRafRef.current != null) {
        cancelAnimationFrame(relocateRafRef.current);
        relocateRafRef.current = null;
      }
      // Defer one microtask: the renderer-level listener that latches
      // `reason` runs after the view-level relocate handler in this same
      // dispatch, and rAF is paused while hidden.
      queueMicrotask(commitRelocate);
      return;
    }
    if (relocateRafRef.current != null) return;
    relocateRafRef.current = requestAnimationFrame(commitRelocate);
  };

  useEffect(() => {
    // On unmount: flush any pending commit synchronously before tearing
    // down — otherwise the last page-turn before the user closes the
    // book could be lost. Then cancel the scheduled handle to be safe
    // against double-fire.
    return () => {
      if (pendingRelocateRef.current) {
        try {
          commitRelocate();
        } catch {
          // Tearing down — last-effort save shouldn't crash the unmount
        }
      }
      cancelRelocateScheduled();
      pendingRelocateRef.current = null;
    };
  }, [cancelRelocateScheduled, commitRelocate]);

  const getDocTransformHandler = ({ width, height }: { width: number; height: number }) => {
    return (event: Event) => {
      const { detail } = event as CustomEvent;
      detail.data = Promise.resolve(detail.data)
        .then((data) => {
          const viewSettings = getViewSettings(bookKey);
          const bookData = getBookData(bookKey);
          if (viewSettings && detail.type === 'text/css')
            return transformStylesheet(data, width, height, viewSettings.vertical);
          const isHtml = detail.type === 'application/xhtml+xml' || detail.type === 'text/html';
          if (viewSettings && bookData && isHtml) {
            return transformBookContent(
              {
                bookKey,
                viewSettings,
                width,
                height,
                isFixedLayout: bookData.isFixedLayout,
                primaryLanguage: bookData.book?.primaryLanguage,
                userLocale: getLocale(),
              },
              data,
              detail.name,
            );
          }
          return data;
        })
        .catch((e) => {
          console.error(new Error(`Failed to load ${detail.name}`, { cause: e }));
          return '';
        });
    };
  };

  const skipToReadingPosition = useCallback(() => {
    const view = getView(bookKey);
    const progress = getProgress(bookKey);
    // The range is dropped when a TTS section change moves the position
    // without one; scrollToAnchor needs a real range.
    if (view && progress?.range) {
      view.renderer.scrollToAnchor?.(progress.range);
    }
  }, [getView, getProgress, bookKey]);

  const skipToNextSection = useCallback(() => {
    const view = getView(bookKey);
    const viewSettings = getViewSettings(bookKey);
    viewPagination(view, viewSettings, 'down', 'section');
  }, [bookKey]);

  const docLoadHandler = (event: Event) => {
    docLoaded.current = true;
    if (bookDoc.rendition?.layout === 'pre-paginated') {
      setLoading(false); // Fixed layout doesn't emit 'stabilized' event
    }
    const detail = (event as CustomEvent).detail;
    console.log('doc index loaded:', detail.index);
    if (detail.doc) {
      const renderer = viewRef.current?.renderer;
      const writingDir = renderer?.setStyles && getDirection(detail.doc);
      const viewSettings = getViewSettings(bookKey)!;
      const bookData = getBookData(bookKey)!;

      const newVertical =
        writingDir?.vertical || viewSettings.writingMode.includes('vertical') || false;
      const newRtl =
        writingDir?.rtl ||
        getDirFromUILanguage() === 'rtl' ||
        viewSettings.writingMode.includes('rl') ||
        false;
      if (viewSettings.vertical !== newVertical || viewSettings.rtl !== newRtl) {
        viewSettings.vertical = newVertical;
        viewSettings.rtl = newRtl;
        setViewSettings(bookKey, { ...viewSettings });
      }

      if (!bookData?.isFixedLayout) {
        mountAdditionalFonts(detail.doc, isCJKLang(bookData.book?.primaryLanguage));
      }

      getLoadedFonts().forEach((font) => {
        mountCustomFont(detail.doc, font);
      });

      if (bookDoc.rendition?.layout === 'pre-paginated') {
        const isPdf = bookData.book?.format === 'PDF';
        applyFixedlayoutStyles(detail.doc, viewSettings, undefined, isPdf);
        const themeCode = getThemeCode();
        if (isPdf && themeCode && renderer) {
          renderer.pageColors =
            themeCode.isDarkMode && viewSettings.applyThemeToPDF
              ? {
                  background: themeCode.bg,
                  foreground: themeCode.fg,
                  keepImages: true,
                }
              : undefined;
        }
      }

      applyImageStyle(detail.doc);
      if (!bookData?.isFixedLayout) {
        applyMediaCursorStyle(detail.doc);
      }
      applyScrollableStyle(detail.doc);
      applyTableTouchScroll(detail.doc);
      applyThemeModeClass(detail.doc, isDarkMode);
      // Tag Word Wise markup before the section is paginated so the body
      // line-height override applies to the first layout pass, not after it.
      applyWordWiseDoc(detail.doc, viewSettings.wordWiseEnabled ?? true);
      applyScrollModeClass(detail.doc, viewSettings.scrolled || false);
      applyScrollbarStyle(document, viewSettings.hideScrollbar || false);
      keepTextAlignment(detail.doc);
      handleA11yNavigation(viewRef.current, detail.doc, {
        skipToLastPosCallback: skipToReadingPosition,
        skipToLastPosLabel: _('Skip to last reading position'),
        skipToNextSectionCallback: skipToNextSection,
        skipToNextSectionLabel: _('End of this section. Continue to the next.'),
      });

      // Inline scripts in tauri platforms are not executed by default
      if (viewSettings.allowScript && isTauriAppPlatform()) {
        evalInlineScripts(detail.doc);
      }

      // only call on load if we have highlighting turned on.
      if (viewSettings.codeHighlighting) {
        manageSyntaxHighlighting(detail.doc, viewSettings);
      }

      setTimeout(() => {
        const sectionIndex = detail.index;
        const booknotes = config.booknotes || [];
        booknotes
          .filter(
            (item) =>
              !item.deletedAt &&
              item.type === 'annotation' &&
              item.style &&
              getIndexFromCfi(item.cfi) === sectionIndex,
          )
          .map((annotation) => {
            try {
              viewRef.current?.addAnnotation(annotation);
            } catch (err) {
              console.warn('Failed to add annotation', { annotation, error: err });
            }
          });
      }, 100);

      if (!detail.doc.isEventListenersAdded) {
        // listened events in iframes are posted to the main window
        // and then used by useMouseEvent and useTouchEvent
        // and more gesture events can be detected in the iframeEventHandlers
        detail.doc.isEventListenersAdded = true;
        detail.doc.addEventListener('keydown', handleKeydown.bind(null, bookKey));
        detail.doc.addEventListener('keyup', handleKeyup.bind(null, bookKey));
        detail.doc.addEventListener('pointerdown', handlePointerDown.bind(null, bookKey));
        detail.doc.addEventListener('mousedown', handleMousedown.bind(null, bookKey));
        detail.doc.addEventListener('mouseup', handleMouseup.bind(null, bookKey));
        detail.doc.addEventListener('mousemove', handleMousemove.bind(null, bookKey));
        detail.doc.addEventListener('auxclick', handleAuxclick.bind(null, bookKey));
        detail.doc.addEventListener('click', handleClickCapture.bind(null, bookKey), {
          capture: true,
        });
        detail.doc.addEventListener(
          'click',
          handleClick.bind(null, bookKey, doubleClickDisabled, !!bookData?.isFixedLayout),
        );
        detail.doc.addEventListener('wheel', handleWheel.bind(null, bookKey));
        detail.doc.addEventListener('touchstart', handleTouchStart.bind(null, bookKey));
        detail.doc.addEventListener('touchmove', handleTouchMove.bind(null, bookKey), {
          passive: false,
        });
        detail.doc.addEventListener('touchend', handleTouchEnd.bind(null, bookKey), {
          passive: false,
        });
        detail.doc.addEventListener('touchcancel', handleTouchCancel.bind(null, bookKey));
        registerBrightnessListeners(detail.doc);
        registerSpeedListeners(detail.doc);
      }
    }
  };

  const evalInlineScripts = (doc: Document) => {
    if (doc.defaultView && doc.defaultView.frameElement) {
      const iframe = doc.defaultView.frameElement as HTMLIFrameElement;
      const scripts = doc.querySelectorAll('script:not([src])');
      scripts.forEach((script, index) => {
        const scriptContent = script.textContent || script.innerHTML;
        try {
          console.warn('Evaluating inline scripts in iframe');
          iframe.contentWindow?.eval(scriptContent);
        } catch (error) {
          console.error(`Error executing iframe script ${index + 1}:`, error);
        }
      });
    }
  };

  // Build the Word Lens refresh context: gate silent auto-download on the global
  // toggle AND a best-effort metered-connection check, and show a single
  // "Downloading…" toast on the first progress tick (the per-percent progress
  // lives in the Word Lens settings panel). `wordLensToastShownRef` de-dupes the
  // toast across the multiple section docs a refresh pass touches.
  const wordLensToastShownRef = useRef(false);
  const buildWordLensCtx = (bookLang?: string | null) => {
    // Read the live setting (not the first-render `settings` snapshot closed over
    // by the empty-deps `stabilizedHandler`) so toggling Auto-download mid-session
    // takes effect on the next section refresh.
    const liveSettings = useSettingsStore.getState().settings;
    const allowDownload =
      (liveSettings.globalReadSettings.wordLensAutoDownload ?? true) && !isMetered();
    return {
      appService: appService!,
      bookLang,
      appLang: getLocale().split('-')[0] || 'en',
      allowDownload,
      onProgress: () => {
        if (wordLensToastShownRef.current) return;
        wordLensToastShownRef.current = true;
        eventDispatcher.dispatch('toast', {
          type: 'info',
          message: _('Downloading Word Lens data…'),
        });
      },
    };
  };

  const navigateStartHandler = useCallback(() => {
    if (navSpinnerTimerRef.current) clearTimeout(navSpinnerTimerRef.current);
    // Delay so instant same-section jumps don't flash the spinner.
    navSpinnerTimerRef.current = setTimeout(() => setNavigating(true), 200);
  }, []);

  const navigateEndHandler = useCallback(() => {
    if (navSpinnerTimerRef.current) {
      clearTimeout(navSpinnerTimerRef.current);
      navSpinnerTimerRef.current = null;
    }
    setNavigating(false);
  }, []);

  const stabilizedHandler = useCallback(() => {
    setLoading(false);
    // Layout/relayout warichu after paginator has set column-width via columnize()
    const contents = viewRef.current?.renderer?.getContents?.() || [];
    const vs = getViewSettings(bookKey);
    const bookLang = getBookData(bookKey)?.book?.primaryLanguage;
    // Fixed-layout (pre-paginated) books have no reflow room; injecting ruby
    // would overflow their fixed boxes, so skip Word Lens glosses there.
    const isFixedLayout = bookDoc.rendition?.layout === 'pre-paginated';
    for (const { doc } of contents) {
      if (doc) {
        const hasPending = doc.querySelectorAll('.warichu-pending').length > 0;
        const hasExisting = doc.querySelectorAll('.warichu-head').length > 0;
        if (hasPending) {
          layoutWarichu(doc);
        } else if (hasExisting) {
          relayoutWarichu(doc);
        }
        if (vs && appService && !isFixedLayout) {
          void refreshSectionGlosses(doc, vs, buildWordLensCtx(bookLang));
        }
        // Books processed by WordDumb carry their own hints; tag them so the
        // stylesheet can apply (and hide) them per the "Show book Word Wise" toggle.
        applyWordWiseDoc(doc, vs?.wordWiseEnabled ?? true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const docRelocateHandler = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    // The view-level relocate re-emitted by foliate has no `reason`; latch it
    // from the renderer event before the rAF/microtask progress commit reads it.
    rendererRelocateReasonRef.current = detail.reason;
    if (
      detail.reason === 'navigation' ||
      detail.reason === 'scroll' ||
      detail.reason === 'container-scroll'
    ) {
      sawNavRelocateRef.current = true;
    }
    const currentSource = useReaderStore.getState().getViewState(bookKey)?.progressSource;
    const promoted = userRelocateSource({
      reason: detail.reason,
      currentSource,
      initialRestoreDone: initialRestoreDoneRef.current,
      programmaticNavigation: programmaticNavigationRef.current,
    });
    if (!promoted) return;

    // First user-initiated navigation after a deep-link landing — promote
    // the preview into the real reading position. Subsequent progress writes
    // can flow normally.
    setPreviewMode(bookKey, false);

    // Real page turns and user navigation flip the source back to the reader.
    useReaderStore.getState().setProgressSource(bookKey, promoted);

    const parallelViews = getParallels(bookKey);
    if (parallelViews && parallelViews.size > 0) {
      parallelViews.forEach((key) => {
        if (key !== bookKey) {
          const target = getView(key)?.renderer;
          if (target) {
            target.goTo?.({ index: detail.index, anchor: detail.fraction });
          }
        }
      });
    }
  };

  const { handlePageFlip } = usePagination(bookKey, viewRef, containerRef);
  const mouseHandlers = useMouseEvent(bookKey, handlePageFlip);
  const touchHandlers = useTouchEvent(bookKey);
  const autoscrollAnchor = useMiddleClickAutoscroll(bookKey, viewRef, containerRef);

  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [selectedTableHtml, setSelectedTableHtml] = useState<string | null>(null);
  const [imageList, setImageList] = useState<{ src: string; cfi: string | null }[]>([]);
  const [currentImageIndex, setCurrentImageIndex] = useState<number>(0);

  const handleImagePress = useCallback(async (src: string) => {
    try {
      // Get all images from the current document
      const docs = viewRef.current?.renderer.getContents();
      const allImages: { src: string; cfi: string | null }[] = [];

      docs?.forEach(({ doc, index }) => {
        const elements = doc.querySelectorAll('img, svg');
        elements.forEach((el) => {
          if (index === undefined) return;
          if (el.localName === 'img') {
            const img = el as HTMLImageElement;
            if (img.src && img.parentNode) {
              const range = doc.createRange();
              range.selectNodeContents(img);
              const cfi = viewRef.current?.getCFI(index, range) || null;
              allImages.push({ src: img.src, cfi });
            }
          } else if (el.localName === 'svg') {
            const svg = el as unknown as SVGSVGElement;
            const svgImage = svg.querySelector('image');
            const href =
              svgImage?.getAttribute('href') ||
              svgImage?.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
            if (href) {
              const range = doc.createRange();
              range.selectNodeContents(svg);
              const cfi = viewRef.current?.getCFI(index, range) || null;
              allImages.push({ src: href, cfi });
            }
          }
        });
      });

      // Find the index of the pressed image
      const index = allImages.findIndex((img) => img.src === src);

      setImageList(allImages);
      setCurrentImageIndex(index >= 0 ? index : 0);

      const dataUrl = await convertBlobUrlToDataUrl(src);
      setSelectedImage(dataUrl);
    } catch (error) {
      console.error('Failed to load image:', error);
    }
  }, []);

  const handleTablePress = useCallback((html: string) => {
    setSelectedTableHtml(html);
  }, []);

  const handlePreviousImage = useCallback(async () => {
    if (currentImageIndex > 0 && imageList.length > 0) {
      const newIndex = currentImageIndex - 1;
      setCurrentImageIndex(newIndex);
      try {
        const { src, cfi } = imageList[newIndex]!;
        const dataUrl = await convertBlobUrlToDataUrl(src);
        setSelectedImage(dataUrl);
        if (cfi && viewRef.current) {
          viewRef.current?.goTo(cfi);
        }
      } catch (error) {
        console.error('Failed to load previous image:', error);
      }
    }
  }, [currentImageIndex, imageList]);

  const handleNextImage = useCallback(async () => {
    if (currentImageIndex < imageList.length - 1 && imageList.length > 0) {
      const newIndex = currentImageIndex + 1;
      setCurrentImageIndex(newIndex);
      try {
        const { src, cfi } = imageList[newIndex]!;
        const dataUrl = await convertBlobUrlToDataUrl(src);
        setSelectedImage(dataUrl);
        if (cfi && viewRef.current) {
          viewRef.current?.goTo(cfi);
        }
      } catch (error) {
        console.error('Failed to load next image:', error);
      }
    }
  }, [currentImageIndex, imageList]);

  const handleCloseImage = useCallback(() => {
    setSelectedImage(null);
    setImageList([]);
    setCurrentImageIndex(0);
  }, []);

  useOpenMediaEvent(bookKey, handleImagePress, handleTablePress);

  useCapturedTurn(bookKey, viewRef);

  useFoliateEvents(viewRef.current, {
    onLoad: docLoadHandler,
    onStabilized: stabilizedHandler,
    onRelocate: progressRelocateHandler,
    onRendererRelocate: docRelocateHandler,
    onNavigateStart: navigateStartHandler,
    onNavigateEnd: navigateEndHandler,
  });

  useEffect(() => {
    disposedRef.current = false;
    if (isViewCreated.current) return;
    isViewCreated.current = true;

    setTimeout(() => setLoading(true), 200);

    const openBook = async () => {
      console.log('Opening book', bookKey);
      const viewOpenAt = performance.now();
      await import('foliate-js/view.js');
      const view = wrappedFoliateView(document.createElement('foliate-view') as FoliateView);
      view.id = `foliate-view-${bookKey}`;
      containerRef.current?.appendChild(view);

      const viewSettings = getViewSettings(bookKey)!;
      const writingMode = viewSettings.writingMode;
      if (writingMode) {
        const settingsDir = getBookDirFromWritingMode(writingMode);
        const languageDir = getBookDirFromLanguage(bookDoc.metadata.language);
        if (settingsDir !== 'auto') {
          bookDoc.dir = settingsDir;
        } else if (languageDir !== 'auto') {
          bookDoc.dir = languageDir;
        }
      }

      if (bookDoc.rendition?.layout === 'pre-paginated' && bookDoc.sections) {
        bookDoc.rendition.spread = viewSettings.spreadMode;
        const coverSide = bookDoc.dir === 'rtl' ? 'right' : 'left';
        bookDoc.sections[0]!.pageSpread = viewSettings.keepCoverSpread ? '' : coverSide;
      }

      // WordDumb puts its glossary page in the spine; keep it out of pagination/
      // progress/search while its links still open as footnote popups.
      hideWordWiseSections(bookDoc.sections);

      await view.open(bookDoc);
      const viewOpenedAt = performance.now();
      // The reader can close while view.open() is pending. Cleanup has already
      // removed the transform listeners, but this continuation would still
      // register the view and run view.init(), loading raw (untransformed)
      // sections into the cached BookDoc. Drop the doomed view instead.
      if (unmountedRef.current) {
        view.close?.();
        view.remove();
        return;
      }
      // make sure we can listen renderer events after opening book
      viewRef.current = view;
      setFoliateView(bookKey, view);

      const { book } = view;

      const handleTransformLoad = async (event: Event) => {
        const { detail } = event as CustomEvent<{
          isScript: boolean;
          type: string;
          href: string;
          url?: string;
          allow?: boolean;
        }>;
        if (detail.isScript) {
          detail.allow = viewSettings.allowScript ?? false;
        }
        if (isFontType(detail.type) && detail.href?.startsWith('fonts/')) {
          const fontFileName = detail.href.split('/').pop()?.toLowerCase();
          getAvailableFonts().forEach(async (font) => {
            const customFontFileName = font.path.split('/').pop()?.toLowerCase();
            if (fontFileName && fontFileName === customFontFileName) {
              if (!font.loaded) {
                const loadedFont = await loadFont(envConfig, font.id);
                font.blobUrl = loadedFont?.blobUrl;
              }
              if (font.blobUrl) {
                detail.url = font.blobUrl;
              }
            }
          });
        }
      };
      const viewWidth = appService?.isMobile ? screen.width : window.innerWidth;
      const viewHeight = appService?.isMobile ? screen.height : window.innerHeight;
      const width = viewWidth - insets.left - insets.right;
      const height = viewHeight - insets.top - insets.bottom;
      const handleTransformData = getDocTransformHandler({ width, height });
      book.transformTarget?.addEventListener('load', handleTransformLoad);
      book.transformTarget?.addEventListener('data', handleTransformData);
      removeTransformListenersRef.current = () => {
        book.transformTarget?.removeEventListener('load', handleTransformLoad);
        book.transformTarget?.removeEventListener('data', handleTransformData);
      };
      // The reader can close while view.open() is pending; its cleanup has run.
      if (unmountedRef.current) removeTransformListenersRef.current();
      view.renderer.setStyles?.(getStyles(viewSettings, undefined, getLoadedFonts()));
      applyTranslationStyle(viewSettings);

      doubleClickDisabled.current = viewSettings.disableDoubleClick!;
      const animated = viewSettings.animated!;
      const eink = viewSettings.isEink!;
      const maxColumnCount = viewSettings.maxColumnCount!;
      const maxInlineSize = getMaxInlineSize(viewSettings);
      const maxBlockSize = viewSettings.maxBlockSize!;
      const screenOrientation = viewSettings.screenOrientation!;
      if (appService?.isMobileApp) {
        await lockScreenOrientation({ orientation: screenOrientation });
      }
      if (animated) {
        view.renderer.setAttribute('animated', '');
      } else {
        view.renderer.removeAttribute('animated');
      }
      applyPageTurnAttributes(view, viewSettings, bookDoc.rendition?.layout === 'pre-paginated');
      // iOS WebKit composites large/persistent page layers without the Android
      // high-DPR Blink freeze, so opt this renderer into the GPU-accelerated
      // page-turn path (persistent compositor layers + no main-thread
      // rafAnimateScroll fallback) to keep 120Hz ProMotion turns smooth
      // (readest#4768).
      if (appService?.isIOSApp) {
        view.renderer.setAttribute('gpu-composite', '');
      }
      if (appService?.isAndroidApp) {
        if (eink) {
          view.renderer.setAttribute('eink', '');
        } else {
          view.renderer.removeAttribute('eink');
        }
        applyEinkMode(eink);
      }
      if (bookDoc?.rendition?.layout === 'pre-paginated') {
        view.renderer.setAttribute('zoom', viewSettings.zoomMode);
        view.renderer.setAttribute('spread', viewSettings.spreadMode);
        view.renderer.setAttribute('scale-factor', viewSettings.zoomLevel);
        view.renderer.setAttribute('scroll-gap', getScrollGapAttr(viewSettings.webtoonMode));
      } else {
        view.renderer.setAttribute('max-column-count', maxColumnCount);
        view.renderer.setAttribute('max-inline-size', `${maxInlineSize}px`);
        view.renderer.setAttribute('max-block-size', `${maxBlockSize}px`);
      }
      applyMarginAndGap();

      // If the URL carries ?cfi=... (e.g. opened from a deep link / annotation
      // export link), use it as the initial location instead of the saved one.
      // Only applies to the primary book — first id in the route's `ids` —
      // so parallel views don't all jump to the same CFI.
      const cfiParam = searchParams?.get('cfi');
      const idsParam =
        searchParams?.get('ids') ?? window.location.pathname.split('/reader/')[1] ?? '';
      const primaryId = idsParam.split(BOOK_IDS_SEPARATOR).filter(Boolean)[0];
      const thisId = getBookHash(bookKey);
      const overrideLocation = cfiParam && primaryId === thisId ? cfiParam : null;

      const savedConfig = { ...(useBookDataStore.getState().getConfig(bookKey) ?? config) };
      // One-time in-memory migration: legacy configs only have `updatedAt`.
      // Snapshot it as the location clock so later bookmark edits cannot
      // masquerade as reading-position changes.
      if (savedConfig.location && savedConfig.locationUpdatedAt == null) {
        savedConfig.locationUpdatedAt = savedConfig.updatedAt;
        setConfig(bookKey, { locationUpdatedAt: savedConfig.updatedAt });
      }
      const lastLocation = overrideLocation ?? savedConfig.location;
      if (lastLocation) {
        await view.init({ lastLocation });
      } else {
        await view.goToFraction(0);
      }
      setViewInited(bookKey, true);
      // User TOC/search navigation may happen while the repair below awaits;
      // from here on it must be persistable.
      initialRestoreDoneRef.current = true;

      // Migration/repair, after init: resolving the anchor here reuses the
      // loader's already-transformed section instead of pre-transforming it
      // and throwing the cache away. A failed landing is never written back.
      if (!overrideLocation && savedConfig.location && !disposedRef.current) {
        const landed = view.lastLocation as
          | (typeof view.lastLocation & { fraction?: number })
          | undefined;
        const verified = landed?.cfi ? isCfiWithinRange(lastLocation!, landed.cfi) : false;
        if (!verified) {
          console.warn('[sync] initial location was not applied as requested', {
            requested: lastLocation,
            landed: landed?.cfi,
          });
        }
        const current = useBookDataStore.getState().getConfig(bookKey) ?? savedConfig;
        const changedMeanwhile =
          current.location !== savedConfig.location ||
          (current.locationUpdatedAt ?? 0) !== (savedConfig.locationUpdatedAt ?? 0);
        if (!changedMeanwhile) {
          // A fraction-only anchor is fine cross-device, but when this
          // device's own CFI already landed correctly, prefer it over a
          // proportional guess.
          const anchorIsApprox = current.rawAnchor?.precision === 'approx';
          if (current.rawAnchor && !(anchorIsApprox && verified)) {
            const resolved = await resolveRawAnchorToCfi(
              bookKey,
              view,
              current.rawAnchor,
              viewSettings,
            );
            if (resolved && landed?.cfi && !isCfiWithinRange(resolved.cfi, landed.cfi)) {
              useReaderStore.getState().setProgressSource(bookKey, 'restore');
              programmaticNavigationRef.current = true;
              try {
                await view.goTo(resolved.cfi);
              } catch {
                // Leave the reader where it is; a wrong page is never saved.
              }
              await new Promise<void>((resolve) => {
                const renderer = view.renderer;
                let settled = false;
                const finish = () => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(timer);
                  renderer.removeEventListener('stabilized', finish);
                  resolve();
                };
                const timer = setTimeout(finish, 1500);
                renderer.addEventListener('stabilized', finish);
                requestAnimationFrame(() => requestAnimationFrame(finish));
              });
              programmaticNavigationRef.current = false;
              const after = view.lastLocation as
                | (typeof view.lastLocation & { fraction?: number })
                | undefined;
              if (after?.cfi && isCfiWithinRange(resolved.cfi, after.cfi) && !disposedRef.current) {
                const latest = useBookDataStore.getState().getConfig(bookKey);
                if (
                  latest &&
                  latest.location === current.location &&
                  latest.locationUpdatedAt === current.locationUpdatedAt &&
                  rawAnchorKey(latest.rawAnchor) === rawAnchorKey(current.rawAnchor)
                ) {
                  const repaired: BookConfig = {
                    ...latest,
                    location: resolved.cfi,
                    rawAnchor: current.rawAnchor,
                    rawAnchorCleared: false,
                    locationUpdatedAt: latest.locationUpdatedAt,
                  };
                  setConfig(bookKey, repaired);
                  await saveConfig(envConfig, bookKey, repaired, settings, {
                    preserveUpdatedAt: true,
                  });
                }
              }
            }
          } else if (verified && landed?.cfi && landed.range && syncReadyRef.current) {
            const landedIndex = getIndexFromCfi(landed.cfi);
            if (landedIndex != null) {
              const fraction = sectionFractionOf(view, landedIndex, landed.fraction);
              const anchor = await buildRawAnchorForRange(
                bookKey,
                view,
                landedIndex,
                landed.range,
                fraction,
                viewSettings,
                current.locationUpdatedAt,
              );
              if (anchor && !disposedRef.current) {
                const latest = useBookDataStore.getState().getConfig(bookKey);
                if (
                  latest &&
                  latest.location === current.location &&
                  latest.locationUpdatedAt === current.locationUpdatedAt &&
                  rawAnchorKey(latest.rawAnchor) === rawAnchorKey(current.rawAnchor)
                ) {
                  const repaired: BookConfig = {
                    ...latest,
                    location: landed.cfi,
                    rawAnchor: anchor,
                    rawAnchorCleared: false,
                    locationUpdatedAt: latest.locationUpdatedAt,
                  };
                  setConfig(bookKey, repaired);
                  await saveConfig(envConfig, bookKey, repaired, settings, {
                    preserveUpdatedAt: true,
                  });
                }
              }
            }
          }
        }
      }

      const startMark = performance.getEntriesByName(`open-start:${bookKey}`).pop();
      if (startMark) {
        const now = performance.now();
        console.log(
          `[open-perf][first-page][${bookDoc.rendition?.layout ?? 'reflow'}] view.open=${(viewOpenedAt - viewOpenAt).toFixed(0)}ms goTo=${(now - viewOpenedAt).toFixed(0)}ms total=${(now - startMark.startTime).toFixed(0)}ms`,
        );
      }

      // The reader is showing a deep-link target, not the user's actual reading
      // position. Mark the view as a preview so progress writers (auto-save,
      // WebDAV sync) skip until the user takes a reading action. The
      // flag clears on the first user-initiated relocate (page / scroll) in
      // docRelocateHandler below.
      if (overrideLocation) {
        setPreviewMode(bookKey, true);
      }
    };

    openBook();
    return () => {
      disposedRef.current = true;
      resetLocationCaches(bookKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyMarginAndGap = () => {
    // Invoked from effects/observers that can fire after the book is torn down,
    // when getViewSettings(bookKey) returns null. The `!` assertion hid that, so
    // the reads below (getViewInsets, viewSettings.showHeader) crashed on null
    // (READEST-2V). Bail: there is no view left to lay out.
    const viewSettings = getViewSettings(bookKey);
    if (!viewSettings) {
      return;
    }
    const viewState = getViewState(bookKey);
    const bookData = getBookData(bookKey);
    const viewInsets = getViewInsets(viewSettings);
    const showDoubleBorder = viewSettings.vertical && viewSettings.doubleBorder;
    const showDoubleBorderHeader = showDoubleBorder && viewSettings.showHeader;
    const showDoubleBorderFooter = showDoubleBorder && viewSettings.showFooter;
    const showTopHeader = viewSettings.showHeader && !viewSettings.vertical;
    // The bottom band is reserved only while the footer displays something
    // there (and never in scrolled mode, where the info floats in pills) —
    // see footerReservesBand. Otherwise the empty reservation shows as a
    // full-width blank bar that steals space from the book text.
    const showBottomFooter = footerReservesBand(viewSettings) && !viewSettings.vertical;
    const moreTopInset = showTopHeader ? Math.max(0, 16 - insets.top) : 0;
    // The TTS mini player is an overlay now: it reserves no bottom space, so
    // starting/stopping a session never reflows the page.
    const moreBottomInset = showBottomFooter ? Math.max(0, 16 - insets.bottom) : 0;
    const moreRightInset = showDoubleBorderHeader ? 32 : 0;
    const moreLeftInset = showDoubleBorderFooter ? 32 : 0;
    const topMargin = (showTopHeader ? insets.top : viewInsets.top) + moreTopInset;
    const rightMargin = insets.right + moreRightInset;
    // The drawing dock stays up for the whole drawing session, so the text
    // makes room for it instead of running underneath.
    const drawingDock = viewState?.drawingEnabled ? getDrawingDockClearance(gridInsets) : null;
    const bottomMargin = Math.max(
      (showBottomFooter ? insets.bottom : viewInsets.bottom) + moreBottomInset,
      drawingDock?.bottom ?? 0,
    );
    const leftMargin = insets.left + moreLeftInset;
    viewRef.current?.renderer.setAttribute('margin-top', `${topMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-right', `${rightMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-bottom', `${bottomMargin}px`);
    viewRef.current?.renderer.setAttribute('margin-left', `${leftMargin}px`);

    if (viewSettings.scrolled) {
      const headerVisible = showTopHeader;
      const footerVisible = showBottomFooter;
      const safeBottomPadding = appService?.hasSafeAreaInset ? gridInsets.bottom * 0.33 : 0;
      const footerBarHeight = safeBottomPadding + viewSettings.marginBottomPx;
      const scrollTop = headerVisible ? gridInsets.top + viewSettings.marginTopPx : 0;
      const scrollBottom = Math.max(footerVisible ? footerBarHeight : 0, drawingDock?.bottom ?? 0);
      setScrollMargins({ top: bookData?.isFixedLayout ? 0 : scrollTop, bottom: scrollBottom });
    } else {
      setScrollMargins({ top: 0, bottom: 0 });
    }
    viewRef.current?.renderer.setAttribute('gap', `${viewSettings.gapPercent}%`);
    if (viewSettings.scrolled) {
      viewRef.current?.renderer.setAttribute('flow', 'scrolled');
      if (viewSettings.noContinuousScroll) {
        viewRef.current?.renderer.setAttribute('no-continuous-scroll', '');
      } else {
        viewRef.current?.renderer.removeAttribute('no-continuous-scroll');
      }
    }
  };

  // iOS: the system long-press selection would race the instant-highlight
  // hold — WebKit consults selectability before any touch handler runs, so
  // JS-level suppression cannot win. Suppress it natively while the highlight
  // quick action owns the gesture; restore when the mode turns off or the
  // reader closes.
  useEffect(() => {
    if (!appService?.isIOSApp) return;
    const suppressed =
      !!viewSettings?.enableAnnotationQuickActions &&
      viewSettings?.annotationQuickAction === 'highlight';
    setTextSelectionSuppressed({ suppressed }).catch(() => {});
    return () => {
      if (suppressed) {
        setTextSelectionSuppressed({ suppressed: false }).catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    appService?.isIOSApp,
    viewSettings?.enableAnnotationQuickActions,
    viewSettings?.annotationQuickAction,
  ]);

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer) {
      const renderer = viewRef.current.renderer;
      const viewSettings = getViewSettings(bookKey)!;
      viewRef.current.renderer.setStyles?.(getStyles(viewSettings, undefined, getLoadedFonts()));
      const isPdf = bookData?.book?.format === 'PDF';
      const docs = viewRef.current.renderer.getContents();
      docs.forEach(({ doc }) => {
        if (bookDoc.rendition?.layout === 'pre-paginated') {
          applyFixedlayoutStyles(doc, viewSettings, undefined, isPdf);
        }
        applyThemeModeClass(doc, isDarkMode);
        applyScrollModeClass(doc, viewSettings.scrolled || false);
        applyScrollbarStyle(document, viewSettings.hideScrollbar || false);
      });

      if (isPdf && themeCode && renderer) {
        renderer.pageColors =
          isDarkMode && viewSettings.applyThemeToPDF
            ? {
                background: themeCode.bg,
                foreground: themeCode.fg,
                keepImages: true,
              }
            : undefined;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    themeCode,
    isDarkMode,
    viewSettings?.scrolled,
    viewSettings?.overrideColor,
    viewSettings?.invertImgColorInDark,
    viewSettings?.applyThemeToPDF,
    viewSettings?.contrast,
    viewSettings?.hideScrollbar,
  ]);

  useEffect(() => {
    const contents = viewRef.current?.renderer?.getContents?.() || [];
    const vs = getViewSettings(bookKey);
    if (!vs || !appService) return;
    const bookLang = getBookData(bookKey)?.book?.primaryLanguage;
    const isFixedLayout = bookDoc.rendition?.layout === 'pre-paginated';
    if (isFixedLayout) return;
    // A settings change is the moment a fresh download may start; let the
    // one-time "Downloading…" toast fire again for it.
    wordLensToastShownRef.current = false;
    for (const { doc } of contents) {
      if (doc) void refreshSectionGlosses(doc, vs, buildWordLensCtx(bookLang));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewSettings?.wordLensEnabled, viewSettings?.wordLensLevel, viewSettings?.wordLensHintLang]);

  useEffect(() => {
    const contents = viewRef.current?.renderer?.getContents?.() || [];
    const enabled = getViewSettings(bookKey)?.wordWiseEnabled ?? true;
    for (const { doc } of contents) {
      if (doc) applyWordWiseDoc(doc, enabled);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewSettings?.wordWiseEnabled]);

  // Known words live outside ViewSettings, so refresh the current sections when
  // the list changes (the dictionary popup adds/removes one).
  useEffect(() => {
    const handler = () => {
      const contents = viewRef.current?.renderer?.getContents?.() || [];
      const vs = getViewSettings(bookKey);
      if (!vs || !appService) return;
      const bookLang = getBookData(bookKey)?.book?.primaryLanguage;
      for (const { doc } of contents) {
        if (doc) void refreshSectionGlosses(doc, vs, buildWordLensCtx(bookLang));
      }
    };
    window.addEventListener(KNOWN_WORDS_CHANGED, handler);
    return () => window.removeEventListener(KNOWN_WORDS_CHANGED, handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  useEffect(() => {
    const mountCustomFonts = async () => {
      await loadCustomFonts(envConfig);
      getLoadedFonts().forEach((font) => {
        mountCustomFont(document, font);
        const docs = viewRef.current?.renderer.getContents();
        docs?.forEach(({ doc }) => mountCustomFont(doc, font));
      });
    };
    if (settings.customFonts) {
      mountCustomFonts();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.customFonts, envConfig]);

  useEffect(() => {
    if (!viewSettings) return;
    applyBackgroundTexture(envConfig, viewSettings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    viewSettings?.backgroundTextureId,
    viewSettings?.backgroundOpacity,
    viewSettings?.backgroundSize,
    applyBackgroundTexture,
  ]);

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer) {
      doubleClickDisabled.current = !!viewSettings?.disableDoubleClick;
    }
  }, [viewSettings?.disableDoubleClick]);

  useEffect(() => {
    if (viewRef.current && viewRef.current.renderer && viewSettings) {
      applyMarginAndGap();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    insets.top,
    insets.right,
    insets.bottom,
    insets.left,
    viewSettings?.doubleBorder,
    viewSettings?.showHeader,
    viewSettings?.showFooter,
    viewSettings?.scrolled,
    viewSettings?.noContinuousScroll,
    viewState?.drawingEnabled,
    // footerReservesBand inputs: the band must collapse/return live when the
    // user flips these settings.
    viewSettings?.showStickyProgressBar,
    viewSettings?.showRemainingTime,
    viewSettings?.showRemainingPages,
    viewSettings?.showProgressInfo,
    viewSettings?.showCurrentTime,
    viewSettings?.showCurrentBatteryStatus,
  ]);

  return (
    <>
      {selectedImage && (
        <ImageViewer
          gridInsets={gridInsets}
          src={selectedImage}
          onClose={handleCloseImage}
          onPrevious={currentImageIndex > 0 ? handlePreviousImage : undefined}
          onNext={currentImageIndex < imageList.length - 1 ? handleNextImage : undefined}
        />
      )}
      {selectedTableHtml && (
        <TableViewer
          gridInsets={gridInsets}
          html={selectedTableHtml}
          isDarkMode={isDarkMode}
          onClose={() => setSelectedTableHtml(null)}
        />
      )}
      <div
        ref={containerRef}
        role='main'
        aria-label={_('Book Content')}
        className={clsx(
          'foliate-viewer absolute h-[100%] w-[100%] focus:outline-none',
          viewState?.loading && 'bg-base-100',
        )}
        style={{
          paddingTop: scrollMargins.top,
          paddingBottom: scrollMargins.bottom,
        }}
        {...mouseHandlers}
        {...touchHandlers}
      />
      {autoscrollAnchor && <AutoscrollIndicator anchor={autoscrollAnchor} />}
      {autoScroll.active && (
        <AutoScrollControl
          bookKey={bookKey}
          paused={autoScroll.paused}
          speed={autoScroll.speed}
          onTogglePause={autoScroll.togglePause}
          onAdjustSpeed={autoScroll.adjustSpeed}
          onStop={autoScroll.stop}
          gridInsets={gridInsets}
        />
      )}
      <BrightnessOverlay visible={overlayVisible} level={overlayLevel} />
      {autoScroll.active && (
        <AutoScrollSpeedOverlay visible={speedOverlayVisible} speed={autoScroll.speed} />
      )}
      <ParagraphControl bookKey={bookKey} viewRef={viewRef} gridInsets={gridInsets} />
      {((!docLoaded.current && loading) || navigating || viewState?.loading) && (
        <div className='absolute left-0 top-0 z-10 flex h-full w-full items-center justify-center'>
          <Spinner loading={true} />
        </div>
      )}
    </>
  );
};

export default FoliateViewer;
