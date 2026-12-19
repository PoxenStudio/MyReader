import { create } from 'zustand';

import {
  BookContent,
  BookConfig,
  PageInfo,
  BookProgress,
  ProgressSource,
  ViewSettings,
  TimeInfo,
  FIXED_LAYOUT_FORMATS,
} from '@/types/book';
import { Insets } from '@/types/misc';
import { EnvConfigType } from '@/services/environment';
import { FoliateView } from '@/types/view';
import { DocumentLoader, TOCItem } from '@/libs/document';
import {
  isPseStreamFileName,
  openPseStreamBook,
  parsePseStreamFileName,
} from '@/services/opds/pseStream';
import type { FileSystem } from '@/types/system';
import { isFeedBookUrl, parseFeedBookUrl } from '@/services/rss/feedBookUrl';
import { openFeedBookDoc } from '@/services/rss/feedReader';
import {
  BOOK_NAV_VERSION,
  computeBookNav,
  findTocItemBS,
  hydrateBookNav,
  updateToc,
} from '@/services/nav';
import {
  formatAuthors,
  formatTitle,
  getBookHash,
  getMetadataHash,
  getPrimaryLanguage,
} from '@/utils/book';
import { getBaseFilename } from '@/utils/path';
import { SUPPORTED_LANGNAMES } from '@/services/constants';
import { useSettingsStore } from './settingsStore';
import { BookData, useBookDataStore } from './bookDataStore';
import { useLibraryStore } from './libraryStore';
import { clearBookProgress, getBookProgress, setBookProgress } from './readerProgressStore';
import { uniqueId } from '@/utils/misc';

// Debug switch: logs load/parse cost when opening a book.
const DEBUG_OPEN_TIMING = true;

// An 'unread' book only becomes 'reading' after it has stayed open this long.
const READING_STATUS_DELAY_MS = 30_000;
const readingStatusTimers = new Map<string, ReturnType<typeof setTimeout>>();

const scheduleReadingStatus = (hash: string) => {
  if (readingStatusTimers.has(hash)) return;
  readingStatusTimers.set(
    hash,
    setTimeout(() => {
      readingStatusTimers.delete(hash);
      const { getBookByHash, updateBookProgress } = useLibraryStore.getState();
      const book = getBookByHash(hash);
      if (book?.readingStatus === 'unread' && book.progress) {
        updateBookProgress(hash, book.progress, undefined);
      }
    }, READING_STATUS_DELAY_MS),
  );
};

const updateLibraryReadingProgress = (id: string, pageInfo: PageInfo, persistable = true) => {
  // Remote/restore positions are display-only; don't let their fallback page
  // move the shelf's "continue reading" percentage either.
  if (!persistable) return;
  const progress: [number, number] = [pageInfo.current + 1, pageInfo.total];
  const progressPercentage = Math.round((progress[0] / progress[1]) * 100);
  // Lightweight library update — O(1) lookup, no array copy, no refreshGroups
  const { getBookByHash, updateBookProgress } = useLibraryStore.getState();
  const existingBook = getBookByHash(id);
  if (!existingBook) return;
  let newReadingStatus = existingBook.readingStatus;
  if (existingBook.readingStatus === 'unread') {
    scheduleReadingStatus(id);
  }
  if (progressPercentage >= 100 && existingBook.readingStatus !== 'finished') {
    newReadingStatus = 'finished';
  }
  updateBookProgress(id, progress, newReadingStatus);
};

const cancelReadingStatus = (hash: string) => {
  clearTimeout(readingStatusTimers.get(hash));
  readingStatusTimers.delete(hash);
};

