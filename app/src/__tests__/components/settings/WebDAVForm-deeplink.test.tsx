/**
 * WebDAVForm deep-link: targeting a custom-server field must switch the
 * storage type to Custom so the field renders; an already-connected form keeps
 * its stored connect type.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { useSettingsStore } from '@/store/settingsStore';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: {} }),
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: () => ({ library: [] }),
}));

vi.mock('@/store/webdavSyncStore', () => ({
  useWebDAVSyncStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      isSyncing: false,
      progressLabel: '',
      beginSync: vi.fn(),
      updateProgress: vi.fn(),
      endSync: vi.fn(),
    }),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@/utils/transfer', () => ({
  tauriDownload: vi.fn(),
  tauriUpload: vi.fn(),
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: vi.fn() },
}));

const checkConnectionMock = vi.hoisted(() => vi.fn().mockResolvedValue({ success: true }));

vi.mock('@/services/webdav/WebDAVClient', () => ({
  buildBasicAuthHeader: vi.fn(),
  buildRequestUrl: vi.fn(),
  checkConnection: checkConnectionMock,
  normalizeRootPath: (p: string) => p,
  WebDAVRequestError: class extends Error {},
}));

vi.mock('@/services/webdav/WebDAVSync', () => ({
  syncLibrary: vi.fn(),
}));

vi.mock('@/services/webdav/webdavConnectSettings', () => ({
  buildWebDAVConnectSettings: vi.fn(),
  getMyBooksWebDAVCredentials: () => ({
    username: 'user',
    password: 'pw',
    serverUrl: 'https://mybooks.example',
    rootPath: '/',
  }),
  resolveWebDAVSettings: (settings: unknown) => settings,
  MYBOOKS_WEBDAV_ROOT_PATH: '/',
}));

vi.mock('@/utils/book', () => ({
  getCoverFilename: () => 'cover.jpg',
  getLocalBookFilename: () => 'book.epub',
}));

vi.mock('@/components/settings/SubPageHeader', () => ({
  default: ({ currentLabel }: { currentLabel: string }) => <div>{currentLabel}</div>,
}));

vi.mock('@/components/settings/integrations/SyncHistoryPanel', () => ({
  default: () => null,
}));

vi.mock('@/components/settings/integrations/WebDAVBrowsePane', () => ({
  default: () => null,
}));

import WebDAVForm from '@/components/settings/integrations/WebDAVForm';

const setWebdav = (overrides: Record<string, unknown> = {}) => {
  const settings = useSettingsStore.getState().settings;
  useSettingsStore.setState({
    settings: {
      ...settings,
      webdav: {
        ...settings.webdav,
        enabled: false,
        type: 'mybooks',
        serverUrl: '',
        username: '',
        password: '',
        rootPath: '/',
        ...overrides,
      },
    },
  });
};

beforeEach(() => {
  setWebdav();
  useSettingsStore.setState({ activeSettingsItemId: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSettingsStore.setState({ activeSettingsItemId: null });
});

describe('WebDAVForm deep-links', () => {
  it.each([
    'settings.integrations.webdav.serverUrl',
    'settings.integrations.webdav.username',
    'settings.integrations.webdav.password',
    'settings.integrations.webdav.rootDirectory',
  ])('switches to the custom form for %s', async (id) => {
    useSettingsStore.setState({ activeSettingsItemId: id });
    const { container, getByText } = render(<WebDAVForm onBack={vi.fn()} />);

    await waitFor(() => {
      expect(container.querySelector('#webdav-server-url')).toBeTruthy();
    });
    // The targeted field exists, and the config form switched to Custom
    // without running the MyReader auto connection probe.
    expect(getByText('Server URL')).toBeTruthy();
    expect(container.querySelector(`[data-setting-id="${id}"]`)).toBeTruthy();
    expect(checkConnectionMock).not.toHaveBeenCalled();
  });

  it('does not rewrite the stored connect type after disconnecting a deep-linked form', async () => {
    setWebdav({ enabled: true, serverUrl: 'https://mybooks.example' });
    useSettingsStore.setState({
      activeSettingsItemId: 'settings.integrations.webdav.serverUrl',
      saveSettings: vi.fn().mockResolvedValue(undefined),
    });
    const { container, getByText } = render(<WebDAVForm onBack={vi.fn()} />);

    await waitFor(() => {
      expect(container.textContent).toContain('Sync Strategy');
    });
    expect(container.querySelector('#webdav-server-url')).toBeNull();

    fireEvent.click(getByText('Disconnect'));
    await waitFor(() => {
      expect(useSettingsStore.getState().settings.webdav.enabled).toBe(false);
    });
    await waitFor(() => {
      expect(container.querySelector('select')).toBeTruthy();
    });
    // The deep-link must not have rewritten the stored MyBooks connect type to
    // Custom; the config form shows the MyReader sign-in variant instead.
    expect((container.querySelector('select') as HTMLSelectElement).value).toBe('mybooks');
    expect(container.querySelector('#webdav-server-url')).toBeNull();
  });
});
