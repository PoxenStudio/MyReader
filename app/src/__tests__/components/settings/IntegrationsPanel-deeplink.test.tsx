/**
 * IntegrationsPanel deep-links:
 * - top-level ids (nas/sync/catalogs) open their sub-page and clear the id
 * - field ids open the owning sub-page and keep the id for SettingsDialog scroll
 * - an explicit requestedSubPage (OPDS close handler) wins over a stale id
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { useSettingsStore } from '@/store/settingsStore';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isIOSApp: false }, envConfig: {} }),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
}));

vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: () => undefined,
}));

vi.mock('@/store/customOPDSStore', () => ({
  useCustomOPDSStore: (selector: (s: { catalogs: unknown[] }) => unknown) =>
    selector({ catalogs: [] }),
}));

vi.mock('@/store/webdavSyncStore', () => ({
  useWebDAVSyncStore: (selector: (s: { isSyncing: boolean }) => unknown) =>
    selector({ isSyncing: false }),
}));

vi.mock('@/app/opds/components/CatalogManager', () => ({
  CatalogManager: () => (
    <div data-testid='opds-subpage'>
      <div data-setting-id='settings.integrations.catalogs' />
    </div>
  ),
}));

vi.mock('@/components/settings/integrations/WebDAVForm', () => ({
  default: () => (
    <div data-testid='webdav-subpage'>
      <div data-setting-id='settings.integrations.webdav.serverUrl' />
    </div>
  ),
}));

vi.mock('@/components/settings/integrations/NasDeviceForm', () => ({
  default: () => (
    <div data-testid='nas-subpage'>
      <div data-setting-id='settings.integrations.nas.vendor' />
    </div>
  ),
}));

vi.mock('@/components/settings/SubPageHeader', () => ({
  default: ({ currentLabel }: { currentLabel: string }) => <div>{currentLabel}</div>,
}));

import IntegrationsPanel from '@/components/settings/IntegrationsPanel';

beforeEach(() => {
  useSettingsStore.setState({
    activeSettingsItemId: null,
    requestedSubPage: null,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSettingsStore.setState({ activeSettingsItemId: null, requestedSubPage: null });
});

const renderPanel = () => render(<IntegrationsPanel />);

describe('IntegrationsPanel deep-links', () => {
  it.each([
    ['settings.integrations.nas', 'nas-subpage'],
    ['settings.integrations.sync', 'webdav-subpage'],
    ['settings.integrations.catalogs', 'opds-subpage'],
  ])('opens the matching sub-page and clears the top-level id %s', (id, testId) => {
    useSettingsStore.setState({ activeSettingsItemId: id });
    const { getByTestId } = renderPanel();

    expect(getByTestId(testId)).toBeTruthy();
    expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
  });

  it.each([
    ['settings.integrations.nas.vendor', 'nas-subpage'],
    ['settings.integrations.webdav.serverUrl', 'webdav-subpage'],
  ])('opens the matching sub-page and keeps the field id %s', (id, testId) => {
    useSettingsStore.setState({ activeSettingsItemId: id });
    const { getByTestId } = renderPanel();

    expect(getByTestId(testId)).toBeTruthy();
    expect(useSettingsStore.getState().activeSettingsItemId).toBe(id);
  });

  it('lets an explicit requestedSubPage win over a stale palette id', () => {
    useSettingsStore.setState({
      requestedSubPage: 'opds',
      activeSettingsItemId: 'settings.integrations.webdav.serverUrl',
    });
    const { getByTestId, queryByTestId } = renderPanel();

    expect(getByTestId('opds-subpage')).toBeTruthy();
    expect(queryByTestId('webdav-subpage')).toBeNull();
    expect(useSettingsStore.getState().requestedSubPage).toBeNull();
  });
});
