import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import type { ReactNode } from 'react';

const { listenMock, unlistenMock } = vi.hoisted(() => ({
  listenMock: vi.fn(),
  unlistenMock: vi.fn(),
}));

vi.mock('next/image', () => ({ default: () => null }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ listen: listenMock }),
}));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => true }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasUpdater: false } }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { updateChannel: 'stable' } }),
}));
vi.mock('@/helpers/updater', () => ({
  checkForAppUpdates: vi.fn(),
  checkAppReleaseNotes: vi.fn(),
}));
vi.mock('@/utils/ua', () => ({ parseWebViewInfo: () => 'WebKit' }));
vi.mock('@/utils/version', () => ({ getAppVersion: () => '1.0.0' }));
vi.mock('@/components/Link', () => ({ default: () => null }));
vi.mock('@/components/Dialog', () => ({
  default: ({ id, isOpen, children }: { id?: string; isOpen: boolean; children: ReactNode }) => (
    <div id={id} data-open={String(isOpen)}>
      {isOpen ? children : null}
    </div>
  ),
}));

import { AboutWindow } from '@/components/AboutWindow';

let aboutListener: (() => void) | undefined;

beforeEach(() => {
  aboutListener = undefined;
  listenMock.mockImplementation((event: string, callback: () => void) => {
    if (event === 'open-about-dialog') aboutListener = callback;
    return Promise.resolve(unlistenMock);
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AboutWindow macOS menu event', () => {
  it('opens the dialog when the menu event arrives and unlistens on unmount', async () => {
    const { unmount } = render(<AboutWindow />);
    const dialog = document.getElementById('about_window');
    expect(dialog?.getAttribute('data-open')).toBe('false');

    await act(async () => {
      aboutListener?.();
    });
    expect(dialog?.getAttribute('data-open')).toBe('true');

    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(unlistenMock).toHaveBeenCalledTimes(1);
  });
});
