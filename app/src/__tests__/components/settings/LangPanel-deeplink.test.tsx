/**
 * LangPanel deep-links into its sub-pages:
 * - settings.wordlens.* opens the Word Lens sub-page and keeps the id so
 *   SettingsDialog can scroll to the target row
 * - settings.language.dictionaries.manage opens Manage Dictionaries and clears
 *   the id (the sub-page has no row with that id)
 * - settings.language.dictionaries.* opens Manage Dictionaries and keeps the id
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { useSettingsStore } from '@/store/settingsStore';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: {} }),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ token: null }),
}));

const baseViewSettings = {
  uiLanguage: '',
  translationEnabled: false,
  translationProvider: 'mock',
  translateTargetLang: '',
  showTranslateSource: false,
  ttsReadAloudText: 'both',
  replaceQuotationMarks: false,
  convertChineseVariant: 'none',
};

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => null,
    getViewSettings: () => baseViewSettings,
    setViewSettings: vi.fn(),
    recreateViewer: vi.fn(),
  }),
}));

vi.mock('@/store/customDictionaryStore', () => ({
  useCustomDictionaryStore: () => ({ syncSiteDictionaries: vi.fn() }),
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: vi.fn() },
}));

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/translators', () => ({
  getTranslators: () => [{ name: 'mock', label: 'Mock' }],
  getTranslatorDisplayLabel: (t: { name: string }) => t.name,
  isTranslatorAvailable: () => true,
}));

vi.mock('@/hooks/useResetSettings', () => ({
  useResetViewSettings: () => vi.fn(),
}));

vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: () => undefined,
}));

vi.mock('@/utils/misc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/misc')>();
  return { ...actual, isCJKEnv: () => false };
});

vi.mock('@/components/settings/CustomDictionaries', () => ({
  default: () => (
    <div data-testid='dictionaries-subpage'>
      <div data-setting-id='settings.language.dictionaries.fontSize' />
    </div>
  ),
}));

vi.mock('@/components/settings/WordLensPanel', () => ({
  default: () => (
    <div data-testid='wordlens-subpage'>
      <div data-setting-id='settings.wordlens.hintSize' />
    </div>
  ),
}));

vi.mock('@/components/Alert', () => ({ default: () => null }));
vi.mock('@/components/ModalPortal', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import LangPanel from '@/components/settings/LangPanel';

beforeEach(() => {
  useSettingsStore.setState({
    activeSettingsItemId: null,
    requestedPanel: null,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSettingsStore.setState({ activeSettingsItemId: null, requestedPanel: null });
});

const renderPanel = () => render(<LangPanel bookKey='bk' onRegisterReset={vi.fn()} />);

describe('LangPanel deep-links', () => {
  it('opens the Word Lens sub-page for settings.wordlens.* and keeps the id', () => {
    useSettingsStore.setState({ activeSettingsItemId: 'settings.wordlens.hintSize' });
    const { getByTestId } = renderPanel();

    expect(getByTestId('wordlens-subpage')).toBeTruthy();
    expect(useSettingsStore.getState().activeSettingsItemId).toBe('settings.wordlens.hintSize');
  });

  it('opens Manage Dictionaries and clears the manage deep-link id', () => {
    useSettingsStore.setState({ activeSettingsItemId: 'settings.language.dictionaries.manage' });
    const { getByTestId } = renderPanel();

    expect(getByTestId('dictionaries-subpage')).toBeTruthy();
    expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
  });

  it('opens Manage Dictionaries for a specific dictionary setting and keeps the id', () => {
    useSettingsStore.setState({ activeSettingsItemId: 'settings.language.dictionaries.fontSize' });
    const { getByTestId } = renderPanel();

    expect(getByTestId('dictionaries-subpage')).toBeTruthy();
    expect(useSettingsStore.getState().activeSettingsItemId).toBe(
      'settings.language.dictionaries.fontSize',
    );
  });
});
