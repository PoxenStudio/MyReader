'use client';

import { logTime } from '@/utils/misc';
import clsx from 'clsx';
import * as React from 'react';
import { MdChevronRight } from 'react-icons/md';
import { useState, useRef, useEffect, Suspense, useCallback } from 'react';
import { ReadonlyURLSearchParams, useSearchParams } from 'next/navigation';

import { Book } from '@/types/book';
import { AppService, DeleteAction } from '@/types/system';
import {
  buildBookLookupIndex,
  collectKnownSourcePaths,
  normalizeFilePathForIndex,
  selectNewImportableFiles,
} from '@/services/bookService';
import { navigateToLibrary, navigateToLogin, navigateToReader } from '@/utils/nav';
import { getCoverFilename, getBookWithUpdatedMetadata, listFormater } from '@/utils/book';
import { getImportErrorMessage } from '@/services/errors';
import { ingestFile } from '@/services/ingestService';
import { eventDispatcher } from '@/utils/event';
import { ProgressPayload } from '@/utils/transfer';
import { throttle } from '@/utils/throttle';
import { transferManager } from '@/services/transferManager';
import { getDirPath, getFilename, joinPaths } from '@/utils/path';
import { parseOpenWithFiles } from '@/helpers/openWith';
import { isTauriAppPlatform, isWebAppPlatform } from '@/services/environment';
import { checkForAppUpdates, checkAppReleaseNotes } from '@/helpers/updater';
import { impactFeedback } from '@tauri-apps/plugin-haptics';
import { getCurrentWebview } from '@tauri-apps/api/webview';

import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useThemeStore } from '@/store/themeStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useMediaQuery } from 'react-responsive';
import { usePullToRefresh } from '@/hooks/usePullToRefresh';
import { useTheme } from '@/hooks/useTheme';
import { useUICSS } from '@/hooks/useUICSS';
import { useDemoBooks } from './hooks/useDemoBooks';
import { useAutoImportFolders } from './hooks/useAutoImportFolders';
import { useOPDSSubscriptions } from '@/hooks/useOPDSSubscriptions';
import { useAutoSyncReadingBooks } from '@/hooks/useAutoSyncReadingBooks';
import { useBookDataStore } from '@/store/bookDataStore';
import { useTransferStore } from '@/store/transferStore';
import { useBackgroundTexture } from '@/hooks/useBackgroundTexture';
import { getLibraryViewSettings } from '@/helpers/settings';
import { useAppUrlIngress } from '@/hooks/useAppUrlIngress';
import { useOpenWithBooks } from '@/hooks/useOpenWithBooks';
import { useOpenAnnotationLink } from '@/hooks/useOpenAnnotationLink';
import { useOpenBookLink } from '@/hooks/useOpenBookLink';
import { useReadingWidget } from '@/hooks/useReadingWidget';
import { useClipUrlIngress } from '@/hooks/useClipUrlIngress';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { SelectedFile, useFileSelector } from '@/hooks/useFileSelector';
import { lockScreenOrientation, selectDirectory } from '@/utils/bridge';
import { requestStoragePermission } from '@/utils/permission';
import { SUPPORTED_BOOK_EXTS } from '@/services/constants';
import {
  tauriHandleClose,
  tauriHandleSetAlwaysOnTop,
  tauriHandleToggleFullScreen,
  tauriQuitApp,
} from '@/utils/window';

import { LibraryGroupByType } from '@/types/settings';
import { BookMetadata } from '@/libs/document';
import { AboutWindow } from '@/components/AboutWindow';
import { KeyboardShortcutsHelp } from '@/components/KeyboardShortcutsHelp';
import { BookDetailModal } from '@/components/metadata';
import { UpdaterWindow } from '@/components/UpdaterWindow';
import { CatalogDialog } from './components/OPDSDialog';
import { FeedsView } from './components/feeds/FeedsView';
import AddFeedModal from './components/feeds/AddFeedModal';
import { fetchAndParseFeed } from '@/services/rss/feedClient';
import { createFeedBook, generateFeedCoverSvg, rasterizeCoverSvg } from '@/services/rss/feedBook';
import { MigrateDataWindow } from './components/MigrateDataWindow';
import { BackupWindow } from './components/BackupWindow';
import { CacheManagerWindow } from './components/CacheManagerWindow';
import { useDragDropImport } from './hooks/useDragDropImport';
import { useTransferQueue } from '@/hooks/useTransferQueue';
import { useAppRouter } from '@/hooks/useAppRouter';
import { Toast } from '@/components/Toast';
import {
  createBookGroups,
  ensureLibraryGroupByType,
  findGroupById,
  getBreadcrumbs,
  buildSearchFullQuery,
  SearchCategory,
} from './utils/libraryUtils';
import Spinner from '@/components/Spinner';
import LibraryHeader from './components/LibraryHeader';
import Bookshelf from './components/Bookshelf';
import LibraryEmptyState from './components/LibraryEmptyState';
import GroupHeader from './components/GroupHeader';
import FailedImportsDialog, { FailedImport } from './components/FailedImportsDialog';
import ImportFromFolderDialog, {
  ImportFromFolderResult,
} from './components/ImportFromFolderDialog';
import ImportFromUrlDialog from './components/ImportFromUrlDialog';
import NowPlayingBar from './components/NowPlayingBar';
import AudiobookMiniBar from './components/audiobook/AudiobookMiniBar';
import AudiobookPlayerSheet from './components/audiobook/AudiobookPlayerSheet';
import { ttsSessionManager } from '@/services/tts';
import { convertToEpubWithWorker } from '@/services/send/conversion/conversionWorker';
import { getClipOptions } from '@/services/send/clipOptions';
import { invoke } from '@tauri-apps/api/core';
import useShortcuts from '@/hooks/useShortcuts';
import { useCustomFonts } from '@/hooks/useCustomFonts';
import DropIndicator from '@/components/DropIndicator';
import SettingsDialog from '@/components/settings/SettingsDialog';
import ModalPortal from '@/components/ModalPortal';
import ErrorMessageDialog from '@/components/ErrorMessageDialog';
import TransferQueuePanel from './components/TransferQueuePanel';
import LibraryDrawer from './components/LibraryDrawer';
import UploadFab from './components/UploadFab';
// MyBooks API imports
import { getBooksByType, searchBooks } from '@/services/mybooksService';
import { convertMyBooksToLocalBooks, resolveCloudBooksPageAppend } from '@/utils/bookConverter';
import MetaList from './components/MetaList';
import FolderBrowser from './components/FolderBrowser';
import { useMetaList } from './hooks/useMetaList';
import ReadingStatsView from '@/components/stats/ReadingStatsView';

/** Skip tiny non-book artifacts during folder auto-scan (matches the manual import dialog default). */
const AUTO_IMPORT_MIN_SIZE_BYTES = 20 * 1024;

/**
 * Key used to persist the last directory the user imported books from.
 * Stored in localStorage so re-opening the dialog (even across app
 * restarts) seeds the path field with their previous choice — this
 * mirrors the behaviour of native file pickers on most desktop OSes.
 */
const LAST_IMPORT_FOLDER_KEY = 'readest:lastImportFolder';
/**
 * Key used to persist the user's last "Folder Structure" choice
 * ('keep' vs 'flatten'). Restored as the default radio selection on
 * the next dialog open.
 */
const LAST_IMPORT_FOLDER_MODE_KEY = 'readest:lastImportFolderMode';
/**
 * Key used to persist the comma-separated list of FormatGroup ids the
 * user last ticked, e.g. "epub,pdf". Empty / missing falls back to the
 * dialog's built-in default ("epub,pdf").
 */
const LAST_IMPORT_FOLDER_FORMATS_KEY = 'readest:lastImportFolderFormats';
/**
 * Key used to persist the last "File size larger than" threshold (KB).
 * Stored as a stringified non-negative integer.
 */
const LAST_IMPORT_FOLDER_MIN_SIZE_KEY = 'readest:lastImportFolderMinSizeKB';
/**
 * Key used to persist the last "Read books in place" toggle value
 * (`'1'` or `'0'`). Restored as the dialog's initial toggle state.
 * The toggle only matters for fresh, not-yet-registered folders —
 * once a folder is registered as an external library folder, the
 * dialog forces the toggle ON regardless of this value.
 */
const LAST_IMPORT_FOLDER_READ_IN_PLACE_KEY = 'readest:lastImportFolderReadInPlace';
/**
 * Number of cloud books fetched per page (initial load and each "Load More"
 * click).
 */
const CLOUD_BOOKS_PAGE_SIZE = 20;
const DEBUG_DOWNLOAD_TIMING = true;

const LibraryPageWithSearchParams = () => {
  const searchParams = useSearchParams();
  return <LibraryPageContent searchParams={searchParams} />;
};

