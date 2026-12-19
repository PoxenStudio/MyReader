'use client';

import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useNasDeviceStore } from '@/store/nasDeviceStore';
import { persistNasLoginCookies } from '@/services/mybooks/nasLogin';
import { NasCookieEntry } from '@/utils/bridge';
import NasRemoteWebview from './NasRemoteWebview';

/**
 * Root-mounted (see Providers.tsx): renders the NAS re-login webview when
 * `fetchMyBooks` detects an expired NAS session and calls
 * `useNasDeviceStore.getState().requestPrompt()` (see `nasSession.ts` /
 * `mybooksService.ts`). Captures cookies + `lastLoginAt` the same way the
 * LoginDialog / UserSettingsDialog manual triggers do.
 */
const NasSessionPrompt: React.FC = () => {
  const { envConfig, appService } = useEnv();
  const { settings } = useSettingsStore();
  const promptOpen = useNasDeviceStore((s) => s.promptOpen);
  const closePrompt = useNasDeviceStore((s) => s.closePrompt);
  const nasSettings = settings.nas;

  // iOS has no native close-button support for the NAS popup (see
  // NasRemoteWebview.tsx), so it has no supported entry point to enable this
  // (see IntegrationsPanel/LoginDialog/UserSettingsDialog) — but
  // `nasSettings.enabled` can still be `true` here if it was turned on from a
  // synced desktop/Android session, so guard explicitly.
  if (appService?.isIOSApp) return null;
  if (!promptOpen || !nasSettings?.enabled || !nasSettings.loginUrl) return null;

  const handleClose = async (cookies: NasCookieEntry[] | null) => {
    closePrompt();
    if (!cookies) return;
    await persistNasLoginCookies(envConfig, nasSettings.loginUrl, cookies);
  };

  return <NasRemoteWebview url={nasSettings.loginUrl} onClose={handleClose} />;
};

export default NasSessionPrompt;
