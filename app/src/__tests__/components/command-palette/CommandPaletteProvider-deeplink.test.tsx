/**
 * CommandPaletteProvider must hand the palette's settings entries to
 * SettingsDialog with the owning panel, item id and open flag all set, and
 * derive context-gated entries from the book the settings dialog targets.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { useSettingsStore } from '@/store/settingsStore';
import type { CommandItem } from '@/services/commandRegistry';

interface MockViewState {
  viewSettings?: { vertical?: boolean; isEink?: boolean; showCurrentTime?: boolean };
  view?: { language?: { isCJK?: boolean } };
}

interface MockBookData {
  bookDoc?: { metadata?: { language?: string | string[] }; pageList?: unknown[] };
}

const mockState = vi.hoisted(() => ({
  reader: {
    bookKeys: [] as string[],
    viewStates: {} as Record<string, MockViewState>,
  },
  books: {
    booksData: {} as Record<string, MockBookData>,
  },
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: { isMobile: false, isMobileApp: false, appPlatform: 'tauri' },
  }),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@/utils/window', () => ({
  tauriHandleSetAlwaysOnTop: vi.fn(),
  tauriHandleToggleFullScreen: vi.fn(),
}));

vi.mock('@/components/AboutWindow', () => ({
  setAboutDialogVisible: vi.fn(),
}));

vi.mock('@/helpers/settings', () => ({
  saveSysSettings: vi.fn(),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ themeMode: 'auto', setThemeMode: vi.fn() }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (selector: (s: typeof mockState.reader) => unknown) => selector(mockState.reader),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: typeof mockState.books) => unknown) => selector(mockState.books),
}));

vi.mock('@/utils/misc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/misc')>();
  return { ...actual, isCJKEnv: () => false };
});

import {
  CommandPaletteProvider,
  useCommandPalette,
} from '@/components/command-palette/CommandPaletteProvider';

let capturedItems: CommandItem[] = [];

const Consumer = () => {
  const { commandItems } = useCommandPalette();
  capturedItems = commandItems;
  return null;
};

const renderProvider = () =>
  render(
    <CommandPaletteProvider>
      <Consumer />
    </CommandPaletteProvider>,
  );

beforeEach(() => {
  capturedItems = [];
  mockState.reader.bookKeys = [];
  mockState.reader.viewStates = {};
  mockState.books.booksData = {};
  window.history.pushState({}, '', '/library');
  useSettingsStore.setState({
    isSettingsDialogOpen: false,
    activeSettingsItemId: null,
    requestedPanel: null,
    settingsDialogBookKey: '',
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSettingsStore.setState({
    isSettingsDialogOpen: false,
    activeSettingsItemId: null,
    requestedPanel: null,
    settingsDialogBookKey: '',
  });
});

describe('CommandPaletteProvider settings deep-links', () => {
  it('sets requestedPanel, activeSettingsItemId and opens the dialog', () => {
    renderProvider();

    const themeItem = capturedItems.find((i) => i.id === 'settings.color.themeMode')!;
    expect(themeItem).toBeDefined();
    act(() => themeItem.action());

    expect(useSettingsStore.getState().requestedPanel).toBe('Theme');
    expect(useSettingsStore.getState().activeSettingsItemId).toBe('settings.color.themeMode');
    expect(useSettingsStore.getState().isSettingsDialogOpen).toBe(true);
  });

  it('passes Language for Word Lens entries', () => {
    renderProvider();

    const wordLensItem = capturedItems.find((i) => i.id === 'settings.wordlens.hintSize')!;
    expect(wordLensItem).toBeDefined();
    act(() => wordLensItem.action());

    expect(useSettingsStore.getState().requestedPanel).toBe('Language');
    expect(useSettingsStore.getState().activeSettingsItemId).toBe('settings.wordlens.hintSize');
    expect(useSettingsStore.getState().isSettingsDialogOpen).toBe(true);
  });

  it('ignores stale reader state on the library route and binds the active book in the reader', () => {
    mockState.reader.bookKeys = ['bk'];
    mockState.reader.viewStates = {
      bk: {
        viewSettings: { vertical: true, isEink: true, showCurrentTime: true },
        view: { language: { isCJK: true } },
      },
    };

    renderProvider();
    const onLibrary = (id: string) => capturedItems.find((i) => i.id === id)!;
    expect(onLibrary('settings.layout.borderFrame').isAvailable!()).toBe(false);
    expect(onLibrary('settings.font.cjkFont').isAvailable!()).toBe(false);
    cleanup();

    window.history.pushState({}, '', '/reader');
    renderProvider();
    const inReader = (id: string) => capturedItems.find((i) => i.id === id)!;
    expect(inReader('settings.layout.borderFrame').isAvailable!()).toBe(true);
    expect(inReader('settings.font.cjkFont').isAvailable!()).toBe(true);
    expect(inReader('settings.layout.use24HourClock').isAvailable!()).toBe(true);
    expect(inReader('settings.layout.wordSpacing').isAvailable!()).toBe(true);

    const themeItem = inReader('settings.color.themeMode');
    act(() => themeItem.action());
    expect(useSettingsStore.getState().settingsDialogBookKey).toBe('bk');
  });

  it('uses the dialog book in multi-book views and preserves it on actions', () => {
    mockState.reader.bookKeys = ['a', 'b'];
    mockState.reader.viewStates = {
      a: { viewSettings: { vertical: false }, view: { language: { isCJK: false } } },
      b: { viewSettings: { vertical: true }, view: { language: { isCJK: true } } },
    };
    window.history.pushState({}, '', '/reader');
    useSettingsStore.setState({ settingsDialogBookKey: 'b' });
    renderProvider();

    const inDialogBook = (id: string) => capturedItems.find((i) => i.id === id)!;
    expect(inDialogBook('settings.layout.borderFrame').isAvailable!()).toBe(true);
    expect(inDialogBook('settings.font.cjkFont').isAvailable!()).toBe(true);

    act(() => inDialogBook('settings.color.themeMode').action());
    expect(useSettingsStore.getState().settingsDialogBookKey).toBe('b');

    cleanup();
    useSettingsStore.setState({
      settingsDialogBookKey: 'ghost',
      activeSettingsItemId: null,
      requestedPanel: null,
      isSettingsDialogOpen: false,
    });
    renderProvider();
    const staleFallback = (id: string) => capturedItems.find((i) => i.id === id)!;
    expect(staleFallback('settings.layout.borderFrame').isAvailable!()).toBe(false);
    expect(staleFallback('settings.font.cjkFont').isAvailable!()).toBe(false);

    act(() => staleFallback('settings.color.themeMode').action());
    expect(useSettingsStore.getState().settingsDialogBookKey).toBe('a');
  });

  it('ignores reader view state when the active view is missing', () => {
    mockState.reader.bookKeys = ['ghost'];
    mockState.reader.viewStates = {};
    window.history.pushState({}, '', '/reader');
    renderProvider();

    const item = (id: string) => capturedItems.find((i) => i.id === id)!;
    expect(item('settings.layout.borderFrame').isAvailable!()).toBe(false);
    expect(item('settings.font.cjkFont').isAvailable!()).toBe(false);
  });
});
