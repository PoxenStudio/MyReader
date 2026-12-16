'use client';

import React, { createContext, useContext, useState, useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useEnv } from '@/context/EnvContext';
import { isTauriAppPlatform } from '@/services/environment';
import { MIGHT_BE_RTL_LANGS } from '@/services/constants';
import { getBookHash, getBookLangCode } from '@/utils/book';
import { isCJKEnv } from '@/utils/misc';
import { tauriHandleSetAlwaysOnTop, tauriHandleToggleFullScreen } from '@/utils/window';
import { setAboutDialogVisible } from '@/components/AboutWindow';
import { saveSysSettings } from '@/helpers/settings';
import { SettingsPanelType } from '@/components/settings/SettingsDialog';
import {
  CommandItem,
  buildCommandRegistry,
  searchCommands,
  CommandSearchResult,
  groupResultsByCategory,
  trackCommandUsage,
  getRecentCommands,
  CommandCategory,
} from '@/services/commandRegistry';

interface CommandPaletteContextValue {
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
  query: string;
  setQuery: (query: string) => void;
  results: CommandSearchResult[];
  groupedResults: Record<CommandCategory, CommandSearchResult[]>;
  recentItems: CommandItem[];
  executeCommand: (item: CommandItem) => void;
  commandItems: CommandItem[];
}

const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(null);

export const useCommandPalette = (): CommandPaletteContextValue => {
  const context = useContext(CommandPaletteContext);
  if (!context) {
    throw new Error('useCommandPalette must be used within CommandPaletteProvider');
  }
  return context;
};

interface CommandPaletteProviderProps {
  children: React.ReactNode;
}

