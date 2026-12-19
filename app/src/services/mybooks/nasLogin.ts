import { EnvConfigType } from '@/services/environment';
import { useSettingsStore } from '@/store/settingsStore';
import { NasCookieEntry } from '@/utils/bridge';
import { setNasCookies } from './nasCookieStore';

/**
 * Serialized persistence for NAS remote-login results, shared by the three
 * call sites (LoginDialog, UserSettingsDialog, NasSessionPrompt).
 *
 * Besides the single-session guard in `NasRemoteWebview`, saves are chained
 * so two close events can never interleave their settings writes (each task
 * re-reads the latest store state when it actually runs instead of merging
 * into a snapshot captured earlier).
 */
let saveChain: Promise<void> = Promise.resolve();

export async function persistNasLoginCookies(
  envConfig: EnvConfigType,
  loginUrl: string,
  cookies: NasCookieEntry[],
): Promise<void> {
  let host: string;
  try {
    host = new URL(loginUrl).host;
  } catch (e) {
    console.error('Invalid NAS login URL:', e);
    return;
  }

  const task = saveChain
    .catch(() => undefined)
    .then(async () => {
      setNasCookies(host, cookies);
      const store = useSettingsStore.getState();
      const latest = store.settings;
      const next = { ...latest, nas: { ...latest.nas, lastLoginAt: Date.now() } };
      store.setSettings(next);
      await store.saveSettings(envConfig, next);
    });
  saveChain = task.catch((e) => {
    console.error('Failed to persist NAS login cookies:', e);
  });
  await saveChain;
}