const LibraryPageContent = ({ searchParams }: { searchParams: ReadonlyURLSearchParams | null }) => {
  const router = useAppRouter();
  const { envConfig, appService } = useEnv();
  const { user, isAdmin, status: loginStatus } = useAuth();
  const source = searchParams?.get('source') || 'local';
  // The reading-statistics page is a MyBooks-backed view that lives inside
  // the library chrome but has no bookshelf of its own.
  const isStatsView = source === 'cloud' && searchParams?.get('type') === 'stats';
  const {
    library: libraryBooks,
    libraryLoaded: libraryLoadedFromDisk,
    isSyncing,
    syncProgress,
    updateBook,
    updateBooks,
    setLibrary,
    getGroupId,
    getGroupName,
    checkOpenWithBooks,
    checkLastOpenBooks,
    setCheckOpenWithBooks,
    setCheckLastOpenBooks,
  } = useLibraryStore();
  const _ = useTranslation();
  const { selectFiles } = useFileSelector(appService, _);
  const { safeAreaInsets: insets, isRoundedWindow } = useThemeStore();
  const { clearBookData } = useBookDataStore();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { isSettingsDialogOpen, setSettingsDialogOpen } = useSettingsStore();
  // Field selector, not `const { isTransferQueueOpen } = useTransferStore()`:
  // a whole-store subscription re-renders the entire library tree on every
  // transfer progress tick (~10/sec per active upload), freezing the app
  // during a bulk cloud upload (issue #5047).
  const isTransferQueueOpen = useTransferStore((state) => state.isTransferQueueOpen);

  // Hydrate the custom-font store from persisted settings so the Font
  // panel sees imported fonts even when opened straight from the library.
  useCustomFonts();
  const [showCatalogManager, setShowCatalogManager] = useState(
    searchParams?.get('opds') === 'true',
  );
  const [showFeeds, setShowFeeds] = useState(false);
  const [showAddFeed, setShowAddFeed] = useState(false);
  const [showImportFromUrl, setShowImportFromUrl] = useState(false);
  const [loading, setLoading] = useState(false);
  // Seed from the library store: if we already have books in memory (the
  // common reader → library return path), treat the page as loaded
  // immediately. This prevents `showBookshelf` from briefly being false on
  // remount, which used to flash a placeholder before `initLibrary` finished.
  const [libraryLoaded, setLibraryLoaded] = useState(() => libraryBooks.length > 0);
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [isSelectAll, setIsSelectAll] = useState(false);
  const [isSelectNone, setIsSelectNone] = useState(false);
  const [showDetailsBook, setShowDetailsBook] = useState<Book | null>(null);
  const [uploadErrorDialog, setUploadErrorDialog] = useState<{
    title: string;
    message: string;
  } | null>(null);
  const [failedImportsModal, setFailedImportsModal] = useState<FailedImport[] | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const isDesktop = useMediaQuery({ minWidth: 1024 });

  useEffect(() => {
    setIsDrawerOpen(isDesktop);
  }, [isDesktop]);
  // "Import from folder" dialog state. Held as a small object rather
  // than a boolean because we need a default starting directory to seed
  // the path field, and we want the dialog to remain mounted long
  // enough for the platform's folder picker to overlay it.
  const [importFromFolderState, setImportFromFolderState] = useState<{
    initialDirectory: string;
    initialFolderMode: 'keep' | 'flatten';
    initialSelectedGroupIds?: string[];
    initialMinSizeKB?: number;
    initialReadInPlace?: boolean;
    initialAutoImport?: boolean;
  } | null>(null);
  const [currentGroupPath, setCurrentGroupPath] = useState<string | undefined>(undefined);
  const [currentSeriesAuthorGroup, setCurrentSeriesAuthorGroup] = useState<{
    groupBy: typeof LibraryGroupByType.Series | typeof LibraryGroupByType.Author;
    groupName: string;
  } | null>(null);
  const [booksTransferProgress, setBooksTransferProgress] = useState<{
    [key: string]: number | null;
  }>({});
  const [pendingNavigationBookIds, setPendingNavigationBookIds] = useState<string[] | null>(null);
  const isInitiating = useRef(false);

  // Cloud books state
  const [cloudBooks, setCloudBooks] = useState<Book[]>([]);
  const [cloudBooksLoading, setCloudBooksLoading] = useState(false);
  const [cloudBooksTotal, setCloudBooksTotal] = useState(0);
  const [cloudBooksPage, setCloudBooksPage] = useState(1);
  // True while a "load more" page request is in flight. Disables the Load
  // More button so a fast double-click can't fire two concurrent page
  // requests (which would otherwise race for cloudBooksPage and could let a
  // stale response overwrite a newer total correction).
  const [cloudBooksLoadingMore, setCloudBooksLoadingMore] = useState(false);
  // True when the last "load more" page request failed (network error etc).
  // Swaps the Load More button to a "Network error · Retry" affordance
  // instead of silently reverting to normal and leaving the user unsure
  // whether more books exist.
  const [cloudBooksLoadMoreFailed, setCloudBooksLoadMoreFailed] = useState(false);
  // Tracks the highest cloud-books page whose "load more" fetch has already
  // been kicked off, so an unrelated re-run of the load-more effect (Strict
  // Mode's double-invoke in dev, or searchParams changing reference without
  // changing the params the fetch actually reads) doesn't re-fetch and
  // re-append the same page — which duplicated books/keys, see issue report
  // "刷新书架...向下划时不断出现重复的书籍".
  const lastFetchedCloudPageRef = useRef(1);

  // Meta list state for cloud books
  const [selectedMetaType, setSelectedMetaType] = useState<
    'author' | 'tag' | 'publisher' | 'series' | 'language' | 'rating' | 'categories'
  >('categories');
  const [showAllMeta, setShowAllMeta] = useState(false);

  const {
    items: metaItems,
    pins: metaPins,
    total: metaTotal,
    loading: metaLoading,
    refresh: refreshMeta,
  } = useMetaList(selectedMetaType);

  const iconSize = useResponsiveSize(18);
  const viewSettings = settings.globalViewSettings;
  const demoBooks = useDemoBooks();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const handleScrollerRef = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
  }, []);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  // Tracks paths that failed to import in this session so auto-import does not
  // re-attempt (and re-toast) them on every subsequent folder scan.
  const autoImportFailedPathsRef = useRef<Set<string>>(new Set());

  const getScrollKey = (group: string) => `library-scroll-${group || 'all'}`;

  const saveScrollPosition = (group: string) => {
    if (scrollRef.current) {
      sessionStorage.setItem(getScrollKey(group), scrollRef.current.scrollTop.toString());
    }
  };

  const restoreScrollPosition = useCallback((group: string) => {
    const savedPosition = sessionStorage.getItem(getScrollKey(group));
    if (savedPosition && scrollRef.current) {
      scrollRef.current.scrollTop = parseInt(savedPosition, 10);
    }
  }, []);

  useTheme({ systemUIVisible: true, appThemeColor: 'base-200' });
  useUICSS();

  // Apply the library's own background texture (separate from the reader's,
  // issue #4743). Re-applies on mount so returning from a textured book
  // restores the library background, and whenever the library texture — or the
  // reader/global texture it inherits when unset — changes from the Color panel.
  const { applyBackgroundTexture } = useBackgroundTexture();
  useEffect(() => {
    applyBackgroundTexture(envConfig, getLibraryViewSettings(settings));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    envConfig,
    applyBackgroundTexture,
    settings.libraryBackgroundTextureId,
    settings.libraryBackgroundOpacity,
    settings.libraryBackgroundSize,
    settings.globalViewSettings?.backgroundTextureId,
    settings.globalViewSettings?.backgroundOpacity,
    settings.globalViewSettings?.backgroundSize,
  ]);

  useAppUrlIngress();
  useOpenWithBooks();
  useOpenAnnotationLink();
  useOpenBookLink();
  useReadingWidget();
  useClipUrlIngress();
  useTransferQueue(libraryLoaded);

  const { checkOPDSSubscriptions } = useOPDSSubscriptions();
  const { syncReadingBooks } = useAutoSyncReadingBooks();
  const { isDragging } = useDragDropImport();

  usePullToRefresh(
    scrollRef,
    async () => {
      if (!user) {
        navigateToLogin(router);
        return;
      }
      checkOPDSSubscriptions(true);
    },
    async () => {
      if (!user) {
        navigateToLogin(router);
        return;
      }
      checkOPDSSubscriptions(true);
    },
  );
  useShortcuts({
    onToggleFullscreen: async () => {
      if (isTauriAppPlatform()) {
        await tauriHandleToggleFullScreen();
      }
    },
    onCloseWindow: async () => {
      if (isTauriAppPlatform()) {
        await tauriHandleClose();
      }
    },
    onQuitApp: async () => {
      if (isTauriAppPlatform()) {
        await tauriQuitApp();
      }
    },
    onOpenFontLayoutSettings: () => {
      setSettingsDialogOpen(true);
    },
    onOpenBooks: () => {
      handleImportBooksFromFiles();
    },
  });

  useEffect(() => {
    sessionStorage.setItem('lastLibraryParams', searchParams?.toString() || '');
  }, [searchParams]);

  // Strip the empty `group=` param that `handleLibraryNavigation` sets as a
  // workaround for a Next.js 16.2 static-export regression (see the NOTE
  // above `handleLibraryNavigation` for full context). This effect runs
  // after the router.replace() has committed, so React has already
  // re-rendered with the new (empty) group state; we're only rewriting the
  // URL cosmetically via window.history.replaceState — Next.js' patched
  // replaceState will pick up the new canonical URL without triggering
  // another navigation.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (searchParams?.get('group') !== '') return;
    const url = new URL(window.location.href);
    url.searchParams.delete('group');
    const cleanHref = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(null, '', cleanHref);
  }, [searchParams]);

  // Unified navigation function that handles scroll position and direction.
  // Workaround for a Next.js 16.2 static-export regression: navigating to a
  // same-pathname URL with an empty search string causes `router.replace()`
  // to silently no-op (e.g. `/library?group=foo` -> `/library`), which broke
  // the breadcrumb "All" button. By always calling `params.set('group',
  // targetGroup)` — including when `targetGroup` is an empty string — the
  // resulting URL becomes `/library?group=` instead of `/library`, which
  // Next.js does commit. The trailing empty `group=` is stripped via a
  // cleanup effect below (purely cosmetic URL rewrite). See
  // https://github.com/readest/readest/issues/3782.
  const handleLibraryNavigation = useCallback(
    (targetGroup: string) => {
      const currentGroup = searchParams?.get('group') || '';

      // Save current scroll position BEFORE navigation
      saveScrollPosition(currentGroup);

      // Detect and set navigation direction
      const direction = currentGroup && !targetGroup ? 'back' : 'forward';
      document.documentElement.setAttribute('data-nav-direction', direction);

      // Build query params — always `set` so the search string is non-empty
      // even when targetGroup is '' (the Next.js 16.2 workaround).
      const params = new URLSearchParams(searchParams?.toString());
      params.set('group', targetGroup);

      navigateToLibrary(router, `${params.toString()}`);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchParams, router],
  );

  const handleBackUpOneGroupLevel = () => {
    if (!currentGroupPath) return;
    const segments = currentGroupPath.split('/');
    const parentPath = segments.length > 1 ? segments.slice(0, -1).join('/') : undefined;
    const parentGroupId = parentPath ? getGroupId(parentPath) || '' : '';
    setIsSelectAll(false);
    setIsSelectNone(false);
    handleLibraryNavigation(parentGroupId);
  };

  const handleBackUpOneGroupLevelRef = useRef(handleBackUpOneGroupLevel);
  handleBackUpOneGroupLevelRef.current = handleBackUpOneGroupLevel;
  const triggerBackUpOneGroupLevel = useCallback(() => handleBackUpOneGroupLevelRef.current(), []);

  useKeyDownActions({
    onCancel: triggerBackUpOneGroupLevel,
    enabled: !!appService?.isAndroidApp && !!currentGroupPath,
  });

  useEffect(() => {
    const doCheckAppUpdates = async () => {
      if (appService?.hasUpdater && settings.autoCheckUpdates) {
        await checkForAppUpdates(_, true, settings.updateChannel);
      } else if (appService?.hasUpdater === false) {
        checkAppReleaseNotes();
      }
    };
    if (settings.alwaysOnTop) {
      tauriHandleSetAlwaysOnTop(settings.alwaysOnTop);
    }
    doCheckAppUpdates();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService?.hasUpdater, settings]);

  useEffect(() => {
    if (appService?.isMobileApp) {
      lockScreenOrientation({ orientation: 'auto' });
    }
  }, [appService]);

  useEffect(() => {
    if (appService?.hasWindow) {
      const currentWebview = getCurrentWebview();
      const unlisten = currentWebview.listen('close-reader-window', async () => {
        // Reader windows are independent Tauri webviews with their own
        // libraryStore instance — progress / readingStatus / move-to-front
        // updates from the reader window do NOT propagate to this main
        // window's store. Reload from disk so the library reflects the
        // changes the reader just persisted.
        const appService = await envConfig.getAppService();
        const settings = await appService.loadSettings();
        const library = await appService.loadLibraryBooks();
        setSettings(settings);
        setLibrary(library);
      });
      return () => {
        unlisten.then((fn) => fn());
      };
    }
    return;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService, envConfig]);

  const handleImportBookFiles = useCallback(async (event: CustomEvent) => {
    const selectedFiles: SelectedFile[] = event.detail.files;
    const groupId: string = event.detail.groupId || '';
    if (selectedFiles.length === 0) return;
    await importBooks(selectedFiles, groupId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleImportBookDirectory = useCallback(async (event: CustomEvent) => {
    const dirPath: string | undefined = event.detail?.path;
    if (!dirPath) return;
    await handleImportBooksFromDirectory(dirPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    eventDispatcher.on('import-book-files', handleImportBookFiles);
    eventDispatcher.on('import-book-directory', handleImportBookDirectory);
    return () => {
      eventDispatcher.off('import-book-files', handleImportBookFiles);
      eventDispatcher.off('import-book-directory', handleImportBookDirectory);
    };
  }, [handleImportBookFiles, handleImportBookDirectory]);

  // Uploads are queued and run in the background (transferManager), so a
  // failure surfaces well after the "Upload" action in BookshelfItem/
  // BookDetailView has returned — a single listener here covers both.
  useEffect(() => {
    const handleUploadErrorDialog = (event: CustomEvent) => {
      const detail = event.detail as { title?: string; message?: string } | undefined;
      if (!detail?.message) return;
      setUploadErrorDialog({ title: detail.title ?? _('Error'), message: detail.message });
    };
    eventDispatcher.on('show-error-message-dialog', handleUploadErrorDialog);
    return () => {
      eventDispatcher.off('show-error-message-dialog', handleUploadErrorDialog);
    };
  }, [_]);

  useEffect(() => {
    if (!libraryBooks.some((book) => !book.deletedAt)) {
      handleSetSelectMode(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryBooks]);

  const processOpenWithFiles = useCallback(
    async (appService: AppService, openWithFiles: string[], libraryBooks: Book[]) => {
      const settings = await appService.loadSettings();
      const bookIds: string[] = [];
      for (const file of openWithFiles) {
        console.log('Open with book:', file);
        try {
          const temp = appService.isMobile ? false : !settings.autoImportBooksOnOpen;
          // A file shared into MyReader on mobile (the OS share-sheet) is a
          // "Send to MyReader" capture — force it to the cloud so it syncs to
          // every device. Desktop "open with" keeps the autoUpload setting.
          const book = await ingestFile(
            {
              file,
              books: libraryBooks,
              transient: temp,
              forceUpload: !!appService.isMobile && !!user,
            },
            { appService, settings, isLoggedIn: !!user },
          );
          if (book) {
            bookIds.push(book.hash);
          }
        } catch (error) {
          console.log('Failed to import book:', file, error);
        }
      }
      setLibrary(libraryBooks);
      appService.saveLibraryBooks(libraryBooks);

      console.log('Opening books:', bookIds);
      if (bookIds.length > 0) {
        setPendingNavigationBookIds(bookIds);
        return true;
      }
      return false;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const handleOpenLastBooks = async (
    appService: AppService,
    lastBookIds: string[],
    libraryBooks: Book[],
  ) => {
    if (lastBookIds.length === 0) return false;
    const bookIds: string[] = [];
    for (const bookId of lastBookIds) {
      const book = libraryBooks.find((b) => b.hash === bookId && b.readingStatus !== 'finished');
      if (book && (await appService.isBookAvailable(book))) {
        bookIds.push(book.hash);
      }
    }
    console.log('Opening last books:', bookIds);
    if (bookIds.length > 0) {
      setPendingNavigationBookIds(bookIds);
      return true;
    }
    return false;
  };

  const handleShowFeeds = () => {
    setShowAddFeed(true);
  };

  const handleAddFeedSubmit = async (url: string) => {
    const parsed = await fetchAndParseFeed(url);
    const book = createFeedBook(url, parsed);
    if (appService) {
      try {
        const cover = generateFeedCoverSvg(url, book.title);
        const pngBytes = await rasterizeCoverSvg(cover);
        await appService.createDir(book.hash, 'Books', true);
        await appService.writeFile(getCoverFilename(book), 'Books', pngBytes);
        book.coverImageUrl = await appService.generateCoverImageUrl(book);
      } catch (e) {
        console.warn('Failed to generate feed book cover:', e);
      }
    }
    await useLibraryStore.getState().updateBooks(envConfig, [book]);
    eventDispatcher.dispatch('toast', {
      type: 'success',
      message: _('Subscribed to "{{title}}"', { title: book.title }),
      timeout: 3000,
    });
  };

  const handleShowOPDSDialog = () => {
    setShowCatalogManager(true);
  };

  const handleDismissOPDSDialog = () => {
    setShowCatalogManager(false);
    const params = new URLSearchParams(searchParams?.toString());
    params.delete('opds');
    navigateToLibrary(router, `${params.toString()}`);
  };

  useEffect(() => {
    if (pendingNavigationBookIds) {
      const bookIds = pendingNavigationBookIds;
      setPendingNavigationBookIds(null);
      if (bookIds.length > 0) {
        navigateToReader(router, bookIds);
      }
    }
  }, [pendingNavigationBookIds, appService, router]);

  useEffect(() => {
    if (isInitiating.current) return;
    isInitiating.current = true;

    // Reuse the in-store library only when it was actually loaded from disk.
    // Gating on `length > 0` was unsafe: a transient "Open with" entry made the
    // store non-empty before any disk load, so this skipped loadLibraryBooks and
    // a later save persisted the partial library (wiping library.json).
    const hasCachedLibrary = libraryLoadedFromDisk;
    const loadingTimeout = hasCachedLibrary ? null : setTimeout(() => setLoading(true), 500);
    const initLibrary = async () => {
      const appService = await envConfig.getAppService();
      const settings = await appService.loadSettings();
      setSettings(settings);

      // Re-grant fs_scope / asset_protocol_scope for every external
      // library folder the user registered in a previous session, so
      // in-place books under those roots are immediately readable
      // through both `dir_scanner::read_dir` and the fs plugin.
      // Best-effort — `allowPathsInScopes` swallows its own errors.
      // On iOS the corresponding native-bridge plugin separately
      // re-acquires security-scoped resources via persisted
      // bookmarks (see InPlaceFolderBookmarkStore in
      // NativeBridgePlugin.swift); here we just sync Tauri's in-memory
      // scope set with the persisted intent.
      const externalRoots = settings.externalLibraryFolders ?? [];
      if (externalRoots.length > 0 && appService.allowPathsInScopes) {
        await appService.allowPathsInScopes(externalRoots, true);
      }

      // Reuse the library from the store when we return from the reader
      const library = hasCachedLibrary ? libraryBooks : await appService.loadLibraryBooks();
      let opened = false;
      if (checkOpenWithBooks) {
        opened = await handleOpenWithBooks(appService, library);
      }
      setCheckOpenWithBooks(opened);
      if (!opened && checkLastOpenBooks && settings.openLastBooks) {
        opened = await handleOpenLastBooks(appService, settings.lastOpenBooks, library);
      }
      setCheckLastOpenBooks(opened);

      // Skip the redundant setLibrary on the cached path: the store already
      // contains the same array reference, and a no-op set would still
      // trigger refreshGroups (O(n) MD5) and a full Bookshelf re-render.
      // The cold path or the openWith / openLast path may have produced a
      // different `library` reference (intent-imported books) — only then
      // do we commit it.
      if (!hasCachedLibrary || library !== libraryBooks) {
        setLibrary(library);
      }
      setLibraryLoaded(true);
      if (loadingTimeout) clearTimeout(loadingTimeout);
      setLoading(false);
    };

    const handleOpenWithBooks = async (appService: AppService, library: Book[]) => {
      const openWithFiles = (await parseOpenWithFiles(appService)) || [];

      if (openWithFiles.length > 0) {
        return await processOpenWithFiles(appService, openWithFiles, library);
      }
      return false;
    };

    initLibrary();
    return () => {
      setCheckOpenWithBooks(false);
      setCheckLastOpenBooks(false);
      isInitiating.current = false;
    };
    // searchParams is used to tigger parsing OPEN_WITH_FILES
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  useEffect(() => {
    const group = searchParams?.get('group') || '';
    const groupName = getGroupName(group);
    setCurrentGroupPath(groupName);
  }, [libraryBooks, searchParams, getGroupName]);

  useEffect(() => {
    const group = searchParams?.get('group') || '';
    restoreScrollPosition(group);
  }, [searchParams, restoreScrollPosition]);

  // Load cloud books when source/type changes
  useEffect(() => {
    const source = searchParams?.get('source') || 'local';
    const type = searchParams?.get('type') || 'all';
    const itemName = searchParams?.get('item');

    // A fresh listing always starts at page 1; forget whichever "load more"
    // page was last fetched for the previous listing so the load-more effect
    // below doesn't mistake it for already having fetched this listing's
    // page 1.
    lastFetchedCloudPageRef.current = 1;

    if (source !== 'cloud') {
      // Reset cloud books state when switching to local
      setCloudBooks([]);
      setCloudBooksTotal(0);
      setCloudBooksPage(1);
      setCloudBooksLoading(false);
      setCloudBooksLoadingMore(false);
      setCloudBooksLoadMoreFailed(false);
      return;
    }

    if (type === 'stats') {
      // The statistics view has no book list; keep the bookshelf state empty
      // instead of asking MyBooks for a "stats" book type.
      setCloudBooks([]);
      setCloudBooksTotal(0);
      setCloudBooksPage(1);
      setCloudBooksLoading(false);
      setCloudBooksLoadingMore(false);
      setCloudBooksLoadMoreFailed(false);
      return;
    }

    // Update meta type when type changes
    type MetaType =
      | 'author'
      | 'tag'
      | 'publisher'
      | 'series'
      | 'language'
      | 'rating'
      | 'categories';
    const metaTypes: MetaType[] = [
      'author',
      'tag',
      'publisher',
      'series',
      'language',
      'rating',
      'categories',
    ];
    const isMetaType = (value: string): value is MetaType =>
      (metaTypes as string[]).includes(value);
    if (isMetaType(type)) {
      setSelectedMetaType(type);
      setShowAllMeta(false);
    }

    // Load cloud books - only when itemName is specified (viewing specific category/author/etc)
    // or when type is not a meta type
    const loadCloudBooks = async () => {
      setCloudBooksLoading(true);
      try {
        let result;
        if (type === 'search') {
          const category = (searchParams?.get('cat') as SearchCategory) || 'all';
          const query = searchParams?.get('q') || '';
          const fullQuery = buildSearchFullQuery(category, query);
          result = fullQuery
            ? await searchBooks(fullQuery, 1, CLOUD_BOOKS_PAGE_SIZE)
            : { books: [], total: 0 };
        } else {
          const bookType = type;
          const name = itemName ? itemName : undefined;
          result = await getBooksByType(bookType, 1, CLOUD_BOOKS_PAGE_SIZE, name);
        }
        const convertedBooks = convertMyBooksToLocalBooks(result.books);
        setCloudBooks(convertedBooks);
        // MyBooks' reported total can also be an undercount (as well as an
        // overcount, handled separately for "load more") — never show a
        // total smaller than what we actually just received.
        setCloudBooksTotal(Math.max(result.total, convertedBooks.length));
        setCloudBooksPage(1);
      } catch (error) {
        // Can't reach MyBooks (offline, etc.) — degrade to an empty list
        // rather than showing an error; the offline indicator in the
        // header covers connectivity status.
        console.error('Failed to load cloud books:', error);
        setCloudBooks([]);
        setCloudBooksTotal(0);
      } finally {
        setCloudBooksLoading(false);
      }
    };

    // Load books only when viewing a specific item or when type is not a meta type
    if (itemName || !isMetaType(type)) {
      loadCloudBooks();
    } else {
      // Reset books when viewing meta list
      setCloudBooks([]);
      setCloudBooksTotal(0);
      setCloudBooksPage(1);
      setCloudBooksLoading(false);
      setCloudBooksLoadingMore(false);
      setCloudBooksLoadMoreFailed(false);
    }
  }, [searchParams, _]);

  // Fetches one cloud-books page and merges it into the shelf. Shared by the
  // auto "load more" effect below (page increments) and the manual retry
  // button (re-fetches the same page after a failure) — kept as one function
  // so both paths apply the exact same merge/total-correction rules.
  const fetchCloudBooksPage = useCallback(
    async (page: number) => {
      const source = searchParams?.get('source') || 'local';
      const type = searchParams?.get('type') || 'all';
      const itemName = searchParams?.get('item');
      if (source !== 'cloud' || type === 'stats') return;

      setCloudBooksLoadingMore(true);
      setCloudBooksLoadMoreFailed(false);
      try {
        let result;
        if (type === 'search') {
          const category = (searchParams?.get('cat') as SearchCategory) || 'all';
          const query = searchParams?.get('q') || '';
          const fullQuery = buildSearchFullQuery(category, query);
          result = fullQuery
            ? await searchBooks(fullQuery, page, CLOUD_BOOKS_PAGE_SIZE)
            : { books: [], total: 0 };
        } else {
          const name = itemName ? itemName : undefined;
          result = await getBooksByType(type, page, CLOUD_BOOKS_PAGE_SIZE, name);
        }
        const convertedBooks = convertMyBooksToLocalBooks(result.books);
        // `cloudBooks`/`cloudBooksTotal` are read from this render's closure
        // rather than via a setCloudBooks functional updater on purpose:
        // computing the corrected total needs the exact count of books
        // already loaded, and folding that into the updater would mean
        // calling setCloudBooksTotal from inside setCloudBooks's updater —
        // an impure update that Strict Mode's double-invoke would run
        // twice. The Load More button being disabled for the whole request
        // (below) guarantees only one page is ever in flight, so this
        // snapshot can't go stale before it's used.
        const { books, total } = resolveCloudBooksPageAppend(
          cloudBooks,
          convertedBooks,
          cloudBooksTotal,
        );
        setCloudBooks(books);
        if (total !== null) {
          // MyBooks' reported total can be wrong in both directions (seen
          // for the "reading" status listing): a page coming back empty
          // means there's actually less than reported, corrected down to
          // what we have; a page coming back and pushing the loaded count
          // past the reported total means there's actually more, corrected
          // up to match. Either way the Load More tile's "X/Y" reflects
          // reality instead of a stale server count.
          setCloudBooksTotal(total);
        }
      } catch (error) {
        // Network hiccup etc — surface it via the Load More button (turned
        // into a "Network error · Retry" affordance) instead of silently
        // reverting to normal and leaving the user unsure whether more
        // books exist.
        console.error('Failed to load more cloud books:', error);
        setCloudBooksLoadMoreFailed(true);
      } finally {
        setCloudBooksLoadingMore(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchParams, cloudBooks, cloudBooksTotal],
  );

  // Load more cloud books when page changes
  useEffect(() => {
    const source = searchParams?.get('source') || 'local';
    const type = searchParams?.get('type') || 'all';
    if (source !== 'cloud' || type === 'stats' || cloudBooksPage <= 1) {
      return;
    }

    // Guard against re-fetching the same page: this effect can re-run for
    // the same cloudBooksPage value (Strict Mode's dev-only double-invoke,
    // or searchParams getting a new reference from an unrelated navigation)
    // and previously appended a second copy of every book on that page,
    // producing duplicate hashes/React keys and duplicated cards on scroll.
    // A manual retry (see fetchCloudBooksPage callers below) intentionally
    // bypasses this guard — it's calling fetchCloudBooksPage directly, not
    // going through this effect.
    if (lastFetchedCloudPageRef.current >= cloudBooksPage) {
      return;
    }
    lastFetchedCloudPageRef.current = cloudBooksPage;
    fetchCloudBooksPage(cloudBooksPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudBooksPage, searchParams]);

  // Track current series/author group for navigation header
  useEffect(() => {
    const groupId = searchParams?.get('group') || '';
    const groupByParam = searchParams?.get('groupBy');
    const groupBy = ensureLibraryGroupByType(groupByParam, settings.libraryGroupBy);

    if (
      groupId &&
      (groupBy === LibraryGroupByType.Series || groupBy === LibraryGroupByType.Author)
    ) {
      // Find the group to get its name
      const allGroups = createBookGroups(
        libraryBooks.filter((b) => !b.deletedAt),
        groupBy,
      );
      const targetGroup = findGroupById(allGroups, groupId);

      if (targetGroup) {
        setCurrentSeriesAuthorGroup({
          groupBy,
          groupName: targetGroup.displayName || targetGroup.name,
        });
      } else {
        setCurrentSeriesAuthorGroup(null);
      }
    } else {
      setCurrentSeriesAuthorGroup(null);
    }
  }, [libraryBooks, searchParams, settings.libraryGroupBy]);

  useEffect(() => {
    if (demoBooks.length > 0 && libraryLoaded) {
      const newLibrary = [...libraryBooks];
      for (const book of demoBooks) {
        const idx = newLibrary.findIndex((b) => b.hash === book.hash);
        if (idx === -1) {
          newLibrary.push(book);
        } else {
          newLibrary[idx] = book;
        }
      }
      setLibrary(newLibrary);
      appService?.saveLibraryBooks(newLibrary);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demoBooks, libraryLoaded]);

  const importBooks = async (
    files: SelectedFile[],
    groupId?: string,
    options: { silent?: boolean } = {},
  ): Promise<{ failedPaths: string[] }> => {
    setLoading(true);
    const { library } = useLibraryStore.getState();
    // Build the lookup index ONCE per import batch so each book lookup is
    // O(1) instead of O(n) over the existing library. importBook also keeps
    // the index updated as new books are appended, so subsequent files in
    // the same batch see the additions.
    //
    // `osPlatform` is required for the `byFilePath` arm: on case-insensitive
    // filesystems (macOS / iOS / Windows) two paths that differ only in
    // casing must hash to the same key, so the in-place fast path in
    // importBook can recognize a re-import of the same file.
    const lookupIndex = buildBookLookupIndex(library, appService?.osPlatform);
    const failedImports: Array<{ filename: string; errorMessage: string }> = [];
    const failedPaths: string[] = [];
    const successfulImports: string[] = [];

    // MyReader's own Books/ prefix is resolved once at app init and persisted
    // in `settings.localBooksDir`. We hand it to `ingestFile` so the in-place
    // decision can exclude files that already live inside our managed hash
    // store WITHOUT misclassifying user-owned folders that happen to be
    // named "Books" (e.g. Baidu Netdisk's default `Books/` directory
    // directly under the user's library root).
    const appBooksPrefix: string | null =
      useSettingsStore.getState().settings.localBooksDir || null;

    const processFile = async (selectedFile: SelectedFile): Promise<Book | null> => {
      const file = selectedFile.file || selectedFile.path;
      if (!file) return null;
      if (!appService) return null;
      try {
        const { path, basePath } = selectedFile;
        // `groupId` is treated as a tri-state:
        //   - undefined  → caller didn't specify; derive grouping from
        //                  basePath (Import-from-Folder "keep" mode).
        //   - '' (empty) → caller explicitly wants the library root.
        //   - any string → caller explicitly wants that group.
        // Distinguishing '' from undefined matters for re-imports of an
        // already-known book: without it, a falsy check would silently
        // keep the existingBook's stale groupId/groupName from a prior
        // import instead of moving the book to the root.
        let resolvedGroupId = groupId;
        let resolvedGroupName = groupId !== undefined ? getGroupName(groupId) : undefined;
        if (resolvedGroupId === undefined && path && basePath) {
          const rootPath = getDirPath(basePath);
          resolvedGroupName = getDirPath(path).replace(rootPath, '').replace(/^\//, '');
          resolvedGroupId = getGroupId(resolvedGroupName);
        }
        // Read settings from the store at call-time rather than the
        // component closure. `runFolderImport` may have just registered
        // the picked directory as an external library folder via
        // `setSettings(...)`, but React state updates don't mutate the
        // already-captured `settings` reference until the next render —
        // by the time we get here, the closure still holds the *old*
        // settings, so `shouldImportInPlace` would see an empty
        // `externalLibraryFolders` and incorrectly fall back to copy
        // mode. Pulling the latest snapshot from zustand fixes this.
        const liveSettings = useSettingsStore.getState().settings;
        const book = await ingestFile(
          {
            file,
            books: library,
            lookupIndex,
            groupId: resolvedGroupId,
            groupName: resolvedGroupName,
          },
          { appService, settings: liveSettings, isLoggedIn: !!user, appBooksPrefix },
        );
        if (!book) return null;
        successfulImports.push(book.title);
        return book;
      } catch (error) {
        const filename = typeof file === 'string' ? file : file.name;
        if (typeof file === 'string') failedPaths.push(file);
        const baseFilename = getFilename(filename);
        const errorMessage = error instanceof Error ? _(getImportErrorMessage(error.message)) : '';
        failedImports.push({ filename: baseFilename, errorMessage });
        console.error('Failed to import book:', filename, error);
        return null;
      }
    };

    const concurrency = 4;
    for (let i = 0; i < files.length; i += concurrency) {
      const batch = files.slice(i, i + concurrency);
      const importedBooks = (await Promise.all(batch.map(processFile))).filter((book) => !!book);
      // Update store state per batch (so the UI can render imported books
      // incrementally) but defer disk persistence until the entire batch is
      // done — saving library.json once per batch of 4 books was the dominant
      // cost for large imports.
      await updateBooks(envConfig, importedBooks, { skipSave: true });
    }

    // Persist the full library once after every file in the batch is done.
    if (successfulImports.length > 0) {
      const finalLibrary = useLibraryStore.getState().library;
      const finalAppService = await envConfig.getAppService();
      await finalAppService.saveLibraryBooks(finalLibrary);
    }

    if (!options.silent && failedImports.length > 1) {
      setFailedImportsModal(failedImports);
    } else if (!options.silent && failedImports.length === 1) {
      const { filename, errorMessage } = failedImports[0]!;
      eventDispatcher.dispatch('toast', {
        message:
          _('Failed to import book(s): {{filenames}}', {
            filenames: listFormater(false).format([filename]),
          }) + (errorMessage ? `\n${errorMessage}` : ''),
        timeout: 5000,
        type: 'error',
      });
    }
    // Surface the success toast when books were imported. In silent (auto-import)
    // mode failures are suppressed, so show success independently of them; in
    // interactive mode keep the original behaviour (only when nothing failed).
    if (successfulImports.length > 0 && (options.silent || failedImports.length === 0)) {
      eventDispatcher.dispatch('toast', {
        message: _('Successfully imported {{count}} book(s)', {
          count: successfulImports.length,
        }),
        timeout: 2000,
        type: 'success',
      });
    }

    setLoading(false);
    return { failedPaths };
  };

  /**
   * Re-scan the given watched folders (the user's `autoImportFolders`) and
   * import any newly-added books. Reuses the same in-place import + dedup as
   * manual folder import, but stays quiet: unreadable folders are skipped (no
   * toast), and `importBooks` runs only when genuinely-new files exist (its
   * success toast then fires).
   */
  const autoImportFromWatchedFolders = async (folders: string[]) => {
    if (!appService || loading) return;
    const { library } = useLibraryStore.getState();
    const osPlatform = appService.osPlatform;
    // Known local source paths — live AND soft-deleted (files the user deleted
    // but whose in-place source is still on disk), plus paths that already failed
    // to import this session — so we neither resurrect a deleted book nor
    // re-parse/re-toast a bad file on every focus.
    const existingPaths = collectKnownSourcePaths(library, osPlatform);
    for (const key of autoImportFailedPathsRef.current) existingPaths.add(key);
    const newFiles: SelectedFile[] = [];
    for (const folder of folders) {
      try {
        await appService.allowPathsInScopes?.([folder], true);
        const items = await appService.readDirectory(folder, 'None');
        const entries = await Promise.all(
          items.map(async (item) => ({
            fullPath: await joinPaths(folder, item.path),
            size: item.size,
          })),
        );
        const fresh = selectNewImportableFiles(entries, {
          extensions: SUPPORTED_BOOK_EXTS,
          minSizeBytes: AUTO_IMPORT_MIN_SIZE_BYTES,
          existingPaths,
          osPlatform,
        });
        for (const entry of fresh) {
          newFiles.push({ path: entry.fullPath });
          // Prevent the same file matching again via a later overlapping folder.
          const key = normalizeFilePathForIndex(entry.fullPath, osPlatform);
          if (key) existingPaths.add(key);
        }
      } catch (e) {
        // One unreadable/temporarily-missing folder must not abort the others
        // or nag the user (unlike the manual path, which nudges a re-pick).
        console.error('Auto-import: failed to scan folder', folder, e);
      }
    }
    if (newFiles.length > 0) {
      const { failedPaths } = await importBooks(newFiles, undefined, { silent: true });
      for (const p of failedPaths) {
        const key = normalizeFilePathForIndex(p, osPlatform);
        if (key) autoImportFailedPathsRef.current.add(key);
      }
    }
  };

  // Re-scan the folders the
  // user opted into auto-import (a subset of externalLibraryFolders, chosen
  // per-folder in the Import-from-Folder dialog) and import newly-added books
  // on library open and app focus. Desktop + Android only (iOS security-scoped
  // bookmarks are out of scope).
  useAutoImportFolders({
    enabled:
      (settings.autoImportFolders?.length ?? 0) > 0 &&
      libraryLoaded &&
      isTauriAppPlatform() &&
      !appService?.isIOSApp,
    folders: settings.autoImportFolders ?? [],
    scanAndImport: autoImportFromWatchedFolders,
  });

  const updateBookTransferProgress = throttle((bookHash: string, progress: ProgressPayload) => {
    if (progress.total === 0) return;
    const progressPct = (progress.progress / progress.total) * 100;
    setBooksTransferProgress((prev) => ({
      ...prev,
      [bookHash]: progressPct,
    }));
  }, 500);

  const handleBookUpload = useCallback(
    async (book: Book, _syncBooks = true) => {
      // Use transfer queue for uploads - priority 1 for manual uploads (higher priority)
      const transferId = transferManager.queueUpload(book, 1);
      if (transferId) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 2000,
          message: _('Upload queued: {{title}}', {
            title: book.title,
          }),
        });
        return true;
      }
      return false;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const handleBookDownload = useCallback(
    async (book: Book, downloadOptions: { redownload?: boolean; queued?: boolean } = {}) => {
      console.log('handlebookdownload', book);
      const { redownload = false, queued = false } = downloadOptions;
      if (redownload || !queued) {
        console.log('handlebookdownload #1');
        try {
          console.log(
            '[handleBookDownload] calling downloadBook for:',
            book.title,
            'hash:',
            book.hash,
          );
          const downloadStartedAt = performance.now();
          await appService?.downloadBook(book, false, redownload, (progress) => {
            updateBookTransferProgress(book.hash, progress);
          });
          if (DEBUG_DOWNLOAD_TIMING) {
            const cost = (performance.now() - downloadStartedAt).toFixed(2);
            console.log(`[${logTime()}][handleBookDownload][${book.hash}][${cost}ms]`);
          }
          console.log(
            '[handleBookDownload] downloadBook finished. book state after download:',
            book,
          );
          console.log('[handleBookDownload] calling updateBook');
          await updateBook(envConfig, book);
          console.log('[handleBookDownload] updateBook call completed');
          eventDispatcher.dispatch('toast', {
            type: 'info',
            timeout: 2000,
            message: _('Book downloaded: {{title}}', {
              title: book.title,
            }),
          });
          return true;
        } catch (error) {
          console.error('[handleBookDownload] Failed to download book:', book.hash, error);
          eventDispatcher.dispatch('toast', {
            message: _('Failed to download book: {{title}}', {
              title: book.title,
            }),
            type: 'error',
          });
          return false;
        }
      }

      // Use transfer queue for normal downloads - priority 1 for manual downloads.
      // The queue only stores the book's hash and looks the full Book object
      // back up in the library store when it actually runs the transfer, so a
      // book browsed straight from the MyBooks cloud catalog (not yet part of
      // the local library) has to be added here first or the deferred lookup
      // fails with "Book not found in library".
      if (!useLibraryStore.getState().getBookByHash(book.hash)) {
        console.log('[handleBookDownload] adding cloud-browsed book to library before queuing');
        await updateBook(envConfig, book);
      }
      console.log('[handleBookDownload] queuing download for:', book.title, 'hash:', book.hash);
      const transferId = transferManager.queueDownload(book, 1);
      console.log('[handleBookDownload] queueDownload returned transferId:', transferId);
      if (transferId) {
        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 2000,
          message: _('Download queued: {{title}}', {
            title: book.title,
          }),
        });
        return true;
      }
      return false;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appService],
  );

  const handleBookDelete = (deleteAction: Exclude<DeleteAction, 'remote'>) => {
    return async (book: Book) => {
      const deletionMessages = {
        both: _('Book deleted: {{title}}', { title: book.title }),
        cloud: _('Deleted cloud backup of the book: {{title}}', { title: book.title }),
        local: _('Deleted local copy of the book: {{title}}', { title: book.title }),
        purge: _('Purged book data: {{title}}', { title: book.title }),
      };
      const deletionFailMessages = {
        both: _('Failed to delete book: {{title}}', { title: book.title }),
        cloud: _('Failed to delete cloud backup of the book: {{title}}', { title: book.title }),
        local: _('Failed to delete local copy of the book: {{title}}', { title: book.title }),
        purge: _('Failed to purge book data: {{title}}', { title: book.title }),
      };

      try {
        // Handle local deletion immediately. Purge mirrors 'both' (tombstone +
        // queued cloud delete) but hands 'purge' to deleteBook, which also wipes
        // the entire Books/<hash>/ folder (config/nav/cover) — issue #4615.
        if (deleteAction === 'local' || deleteAction === 'both' || deleteAction === 'purge') {
          await appService?.deleteBook(book, deleteAction === 'purge' ? 'purge' : 'local');
          if (deleteAction === 'both' || deleteAction === 'purge') {
            book.deletedAt = Date.now();
            book.downloadedAt = null;
            book.coverDownloadedAt = null;
          }
          await updateBook(envConfig, book);
          if (ttsSessionManager.getSessionByHash(book.hash)) {
            await ttsSessionManager.stopActive('deleted');
          }
          clearBookData(book.hash);
        }

        // Cloud deletion is just local bookkeeping (clearing uploadedAt) —
        // mybooks has no remote-delete API reachable by regular users, see
        // cloudService.deleteBook — so it doesn't need the transfer queue.
        if (deleteAction === 'cloud' || deleteAction === 'both') {
          await appService?.deleteBook(book, 'cloud');
        }

        await updateBook(envConfig, book);

        eventDispatcher.dispatch('toast', {
          type: 'info',
          timeout: 1000,
          message: deletionMessages[deleteAction],
        });
        return true;
      } catch {
        eventDispatcher.dispatch('toast', {
          message: deletionFailMessages[deleteAction],
          type: 'error',
        });
        return false;
      }
    };
  };

  // Deleting a book while browsing the cloud shelf removes it from the
  // shared MyBooks cloud library (admin-only) rather than touching local files,
  // so it updates `cloudBooks` directly instead of the local library store.
  const handleCloudDelete = async (book: Book) => {
    try {
      await appService?.deleteBook(book, 'remote');
      setCloudBooks((prev) => prev.filter((b) => b.hash !== book.hash));
      setCloudBooksTotal((prev) => Math.max(0, prev - 1));
      eventDispatcher.dispatch('toast', {
        type: 'info',
        timeout: 1000,
        message: _('Book deleted: {{title}}', { title: book.title }),
      });
      return true;
    } catch (error) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message:
          error instanceof Error
            ? error.message
            : _('Failed to delete book: {{title}}', { title: book.title }),
      });
      return false;
    }
  };

  const handleUpdateMetadata = async (book: Book, metadata: BookMetadata) => {
    // Build a NEW book object instead of mutating `book` in place. <BookCover>
    // is memoized and compares fields off the book, so mutating the existing
    // object (which React holds as the previous snapshot) makes the comparator
    // see no change and the library cover only refreshes after a full reload.
    const updatedBook = getBookWithUpdatedMetadata(book, metadata);
    if (metadata.coverImageBlobUrl || metadata.coverImageUrl || metadata.coverImageFile) {
      try {
        await appService?.updateCoverImage(
          updatedBook,
          metadata.coverImageBlobUrl || metadata.coverImageUrl,
          metadata.coverImageFile,
        );
        // Cover-change sync (issue #4544): recompute the cover's content hash.
        // If it actually changed, bump coverHash + coverUpdatedAt so peers
        // re-download it (the book row already syncs via updatedAt).
        // computeCoverHash returns null for a '_blank' deletion — we skip the
        // bump there (cover deletion is intentionally not synced; peers keep
        // their cover until a new one is set).
        const newCoverHash = (await appService?.computeCoverHash(updatedBook)) ?? null;
        if (newCoverHash && newCoverHash !== book.coverHash) {
          updatedBook.coverHash = newCoverHash;
          updatedBook.coverUpdatedAt = Date.now();
        }
      } catch (error) {
        console.warn('Failed to update cover image:', error);
      }
    }
    if (isWebAppPlatform()) {
      // Clear HTTP cover image URL if cover is updated with a local file
      if (metadata.coverImageBlobUrl) {
        metadata.coverImageUrl = undefined;
      }
    } else {
      metadata.coverImageUrl = undefined;
    }
    metadata.coverImageBlobUrl = undefined;
    metadata.coverImageFile = undefined;
    await updateBook(envConfig, updatedBook);
  };

  const handleImportBooksFromFiles = async () => {
    setIsSelectMode(false);
    const result = await selectFiles({ type: 'books', multiple: true });
    if (result.error) {
      // `useFileSelector` turns every picker failure into `{ error }`; without
      // this the library empty state's "Import Books" button (and the menu
      // entry) looks like it did nothing at all.
      const detail = result.error;
      console.error('Import books from files: opening the file picker failed', detail);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        timeout: 6000,
        message: _("Couldn't open the file picker. Please try again."),
      });
      return;
    }
    if (result.files.length === 0) return;
    const groupId = searchParams?.get('group') || '';
    importBooks(result.files, groupId);
  };

  const handleImportBookFromUrl = async (url: string) => {
    // Tauri-only. Routes through the Rust `clip_url` command which spawns
    // a hidden Tauri webview, loads the URL with the real browser engine
    // (correct TLS fingerprint, runs the page's JS, executes any
    // Cloudflare challenge), then captures `document.documentElement
    // .outerHTML` and returns it. End to end this is exactly the local-
    // file path — no inbox, no upload-then-download, no server round-trip
    // — `importBooks` is the same call drag-drop uses.
    if (!isTauriAppPlatform()) return;
    console.log('[clip] start', { url });
    setIsSelectMode(false);
    const t0 = performance.now();
    const html = await invoke<string>('clip_url', { url, options: getClipOptions(_) });
    console.log('[clip] fetched', {
      bytes: html.length,
      ms: Math.round(performance.now() - t0),
    });
    const t1 = performance.now();
    const book = await convertToEpubWithWorker({ kind: 'page', html, url });
    console.log('[clip] epub built', {
      title: book.title,
      author: book.author || undefined,
      bytes: book.file.size,
      ms: Math.round(performance.now() - t1),
    });
    const groupId = searchParams?.get('group') || '';
    console.log('[clip] importing locally', { name: book.file.name, groupId: groupId || null });
    await importBooks([{ file: book.file }], groupId);
    console.log('[clip] done');
  };

  const handleImportBooksFromDirectory = async (dirPath?: string) => {
    if (!appService || !isTauriAppPlatform()) return;

    setIsSelectMode(false);

    // When a path is supplied (e.g. URL ingress / drag-drop replay) we
    // honour the legacy "import everything" behaviour without opening
    // the dialog. Manual menu invocations always go through the dialog
    // so users can pick formats and a size threshold before scanning.
    if (dirPath) {
      await runFolderImport({
        directory: dirPath,
        extensions: SUPPORTED_BOOK_EXTS.slice(),
        // The non-dialog path is invoked by URL ingress / drag-drop
        // replay, where the user never picked any filter — keep the
        // synthetic values minimal and non-restrictive.
        selectedGroupIds: [],
        minSizeKB: 0,
        flatten: false,
        // URL ingress / drag-drop don't go through the dialog and so
        // can't set this. Default to the legacy "copy" behaviour;
        // already-registered external roots will still be detected
        // by `runFolderImport` itself via the prefix check, so books
        // under a registered folder are imported in-place either way.
        readInPlace: false,
        // Non-dialog path never opts into auto-import.
        autoImport: false,
      });
      return;
    }

    // Restore both the last-used folder and the last folder-structure
    // mode from localStorage. Anything else (or first-time use) falls
    // back to the dialog's built-in defaults.
    const ls = typeof window !== 'undefined' ? window.localStorage : null;
    const storedDirectory = ls?.getItem(LAST_IMPORT_FOLDER_KEY) || '';
    const storedMode = ls?.getItem(LAST_IMPORT_FOLDER_MODE_KEY);
    const storedFormats = ls?.getItem(LAST_IMPORT_FOLDER_FORMATS_KEY);
    const storedMinSize = ls?.getItem(LAST_IMPORT_FOLDER_MIN_SIZE_KEY);
    const storedReadInPlace = ls?.getItem(LAST_IMPORT_FOLDER_READ_IN_PLACE_KEY);
    const parsedFormats = storedFormats
      ? storedFormats
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const parsedMinSize =
      storedMinSize !== null && storedMinSize !== undefined
        ? Number.parseInt(storedMinSize, 10)
        : undefined;
    setImportFromFolderState({
      initialDirectory: storedDirectory,
      // Default to "flatten" (import all into library) on first use;
      // only honor an explicitly-persisted 'keep' from a prior session.
      initialFolderMode: storedMode === 'keep' ? 'keep' : 'flatten',
      initialSelectedGroupIds: parsedFormats,
      initialMinSizeKB:
        parsedMinSize !== undefined && Number.isFinite(parsedMinSize) && parsedMinSize >= 0
          ? parsedMinSize
          : undefined,
      initialReadInPlace: storedReadInPlace === '1',
      initialAutoImport: isAutoImportFolder(storedDirectory),
    });
  };

  /**
   * Pop the platform's native folder picker. Wrapped here (rather than
   * inlined into the dialog) so the same Android-permission / Tauri
   * dialog dance is shared between the dialog's "change folder" button
   * and any future programmatic import paths.
   */
  const pickImportDirectory = async (): Promise<string | undefined> => {
    if (!appService) return undefined;
    // Every mobile platform goes through the native-bridge picker: Android
    // dispatches ACTION_OPEN_DOCUMENT_TREE, iOS presents
    // UIDocumentPickerViewController(forOpeningContentTypes: [.folder]),
    // HarmonyOS has to use the ArkTS DocumentViewPicker. Tauri's bundled
    // dialog plugin isn't available on mobile (and isn't even compiled for
    // OHOS), so the native-bridge route is the only working path.
    let picked: string | undefined;
    try {
      if (appService.isAndroidApp || appService.isIOSApp || appService.isOhosApp) {
        // Android needs MANAGE_EXTERNAL_STORAGE for absolute-path reads;
        // iOS and HarmonyOS have no equivalent gate (the OS picker is
        // itself the permission grant), so the prompt is Android-only.
        if (appService.isAndroidApp && !(await requestStoragePermission())) return undefined;
        const response = await selectDirectory();
        // The bridge reports platform failures (e.g. no native picker
        // implementation) as `{ error }` instead of rejecting, so treat
        // that as a failure rather than a silent cancel.
        if (!response.path && response.error) throw new Error(response.error);
        picked = response.path || undefined;
      } else {
        picked = (await appService.selectDirectory?.('read')) || undefined;
      }
    } catch (error) {
      // Without this the rejection is swallowed by the dialog's
      // try/finally and a tap on "choose folder" looks like it did
      // nothing at all.
      const detail = error instanceof Error ? error.message : String(error);
      console.error('Folder import: opening the folder picker failed', detail);
      eventDispatcher.dispatch('toast', {
        type: 'error',
        timeout: 6000,
        message: _("Couldn't open the folder picker. Please try again."),
      });
      return undefined;
    }
    if (picked && !validatePickedDirectory(picked)) {
      // Already toasted from inside the validator. Treat as "no
      // selection" so the caller leaves the dialog's old folder
      // value alone and the user can immediately try again.
      return undefined;
    }
    return picked;
  };

  /**
   * Sanity-check a path returned by the native folder picker before
   * we commit to scanning it. iOS in particular hands back POSIX paths
   * for "virtual" Files-app entries (the "On My iPhone" root, "Recents",
   * etc.) where {@link readDirectory} will then fail with a Tauri
   * fs_scope rejection. There's no way to disable those entries in the
   * picker itself, so we accept the pick, detect the known-bad shapes,
   * and show a clear toast asking the user to drill into a real
   * subfolder. Returns true if the path looks usable.
   */
  const validatePickedDirectory = (path: string): boolean => {
    if (!appService?.isIOSApp) return true;
    // iOS Files exposes "On My iPhone" as a virtual aggregator over
    // every app's `LSSupportsOpeningDocumentsInPlace` container. When
    // the user picks that root, the picker hands us a path whose
    // basename is exactly `File Provider Storage` (the placeholder
    // directory inside our own App Group container that the system
    // uses to materialise external file-provider contents on demand).
    // POSIX reads against it return either nothing or EPERM, and the
    // Tauri fs_scope refuses it outright because it's outside our
    // allowed globs. Drilling into a concrete subfolder produces a
    // normal, readable POSIX path, which is the path we want.
    //
    // These string anchors aren't localized — iOS keeps the on-disk
    // path in English regardless of the device language, so the
    // basename / segment match is stable.
    const trimmed = path.replace(/\/+$/, '');
    const basename = trimmed.split('/').pop() ?? '';
    const isOnMyIPhoneRoot = basename === 'File Provider Storage';
    if (isOnMyIPhoneRoot) {
      eventDispatcher.dispatch('toast', {
        type: 'warning',
        timeout: 6000,
        message: _(
          'iOS doesn\'t allow importing the "On My iPhone" root. Open it and pick a specific subfolder (e.g. MyReader, Downloads), then try again.',
        ),
      });
      return false;
    }
    return true;
  };

  /**
   * Normalize a path the same way `shouldImportInPlace` does so the
   * predicate / store helpers below stay consistent with the ingest
   * layer's own path-prefix matching. Trailing separators and Windows
   * backslashes are normalized; nothing else is touched.
   */
  const normalizeRoot = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '');

  /**
   * `true` when `directory` is already in
   * `settings.externalLibraryFolders` after path normalization. Hands
   * over to the ImportFromFolderDialog so it can render the "Read in
   * place" toggle as ON-and-locked when the user re-imports from a
   * folder they've already registered. The match is exact-string
   * (after normalization) — sub-paths of a registered folder are NOT
   * considered registered roots themselves, only the registered root
   * is.
   */
  const isRegisteredExternalRoot = (directory: string): boolean => {
    const target = normalizeRoot(directory);
    if (!target) return false;
    const roots = settings.externalLibraryFolders ?? [];
    return roots.some((r) => normalizeRoot(r) === target);
  };

  /**
   * `true` when `directory` is in `settings.autoImportFolders` after path
   * normalization. Seeds the dialog's "Auto-import new books from this
   * folder" checkbox so re-opening on a watched folder shows it ticked.
   */
  const isAutoImportFolder = (directory: string): boolean => {
    const target = normalizeRoot(directory);
    if (!target) return false;
    const roots = settings.autoImportFolders ?? [];
    return roots.some((r) => normalizeRoot(r) === target);
  };

  /**
   * Add `directory` to `settings.externalLibraryFolders` (and persist
   * settings) so the ingest layer's `shouldImportInPlace` will pick
   * up subsequent imports from the same folder automatically. No-op
   * when the folder is already registered. Errors are swallowed
   * because the import flow can still succeed in copy mode even if
   * registration fails — we just won't get the in-place behaviour
   * next launch.
   */
  const registerExternalLibraryFolder = async (directory: string): Promise<void> => {
    const target = normalizeRoot(directory);
    if (!target) return;
    const liveSettings = useSettingsStore.getState().settings;
    const existing = liveSettings.externalLibraryFolders ?? [];
    if (existing.some((r) => normalizeRoot(r) === target)) {
      return;
    }
    const next = [...existing, directory];
    const nextSettings = { ...liveSettings, externalLibraryFolders: next };
    setSettings(nextSettings);
    try {
      await saveSettings(envConfig, nextSettings);
    } catch (e) {
      console.error('Failed to persist externalLibraryFolders update:', e);
    }
  };

  /**
   * Add or remove `directory` from `settings.autoImportFolders` (and persist)
   * per the user's per-folder "Auto-import new books from this folder" choice.
   * A no-op when the folder is already in the desired state. Errors are
   * swallowed — the import itself still succeeds; we just won't watch (or stop
   * watching) the folder until the next successful settings write.
   */
  const setAutoImportFolder = async (directory: string, enabled: boolean): Promise<void> => {
    const target = normalizeRoot(directory);
    if (!target) return;
    const liveSettings = useSettingsStore.getState().settings;
    const existing = liveSettings.autoImportFolders ?? [];
    const present = existing.some((r) => normalizeRoot(r) === target);
    if (enabled === present) return;
    const next = enabled
      ? [...existing, directory]
      : existing.filter((r) => normalizeRoot(r) !== target);
    const nextSettings = { ...liveSettings, autoImportFolders: next };
    setSettings(nextSettings);
    try {
      await saveSettings(envConfig, nextSettings);
    } catch (e) {
      console.error('Failed to persist autoImportFolders update:', e);
    }
  };

  /**
   * Recursively scan {@link result.directory}, keep files matching one
   * of {@link result.extensions} that are at least
   * {@link result.minSizeKB} KB, and feed them through {@link importBooks}.
   *
   * Two cooperating signals carry "where should the imported books
   * end up" downstream:
   *   1. Each {@link SelectedFile}'s `basePath` — when present,
   *      {@link importBooks}' `processFile` derives a nested groupName
   *      relative to it (`<sub>` / `<sub>/<deeper>`).
   *   2. The `groupId` argument passed to {@link importBooks} —
   *      tri-state per the comment in `processFile`. An explicit
   *      string (including '') wins over basePath-derived grouping.
   *
   * The two flatten/keep modes use these signals as follows:
   *   - keep    → omit basePath? no, *include* basePath; pass
   *               groupId=undefined so basePath wins.
   *   - flatten → omit basePath AND pass an explicit groupId equal to
   *               the user's currently-viewed group ('' = root). The
   *               omitted basePath alone wouldn't be enough on a
   *               re-import, since deduped books carry stale groupIds
   *               from prior sessions; the explicit groupId is what
   *               actually reseats them. Dropping basePath in flatten
   *               mode is therefore belt-and-suspenders.
   */
  const runFolderImport = async (result: ImportFromFolderResult) => {
    if (!appService || !result.directory) return;
    // Last-chance sanity check. The dialog's own pickImportDirectory
    // already validates fresh picks, but `result.directory` can also
    // come from the persisted "last import folder" in localStorage —
    // which may have been a bad path (e.g. user picked "On My iPhone"
    // root last session, app remembered it, user just hits OK now).
    // Catch that here so they get the same clear guidance instead of
    // a fs_scope error from readDirectory below.
    if (!validatePickedDirectory(result.directory)) return;

    // The user can opt the chosen folder into "in place" via the
    // dialog toggle; the same effect happens automatically when the
    // folder is already a registered external library folder (the
    // ingest layer's `shouldImportInPlace` does a path-prefix match
    // against `settings.externalLibraryFolders`). Register here so the
    // bookkeeping survives across launches and so subsequent imports
    // from the same folder don't have to re-trigger the toggle.
    if (result.readInPlace) {
      await registerExternalLibraryFolder(result.directory);
    }
    // Opt this folder into (or out of) auto-import per the dialog's per-folder
    // checkbox. `result.autoImport` already implies `readInPlace` (the dialog
    // gates it), so registration above has run; unchecking removes the folder
    // from the watched set while leaving it registered as read-in-place.
    await setAutoImportFolder(result.directory, result.autoImport);

    // Re-grant scopes for the directory before scanning. This matters
    // when `result.directory` came from somewhere the dialog plugin
    // didn't authorise — typically the persisted "last import folder"
    // restored from localStorage when the user just hit OK without
    // re-picking. Without this, `RemoteFile` reads through the asset
    // protocol later in `importBook` would fail with
    // "asset protocol not configured to allow the path".
    await appService.allowPathsInScopes?.([result.directory], true);
    const exts = result.extensions.map((e) => e.toLowerCase());
    const minSizeBytes = Math.max(0, Math.floor(result.minSizeKB)) * 1024;
    let files;
    try {
      files = await appService.readDirectory(result.directory, 'None');
    } catch (e) {
      // readDirectory can reject for a few related reasons:
      //   - iOS handed us a virtual / file-provider path that the OS
      //     sandbox refuses to enumerate (the validator above catches
      //     the common shapes, but not every file-provider variant);
      //   - the path is outside Tauri's `fs_scope` and scope
      //     extension didn't stick (e.g. an iCloud Drive entry whose
      //     security-scoped resource the system declined to grant);
      //   - the directory was deleted / permissions revoked between
      //     pick and scan.
      // Swallow the rejection (otherwise it bubbles up as an
      // unhandledRejection through Next.js) and surface a friendly
      // message that nudges the user to re-pick.
      const detail = e instanceof Error ? e.message : String(e);
      console.error('Folder import: readDirectory failed', detail);
      const isIOS = !!appService.isIOSApp;
      eventDispatcher.dispatch('toast', {
        type: 'error',
        timeout: 6000,
        message: isIOS
          ? _(
              'Couldn\'t read this folder. Some iOS locations (like the "On My iPhone" root or iCloud Drive top-level) can\'t be scanned — please pick a specific subfolder and try again.',
            )
          : _(
              "Couldn't read this folder. Please pick the folder again, or choose a different location.",
            ),
      });
      return;
    }
    const filtered = files.filter((file) => {
      const ext = file.path.split('.').pop()?.toLowerCase() || '';
      if (!exts.includes(ext)) return false;
      if (minSizeBytes > 0 && file.size < minSizeBytes) return false;
      return true;
    });
    const toImportFiles = await Promise.all(
      filtered.map(async (file) => {
        const fullPath = await joinPaths(result.directory, file.path);
        return result.flatten ? { path: fullPath } : { path: fullPath, basePath: result.directory };
      }),
    );
    if (toImportFiles.length === 0) {
      eventDispatcher.dispatch('toast', {
        type: 'info',
        message: _('No matching books found in the selected folder.'),
      });
      return;
    }
    // When flattening, route the books into whichever group the user
    // is currently viewing (empty string == library root). When
    // preserving structure we leave groupId undefined so importBooks
    // derives nested groupNames from each file's basePath.
    const targetGroupId = result.flatten ? searchParams?.get('group') || '' : undefined;
    importBooks(toImportFiles, targetGroupId);
  };

  const handleSetSelectMode = (selectMode: boolean) => {
    if (isStatsView) return;
    if (selectMode && appService?.hasHaptics) {
      impactFeedback('medium');
    }
    setIsSelectMode(selectMode);
    setIsSelectAll(false);
    setIsSelectNone(false);
  };

  const handleSelectAll = () => {
    setIsSelectAll(true);
    setIsSelectNone(false);
  };

  const handleDeselectAll = () => {
    setIsSelectNone(true);
    setIsSelectAll(false);
  };

  const handleShowDetailsBook = (book: Book) => {
    setShowDetailsBook(book);
  };

  const handleNavigateToPath = (path: string | undefined) => {
    const group = path ? getGroupId(path) || '' : '';
    setIsSelectAll(false);
    setIsSelectNone(false);
    handleLibraryNavigation(group);
  };

  // A shelf entered in selection mode would otherwise keep the Select All /
  // Deselect toolbar over a page that has no books.
  useEffect(() => {
    if (!isStatsView) return;
    setIsSelectMode(false);
    setIsSelectAll(false);
    setIsSelectNone(false);
  }, [isStatsView]);

  if (!appService || !insets || checkOpenWithBooks || checkLastOpenBooks) {
    return <div className='full-height bg-base-200' />;
  }

  const showBookshelf = !isStatsView && (libraryLoaded || libraryBooks.length > 0);

  return (
    <div
      ref={pageRef}
      aria-label={_('Your Library')}
      className={clsx(
        'library-page text-base-content full-height flex select-none flex-col overflow-hidden w-full',
        viewSettings?.isEink ? 'bg-base-100' : 'bg-base-200',
        appService?.hasRoundedWindow && isRoundedWindow && 'window-border rounded-window',
      )}
    >
      <div
        className='relative top-0 z-40 w-full shrink-0'
        role='banner'
        tabIndex={-1}
        aria-label={_('Library Header')}
      >
        <LibraryHeader
          isSelectMode={isSelectMode}
          isSelectAll={isSelectAll}
          isCloudLibrary={source === 'cloud'}
          isDrawerOpen={isDrawerOpen}
          onToggleDrawer={() => setIsDrawerOpen((prev) => !prev)}
          onImportBooksFromFiles={handleImportBooksFromFiles}
          onImportBooksFromDirectory={
            appService?.canReadExternalDir ? handleImportBooksFromDirectory : undefined
          }
          onImportBookFromUrl={isTauriAppPlatform() ? () => setShowImportFromUrl(true) : undefined}
          onOpenCatalogManager={handleShowOPDSDialog}
          onOpenFeeds={handleShowFeeds}
          onToggleSelectMode={() => handleSetSelectMode(!isSelectMode)}
          onSelectAll={handleSelectAll}
          onDeselectAll={handleDeselectAll}
        />
        <progress
          aria-label={_('Library Sync Progress')}
          aria-hidden={isSyncing ? 'false' : 'true'}
          className={clsx(
            'progress progress-success absolute bottom-0 left-0 right-0 h-1 translate-y-[2px] transition-opacity duration-200 sm:translate-y-[4px]',
            isSyncing ? 'opacity-100' : 'opacity-0',
          )}
          value={syncProgress * 100}
          max='100'
        />
      </div>

      <div className='flex flex-row flex-1 min-h-0 w-full relative'>
        {/* Logged out: the header shows the login button and the sidebar is hidden */}
        {loginStatus !== 'logged_out' && (
          <LibraryDrawer
            isOpen={isDrawerOpen}
            onClose={() => setIsDrawerOpen(false)}
            onOpen={() => setIsDrawerOpen(true)}
            onNavigate={() => setCloudBooksLoading(true)}
          />
        )}

        <div className='flex flex-col flex-1 min-w-0 h-full relative'>
          {!isStatsView && (loading || isSyncing) && (
            <div className='fixed inset-0 z-50 flex items-center justify-center'>
              <Spinner loading />
            </div>
          )}
          {!isStatsView && currentGroupPath && (
            <div
              className={`transition-all duration-300 ease-in-out ${
                currentGroupPath ? 'opacity-100' : 'max-h-0 opacity-0'
              }`}
            >
              <div className='flex flex-wrap items-center gap-y-1 px-4 text-base'>
                <button
                  onClick={() => handleNavigateToPath(undefined)}
                  className='hover:bg-base-300 text-base-content/85 rounded px-2 py-1'
                >
                  {_('All')}
                </button>
                {getBreadcrumbs(currentGroupPath).map((crumb, index, array) => {
                  const isLast = index === array.length - 1;
                  return (
                    <React.Fragment key={index}>
                      <MdChevronRight size={iconSize} className='text-neutral-content' />
                      {isLast ? (
                        <span className='truncate rounded px-2 py-1'>{crumb.name}</span>
                      ) : (
                        <button
                          onClick={() => handleNavigateToPath(crumb.path)}
                          className='hover:bg-base-300 text-base-content/85 truncate rounded px-2 py-1'
                        >
                          {crumb.name}
                        </button>
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            </div>
          )}
          {!isStatsView && currentSeriesAuthorGroup && (
            <GroupHeader
              groupBy={currentSeriesAuthorGroup.groupBy}
              groupName={currentSeriesAuthorGroup.groupName}
            />
          )}
          {isStatsView && (
            <div className='min-h-0 flex-1 overflow-y-auto p-4 sm:p-6'>
              <ReadingStatsView />
            </div>
          )}
          {showBookshelf && (
            <div aria-label={_('Your Bookshelf')} className='flex min-h-0 flex-grow flex-col'>
              <div
                ref={containerRef}
                className={clsx(
                  'scroll-container drop-zone flex min-h-0 flex-grow flex-col',
                  isDragging && 'drag-over',
                )}
                style={{
                  paddingRight: `${insets.right}px`,
                  paddingLeft: `${insets.left}px`,
                }}
              >
                <DropIndicator />
                {cloudBooksLoading && (
                  <div className='flex-1 flex items-center justify-center'>
                    <Spinner loading />
                  </div>
                )}
                {!cloudBooksLoading &&
                  (() => {
                    const source = searchParams?.get('source') || 'local';
                    const type = searchParams?.get('type') || 'all';
                    const itemName = searchParams?.get('item');
                    const displayBooks = source === 'cloud' ? cloudBooks : libraryBooks;
                    const hasBooks =
                      source === 'cloud'
                        ? cloudBooks.length > 0
                        : libraryBooks.some((book) => !book.deletedAt);

                    // Determine if we need to show meta list
                    const showMetaList =
                      source === 'cloud' &&
                      [
                        'categories',
                        'author',
                        'tag',
                        'publisher',
                        'series',
                        'language',
                        'rating',
                      ].includes(type) &&
                      !itemName;
                    const showFolderBrowser = source === 'cloud' && type === 'folder';

                    // Get meta list data based on type
                    const metaListConfig: Record<
                      string,
                      {
                        type:
                          | 'author'
                          | 'tag'
                          | 'publisher'
                          | 'series'
                          | 'language'
                          | 'rating'
                          | 'categories';
                        title: string;
                      }
                    > = {
                      categories: { type: 'categories', title: _('Categories') },
                      author: { type: 'author', title: _('Authors') },
                      tag: { type: 'tag', title: _('Tags') },
                      publisher: { type: 'publisher', title: _('Publishers') },
                      series: { type: 'series', title: _('Series') },
                      language: { type: 'language', title: _('Languages') },
                      rating: { type: 'rating', title: _('Ratings') },
                    };

                    const config = metaListConfig[type];

                    const handleMetaItemSelect = (name: string) => {
                      const params = new URLSearchParams(searchParams?.toString());
                      params.set('item', name);
                      navigateToLibrary(router, `${params.toString()}`);
                    };

                    if (!hasBooks && !showMetaList && !showFolderBrowser) {
                      return (
                        <div className='flex-1 flex items-center justify-center'>
                          <LibraryEmptyState
                            onImport={handleImportBooksFromFiles}
                            onImportBooksFromDirectory={
                              appService?.canReadExternalDir
                                ? handleImportBooksFromDirectory
                                : undefined
                            }
                            onSyncReadingBooks={() => syncReadingBooks(true)}
                            source={source as 'local' | 'cloud'}
                          />
                        </div>
                      );
                    }

                    return (
                      <div className='flex flex-col flex-1'>
                        {/* Meta List for cloud books */}
                        {showMetaList && config && (
                          <div className='p-4 border-b'>
                            <h3 className='text-lg font-semibold mb-3'>{config.title}</h3>
                            <MetaList
                              type={config.type}
                              items={metaItems}
                              pins={metaPins}
                              total={metaTotal}
                              loading={metaLoading}
                              onSelectItem={handleMetaItemSelect}
                              currentItem={itemName || undefined}
                              onShowMore={() => {
                                setShowAllMeta(true);
                                refreshMeta();
                              }}
                              showAll={showAllMeta}
                            />
                          </div>
                        )}

                        {showFolderBrowser && (
                          <div className='p-4 border-b'>
                            <FolderBrowser
                              path={itemName || ''}
                              hasBooks={hasBooks}
                              onNavigate={(path) => {
                                const params = new URLSearchParams(searchParams?.toString());
                                if (path) params.set('item', path);
                                else params.delete('item');
                                navigateToLibrary(router, `${params.toString()}`);
                              }}
                            />
                          </div>
                        )}

                        <Bookshelf
                          libraryBooks={displayBooks}
                          isSelectMode={isSelectMode}
                          isSelectAll={isSelectAll}
                          isSelectNone={isSelectNone}
                          onScrollerRef={handleScrollerRef}
                          handleImportBooks={handleImportBooksFromFiles}
                          handleBookUpload={handleBookUpload}
                          handleBookDownload={handleBookDownload}
                          handleBookDelete={
                            source === 'cloud' && isAdmin && settings.allowDelCloudBook
                              ? handleCloudDelete
                              : handleBookDelete('both')
                          }
                          handleBookPurge={handleBookDelete('purge')}
                          handleSetSelectMode={handleSetSelectMode}
                          handleShowDetailsBook={handleShowDetailsBook}
                          handleLibraryNavigation={handleLibraryNavigation}
                          booksTransferProgress={booksTransferProgress}
                          source={source}
                          isCloudLibrary={source === 'cloud'}
                          isAudiobookShelf={source === 'cloud' && type === 'audiobooks'}
                          cloudBooksTotal={cloudBooksTotal}
                          isLoadingMoreCloudBooks={cloudBooksLoadingMore}
                          cloudBooksLoadMoreFailed={cloudBooksLoadMoreFailed}
                          onLoadMoreCloudBooks={() => {
                            if (cloudBooksLoadingMore) return;
                            if (cloudBooksLoadMoreFailed) {
                              // Retry the same page rather than advancing —
                              // the previous attempt never actually loaded it.
                              fetchCloudBooksPage(cloudBooksPage);
                              return;
                            }
                            setCloudBooksPage((prev) => prev + 1);
                          }}
                          showCloudIcon={source === 'cloud'}
                          showAllFormatsBadge={source === 'cloud'}
                        />
                      </div>
                    );
                  })()}
              </div>
            </div>
          )}
          {!!user && isAdmin && !isSelectMode && !isStatsView && <UploadFab />}
          <NowPlayingBar isSelectMode={isSelectMode} />
          <AudiobookMiniBar isSelectMode={isSelectMode} />
          <AudiobookPlayerSheet />
          {showDetailsBook && (
            <BookDetailModal
              isOpen={!!showDetailsBook}
              book={showDetailsBook}
              onClose={() => setShowDetailsBook(null)}
              handleBookUpload={handleBookUpload}
              handleBookDownload={handleBookDownload}
              handleBookDelete={source === 'cloud' ? handleCloudDelete : handleBookDelete('both')}
              handleBookDeleteLocalCopy={source === 'cloud' ? undefined : handleBookDelete('local')}
              handleBookPurge={source === 'cloud' ? undefined : handleBookDelete('purge')}
              deleteDisabled={source === 'cloud' && (!isAdmin || !settings.allowDelCloudBook)}
              deleteConfirmMessage={
                source === 'cloud' ? _('Are you sure to delete this book from MyBooks?') : undefined
              }
              handleBookMetadataUpdate={handleUpdateMetadata}
            />
          )}
          {isTransferQueueOpen && (
            <ModalPortal>
              <TransferQueuePanel />
            </ModalPortal>
          )}
          {uploadErrorDialog && (
            <ModalPortal>
              <ErrorMessageDialog
                title={uploadErrorDialog.title}
                message={uploadErrorDialog.message}
                onClose={() => setUploadErrorDialog(null)}
              />
            </ModalPortal>
          )}
          <AboutWindow />
          <KeyboardShortcutsHelp />
          <UpdaterWindow />
          <MigrateDataWindow />
          <BackupWindow />
          <CacheManagerWindow />
          {isSettingsDialogOpen && <SettingsDialog bookKey={''} />}
          {showCatalogManager && <CatalogDialog onClose={handleDismissOPDSDialog} />}
          {showFeeds && <FeedsView onClose={() => setShowFeeds(false)} />}
          <AddFeedModal
            isOpen={showAddFeed}
            onClose={() => setShowAddFeed(false)}
            onSubmit={handleAddFeedSubmit}
          />
          {failedImportsModal && (
            <FailedImportsDialog
              failedImports={failedImportsModal}
              onClose={() => setFailedImportsModal(null)}
            />
          )}
          {importFromFolderState && (
            <ImportFromFolderDialog
              initialDirectory={importFromFolderState.initialDirectory}
              initialFolderMode={importFromFolderState.initialFolderMode}
              initialSelectedGroupIds={importFromFolderState.initialSelectedGroupIds}
              initialMinSizeKB={importFromFolderState.initialMinSizeKB}
              initialReadInPlace={importFromFolderState.initialReadInPlace}
              initialAutoImport={importFromFolderState.initialAutoImport}
              isRegisteredExternalRoot={isRegisteredExternalRoot}
              onPickDirectory={pickImportDirectory}
              onCancel={() => setImportFromFolderState(null)}
              onConfirm={(result) => {
                setImportFromFolderState(null);
                // Remember the folder + filters for next time. Done here
                // (rather than inside pickImportDirectory) so we only
                // persist values the user actually committed to, not
                // ones they cancelled out of.
                if (typeof window !== 'undefined') {
                  if (result.directory) {
                    window.localStorage.setItem(LAST_IMPORT_FOLDER_KEY, result.directory);
                  }
                  window.localStorage.setItem(
                    LAST_IMPORT_FOLDER_MODE_KEY,
                    result.flatten ? 'flatten' : 'keep',
                  );
                  if (result.selectedGroupIds.length > 0) {
                    window.localStorage.setItem(
                      LAST_IMPORT_FOLDER_FORMATS_KEY,
                      result.selectedGroupIds.join(','),
                    );
                  }
                  window.localStorage.setItem(
                    LAST_IMPORT_FOLDER_MIN_SIZE_KEY,
                    String(result.minSizeKB),
                  );
                  window.localStorage.setItem(
                    LAST_IMPORT_FOLDER_READ_IN_PLACE_KEY,
                    result.readInPlace ? '1' : '0',
                  );
                }
                void runFolderImport(result);
              }}
            />
          )}
          <ImportFromUrlDialog
            isOpen={showImportFromUrl}
            onClose={() => setShowImportFromUrl(false)}
            onSubmit={handleImportBookFromUrl}
          />
          <Toast />
        </div>
      </div>
    </div>
  );
};

const LibraryPage = () => {
  return (
    <Suspense fallback={<div className='full-height' />}>
      <LibraryPageWithSearchParams />
    </Suspense>
  );
};

export default LibraryPage;