export const CommandPaletteProvider: React.FC<CommandPaletteProviderProps> = ({ children }) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { themeMode, setThemeMode } = useThemeStore();
  const {
    settings,
    settingsDialogBookKey,
    setSettingsDialogBookKey,
    setSettingsDialogOpen,
    setActiveSettingsItemId,
    setRequestedPanel,
    setRequestedSubPage,
  } = useSettingsStore();

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');

  const isTauriApp = isTauriAppPlatform();
  const isDesktop = isTauriApp && !appService?.isMobile;
  const isMobileApp = !!appService?.isMobileApp;
  const isAndroidApp = !!appService?.isAndroidApp;
  const isIOSApp = !!appService?.isIOSApp;
  const isWebPlatform = appService?.appPlatform === 'web';
  const hasScreenBrightness = !!appService?.hasScreenBrightness;
  const hasOrientationLock = !!appService?.hasOrientationLock;
  const hasUpdater = !!appService?.hasUpdater;
  const nasEnabled = !!settings.nas?.enabled;
  const webdavConfigured =
    !!settings.webdav?.enabled &&
    (settings.webdav?.type === 'mybooks' || !!settings.webdav?.serverUrl);

  // Current reader context, mirroring the conditions the settings panels use
  // for rows that only render for certain books / view settings. The panels
  // are bound to the book the settings dialog opened for; in the library the
  // dialog uses bookKey '' (global defaults), so ignore stale reader state
  // left over from the last opened book.
  const isReaderRoute =
    typeof window !== 'undefined' && window.location.pathname.startsWith('/reader');
  const readerBookKeys = useReaderStore((s) => s.bookKeys);
  // Prefer the book the settings dialog was explicitly opened for (multi-book
  // reader) when it is still open; otherwise use the primary book.
  const dialogBookKey =
    settingsDialogBookKey && readerBookKeys.includes(settingsDialogBookKey)
      ? settingsDialogBookKey
      : null;
  const activeBookKey = isReaderRoute ? (dialogBookKey ?? readerBookKeys[0] ?? null) : null;
  const readerViewSettings = useReaderStore((s) =>
    activeBookKey ? (s.viewStates[activeBookKey]?.viewSettings ?? null) : null,
  );
  const readerViewLanguage = useReaderStore((s) =>
    activeBookKey ? (s.viewStates[activeBookKey]?.view?.language ?? null) : null,
  );
  const activeBookLangCode = useBookDataStore((s) => {
    if (!activeBookKey) return '';
    const data = s.booksData[getBookHash(activeBookKey)];
    return getBookLangCode(data?.bookDoc?.metadata?.language);
  });
  const activeBookHasPageList = useBookDataStore((s) => {
    if (!activeBookKey) return false;
    const data = s.booksData[getBookHash(activeBookKey)];
    return !!data?.bookDoc?.pageList?.length;
  });
  const effectiveViewSettings = readerViewSettings ?? settings.globalViewSettings;
  const uiCJK = typeof window !== 'undefined' && isCJKEnv();
  // Mirror the panels exactly: `isCJKEnv() || view?.language.isCJK`.
  const isCJK = uiCJK || !!readerViewLanguage?.isCJK;
  const mightBeRTL = MIGHT_BE_RTL_LANGS.includes(activeBookLangCode) || uiCJK;
  const isVertical = !!effectiveViewSettings?.vertical;
  const isEink = !!effectiveViewSettings?.isEink;
  const showCurrentTime = !!effectiveViewSettings?.showCurrentTime;
  const referenceProgressEnabled =
    (effectiveViewSettings?.progressStyle ?? 'fraction') === 'reference' && !activeBookHasPageList;
  const aiProvider = settings.aiSettings?.provider;

  // action handlers
  const toggleTheme = useCallback(() => {
    const nextMode = themeMode === 'auto' ? 'light' : themeMode === 'light' ? 'dark' : 'auto';
    setThemeMode(nextMode);
  }, [themeMode, setThemeMode]);

  const toggleFullscreen = useCallback(() => {
    tauriHandleToggleFullScreen();
  }, []);

  const toggleAlwaysOnTop = useCallback(() => {
    const newValue = !settings.alwaysOnTop;
    saveSysSettings(envConfig, 'alwaysOnTop', newValue);
    tauriHandleSetAlwaysOnTop(newValue);
  }, [envConfig, settings.alwaysOnTop]);

  const toggleScreenWakeLock = useCallback(() => {
    const newValue = !settings.screenWakeLock;
    saveSysSettings(envConfig, 'screenWakeLock', newValue);
  }, [envConfig, settings.screenWakeLock]);

  const toggleAutoUpload = useCallback(() => {
    const newValue = !settings.autoUpload;
    saveSysSettings(envConfig, 'autoUpload', newValue);
  }, [envConfig, settings.autoUpload]);

  const reloadPage = useCallback(() => {
    window.location.reload();
  }, []);

  const toggleOpenLastBooks = useCallback(() => {
    const newValue = !settings.openLastBooks;
    saveSysSettings(envConfig, 'openLastBooks', newValue);
  }, [envConfig, settings.openLastBooks]);

  const showAbout = useCallback(() => {
    setAboutDialogVisible(true);
  }, []);

  const toggleTelemetry = useCallback(() => {
    const newValue = !settings.telemetryEnabled;
    saveSysSettings(envConfig, 'telemetryEnabled', newValue);
  }, [envConfig, settings.telemetryEnabled]);

  const openSettingsPanel = useCallback(
    (panel: SettingsPanelType, itemId?: string) => {
      // The item id encodes the panel (e.g., 'settings.font.defaultFontSize')
      // and SettingsDialog parses it as a fallback; pass the explicit panel so
      // ids whose second segment is an alias (e.g. `settings.color.*`) still
      // open on the right tab.
      // Preserve an explicit dialog book (multi-book reader); otherwise bind
      // the dialog to the primary open book or clear it on the library route.
      if (isReaderRoute && !dialogBookKey) {
        setSettingsDialogBookKey(readerBookKeys[0] ?? '');
      }
      setRequestedPanel(panel);
      setRequestedSubPage(null);
      setActiveSettingsItemId(itemId ?? null);
      setSettingsDialogOpen(true);
    },
    [
      isReaderRoute,
      dialogBookKey,
      readerBookKeys,
      setSettingsDialogBookKey,
      setSettingsDialogOpen,
      setActiveSettingsItemId,
      setRequestedPanel,
      setRequestedSubPage,
    ],
  );

  // build command registry
  const commandItems = useMemo(
    () =>
      buildCommandRegistry({
        _,
        openSettingsPanel,
        toggleTheme,
        toggleFullscreen,
        toggleAlwaysOnTop,
        toggleScreenWakeLock,
        toggleAutoUpload,
        reloadPage,
        toggleOpenLastBooks,
        showAbout,
        toggleTelemetry,
        isDesktop,
        isMobileApp,
        isAndroidApp,
        isIOSApp,
        isWebPlatform,
        hasScreenBrightness,
        hasOrientationLock,
        hasUpdater,
        isTauriApp,
        nasEnabled,
        webdavConfigured,
        isCJK,
        mightBeRTL,
        isVertical,
        isEink,
        showCurrentTime,
        referenceProgressEnabled,
        bookLangCode: activeBookLangCode,
        aiProvider,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      _,
      openSettingsPanel,
      toggleTheme,
      toggleFullscreen,
      toggleAlwaysOnTop,
      toggleScreenWakeLock,
      toggleAutoUpload,
      reloadPage,
      toggleOpenLastBooks,
      showAbout,
      toggleTelemetry,
      isDesktop,
      isMobileApp,
      isAndroidApp,
      isIOSApp,
      isWebPlatform,
      hasScreenBrightness,
      hasOrientationLock,
      hasUpdater,
      isTauriApp,
      nasEnabled,
      webdavConfigured,
      isCJK,
      mightBeRTL,
      isVertical,
      isEink,
      showCurrentTime,
      referenceProgressEnabled,
      activeBookLangCode,
      aiProvider,
    ],
  );

  // search results
  const results = useMemo(() => searchCommands(query, commandItems), [query, commandItems]);
  const groupedResults = useMemo(() => groupResultsByCategory(results), [results]);

  // recent items
  const recentItems = useMemo(() => getRecentCommands(commandItems, 5), [commandItems]);

  // palette controls
  const open = useCallback(() => {
    setIsOpen(true);
    setQuery('');
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
    setQuery('');
  }, []);

  const toggle = useCallback(() => {
    if (isOpen) {
      close();
    } else {
      open();
    }
  }, [isOpen, open, close]);

  // execute command
  const executeCommand = useCallback(
    (item: CommandItem) => {
      trackCommandUsage(item.id);
      close();
      // slight delay to allow modal to close before action
      requestAnimationFrame(() => {
        item.action();
      });
    },
    [close],
  );

  // keyboard shortcut handler (Ctrl/Cmd+Shift+P)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCmdOrCtrl = e.metaKey || e.ctrlKey;
      if (isCmdOrCtrl && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        e.stopPropagation();
        setSettingsDialogOpen(false);
        toggle();
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [toggle, setSettingsDialogOpen]);

  const value = useMemo(
    () => ({
      isOpen,
      open,
      close,
      toggle,
      query,
      setQuery,
      results,
      groupedResults,
      recentItems,
      executeCommand,
      commandItems,
    }),
    [
      isOpen,
      open,
      close,
      toggle,
      query,
      setQuery,
      results,
      groupedResults,
      recentItems,
      executeCommand,
      commandItems,
    ],
  );

  return <CommandPaletteContext.Provider value={value}>{children}</CommandPaletteContext.Provider>;
};

export default CommandPaletteProvider;
