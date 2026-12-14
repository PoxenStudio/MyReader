'use client';

import {
  createContext,
  useState,
  useContext,
  useCallback,
  useMemo,
  ReactNode,
  useEffect,
} from 'react';
import { User } from '@supabase/supabase-js';
import { supabase } from '@/utils/supabase';
import { useMyBooksStatusStore } from '@/store/mybooksStatusStore';
import { resetCurrentUserId } from '@/services/mybooksService';
import { clearTauriMyBooksCookie } from '@/services/mybooks/tauriCookieStore';
import { clearAllNasCookies } from '@/services/mybooks/nasCookieStore';
import posthog from 'posthog-js';

export type LoginStatus = 'logged_out' | 'guest' | 'logged_in';

const GUEST_TOKEN = 'guest';

// Dropping the loopback audiobook server is part of changing identity: it
// replays the session cookie it was started with, so a stale server would let
// the next account inherit the previous one's MyBooks permissions.
const stopAudiobookStreamForAuthChange = () => {
  // End the current playback session too: otherwise a downloaded chapter
  // keeps playing after logout and its progress is saved under the next
  // account's storage key.
  void import('@/services/audiobook/audiobookSessionManager')
    .then(({ audiobookSessionManager }) => audiobookSessionManager.stop())
    .catch(() => {});
  void import('@/services/audiobook/audiobookStream')
    .then(({ stopAudiobookStream }) => stopAudiobookStream())
    .catch(() => {});
};

const createGuestUser = (): User => {
  const now = new Date().toISOString();
  return {
    id: 'guest',
    email: 'guest@local',
    app_metadata: {},
    user_metadata: {},
    aud: '',
    role: '',
    confirmed_at: now,
    created_at: now,
    updated_at: now,
  } as unknown as User;
};

interface AuthContextType {
  token: string | null;
  user: User | null;
  host: string | null;
  isGuest: boolean;
  isAdmin: boolean;
  status: LoginStatus;
  login: (token: string, user: User, host?: string) => void;
  loginAsGuest: (host: string) => void;
  logout: () => void;
  refresh: () => void;
  setIsAdmin: (isAdmin: boolean) => void;
}

const MYBOOKS_USER_INFO_KEY = 'mybooks_user_info';

