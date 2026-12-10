/**
 * `/api/sync` 客户端 —— Readest Native Sync 的 Legacy Record Sync 部分。
 * 协议细节见 document/MyBooks_Sync_API.md §1、document/MyBooks_Sync_WS_Design.md §11。
 */

import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { BookRecord, BookNoteRecord, BookConfigRecord } from '@/types/book';
import { buildMyBooksCookieHeaders } from '@/services/mybooks/cookieHeaders';
import { refreshMyBooksSession } from '@/services/mybooks/sessionRefresh';
import { syncLog, syncWarn } from '@/services/mybooks/syncLogger';

export interface SyncEnvelope {
  books: BookRecord[] | null;
  notes: BookNoteRecord[] | null;
  configs: BookConfigRecord[] | null;
}

export interface SyncPushPayload {
  books?: Partial<BookRecord>[];
  notes?: Partial<BookNoteRecord>[];
  configs?: Partial<BookConfigRecord>[];
  // 离线阅读显式上报（见 document/Reading_Stats_Design.md 的离线阅读扩展和
  // activeReadingTracker.ts）：客户端已经自己算好的、心跳到达间隔完全看不到的阅读
  // 时长。date 是 "YYYY-MM-DD"，语义为**站点时区的一天**（服务端按 sys.timezone 切天，
  // 与心跳同口径；老服务端没有该字段时退回 UTC 日）。
  reading_seconds?: { book_hash: string; date: string; seconds: number }[];
}

export type SyncRecordType = 'books' | 'notes' | 'configs';

export class SyncApiError extends Error {}

function buildSyncRequest(params?: Record<string, string | number>): {
  url: string;
  fetchFn: typeof fetch;
  headers: Record<string, string>;
} {
  const host = typeof window !== 'undefined' ? localStorage.getItem('mybooks_host') : null;
  if (!host) {
    throw new SyncApiError('MyBooks host is not configured');
  }

  let url: URL;
  let fetchFn: typeof fetch;
  let headers: Record<string, string> = {};
  if (isTauriAppPlatform()) {
    // Tauri: direct request — the Tauri HTTP plugin manages cookies natively,
    // mirroring fetchMyBooks's Tauri branch in mybooksService.ts.
    const normalizedHost = host.endsWith('/') ? host.slice(0, -1) : host;
    url = new URL(`${normalizedHost}/api/sync`);
    fetchFn = tauriFetch as unknown as typeof fetch;
  } else {
    // Web: route through the existing Next.js proxy so the browser cookie
    // (set on the MyReader origin) is forwarded with the Cookie header.
    url = new URL('/api/mybooks/proxy/sync', window.location.origin);
    url.searchParams.set('host', host);
    fetchFn = fetch;
  }

  if (params) {
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));
  }

  if (isTauriAppPlatform()) {
    // In NAS mode plugin-http's own jar never gets the session cookie (the
    // login went through explicit Cookie headers), so attach it here just
    // like fetchMyBooks does; otherwise the server sees an anonymous request.
    headers = buildMyBooksCookieHeaders(url.toString());
  }

  return { url: url.toString(), fetchFn, headers };
}

const SESSION_EXPIRED = 'user.need_login';

async function parseSyncResponse(response: Response): Promise<SyncEnvelope> {
  const text = await response.text();
  let json: SyncEnvelope & { err?: string };
  try {
    json = JSON.parse(text) as SyncEnvelope & { err?: string };
  } catch {
    // Not JSON — typically an HTML login/home page after a redirect or a relay
    // error page, i.e. the request arrived without a valid session cookie.
    const contentType = response.headers.get('content-type') ?? 'unknown';
    throw new SyncApiError(
      `Sync response is not JSON (status ${response.status}, content-type ${contentType}, url ${response.url})`,
    );
  }
  if (json.err === SESSION_EXPIRED) throw new SyncApiError(SESSION_EXPIRED);
  if (!response.ok) {
    if (response.status === 401) throw new SyncApiError(SESSION_EXPIRED);
    throw new SyncApiError(json.err || response.statusText || 'Sync request failed');
  }
  return {
    books: json.books ?? null,
    notes: json.notes ?? null,
    configs: json.configs ?? null,
  };
}

const isSessionExpiredError = (e: unknown): boolean =>
  e instanceof SyncApiError && e.message === SESSION_EXPIRED;

/** 会话过期时续期一次并重放，避免长时间阅读期间同步静默失效。 */
async function withSessionRefresh<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (e) {
    if (!isSessionExpiredError(e)) throw e;
    console.log('[mybooks] sync request hit an expired session, refreshing');
    if (!(await refreshMyBooksSession())) throw e;
    return request();
  }
}

/**
 * `GET /api/sync?since=&type=&book=` —— 拉取自 `since`（毫秒时间戳）之后的增量变更。
 */
export async function pullSync(
  since: number,
  options: { type?: SyncRecordType; book?: string; own: 0 | 1 },
): Promise<SyncEnvelope> {
  const params: Record<string, string | number> = { since, own: options.own };
  if (options.type) params['type'] = options.type;
  if (options.book) params['book'] = options.book;

  return withSessionRefresh(async () => {
    const { url, fetchFn, headers } = buildSyncRequest(params);
    const response = await fetchFn(url, { method: 'GET', credentials: 'include', headers });
    return parseSyncResponse(response);
  });
}

// Diagnostic only (see syncLogger.ts): tracks the gap between consecutive
// `pushSync` calls at the actual network boundary, independent of whatever
// the caller's debounce/scheduling layer believes it's doing — used to
// confirm/rule out debounce starvation as the cause of missed periodic
// pushes (reports of 3+ minute gaps). Remove once confirmed and fixed.
let lastPushRequestAt = 0;

/**
 * `POST /api/sync` —— 推送本地变更，返回服务端合并后的最终状态。
 */
export async function pushSync(payload: SyncPushPayload): Promise<SyncEnvelope> {
  const bookHash = payload.configs?.[0]?.book_hash ?? payload.configs?.[0]?.id ?? 'unknown';
  const now = Date.now();
  const sinceLastPushMs = lastPushRequestAt ? now - lastPushRequestAt : null;
  lastPushRequestAt = now;
  syncLog(bookHash, 'net:push:request', {
    sinceLastPushMs,
    configsCount: payload.configs?.length ?? 0,
    notesCount: payload.notes?.length ?? 0,
  });
  try {
    const result = await withSessionRefresh(async () => {
      const { url, fetchFn, headers } = buildSyncRequest();
      const response = await fetchFn(url, {
        method: 'POST',
        credentials: 'include',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return parseSyncResponse(response);
    });
    syncLog(bookHash, 'net:push:response', { elapsedMs: Date.now() - now });
    return result;
  } catch (e) {
    syncWarn(bookHash, 'net:push:error', { elapsedMs: Date.now() - now, error: String(e) });
    throw e;
  }
}
