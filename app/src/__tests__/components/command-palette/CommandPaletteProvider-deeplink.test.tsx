/**
 * CommandPaletteProvider must hand the palette's settings entries to
 * SettingsDialog with the owning panel, item id and open flag all set.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { useSettingsStore } from '@/store/settingsStore';
import type { CommandItem } from '@/services/commandRegistry';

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
  useReaderStore: (selector: (s: { bookKeys: string[]; viewStates: object }) => unknown) =>
    selector({ bookKeys: [], viewStates: {} }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: { booksData: object }) => unknown) =>
    selector({ booksData: {} }),
}));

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

beforeEach(() => {
  capturedItems = [];
  useSettingsStore.setState({
    isSettingsDialogOpen: false,
    activeSettingsItemId: null,
    requestedPanel: null,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSettingsStore.setState({
    isSettingsDialogOpen: false,
    activeSettingsItemId: null,
    requestedPanel: null,
  });
});

describe('CommandPaletteProvider settings deep-links', () => {
  it('sets requestedPanel, activeSettingsItemId and opens the dialog', () => {
    render(
      <CommandPaletteProvider>
        <Consumer />
      </CommandPaletteProvider>,
    );

    const themeItem = capturedItems.find((i) => i.id === 'settings.color.themeMode')!;
    expect(themeItem).toBeDefined();
    act(() => themeItem.action());

    expect(useSettingsStore.getState().requestedPanel).toBe('Theme');
    expect(useSettingsStore.getState().activeSettingsItemId).toBe('settings.color.themeMode');
    expect(useSettingsStore.getState().isSettingsDialogOpen).toBe(true);
  });

  it('passes Language for Word Lens entries', () => {
    render(
      <CommandPaletteProvider>
        <Consumer />
      </CommandPaletteProvider>,
    );

    const wordLensItem = capturedItems.find((i) => i.id === 'settings.wordlens.hintSize')!;
    expect(wordLensItem).toBeDefined();
    act(() => wordLensItem.action());

    expect(useSettingsStore.getState().requestedPanel).toBe('Language');
    expect(useSettingsStore.getState().activeSettingsItemId).toBe('settings.wordlens.hintSize');
    expect(useSettingsStore.getState().isSettingsDialogOpen).toBe(true);
  });
});