const readCachedIsAdmin = (): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    const cached = localStorage.getItem(MYBOOKS_USER_INFO_KEY);
    return cached ? Boolean(JSON.parse(cached).is_admin) : false;
  } catch {
    return false;
  }
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [token, setToken] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('token');
    }
    return null;
  });
  const [user, setUser] = useState<User | null>(() => {
    if (typeof window !== 'undefined') {
      const userJson = localStorage.getItem('user');
      return userJson ? JSON.parse(userJson) : null;
    }
    return null;
  });
  const [host, setHost] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('mybooks_host');
    }
    return null;
  });
  const [isGuest, setIsGuest] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('mybooks_is_guest') === 'true';
    }
    return false;
  });
  const [isAdmin, setIsAdmin] = useState<boolean>(readCachedIsAdmin);

  useEffect(() => {
    // MyReader sessions are managed via cookie-based auth on a custom host,
    // not Supabase. Running the Supabase auth flow for them would call
    // syncSession(null) on refresh failure and wipe the MyReader user state.
    if (typeof window !== 'undefined' && localStorage.getItem('mybooks_host')) {
      return;
    }

    const syncSession = (
      session: { access_token: string; refresh_token: string; user: User } | null,
    ) => {
      if (session) {
        console.log('Syncing session');
        const { access_token, refresh_token, user } = session;
        localStorage.setItem('token', access_token);
        localStorage.setItem('refresh_token', refresh_token);
        localStorage.setItem('user', JSON.stringify(user));
        posthog.identify(user.id);
        setToken(access_token);
        setUser(user);
      } else {
        localStorage.removeItem('token');
        localStorage.removeItem('refresh_token');
        localStorage.removeItem('user');
        setToken(null);
        setUser(null);
      }
    };
    const refreshSession = async () => {
      try {
        await supabase.auth.refreshSession();
      } catch {
        syncSession(null);
      }
    };

    const { data: subscription } = supabase.auth.onAuthStateChange((_, session) => {
      syncSession(session);
    });

    refreshSession();
    return () => {
      subscription?.subscription.unsubscribe();
    };
  }, []);

  // setToken / setUser from useState are stable across renders, so the empty
  // deps array is correct. Wrapping in useCallback (and only including stable
  // refs in the deps) is what makes the useMemo below actually memoize the
  // context value — without this, login/logout/refresh would be recreated on
  // every render and the memo would always invalidate.
  const login = useCallback((newToken: string, newUser: User, newHost?: string) => {
    console.log('Logging in');
    stopAudiobookStreamForAuthChange();
    setToken(newToken);
    setUser(newUser);
    setIsGuest(false);
    localStorage.setItem('token', newToken);
    localStorage.setItem('user', JSON.stringify(newUser));
    localStorage.removeItem('mybooks_is_guest');
    // A different account (or a fresh login on the same one) must re-resolve
    // the numeric reader id from `/user/whoami`; a stale id would make the
    // strict ownership checks treat the new account's notes as someone else's.
    resetCurrentUserId();
    if (newHost) {
      setHost(newHost);
      localStorage.setItem('mybooks_host', newHost);
      useMyBooksStatusStore.getState().setHost(newHost);
    }
  }, []);

  const loginAsGuest = useCallback((newHost: string) => {
    console.log('Logging in as guest');
    stopAudiobookStreamForAuthChange();
    const guestUser = createGuestUser();
    setToken(GUEST_TOKEN);
    setUser(guestUser);
    setIsGuest(true);
    setIsAdmin(false);
    setHost(newHost);
    localStorage.setItem('token', GUEST_TOKEN);
    localStorage.setItem('user', JSON.stringify(guestUser));
    localStorage.setItem('mybooks_is_guest', 'true');
    localStorage.setItem('mybooks_host', newHost);
    useMyBooksStatusStore.getState().setHost(newHost);
    // Guests have no synced notes; drop any id left over from a previous login.
    resetCurrentUserId();
  }, []);

  const logout = useCallback(async () => {
    console.log('Logging out');
    stopAudiobookStreamForAuthChange();
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('mybooks_user_info');
    localStorage.removeItem('mybooks_is_guest');
    // Combined session + `invited` cookie (Tauri custom store — see
    // tauriCookieStore.ts) and the NAS relay cookie jar (per-host store —
    // see nasCookieStore.ts) both need clearing; neither is reachable by
    // the server's own sign-out Set-Cookie (which only expires user_id/
    // admin_id), and plugin-http's own internal jar isn't exposed to JS to
    // clear at all.
    clearTauriMyBooksCookie();
    clearAllNasCookies();
    setToken(null);
    setUser(null);
    setIsGuest(false);
    setIsAdmin(false);
    setHost(null);
    // Forget the reader id too: the next login must resolve its own (strict
    // ownership checks otherwise keep trusting the signed-out account's id).
    resetCurrentUserId();
    // Local state is already reset; the remote auth sign-out must not block it.
    try {
      await supabase.auth.refreshSession();
    } catch {
    } finally {
      await supabase.auth.signOut().catch(() => {});
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      await supabase.auth.refreshSession();
    } catch {}
  }, []);

  const status: LoginStatus = user ? (isGuest ? 'guest' : 'logged_in') : 'logged_out';

  const value = useMemo(
    () => ({
      token,
      user,
      host,
      isGuest,
      isAdmin,
      status,
      login,
      loginAsGuest,
      logout,
      refresh,
      setIsAdmin,
    }),
    [token, user, host, isGuest, isAdmin, status, login, loginAsGuest, logout, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};
