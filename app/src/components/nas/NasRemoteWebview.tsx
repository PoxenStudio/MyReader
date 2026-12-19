'use client';

import { useEffect, useRef } from 'react';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { type as osType } from '@tauri-apps/plugin-os';
import {
  NasCookieEntry,
  createNasLoginWindow,
  getWebviewCookies,
  openNasLogin,
} from '@/utils/bridge';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';

const MAX_WIDTH = 800;
const MAX_HEIGHT = 1024;

/**
 * Only one NAS login session (desktop popup or Android native activity) may
 * be active at a time across the three entry points. Shared module-level
 * token so LoginDialog, UserSettingsDialog and NasSessionPrompt cannot race
 * each other (or overwrite each other's cookie/settings save).
 */
let activeLoginToken: symbol | null = null;

/**
 * NAS portals are ordinary consumer web apps that branch on UA the same way
 * any mobile-first site does — match the app's own platform so the NAS login
 * page renders its mobile layout on phones instead of a desktop one squeezed
 * into an 800px popup. Always a standard Chrome UA (never the popup's real
 * engine default — WKWebView's Safari UA on macOS, WebView2's on Windows —
 * since some NAS vendor portals branch on browser vendor and don't expect
 * those).
 */
const getUserAgentForPlatform = (): string => {
  const platform = osType();
  if (platform === 'android') {
    return 'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
  }
  if (platform === 'ios') {
    return 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  }
  if (platform === 'macos') {
    return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
  }
  if (platform === 'linux') {
    return 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
  }
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
};

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

interface NasRemoteWebviewProps {
  /** NAS device portal URL to open. */
  url: string;
  /**
   * Called once the login flow ends (by the user, on failure, or on unmount
   * for desktop), with the captured cookies (each tagged with its domain
   * scope — see `NasCookieEntry`), or `null` if none could be read / the
   * login was cancelled or failed to open. `lastUrl` is the URL the login
   * page was sitting on when closed (if available).
   */
  onClose: (cookies: NasCookieEntry[] | null, lastUrl?: string | null) => void;
}

const NasRemoteWebview: React.FC<NasRemoteWebviewProps> = ({ url, onClose }) => {
  const _ = useTranslation();
  const windowRef = useRef<WebviewWindow | null>(null);
  const closedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    closedRef.current = false;

    if (activeLoginToken) {
      // Another entry point (or the auto re-login prompt) already has a
      // login session open — don't stack a second popup/activity.
      eventDispatcher.dispatch('toast', {
        type: 'warning',
        message: _('NAS login is already in progress'),
        timeout: 4000,
      });
      onClose(null, null);
      return;
    }
    const token = Symbol('nas-login-session');
    activeLoginToken = token;
    const releaseToken = () => {
      if (activeLoginToken === token) activeLoginToken = null;
    };

    const finishWithCookies = (cookies: NasCookieEntry[] | null, lastUrl?: string | null) => {
      if (closedRef.current) return;
      closedRef.current = true;
      releaseToken();
      onClose(cookies, lastUrl ?? null);
    };

    const failWithToast = (message: string) => {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message,
        timeout: 4000,
      });
      finishWithCookies(null, null);
    };

    const captureAndClose = async (win: WebviewWindow) => {
      if (closedRef.current) return;
      closedRef.current = true;
      windowRef.current = null;
      let cookies: NasCookieEntry[] | null = null;
      let lastUrl: string | null = null;
      let readFailed = false;
      try {
        const result = await getWebviewCookies({ label: win.label, url });
        cookies = result.cookies.length ? result.cookies : null;
        lastUrl = result.lastUrl ?? null;
      } catch (e) {
        console.error('Failed to read NAS window cookies:', e);
        readFailed = true;
      }
      try {
        // destroy(), not close() — close() re-emits closeRequested (which
        // we already handle below), destroy() forces it without looping.
        await win.destroy();
      } catch (e) {
        console.error('Failed to close NAS window:', e);
      }
      if (readFailed) {
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: _('Failed to read NAS login cookies'),
          timeout: 4000,
        });
      }
      releaseToken();
      onClose(cookies, lastUrl);
    };

    const runDesktop = async () => {
      const parent = getCurrentWindow();
      const innerSize = await parent.innerSize();
      const scaleFactor = await parent.scaleFactor();
      const logicalWidth = innerSize.width / scaleFactor;
      const logicalHeight = innerSize.height / scaleFactor;
      const width = Math.min(MAX_WIDTH, logicalWidth);
      const height = Math.min(MAX_HEIGHT, logicalHeight);

      if (cancelled) {
        releaseToken();
        return;
      }
      const label = `nas-login-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      try {
        // Goes through our own `create_nas_login_window` command (not the
        // plain JS `new WebviewWindow(...)`) so the popup's title bar can
        // show a "(Loading...)" animation while the (externally hosted) NAS
        // page loads — driven by the Rust-side `on_page_load` hook, which
        // has no JS-side equivalent.
        await createNasLoginWindow({
          label,
          url,
          title: hostOf(url),
          width,
          height,
          userAgent: getUserAgentForPlatform(),
        });
      } catch (e) {
        console.error('Failed to create NAS window:', e);
        if (cancelled) {
          releaseToken();
          return;
        }
        failWithToast(_('Failed to open NAS login window'));
        return;
      }
      if (cancelled) {
        // Unmounted while the window was being created — nothing else will
        // ever reference this label, so close it now instead of leaving an
        // orphaned popup.
        WebviewWindow.getByLabel(label).then((w) => w?.destroy());
        releaseToken();
        return;
      }
      let win: WebviewWindow | null = null;
      try {
        win = await WebviewWindow.getByLabel(label);
      } catch (e) {
        console.error('Failed to resolve NAS window:', e);
      }
      if (!win) {
        console.error('NAS window not found right after creation');
        if (!cancelled) {
          failWithToast(_('Failed to open NAS login window'));
        } else {
          releaseToken();
        }
        return;
      }
      windowRef.current = win;
      await win.onCloseRequested(async (event) => {
        // Intercept the native close button too, so we still capture
        // cookies before the window actually goes away.
        event.preventDefault();
        await captureAndClose(win);
      });
      if (cancelled) {
        await captureAndClose(win);
      }
    };

    const runAndroid = async () => {
      if (cancelled) {
        releaseToken();
        return;
      }
      try {
        const result = await openNasLogin({
          url,
          title: hostOf(url),
          userAgent: getUserAgentForPlatform(),
        });
        if (cancelled) {
          releaseToken();
          return;
        }
        const cookies = result.cookies.length ? result.cookies : null;
        finishWithCookies(cookies, result.lastUrl ?? null);
      } catch (e) {
        console.error('Failed to open NAS login activity:', e);
        if (cancelled) {
          releaseToken();
          return;
        }
        failWithToast(_('Failed to open NAS login window'));
      }
    };

    if (osType() === 'android') {
      runAndroid();
    } else {
      runDesktop();
    }

    return () => {
      cancelled = true;
      // Only tear down if this invocation actually produced a window.
      // React's dev-mode StrictMode double-invokes effects (mount → cleanup
      // → mount again) on first mount — the cleanup for that first,
      // throwaway invocation fires before `create()`'s awaited IPC calls
      // resolve, so `windowRef.current` is still null here. Calling
      // `captureAndClose()` unconditionally in that case would fire a
      // spurious close, tearing down the real popup moments later.
      if (windowRef.current) {
        captureAndClose(windowRef.current);
      } else {
        releaseToken();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  return null;
};

export default NasRemoteWebview;
