import { describe, expect, it, vi, beforeEach } from 'vitest';

const settingsState: {
  settings: { nas: { enabled: boolean; loginUrl: string; lastLoginAt?: number } } & Record<
    string,
    unknown
  >;
  setSettings: ReturnType<typeof vi.fn>;
  saveSettings: ReturnType<typeof vi.fn>;
} = {
  settings: { nas: { enabled: true, loginUrl: 'https://nas.example.com/login' } },
  setSettings: vi.fn(),
  saveSettings: vi.fn(),
};

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: () => settingsState,
  },
}));

import { persistNasLoginCookies } from '@/services/mybooks/nasLogin';
import { getNasCookies } from '@/services/mybooks/nasCookieStore';

describe('persistNasLoginCookies', () => {
  beforeEach(() => {
    localStorage.clear();
    settingsState.settings = {
      nas: { enabled: true, loginUrl: 'https://nas.example.com/login' },
    };
    settingsState.setSettings.mockReset();
    settingsState.saveSettings.mockReset();
  });

  it('serializes concurrent saves so each re-reads the latest settings', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let saveCall = 0;
    const savedSnapshots: Array<Record<string, unknown>> = [];
    settingsState.setSettings.mockImplementation((next) => {
      settingsState.settings = next;
    });
    settingsState.saveSettings.mockImplementation(async (_envConfig, next) => {
      saveCall += 1;
      if (saveCall === 1) await firstGate;
      savedSnapshots.push(next);
    });

    const first = persistNasLoginCookies({} as never, 'https://nas.example.com/login', [
      { name: 'sid', value: 'one', domain: 'nas.example.com' },
    ]);
    const second = persistNasLoginCookies({} as never, 'https://nas.example.com/login', [
      { name: 'sid', value: 'two', domain: 'nas.example.com' },
    ]);

    await Promise.resolve();
    await Promise.resolve();
    expect(saveCall).toBe(1);
    expect(settingsState.setSettings).toHaveBeenCalledTimes(1);

    releaseFirst?.();
    await Promise.all([first, second]);

    expect(saveCall).toBe(2);
    expect(settingsState.setSettings).toHaveBeenCalledTimes(2);
    expect(savedSnapshots).toHaveLength(2);
    expect(getNasCookies('nas.example.com')).toBe('sid=two');
    const finalSettings = settingsState.settings as { nas: { lastLoginAt?: number } };
    expect(finalSettings.nas.lastLoginAt).toBeTypeOf('number');
  });

  it('ignores an invalid login URL without touching storage or settings', async () => {
    await persistNasLoginCookies({} as never, 'not a url', [
      { name: 'sid', value: 'one', domain: null },
    ]);
    expect(settingsState.setSettings).not.toHaveBeenCalled();
    expect(settingsState.saveSettings).not.toHaveBeenCalled();
    expect(getNasCookies('nas.example.com')).toBeNull();
  });
});