interface ViewState {
  /* Unique key for each book view */
  key: string;
  view: FoliateView | null;
  viewerKey: string;
  isPrimary: boolean;
  loading: boolean;
  inited: boolean;
  error: string | null;
  /* `progress` moved to readerProgressStore — see that file's header for
     rationale. Use `useBookProgress(key)` for reactive subscription or
     `getBookProgress(key)` for one-shot reads. */
  ribbonVisible: boolean;
  ttsEnabled: boolean;
  /* True while the TTS mini player overlay is shown for this view. Session-
     only, never persisted. Toggled by the center tap together with the reader
     chrome; reset when the TTS session stops. */
  ttsPlayerVisible: boolean;
  /* True while the handwriting (drawing) dock is engaged for this view;
     session-only, never persisted. */
  drawingEnabled: boolean;
  /* True while an Auto Scroll session (#4998) is engaged for this view;
     session-only, never persisted. Drives the View menu checkmark. */
  autoScrollEnabled: boolean;
  syncing: boolean;
  gridInsets: Insets | null;
  /* True while the reader is showing a position requested by an external
     deep link (e.g. ?cfi=...) that the user hasn't yet confirmed by reading.
     Progress writers (auto-save, WebDAV sync) skip while this is true
     so the user's actual last-read position isn't overwritten by a preview.
     Cleared on the first user-initiated relocate (page turn / scroll). */
  previewMode: boolean;
  /* Where the current reading position came from. Only `user`/`tts`
     positions may advance the persisted/synced location; `remote` and
     `restore` relocates are display-only until the user actually reads. */
  progressSource: ProgressSource;
  /* View settings for the view:
    generally view settings have a hierarchy of global settings < book settings < view settings
    view settings for primary view are saved to book config which is persisted to config file
    omitting settings that are not changed from global settings */
  viewSettings: ViewSettings | null;
}

interface ReaderStore {
  viewStates: { [key: string]: ViewState };
  bookKeys: string[];
  hoveredBookKey: string | null;
  /* The action tab selected in the mobile bottom bar (font/color/progress);
     lives here rather than in FooterBar state so the TTS mini player can
     stack above the expanded panel. Persists across bar hide/show. */
  bottomBarTab: string;
  setBookKeys: (keys: string[]) => void;
  setHoveredBookKey: (key: string | null) => void;
  setBottomBarTab: (tab: string) => void;
  setBookmarkRibbonVisibility: (key: string, visible: boolean) => void;
  setTTSEnabled: (key: string, enabled: boolean) => void;
  setTTSPlayerVisible: (key: string, visible: boolean) => void;
  setDrawingEnabled: (key: string, enabled: boolean) => void;
  setAutoScrollEnabled: (key: string, enabled: boolean) => void;
  setIsLoading: (key: string, loading: boolean) => void;
  setIsSyncing: (key: string, syncing: boolean) => void;
  setProgress: (
    key: string,
    location: string,
    tocItem: TOCItem,
    pageItem: BookProgress['pageItem'],
    section: PageInfo,
    pageinfo: PageInfo,
    timeinfo: TimeInfo,
    range: Range,
    fraction: number,
    source?: ProgressSource,
  ) => void;
  setProgressLocation: (key: string, location: string, range?: Range | null) => void;
  setProgressPageInfo: (
    key: string,
    section: PageInfo,
    pageinfo: PageInfo,
    timeinfo: TimeInfo,
    fraction: number,
  ) => void;
  getProgress: (key: string) => BookProgress | null;
  setView: (key: string, view: FoliateView) => void;
  getView: (key: string | null) => FoliateView | null;
  getViews: () => FoliateView[];
  getViewsById: (id: string) => FoliateView[];
  setViewSettings: (key: string, viewSettings: ViewSettings) => void;
  getViewSettings: (key: string) => ViewSettings | null;

  initViewState: (
    envConfig: EnvConfigType,
    id: string,
    key: string,
    isPrimary?: boolean,
    reload?: boolean,
  ) => Promise<void>;
  clearViewState: (key: string) => void;
  getViewState: (key: string) => ViewState | null;
  getGridInsets: (key: string) => Insets | null;
  setGridInsets: (key: string, insets: Insets | null) => void;
  setViewInited: (key: string, inited: boolean) => void;
  setPreviewMode: (key: string, previewMode: boolean) => void;
  setProgressSource: (key: string, source: ProgressSource) => void;
  recreateViewer: (envConfig: EnvConfigType, key: string) => void;
}

