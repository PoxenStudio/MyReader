// JS wrapper around the Rust loopback server in src-tauri/src/audiobook_stream.rs.
//
// `<audio src>` in the Tauri webview cannot carry plugin-http's cookie jar, so
// remote tracks used to be downloaded whole into a Blob before playback. From
// version X on (see document/MyReader_Audiobook_Streaming_Plan.md) the
// webview points at http://127.0.0.1:<port>/s/<token>/... and Rust replays the
// session cookie + Range headers on its behalf. The token is scoped to this
// app run and is intentionally not persisted.

import { invoke } from '@tauri-apps/api/core';
import { isTauriAppPlatform } from '@/services/environment';
import { buildMyBooksCookieHeaders } from '@/services/mybooks/cookieHeaders';
import type { AppService } from '@/types/system';

export interface AudiobookStreamTransport {
  remoteUrl(bookId: number, filename: string): string;
  localUrl(absPath: string): string;
}

interface StreamServerInfo {
  port: number;
  token: string;
}

let transportPromise: Promise<AudiobookStreamTransport | null> | null = null;
let streamInfo: StreamServerInfo | null = null;
let startedHost: string | null = null;
let startedCookie: string | null = null;
let startedLocalRoot: string | null = null;
// Identifies the newest start request; an older invoke must not clobber a
// newer transport's cache or stop a server the newer start owns.
let startRequestSeq = 0;
// Bumped by stop; a start that was in flight across a stop tears its server
// down as soon as it resolves.
let stopEpoch = 0;
// startRequestSeq value captured at the last stop, so a late start can tell
// "stop without a newer start" (tear down) from "stop then re-login/start"
// (leave the newer server alone).
let stopSeq = 0;

/** Test-only: forget the cached transport so the next ensure re-invokes Rust. */
export function resetAudiobookStreamTransport(): void {
  startRequestSeq++;
  transportPromise = null;
  streamInfo = null;
  startedHost = null;
  startedCookie = null;
  startedLocalRoot = null;
}

/**
 * Forget the cached transport without stopping the server. The Rust side
 * reuses a live server on the next `start` and rebuilds one whose accept loop
 * died — but only `start` reaches that logic, and the cache otherwise lives
 * for the whole app run. Call this after the loopback route has definitively
 * failed so a later book gets a fresh start (and, if the process is still
 * healthy, the same port/token back).
 */
export function invalidateAudiobookStreamTransport(): void {
  resetAudiobookStreamTransport();
}

/**
 * Stop the Rust server and forget the cached transport. Call on logout,
 * account switch or MyBooks host change so the next playback cannot reuse the
 * previous user's session cookie.
 */
export async function stopAudiobookStream(): Promise<void> {
  const hadServer = streamInfo !== null;
  stopEpoch++;
  resetAudiobookStreamTransport();
  stopSeq = startRequestSeq;
  if (!hadServer || !isTauriAppPlatform()) return;
  try {
    await invoke('audiobook_stream_stop');
  } catch (err) {
    console.error('[audiobookStream] failed to stop loopback server:', err);
  }
}

function upstreamBase(): string | null {
  const host = typeof window !== 'undefined' ? localStorage.getItem('mybooks_host') : null;
  if (!host) return null;
  return host.endsWith('/') ? host.slice(0, -1) : host;
}

function authArgs(host: string): { cookie: string; userAgent: string | null } {
  const headers = buildMyBooksCookieHeaders(`${host}/api/audio/0/stream`, {
    alwaysSession: true,
  });
  return {
    cookie: headers['Cookie'] ?? '',
    userAgent: headers['User-Agent'] ?? null,
  };
}

async function startTransport(
  host: string,
  cookie: string,
  userAgent: string | null,
  localRoot: string | null,
  requestId: number,
): Promise<AudiobookStreamTransport | null> {
  const stopEpochAtStart = stopEpoch;
  try {
    const info = await invoke<StreamServerInfo>('audiobook_stream_start', {
      upstreamBase: host,
      cookie,
      userAgent,
      localRoot,
    });
    if (stopEpoch !== stopEpochAtStart) {
      // A logout/account switch happened while this start was in flight. Tear
      // the server down only if no newer start has taken ownership since that
      // stop; otherwise this late stop would kill the new session's server.
      if (startRequestSeq === stopSeq) {
        try {
          await invoke('audiobook_stream_stop');
        } catch (err) {
          console.error('[audiobookStream] failed to stop superseded server:', err);
        }
      }
      return null;
    }
    if (requestId !== startRequestSeq) return null;
    streamInfo = info;
    const origin = `http://127.0.0.1:${info.port}/s/${info.token}`;
    return {
      remoteUrl(bookId: number, filename: string): string {
        return `${origin}/r/${bookId}/${encodeURIComponent(filename)}`;
      },
      localUrl(absPath: string): string {
        return `${origin}/l?path=${encodeURIComponent(absPath)}`;
      },
    };
  } catch (err) {
    console.error('[audiobookStream] failed to start loopback server:', err);
    return null;
  }
}

/**
 * Returns the loopback transport on Tauri, or null when it is unusable (web
 * build, missing MyBooks host, Rust error). Never throws: callers keep the
 * blob-download fallback when this returns null.
 */
export async function ensureAudiobookStreamTransport(
  appService?: AppService | null,
): Promise<AudiobookStreamTransport | null> {
  if (!isTauriAppPlatform()) return null;
  const host = upstreamBase();
  if (!host) return null;
  const { cookie, userAgent } = authArgs(host);
  let localRoot: string | null = null;
  if (appService) {
    try {
      // Only the audiobook cache subtree, not the whole Books root: the
      // local route should never be able to read library books/covers.
      localRoot = await appService.resolveFilePath('audiobooks', 'Books');
    } catch {
      // No local cache access: remote streaming still works.
      localRoot = null;
    }
  }
  if (
    !transportPromise ||
    startedHost !== host ||
    startedCookie !== cookie ||
    startedLocalRoot !== localRoot
  ) {
    startedHost = host;
    startedCookie = cookie;
    startedLocalRoot = localRoot;
    const requestId = ++startRequestSeq;
    transportPromise = startTransport(host, cookie, userAgent, localRoot, requestId)
      .catch(() => null)
      .then((transport) => {
        // Let the next track retry after a transient start failure instead of
        // caching null (and the blob fallback) for the rest of the app run.
        if (!transport && requestId === startRequestSeq) {
          transportPromise = null;
          startedHost = null;
          startedCookie = null;
          startedLocalRoot = null;
        }
        return transport;
      });
  }
  return transportPromise;
}

/** Replay a refreshed MyBooks session cookie into the running Rust server. */
export async function refreshAudiobookStreamAuth(): Promise<void> {
  if (!isTauriAppPlatform() || !streamInfo) return;
  const host = upstreamBase();
  if (!host) return;
  const { cookie, userAgent } = authArgs(host);
  try {
    await invoke('audiobook_stream_update_auth', { cookie, userAgent });
  } catch (err) {
    console.error('[audiobookStream] failed to refresh auth:', err);
  }
}