export const useReaderStore = create<ReaderStore>((set, get) => ({
  viewStates: {},
  bookKeys: [],
  hoveredBookKey: null,
  bottomBarTab: '',
  setBookKeys: (keys: string[]) => set({ bookKeys: keys }),
  setHoveredBookKey: (key: string | null) => set({ hoveredBookKey: key }),
  setBottomBarTab: (tab: string) => set({ bottomBarTab: tab }),
  getView: (key: string | null) => (key && get().viewStates[key]?.view) || null,
  setView: (key: string, view) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: { ...state.viewStates[key]!, view },
      },
    })),
  getViews: () => Object.values(get().viewStates).map((state) => state.view!),
  getViewsById: (id: string) => {
    const { viewStates } = get();
    return Object.values(viewStates)
      .filter((state) => state.key && state.key.startsWith(id))
      .map((state) => state.view!);
  },

  clearViewState: (key: string) => {
    // Drop the per-book progress entry alongside the view state so the
    // standalone progress store doesn't leak across opens/closes.
    clearBookProgress(key);
    set((state) => {
      const viewStates = { ...state.viewStates };
      delete viewStates[key];
      const hash = getBookHash(key);
      if (!Object.keys(viewStates).some((k) => getBookHash(k) === hash)) {
        cancelReadingStatus(hash);
      }
      return { viewStates };
    });
  },
  getViewState: (key: string) => get().viewStates[key] || null,
  initViewState: async (
    envConfig: EnvConfigType,
    id: string,
    key: string,
    isPrimary = true,
    reload = false,
  ) => {
    if (DEBUG_OPEN_TIMING) performance.mark(`open-start:${key}`);
    const booksData = useBookDataStore.getState().booksData;
    const bookData = booksData[id];
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          key: '',
          view: null,
          viewerKey: '',
          isPrimary: false,
          loading: true,
          inited: false,
          error: null,
          ribbonVisible: false,
          ttsEnabled: false,
          ttsPlayerVisible: false,
          drawingEnabled: false,
          autoScrollEnabled: false,
          syncing: false,
          gridInsets: null,
          previewMode: false,
          progressSource: 'restore',
          viewSettings: null,
        },
      },
    }));
    try {
      const appService = await envConfig.getAppService();
      const { settings } = useSettingsStore.getState();
      const { getBookByHash, library } = useLibraryStore.getState();
      const book = getBookByHash(id);
      if (!book) {
        console.error(
          `Book ${id} not found in library (size=${library.length}); likely the in-memory entry was dropped by a library reload.`,
        );
        throw new Error('Book not found');
      }
      const isPseStream = !!book.url && isPseStreamFileName(book.url);
      const isFeed = !!book.url && isFeedBookUrl(book.url);
      let bookDoc = bookData?.bookDoc;
      let file: File | null = bookData?.file ?? null;
      // Per-book config and the third-party annotation module are pure IO
      // with no dependency on the document load. Kick them off here so their
      // round trips overlap with the content fetch / document parsing below
      // instead of serializing behind them.
      const configPromise = appService.loadBookConfig(book, settings);
      // Avoid an unhandled rejection if the open path fails before the
      // config awaits below are ever reached; the rejection still propagates
      // at those await sites.
      configPromise.catch(() => undefined);
      const annotationImportPromise = import('@/services/annotation');
      // Avoid an unhandled rejection if the open path throws before the
      // annotation section below ever awaits this import.
      annotationImportPromise.catch(() => undefined);
      if (!bookDoc || (!isPseStream && !isFeed && !file) || reload) {
        console.log('Loading book', key);
        if (isPseStream) {
          const data = parsePseStreamFileName(book.url!);
          const doc = await openPseStreamBook(data);
          bookDoc = doc.book;
          file = null;
        } else if (isFeed) {
          const { feedUrl } = parseFeedBookUrl(book.url!);
          // AppService publicly exposes the readFile/writeFile/exists surface of FileSystem.
          const fs = appService as unknown as FileSystem;
          bookDoc = await openFeedBookDoc(fs, book.hash, feedUrl, book.title);
          file = null;
        } else {
          // resolveNativeBookFilePath only reads `book` (it feeds the Rust
          // EPUB prefetch), so it can race the content load instead of
          // queueing behind it — one fewer serial IPC round trip on the
          // critical path.
          const loadStartedAt = performance.now();
          const [content, nativeFilePath] = await Promise.all([
            appService.loadBookContent(book) as Promise<BookContent>,
            appService.resolveNativeBookFilePath(book).catch((err: unknown) => {
              console.warn('resolveNativeBookFilePath failed', err);
              return null;
            }),
          ]);
          file = content.file;
          const openStartedAt = performance.now();
          const doc = await new DocumentLoader(file, {
            nativeFilePath: nativeFilePath ?? undefined,
          }).open();
          if (DEBUG_OPEN_TIMING) {
            const now = performance.now();
            console.log(
              `[open-perf][${book.format}][${(file.size / 1048576).toFixed(1)}MB] load=${(openStartedAt - loadStartedAt).toFixed(0)}ms parse=${(now - openStartedAt).toFixed(0)}ms`,
            );
          }
          bookDoc = doc.book;
        }
      }
      const stageAt = performance.now();
      const config = await configPromise;
      // Import annotations from third-party readers on first open. The
      // module import was already kicked off above; providers still run
      // here so the merged config lands before the first render.
      if (bookDoc.metadata.identifier) {
        const { getAnnotationProviders } = await annotationImportPromise;
        for (const provider of getAnnotationProviders()) {
          if (provider.isAvailable(appService)) {
            const merged = await provider.importAnnotations(
              appService,
              bookDoc.metadata.identifier,
              config,
            );
            if (merged !== config) {
              Object.assign(config, merged);
              await appService.saveBookConfig(book, config, settings);
            }
          }
        }
      }
      // Filter out invalid booknotes
      config.booknotes = config.booknotes?.filter((booknote) => booknote.cfi) ?? [];
      // Load cached book navigation (TOC + section fragments) or compute and persist.
      const navStartedAt = performance.now();
      let navSource = 'skip';
      if (book.format === 'EPUB' && bookDoc.rendition?.layout !== 'pre-paginated') {
        const cachedNav = await appService.loadBookNav(book);
        if (cachedNav?.version === BOOK_NAV_VERSION && process.env.NODE_ENV === 'production') {
          hydrateBookNav(bookDoc, cachedNav);
          navSource = 'cache';
        } else {
          navSource = 'compute';
          const freshNav = await computeBookNav(bookDoc);
          hydrateBookNav(bookDoc, freshNav);
          try {
            await appService.saveBookNav(book, freshNav);
          } catch (e) {
            console.warn('Failed to persist book nav cache:', e);
          }
        }
      }
      const tocStartedAt = performance.now();
      await updateToc(
        bookDoc,
        config.viewSettings?.sortedTOC ?? false,
        config.viewSettings?.convertChineseVariant ?? 'none',
      );
      if (DEBUG_OPEN_TIMING) {
        const now = performance.now();
        console.log(
          `[open-perf][stages] config+annot=${(navStartedAt - stageAt).toFixed(0)}ms nav(${navSource})=${(tocStartedAt - navStartedAt).toFixed(0)}ms toc=${(now - tocStartedAt).toFixed(0)}ms`,
        );
      }
      if (!bookDoc.metadata.title && file) {
        bookDoc.metadata.title = getBaseFilename(file.name);
      }
      book.sourceTitle = formatTitle(bookDoc.metadata.title);
      // A streamed cloud book (ensureMyBooksBookLocal's fast path — see
      // myBooksEmbedImport.ts) never goes through the normal import flow
      // (bookService.ts importBook), which is what normally fills in
      // `title`/`author` from the parsed doc — it only has the placeholder
      // `Book <bookId>` / '' set at stream time. `title`/`author` (unlike
      // `sourceTitle`) are what BookCard/BookDetailView actually render, so
      // without this they'd stay stuck on the placeholder even after the
      // file opens and its real metadata is known.
      if (book.storageType === 'cloud' && !book.downloadedAt) {
        // MyBooks' title is user-curated; the embedded entry point passes it
        // in and it also lands in metadata via the book-detail endpoint.
        const cloudTitle = book.metadata?.title;
        book.title = cloudTitle ? formatTitle(cloudTitle) : book.sourceTitle;
        const cloudAuthor = book.metadata?.author;
        if (cloudAuthor) {
          book.author = formatAuthors(cloudAuthor, book.metadata?.language);
        } else if (bookDoc.metadata.author) {
          book.author = formatAuthors(bookDoc.metadata.author, bookDoc.metadata.language);
        }
      }
      // Correct language codes mistakenly set with language names
      if (typeof bookDoc.metadata?.language === 'string') {
        if (bookDoc.metadata.language in SUPPORTED_LANGNAMES) {
          bookDoc.metadata.language = SUPPORTED_LANGNAMES[bookDoc.metadata.language]!;
        }
      }
      // Set the book's language for formerly imported books, newly imported books have this field set
      const primaryLanguage = getPrimaryLanguage(bookDoc.metadata.language);
      book.primaryLanguage = book.primaryLanguage ?? primaryLanguage;
      book.metadata = book.metadata ?? bookDoc.metadata;

      // Update series info from metadata if available and not already set on the book
      if (bookDoc.metadata.belongsTo?.series) {
        const belongsTo = bookDoc.metadata.belongsTo.series;
        const series = Array.isArray(belongsTo) ? belongsTo[0] : belongsTo;
        if (series) {
          book.metadata.series = book.metadata.series ?? formatTitle(series.name);
          book.metadata.seriesIndex =
            book.metadata.seriesIndex ?? parseFloat(series.position || '0');
          book.metadata.seriesTotal =
            book.metadata.seriesTotal ?? (series.total ? parseInt(series.total, 10) : undefined);
        }
      }
      // TODO: uncomment this when we can ensure metaHash is correctly generated for all books
      // book.metaHash = book.metaHash ?? getMetadataHash(bookDoc.metadata);
      book.metaHash = getMetadataHash(bookDoc.metadata);

      const isFixedLayout =
        bookDoc.rendition?.layout === 'pre-paginated' || FIXED_LAYOUT_FORMATS.has(book.format);
      const newBookData: BookData = { id, book, file, config, bookDoc, isFixedLayout };
      useBookDataStore.setState((state) => ({
        booksData: {
          ...state.booksData,
          [id]: newBookData,
        },
      }));
      const configViewSettings = config.viewSettings!;
      const globalViewSettings = settings.globalViewSettings;
      set((state) => ({
        viewStates: {
          ...state.viewStates,
          [key]: {
            ...state.viewStates[key],
            key,
            view: null,
            viewerKey: `${key}-${uniqueId()}`,
            isPrimary,
            loading: false,
            inited: false,
            error: null,
            ribbonVisible: false,
            ttsEnabled: false,
            ttsPlayerVisible: false,
            drawingEnabled: false,
            autoScrollEnabled: false,
            syncing: false,
            gridInsets: null,
            previewMode: false,
            progressSource: 'restore',
            viewSettings: { ...globalViewSettings, ...configViewSettings },
          },
        },
      }));
    } catch (error) {
      console.error(error);
      set((state) => ({
        viewStates: {
          ...state.viewStates,
          [key]: {
            ...state.viewStates[key],
            key: '',
            view: null,
            viewerKey: '',
            isPrimary: false,
            loading: false,
            inited: false,
            error: 'Failed to load book.',
            ribbonVisible: false,
            ttsEnabled: false,
            ttsPlayerVisible: false,
            drawingEnabled: false,
            autoScrollEnabled: false,
            syncing: false,
            gridInsets: null,
            previewMode: false,
            progressSource: 'restore',
            viewSettings: null,
          },
        },
      }));
      throw error;
    }
  },
  getViewSettings: (key: string) => get().viewStates[key]?.viewSettings || null,
  setViewSettings: (key: string, viewSettings: ViewSettings) => {
    if (!key) return;
    const id = getBookHash(key);
    const bookData = useBookDataStore.getState().booksData[id];
    const viewState = get().viewStates[key];
    if (!viewState || !bookData) return;
    if (viewState.isPrimary) {
      useBookDataStore.setState((state) => ({
        booksData: {
          ...state.booksData,
          [id]: {
            ...bookData,
            config: {
              ...bookData.config,
              updatedAt: Date.now(),
              viewSettings,
            },
          },
        },
      }));
    }
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          viewSettings,
        },
      },
    }));
  },
  // Delegates to the standalone readerProgressStore so that progress reads
  // do not subscribe the caller to readerStore. Most call sites need a
  // one-shot read (event handlers, useEffect bodies). Components that
  // genuinely depend on progress for rendering should subscribe via the
  // `useBookProgress(key)` hook exported from readerProgressStore instead.
  getProgress: (key: string) => getBookProgress(key),
  setProgress: (
    key: string,
    location: string,
    tocItem: TOCItem,
    pageItem: BookProgress['pageItem'],
    section: PageInfo,
    pageinfo: PageInfo,
    timeinfo: TimeInfo,
    range: Range,
    fraction: number,
    source: ProgressSource = 'user',
  ) => {
    const id = getBookHash(key);
    const bookData = useBookDataStore.getState().booksData[id];
    const viewState = get().viewStates[key];
    if (!viewState || !bookData) return;
    const persistable = source === 'user' || source === 'tts';

    const pageInfo = bookData.isFixedLayout ? section : pageinfo;
    const progress: [number, number] = [pageInfo.current + 1, pageInfo.total];
    updateLibraryReadingProgress(id, pageInfo, persistable);

    // Only the primary view persists progress into the shared bookData
    // config — secondary views in a parallel layout shouldn't overwrite it.
    // Remote/restore relocates are display-only: writing them here is how a
    // fallback page used to become the new reading position (#44).
    if (viewState.isPrimary && persistable) {
      useBookDataStore.setState((state) => {
        const existing = state.booksData[id];
        if (!existing?.config) return state;
        const locationChanged = existing.config.location !== location;
        return {
          booksData: {
            ...state.booksData,
            [id]: {
              ...existing,
              config: {
                ...existing.config,
                progress,
                location,
                ...(locationChanged
                  ? {
                      locationUpdatedAt: Date.now(),
                      // The old anchor describes the old position; keep the
                      // pair atomic by invalidating it until the async
                      // anchor for this new location lands.
                      rawAnchor: undefined,
                      rawAnchorCleared: true,
                    }
                  : {}),
              } as BookConfig,
            },
          },
        };
      });
    }

    // Write progress to the standalone store. This is the only setState on
    // the hot swipe path that the previous implementation routed through
    // the (much bigger) readerStore — the split here is the whole point of
    // the refactor: components subscribing to `useReaderStore()` without a
    // selector will no longer re-render per page turn.
    setBookProgress(key, {
      location,
      sectionHref: tocItem?.href,
      sectionLabel: tocItem?.label,
      pageItem,
      section,
      pageinfo,
      timeinfo,
      fraction,
      index: section.current,
      range,
      page: pageInfo.current + 1,
      source,
    } as BookProgress);
  },
  // TTS sentence marks are the progress authority while listening; layout
  // reflows must not overwrite the synced location with a page-start CFI.
  setProgressLocation: (key: string, location: string, range?: Range | null) => {
    const id = getBookHash(key);
    const viewState = get().viewStates[key];
    if (!viewState) return;
    if (viewState.isPrimary) {
      useBookDataStore.setState((state) => {
        const existing = state.booksData[id];
        if (!existing) return state;
        if (existing.config?.location === location) return state;
        return {
          booksData: {
            ...state.booksData,
            [id]: {
              ...existing,
              config: {
                ...existing.config,
                location,
                // Listening moves the reading position just like a page turn:
                // advance the clock (MyBooks/WebDAV compare it against the
                // last synced value to decide what to push) and drop the
                // anchor that described the previous spot — the push path
                // rebuilds one for this position instead of pairing a stale
                // anchor with a newer CFI.
                locationUpdatedAt: Date.now(),
                rawAnchor: undefined,
                rawAnchorCleared: true,
              } as BookConfig,
            },
          },
        };
      });
    }
    const progress = getBookProgress(key);
    if (progress) {
      // Sentence CFIs are the location authority while listening, and the
      // relocate path that normally refreshes the section fields is
      // suppressed. Keep the chapter index/label in sync or the lock-screen
      // title stays on the old chapter and the next TTS start pairs a
      // new-chapter range with a stale section index.
      const bookData = useBookDataStore.getState().booksData[id];
      let index = progress.index;
      try {
        index = get().getView(key)?.resolveCFI(location)?.index ?? index;
      } catch {
        // Unresolvable CFI: keep the last known section index.
      }
      const tocItem = bookData?.bookDoc?.toc ? findTocItemBS(bookData.bookDoc.toc, location) : null;
      setBookProgress(key, {
        ...progress,
        location,
        // A moved position with no range (the cross-section call) must not
        // keep the previous section's range: the push path would build an
        // anchor from that stale window and emit a wrong `approx` position.
        // The next sentence carries a range again.
        range: range ?? (progress.location === location ? progress.range : undefined),
        index,
        section:
          progress.section != null ? { ...progress.section, current: index } : progress.section,
        sectionLabel: tocItem?.label ?? progress.sectionLabel,
        sectionHref: tocItem?.href ?? progress.sectionHref,
        // The sync hooks only push positions a reader actually produced;
        // while listening that is the sentence follow, not a restore/reflow.
        source: 'tts',
      } as BookProgress);
    }
  },
  // Listening keeps the sentence CFI as the location authority, so the page
  // fields come from the TTS follow navigation's own relocate instead. That
  // relocate is measured on the rendered (transformed) document — the same
  // basis as a normal page turn — so page info and the library percent stay
  // current without re-deriving progress from foliate's raw section copy
  // (`getCFIProgress` parses a fresh section DOM per cold chapter, ~100–300ms,
  // and its CFI paths do not line up with the transformed text).
  setProgressPageInfo: (
    key: string,
    section: PageInfo,
    pageinfo: PageInfo,
    timeinfo: TimeInfo,
    fraction: number,
  ) => {
    const id = getBookHash(key);
    const viewState = get().viewStates[key];
    if (!viewState) return;
    const progress = getBookProgress(key);
    if (!progress) return;
    const bookData = useBookDataStore.getState().booksData[id];
    const pageInfo = bookData?.isFixedLayout ? section : pageinfo;
    // A relocate with no page total would make the percentage divide by zero
    // and wrongly promote the book to "finished".
    if (!pageInfo || !(pageInfo.total > 0)) return;
    updateLibraryReadingProgress(id, pageInfo);

    // Mirror setProgress: only the primary view persists into the shared
    // bookData config.
    if (viewState.isPrimary) {
      useBookDataStore.setState((state) => {
        const existing = state.booksData[id];
        if (!existing) return state;
        return {
          booksData: {
            ...state.booksData,
            [id]: {
              ...existing,
              config: {
                ...existing.config,
                progress: [pageInfo.current + 1, pageInfo.total],
              } as BookConfig,
            },
          },
        };
      });
    }

    setBookProgress(key, {
      ...progress,
      section,
      pageinfo,
      timeinfo,
      fraction,
      page: pageInfo.current + 1,
    } as BookProgress);
  },
  setBookmarkRibbonVisibility: (key: string, visible: boolean) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          ribbonVisible: visible,
        },
      },
    })),

  setTTSEnabled: (key: string, enabled: boolean) =>
    set((state) => {
      // Manager stops can race a book close; never create a partial ViewState.
      if (!state.viewStates[key]) return state;
      return {
        viewStates: {
          ...state.viewStates,
          [key]: {
            ...state.viewStates[key]!,
            ttsEnabled: enabled,
          },
        },
      };
    }),

  setTTSPlayerVisible: (key: string, visible: boolean) =>
    set((state) => {
      // Manager stops can race a book close; never create a partial ViewState.
      if (!state.viewStates[key]) return state;
      return {
        viewStates: {
          ...state.viewStates,
          [key]: {
            ...state.viewStates[key]!,
            ttsPlayerVisible: visible,
          },
        },
      };
    }),

  setDrawingEnabled: (key: string, enabled: boolean) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          drawingEnabled: enabled,
        },
      },
    })),

  setAutoScrollEnabled: (key: string, enabled: boolean) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          autoScrollEnabled: enabled,
        },
      },
    })),

  setIsLoading: (key: string, loading: boolean) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          loading,
        },
      },
    })),

  setIsSyncing: (key: string, syncing: boolean) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          syncing,
        },
      },
    })),

  getGridInsets: (key: string) =>
    get().viewStates[key]?.gridInsets || { top: 0, right: 0, bottom: 0, left: 0 },
  setGridInsets: (key: string, insets: Insets | null) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          gridInsets: insets,
        },
      },
    })),

  setViewInited: (key: string, inited: boolean) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          inited,
        },
      },
    })),

  setPreviewMode: (key: string, previewMode: boolean) =>
    set((state) => ({
      viewStates: {
        ...state.viewStates,
        [key]: {
          ...state.viewStates[key]!,
          previewMode,
        },
      },
    })),

  setProgressSource: (key: string, source: ProgressSource) =>
    set((state) => {
      const viewState = state.viewStates[key];
      if (!viewState || viewState.progressSource === source) return state;
      return {
        viewStates: {
          ...state.viewStates,
          [key]: { ...viewState, progressSource: source },
        },
      };
    }),

  recreateViewer: (envConfig: EnvConfigType, key: string) => {
    const id = getBookHash(key);
    get()
      .initViewState(envConfig, id, key, true, true)
      .then(() => {
        set((state) => ({
          viewStates: {
            ...state.viewStates,
            [key]: {
              ...state.viewStates[key]!,
              viewerKey: `${key}-${uniqueId()}`,
            },
          },
        }));
      });
  },
}));
