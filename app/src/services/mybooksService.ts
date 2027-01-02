/**
 * MyReader API 服务封装
 * 提供与 MyReader 后端 API 的交互能力
 */

import { Channel, invoke } from '@tauri-apps/api/core';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { isTauriAppPlatform } from '@/services/environment';
import { logTime } from '@/utils/misc';
import { useMyBooksStatusStore } from '@/store/mybooksStatusStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useNasDeviceStore } from '@/store/nasDeviceStore';
import { buildMyBooksCookieHeaders } from '@/services/mybooks/cookieHeaders';
import {
  mergeTauriMyBooksCookie,
  extractCookieHeaderFromResponse,
} from '@/services/mybooks/tauriCookieStore';
import { shouldAutoPromptNasLogin } from '@/services/mybooks/nasSession';
import { isSessionExpiredResponse, refreshMyBooksSession } from '@/services/mybooks/sessionRefresh';

export interface MyBooksBook {
  id: number;
  title: string;
  rating: number;
  timestamp: string;
  pubdate: string;
  author: string;
  authors: string[];
  author_sort: string;
  tag: string;
  tags: string[];
  publisher: string;
  comments: string;
  series: string;
  series_index: number;
  languages: string[];
  isbn: string;
  img: string;
  thumb: string;
  collector: string;
  count_visit: number;
  count_download: number;
  sole: boolean;
  has_audio: number;
  book_type: number;
  book_count: number;
  state: {
    favorite: number;
    favorite_date: string | null;
    wants: number;
    wants_date: string | null;
    read_state: number;
    read_date: string | null;
    online_read: number;
    download: number;
  };
  category: string;
  ext_link: string;
  files: Array<{ format: string; size: number; href: string }>;
  dynamic_cover: number;
  // Whether MyBooks' MyNexus AI companion is usable for this book (login required).
  ai_companion_available?: boolean;
  ai_reading_guide?: string;
}

export interface MyBooksMetaItem {
  name: string;
  count: number;
}

export interface MyBooksFolderNode {
  name: string;
  count: number;
  children: MyBooksFolderNode[];
}

export interface MyBooksBooklistCover {
  book_id: number;
  title: string;
  img: string;
  thumb: string;
  href: string;
}

export interface MyBooksBooklistOwner {
  id: number;
  username: string;
  avatar: string;
}

export interface MyBooksBooklist {
  id: number;
  name: string;
  description: string;
  color?: string | null;
  is_public: boolean;
  is_sticky?: boolean;
  guest_read?: boolean;
  view_count: number;
  like_count: number;
  book_count: number;
  create_time?: string | null;
  update_time?: string | null;
  owner?: MyBooksBooklistOwner | null;
  is_owner?: boolean;
  liked_by_me?: boolean;
  cover_books?: MyBooksBooklistCover[];
  books?: MyBooksBooklistCover[];
  books_total?: number;
  page?: number;
  page_size?: number;
}

export interface MyBooksUserInfo {
  id: number;
  username: string;
  nickname: string;
  email: string;
  avatar: string;
  is_admin: boolean;
  is_login: boolean;
  is_guest: boolean;
  show_other_annotations?: boolean;
}

export interface MyBooksUserDetailInfo extends MyBooksUserInfo {
  is_active: boolean;
  podcast_token: string;
  vipquota?: number;
  vip_expire?: string;
  extra?: {
    allow_sending_mail?: boolean;
  };
}

export interface MyBooksUpdateSettings {
  nickname?: string;
  password0?: string;
  password1?: string;
  password2?: string;
  podcast_token?: string;
  show_other_annotations?: boolean;
}

// 设备类型，参见 document/MyBooks_WebAPI.md 2.6 用户设备管理
export type MyBooksDeviceType =
  | 'kindle'
  | 'duokan'
  | 'ireader'
  | 'hanwang'
  | 'boox'
  | 'dangdang'
  | 'purelibro'
  | 'ftp';

export interface MyBooksDevice {
  name: string;
  type: MyBooksDeviceType;
  ip: string;
  port: number;
  schema: string;
  mailbox: string;
  ftp_username?: string;
  ftp_password?: string;
  ftp_path?: string;
}

export interface MyBooksSendToDeviceParams {
  device_type: MyBooksDeviceType;
  device_url?: string;
  mailbox?: string;
  ftp_path?: string;
  ftp_username?: string;
  ftp_password?: string;
}

export interface MyBooksReview {
  id: number;
  book_id: number;
  reader_id: number;
  nickname: string;
  avatar: string;
  rating: number; // 0-10
  comment: string;
  status: string;
  update_time: string | null;
  is_own: boolean;
}

export interface MyBooksSysInfo {
  title: string;
  books: number;
  version: string;
  upgrable: string;
  defaultPageSize: number;
  aiEnabled: boolean;
  // Whether the whole site has MyNexus AI companion switched on (MYNEXUS_ENABLE).
  mynexus_enabled?: boolean;
  // Whether the site has invite-code mode on. A successful /user/info doesn't
  // mean the client's own explicit `mybooks_tauri_cookie` store actually has
  // `invited` in it — see accessCodeRefresh.ts / LibraryHeader.tsx.
  invited_enabled?: boolean;
  allow?: {
    register?: boolean;
    download?: boolean;
    upload?: boolean;
    physical_books?: boolean;
    read?: boolean;
    sync?: boolean;
    book_review?: boolean;
    folder?: boolean;
  };
  // 站点时区（IANA 名，如 Asia/Shanghai），新版服务端按它切"一天"做阅读统计
  // （webserver/site_time.py）。客户端上报离线阅读时长时必须用同一个日界，
  // 见 activeReadingTracker.ts。字段缺失 ⇒ 老服务端（按 UTC 日统计）；
  // 显式 null ⇒ 服务端未配置，同样按 UTC 处理。
  timezone?: string | null;
  // Sidebar whitelist (SIDEBAR_ITEMS); empty means show all.
  sidebar_items?: string[];
}

export interface MyBooksReadingStatsTotals {
  total_reading_seconds: number;
  download_count: number;
  push_count: number;
}

export interface MyBooksReadingStatsWeek {
  week_start: string;
  reading_seconds: number;
  download_count: number;
  push_count: number;
}

export interface MyBooksReadingStatsBookStatus {
  reading: number;
  to_read: number;
  finished: number;
}

export interface MyBooksReadingStatsHeatmapDay {
  date: string;
  reading_seconds: number;
}

export interface MyBooksReadingStatsHeatmap {
  weeks: number;
  days: MyBooksReadingStatsHeatmapDay[];
}

export interface MyBooksReadingStatsStreak {
  current: number;
  best: number;
}

export interface MyBooksReadingStatsPeriod {
  last7_seconds: number;
  prev7_seconds: number;
  last30_seconds: number;
  week_to_date_seconds: number;
  prev_week_same_span_seconds: number;
}

export interface MyBooksReadingStatsNearFinishBook {
  book_id: number;
  progress_percent: number;
  total_seconds: number;
  title?: string;
  author?: string;
  href?: string;
  thumb?: string;
}

/** GET /api/user/reading_range — one entry per day in the requested range. */
export interface MyBooksReadingRangeDay {
  date: string;
  reading_seconds: number;
  download_count: number;
  push_count: number;
}

// /book/<id>/reading_stats — document/MyBooks_WebAPI.md §3.49
export interface MyBooksBookReadingStat {
  format: string;
  state: 0 | 1;
  total_seconds: number;
  progress_current: number | null;
  progress_total: number | null;
  progress_percent: number | null;
  start_time: string | null;
  finish_time: string | null;
  start_count: number;
  update_time: string;
}

export interface MyBooksResponse<T = unknown> {
  err: string;
  msg?: string;
  data?: T;
  total?: number;
  books?: MyBooksBook[];
  book?: MyBooksBook;
  booklists?: MyBooksBooklist[];
  booklist?: MyBooksBooklist;
  categories?: MyBooksMetaItem[];
  tags?: MyBooksMetaItem[];
  authors?: MyBooksMetaItem[];
  items?: MyBooksMetaItem[];
  pins?: MyBooksMetaItem[];
  folders?: MyBooksFolderNode[];
  user?: MyBooksUserInfo | MyBooksUserDetailInfo;
  // /user/whoami — the only endpoint that returns the reader's numeric id
  // (`/user/info` does not; see ensureCurrentUserId below). Guest/share
  // access answers with a sentinel id plus `is_guest: true`.
  userId?: number;
  is_guest?: boolean;
  sys?: MyBooksSysInfo;
  avatar_url?: string;
  book_id?: number;
  devices?: MyBooksDevice[];
  review?: MyBooksReview | null;
  reviews?: MyBooksReview[];
  // /user/reading_stats — document/MyBooks_WebAPI.md §2.10
  enabled?: boolean;
  totals?: MyBooksReadingStatsTotals;
  weekly?: MyBooksReadingStatsWeek[];
  book_status?: MyBooksReadingStatsBookStatus;
  heatmap?: MyBooksReadingStatsHeatmap;
  first_reading_date?: string | null;
  total_days?: number;
  total_books?: number;
  streak?: MyBooksReadingStatsStreak;
  period?: MyBooksReadingStatsPeriod;
  near_finish_books?: MyBooksReadingStatsNearFinishBook[];
  near_finish_avg_percent?: number;
  // /user/reading_range
  days?: MyBooksReadingRangeDay[];
  // /book/<id>/reading_stats — document/MyBooks_WebAPI.md §3.49
  stats?: MyBooksBookReadingStat[];
  // /book/<id>/mynexus/* — document/MyBooks_WebAPI.md §3.66
  available?: boolean;
  reading_guide?: string;
  session_id?: string | null;
  messages?: MyNexusChatMessage[];
  tool_result?: { tool_name?: string; result_json?: string };
}

// Thrown when MyReader responded but reported a logical error (e.g. not logged
// in). Distinguishes this from network failures so callers can tell "the
// server told us the real current state" apart from "we couldn't reach it".
// `err` carries the server's machine-readable error code (e.g. 'not_invited')
// so callers can react to specific cases instead of only the human message.
export class MyBooksApiError extends Error {
  err: string;
  constructor(err: string, message?: string) {
    super(message || err);
    this.err = err;
  }
}

/**
 * 通用请求方法
 */
const MYBOOKS_REQUEST_TIMEOUT_MS = 5000;
const MYBOOKS_REQUEST_MAX_RETRIES = 3;
const MYBOOKS_RETRY_DELAY_MS = 300;
export const MYBOOKS_UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

// Debug switch: flip to true by hand when building a test package; off by default.
// Logs one `[status][cost][method][path]` line per request.
const DEBUG_REQUEST_TIMING = true;

export interface MyNexusReadingContext {
  book_title?: string;
  chapter_title?: string;
  chapter_href?: string;
  section_index?: number;
  progress_fraction?: number;
  page?: number;
  cfi?: string;
  snippet?: string;
}

export interface MyNexusSelectionContext {
  text: string;
  chapter_title?: string;
  chapter_href?: string;
  section_index?: number;
  page?: number;
  progress_fraction?: number;
  cfi?: string;
}

export interface MyNexusMessageContext {
  reading?: MyNexusReadingContext;
  selection?: MyNexusSelectionContext;
}

export interface MyNexusChatMessage {
  role: 'user' | 'assistant';
  content: string;
  citations?: { content: string }[];
  // Raw persisted frames as returned by /mynexus/session history.
  tool_results?: { tool_name?: string; result_json?: string }[];
  // Normalized generate_mindmap frame the panel renders, filled from
  // either the live SSE stream or the replayed tool_results above.
  toolResult?: { toolName?: string; resultJson?: string };
  // Reading position / selected passage snapshot captured when the message
  // was sent; only user messages carry it.
  context?: MyNexusMessageContext;
}

interface ResolvedMyBooksRequest {
  url: URL;
  fetchFn: typeof fetch;
  host: string | null;
}

// Tauri talks to the MyBooks host directly (plugin-http manages cookies); Web
// mode routes through the Next.js proxy so CORS / mixed content is bypassed.
function resolveMyBooksRequest(endpoint: string): ResolvedMyBooksRequest {
  const host = typeof window !== 'undefined' ? localStorage.getItem('mybooks_host') : null;
  if (host && isTauriAppPlatform()) {
    const normalizedHost = host.endsWith('/') ? host.slice(0, -1) : host;
    return {
      url: new URL(`${normalizedHost}/api${endpoint}`),
      fetchFn: tauriFetch as unknown as typeof fetch,
      host,
    };
  }
  if (host) {
    const cleanEndpoint = endpoint.startsWith('/') ? endpoint.slice(1) : endpoint;
    const url = new URL(`/api/mybooks/proxy/${cleanEndpoint}`, window.location.origin);
    url.searchParams.set('host', host);
    return { url, fetchFn: fetch, host };
  }
  return {
    url: new URL(
      `/api${endpoint}`,
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost',
    ),
    fetchFn: fetch,
    host: null,
  };
}

// Tauri only: plugin-http's cookie jar is separate from the WebView's, so the
// NAS session cookies must be attached explicitly (see fetchMyBooks).
function attachNasCookieHeaders(fetchOptions: RequestInit, url: URL, host: string | null): void {
  if (!host || !isTauriAppPlatform()) return;
  const nasSettings = useSettingsStore.getState().settings.nas;
  if (!nasSettings?.enabled) return;
  fetchOptions.headers = {
    ...fetchOptions.headers,
    ...buildMyBooksCookieHeaders(url.toString()),
  };
  if (shouldAutoPromptNasLogin(nasSettings)) {
    useNasDeviceStore.getState().requestPrompt();
  }
}

export async function fetchMyBooks<T>(
  endpoint: string,
  params?: Record<string, string | number>,
  method: string = 'GET',
  body?: BodyInit | null,
  contentType?: string,
  timeoutMs: number = MYBOOKS_REQUEST_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<MyBooksResponse<T>> {
  const { url, fetchFn, host } = resolveMyBooksRequest(endpoint);

  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, String(value));
    });
  }

  const fetchOptions: RequestInit = { credentials: 'include', method };
  if (body) fetchOptions.body = body;
  if (contentType) fetchOptions.headers = { 'Content-Type': contentType };

  // Tauri only: plugin-http's cookie jar is separate from the system
  // WebView's, so cookies captured from the NAS login webview (a different
  // engine — see nasCookieStore.ts) never reach plugin-http on their own.
  // Attach them explicitly, and — if the NAS session looks expired — ask
  // the root-mounted NasSessionPrompt to re-open the login webview. This
  // doesn't block the in-flight request; it just arms the next one.
  //
  // Setting a `Cookie` header at all suppresses plugin-http's own automatic
  // one for this request (reqwest's cookie store only fills it in when the
  // request doesn't already have one), so the regular MyBooks session
  // cookie — normally replayed from plugin-http's jar without any help —
  // has to be merged in here explicitly too, the same way
  // `downloadMyBooksUrl` (cloudService.ts) already does. Without this, a
  // NAS-gated request would authenticate at the relay but arrive at MyBooks
  // itself with no session cookie at all, failing as "not logged in" even
  // though the user is.
  attachNasCookieHeaders(fetchOptions, url, host);

  let result: MyBooksResponse<T>;
  let attempt = 0;
  // 每次调用最多续期一次，避免死循环。
  let hasRefreshedSession = false;
  for (;;) {
    // 续期后 mybooks_tauri_cookie 已更新，重试前重新拼 Cookie 头。
    if (hasRefreshedSession) attachNasCookieHeaders(fetchOptions, url, host);
    const controller = new AbortController();
    // Merge the caller's signal into this attempt's controller by hand:
    // browserslist is chrome 92, so AbortSignal.any can't be relied on.
    const onAbort = () => controller.abort();
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    fetchOptions.signal = controller.signal;
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = performance.now();
    let status: number | string = 'ERR';

    try {
      const response = await fetchFn(url.toString(), fetchOptions);
      status = response.status;
      // Opportunistically keep `mybooks_tauri_cookie` (the store the native
      // downloader and WS sync channel read explicitly — see
      // tauriCookieStore.ts) in sync with whatever session is actually live,
      // not just at login/access-code time. Without this, a `mybooks_tauri_cookie`
      // that was wiped independently of the real session (e.g. app data
      // cleared — that clears localStorage but not plugin-http's own cookie
      // jar or the server-side session) stays empty forever: every *other*
      // Tauri call keeps working fine via plugin-http's automatic jar, so
      // nothing ever prompts a fresh login to repopulate it, and the native
      // downloader silently sends no cookie at all until it does.
      if (host && isTauriAppPlatform()) {
        try {
          const cookie = extractCookieHeaderFromResponse(response as unknown as Response);
          if (cookie) mergeTauriMyBooksCookie(cookie);
        } catch (e) {
          console.error('[fetchMyBooks] Failed to refresh the Tauri cookie store:', e);
        }
      }
      result = await response.json();
      // 会话过期时静默续期一次并重放；旧版本服务端无此接口，续期返回 false。
      if (!hasRefreshedSession && isSessionExpiredResponse(endpoint, result)) {
        console.log('[mybooks] session expired detected:', endpoint, result.err);
        hasRefreshedSession = true;
        const refreshed = await refreshMyBooksSession();
        console.log('[mybooks] session expired refresh result:', refreshed);
        if (refreshed) continue;
      }
      break;
    } catch (error) {
      attempt++;
      // A caller abort is not a network failure: surface it at once, with no
      // retry and no offline flag.
      if (signal?.aborted) {
        throw error;
      }
      if (attempt <= MYBOOKS_REQUEST_MAX_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, MYBOOKS_RETRY_DELAY_MS * attempt));
        continue;
      }
      // Couldn't reach the configured MyBooks host at all (network down, server
      // unreachable, timed out, etc.) — surface this as "offline" rather than an error.
      // Logged here (not just left to bubble up) because WebKit's Error
      // objects carry only enumerable `line`/`column` own properties — a
      // caller that logs the caught error object directly (e.g. via a
      // template literal) gets a useless `{"line":0,"column":0}` with no
      // `message` at all, so the real reason never makes it into the log.
      console.error(
        `[fetchMyBooks] Request to ${url.toString()} failed:`,
        error instanceof Error ? error.message : error,
      );
      if (host) useMyBooksStatusStore.getState().setOffline(true);
      throw error;
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onAbort);
      if (DEBUG_REQUEST_TIMING) {
        const cost = (performance.now() - startedAt).toFixed(2);
        console.log(
          `[MyBooks][${logTime()}][${status}][${cost}ms][${method}][${url.pathname}${url.search}]`,
        );
      }
    }
  }
  if (host) useMyBooksStatusStore.getState().setOffline(false);

  if (result.err !== 'ok') {
    throw new MyBooksApiError(result.err, result.msg || 'Failed to fetch from MyReader');
  }

  return result;
}

export interface MyBooksUploadFile {
  field: string;
  filePath: string;
  fileName: string;
}

/**
 * Tauri only: multipart upload streamed from disk by Rust, so file bytes never
 * enter the webview. reqwest there has no cookie jar, so the session (and NAS)
 * cookies are passed explicitly, and any Set-Cookie in the reply is merged back.
 * `options.signal` aborts the in-flight upload: it triggers the Rust-side
 * `cancel_upload` for this invocation's id and rejects this promise at once.
 */
export async function uploadMyBooksFilesNative<T>(
  endpoint: string,
  files: MyBooksUploadFile[],
  fields: [string, string][] = [],
  onProgress?: (p: { progress: number; total: number }) => void,
  options?: { signal?: AbortSignal },
): Promise<MyBooksResponse<T>> {
  const host = localStorage.getItem('mybooks_host');
  if (!host) throw new Error('MyReader host not configured');
  const url = `${host.replace(/\/$/, '')}/api${endpoint}`;
  const channel = new Channel<{ progress: number; total: number }>();
  if (onProgress) channel.onmessage = onProgress;
  const signal = options?.signal;
  const abortError = () => new DOMException('Upload aborted', 'AbortError');
  // A unique id per invocation: `cancel_upload` (transfer_file.rs) looks the
  // in-flight request up by it when the caller's signal aborts.
  const uploadId = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  let rejectOnAbort: ((reason?: unknown) => void) | null = null;
  const onAbort = () => {
    void invoke('cancel_upload', { uploadId }).catch(() => {});
    rejectOnAbort?.(abortError());
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) throw abortError();
    const invokePromise = invoke<{ status: number; body: string; setCookies: string[] }>(
      'upload_multipart',
      {
        uploadId,
        url,
        fields,
        files,
        headers: buildMyBooksCookieHeaders(url, { alwaysSession: true }),
        onProgress: channel,
      },
    );
    // Cancellation may orphan the invoke (Rust unwinds it asynchronously);
    // keep a no-op handler so it never surfaces as an unhandled rejection.
    invokePromise.catch(() => {});
    // Reject promptly on abort rather than waiting for the Rust side to
    // notice the cancelled body stream.
    const rsp = await Promise.race([
      invokePromise,
      new Promise<never>((_, reject) => {
        if (signal?.aborted) reject(abortError());
        else rejectOnAbort = reject;
      }),
    ]);
    const pairs = rsp.setCookies.map((c) => c.split(';', 1)[0]!.trim()).filter(Boolean);
    if (pairs.length) mergeTauriMyBooksCookie(pairs.join('; '));
    if (rsp.status < 200 || rsp.status >= 300) {
      throw new Error(`HTTP ${rsp.status}`);
    }
    const result = JSON.parse(rsp.body) as MyBooksResponse<T>;
    if (result.err !== 'ok') {
      throw new MyBooksApiError(result.err, result.msg || 'Failed to fetch from MyReader');
    }
    return result;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** A filesystem path (POSIX or Windows drive) or Android content:// URI that Rust can open directly. */
export const isNativeFsPath = (p: string): boolean => /^(\/|[A-Za-z]:[\\/]|content:\/\/)/.test(p);

/**
 * 检测与 MyBooks 服务器的连接性
 * 通过请求 /user/info 来判断网络是否可达，以及当前登录状态是否仍然有效
 */
export async function checkMyBooksConnectivity(): Promise<{
  online: boolean;
  needsLogin: boolean;
}> {
  try {
    const response = await fetchMyBooks('/user/info');
    return { online: true, needsLogin: !response.user?.is_login && !response.user?.is_guest };
  } catch (error) {
    // The server responded but reported a logical error (e.g. session
    // expired) — we did reach it, so this isn't "offline".
    if (error instanceof MyBooksApiError) return { online: true, needsLogin: true };
    return { online: false, needsLogin: false };
  }
}

/**
 * 获取书籍列表
 * @param type - 书籍类型：all, favorites, wants, reading, read-done, hot, printbooks, audiobooks, soledbooks
 * @param page - 页码（从1开始）
 * @param num - 每页数量
 * @param name - 可选的名称过滤（如分类名、作者名等）
 */
export async function getBooksByType(
  type: string,
  page: number = 1,
  num: number = 20,
  name?: string,
): Promise<{ books: MyBooksBook[]; total: number }> {
  // Special handling for categories - use search interface with #category:= prefix
  if (type === 'categories' && name) {
    // Build search query: #category:=分类名
    const searchQuery = `#category:=${name}`;
    const response = await fetchMyBooks<{ books: MyBooksBook[]; total: number }>('/search', {
      name: searchQuery,
      start: (page - 1) * num,
      size: num,
      order: 'title',
    });

    return {
      books: response.books || [],
      total: response.total || 0,
    };
  }

  if (type === 'folder') {
    if (!name) return { books: [], total: 0 };
    const response = await fetchMyBooks<{ books: MyBooksBook[]; total: number }>('/folder/books', {
      path: name,
      start: (page - 1) * num,
      size: num,
    });
    return { books: response.books || [], total: response.total || 0 };
  }

  let endpoint = `/${type}`;
  if (name) {
    endpoint = `/${type}/${encodeURIComponent(name)}`;
  }

  const response = await fetchMyBooks<{ books: MyBooksBook[]; total: number }>(endpoint, {
    start: (page - 1) * num,
    size: num,
  });

  return {
    books: response.books || [],
    total: response.total || 0,
  };
}

export async function getFolderTree(): Promise<MyBooksFolderNode[]> {
  const response = await fetchMyBooks('/folders');
  return response.folders || [];
}

/**
 * 获取分类列表
 */
export async function getCategories(): Promise<{
  items: MyBooksMetaItem[];
  pins?: MyBooksMetaItem[];
  total: number;
}> {
  const response = await fetchMyBooks<{
    categories: MyBooksMetaItem[];
    pins?: MyBooksMetaItem[];
    total: number;
  }>('/categories');
  return {
    items: response.categories || [],
    pins: response.pins,
    total: response.total || response.categories?.length || 0,
  };
}

/**
 * 获取标签列表
 * @param q - 搜索关键词（可选）
 * @param limit - 返回数量限制
 */
export async function getTags(
  q?: string,
  limit: number = 20,
): Promise<{ items: MyBooksMetaItem[]; pins?: MyBooksMetaItem[]; total: number }> {
  const params: Record<string, string | number> = {};
  if (q) {
    params['q'] = q;
  }
  if (limit) {
    params['limit'] = limit;
  }

  const endpoint = q ? '/tags/search' : '/tag';
  const response = await fetchMyBooks<{
    items: MyBooksMetaItem[];
    pins?: MyBooksMetaItem[];
    total: number;
  }>(endpoint, params);
  return {
    items: response.items || response.tags || [],
    pins: response.pins,
    total: response.total || response.items?.length || response.tags?.length || 0,
  };
}

/**
 * 获取作者列表
 */
export async function getAuthors(): Promise<{
  items: MyBooksMetaItem[];
  pins?: MyBooksMetaItem[];
  total: number;
}> {
  const response = await fetchMyBooks<{
    items: MyBooksMetaItem[];
    pins?: MyBooksMetaItem[];
    total: number;
  }>('/author');
  return {
    items: response.items || response.authors || [],
    pins: response.pins,
    total: response.total || response.items?.length || response.authors?.length || 0,
  };
}

/**
 * 获取出版社列表
 */
export async function getPublishers(): Promise<{
  items: MyBooksMetaItem[];
  pins?: MyBooksMetaItem[];
  total: number;
}> {
  const response = await fetchMyBooks<{
    items: MyBooksMetaItem[];
    pins?: MyBooksMetaItem[];
    total: number;
  }>('/publisher');
  return {
    items: response.items || [],
    pins: response.pins,
    total: response.total || response.items?.length || 0,
  };
}

/**
 * 获取系列列表
 */
export async function getSeries(): Promise<{
  items: MyBooksMetaItem[];
  pins?: MyBooksMetaItem[];
  total: number;
}> {
  const response = await fetchMyBooks<{
    items: MyBooksMetaItem[];
    pins?: MyBooksMetaItem[];
    total: number;
  }>('/series');
  return {
    items: response.items || [],
    pins: response.pins,
    total: response.total || response.items?.length || 0,
  };
}

/**
 * 获取语言列表
 */
export async function getLanguages(): Promise<{
  items: MyBooksMetaItem[];
  pins?: MyBooksMetaItem[];
  total: number;
}> {
  const response = await fetchMyBooks<{
    items: MyBooksMetaItem[];
    pins?: MyBooksMetaItem[];
    total: number;
  }>('/language');
  return {
    items: response.items || [],
    pins: response.pins,
    total: response.total || response.items?.length || 0,
  };
}

/**
 * 获取评分列表
 */
export async function getRatings(): Promise<{
  items: MyBooksMetaItem[];
  pins?: MyBooksMetaItem[];
  total: number;
}> {
  const response = await fetchMyBooks<{
    items: MyBooksMetaItem[];
    pins?: MyBooksMetaItem[];
    total: number;
  }>('/rating');
  return {
    items: response.items || [],
    pins: response.pins,
    total: response.total || response.items?.length || 0,
  };
}

const MYBOOKS_USER_INFO_CACHE_KEY = 'mybooks_user_info';

function updateSysInfo(sys?: MyBooksSysInfo): void {
  if (!sys) return;
  // Merge rather than overwrite: different /user/info call sites (plain vs.
  // ?detail=1) can return a `sys` object with a different subset of fields,
  // and a full overwrite would let a leaner response clobber fields (e.g.
  // `version`) already known from an earlier, fuller response.
  const current = useMyBooksStatusStore.getState().sysInfo;
  useMyBooksStatusStore.getState().setSysInfo({ ...current, ...sys });
}

// Mirrors the logged-in user's `show_other_annotations` preference and
// numeric id into mybooksStatusStore, so the reader (useNativeSync.ts) and
// ownership checks (BooknoteItem, Notebook) have them without a
// component-local fetch. Called from every `/user/info` call site — see
// getUserInfo/getUserDetailInfo below.
function updateUserPrefs(user?: MyBooksUserInfo): void {
  if (!user?.is_login) return;
  const store = useMyBooksStatusStore.getState();
  // `/user/info` does not include `id` (the server's user dict has no id
  // field), so at runtime this is usually undefined. Keep the known id
  // instead of overwriting it — ensureCurrentUserId fills the gap from
  // `/user/whoami`.
  if (isValidUserId(user.id)) {
    store.setCurrentUserId(user.id);
  }
  if (user.show_other_annotations !== undefined) {
    store.setShowOtherAnnotations(user.show_other_annotations);
  }
}

const isValidUserId = (id: unknown): id is number =>
  typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

function readCachedUserInfo(): MyBooksUserInfo | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(MYBOOKS_USER_INFO_CACHE_KEY);
    return raw ? (JSON.parse(raw) as MyBooksUserInfo) : null;
  } catch {
    return null;
  }
}

/** Cache `/user/info`'s user object while keeping the id known from whoami. */
function writeCachedUserInfo(user: MyBooksUserInfo, id?: number): void {
  if (typeof window === 'undefined') return;
  const knownId = isValidUserId(user.id) ? user.id : id;
  localStorage.setItem(
    MYBOOKS_USER_INFO_CACHE_KEY,
    JSON.stringify(knownId !== undefined ? { ...user, id: knownId } : user),
  );
}

/** Persist an authoritatively resolved id, overriding any cached one. */
function writeCachedUserId(id: number): void {
  if (typeof window === 'undefined') return;
  const known = readCachedUserInfo();
  // No cache (e.g. the embedded reader opens without /user/info): keep a
  // minimal entry so the next cold start can show the reader's own notes
  // before the network comes up. `readCachedCurrentUserId` requires
  // `is_login: true`.
  localStorage.setItem(
    MYBOOKS_USER_INFO_CACHE_KEY,
    JSON.stringify(known ? { ...known, id } : { id, is_login: true }),
  );
}

let currentUserIdRequest: Promise<number | null> | null = null;
let lastCurrentUserIdAttemptAt = 0;
/** Bumped by resetCurrentUserId so an in-flight whoami cannot commit. */
let currentUserIdEpoch = 0;
/** True only after whoami confirmed the id in this process (cache is not proof). */
let currentUserIdVerified = false;
/**
 * True once a whoami attempt finished for the current epoch (success, guest
 * or failure). Pushes wait for this so they cannot be filtered with a stale
 * cached id — while an old server that lacks /user/whoami still gets pushes
 * after its first failed attempt.
 */
let currentUserIdSettled = false;
// Offline / old servers (no /user/whoami) must not turn every status poll into
// a fresh request; the reader's retry loop calls this about once a minute.
const CURRENT_USER_ID_RETRY_MS = 30_000;

const hasClientSession = (): boolean => {
  if (typeof window === 'undefined') return false;
  const token = localStorage.getItem('token');
  return !!token && token !== 'guest' && localStorage.getItem('mybooks_is_guest') !== 'true';
};

/** Whether whoami has confirmed the current id in this process. */
export const isCurrentUserIdVerified = (): boolean => currentUserIdVerified;

/** Whether identity resolution finished for the current session (even if it failed). */
export const isCurrentUserIdSettled = (): boolean => currentUserIdSettled;

/**
 * Forget the resolved reader id (login/logout/account switch).
 *
 * Clears the in-memory id, the cached user info (it belongs to the previous
 * session and its id would otherwise be re-adopted), and the throttle, and
 * invalidates any in-flight `/user/whoami` so a slow response for the old
 * account cannot land after the switch.
 */
export function resetCurrentUserId(): void {
  currentUserIdEpoch += 1;
  currentUserIdRequest = null;
  lastCurrentUserIdAttemptAt = 0;
  currentUserIdVerified = false;
  currentUserIdSettled = false;
  useMyBooksStatusStore.getState().setCurrentUserId(null);
  if (typeof window !== 'undefined') {
    localStorage.removeItem(MYBOOKS_USER_INFO_CACHE_KEY);
  }
}

/**
 * Resolve the signed-in reader's numeric id.
 *
 * `/user/info` does not carry it, and `/user/sign_in` only returns `err`, so
 * the id has to come from `/user/whoami` (`{userId}`). Ownership checks are
 * strict: a note stamped with a `userId` is foreign unless it matches this
 * id, so without it every pulled drawing (and highlight edit) would look like
 * someone else's and disappear from the canvas/sidebar.
 *
 * The id cached at startup is not trusted as proof: it is verified against
 * whoami once per process (and after a login switch), so a cache left over
 * from another session cannot permanently mis-own the reader's notes. While
 * the server is unreachable the cached id is kept, so offline reading still
 * shows the reader's own ink. Guest answers (`{userId: 999999, is_guest:
 * true}`) are never adopted. A late response for a signed-out client session
 * (logout raced /user/info) cannot repopulate the id.
 */
export async function ensureCurrentUserId(): Promise<number | null> {
  const cached = useMyBooksStatusStore.getState().currentUserId;
  const hasCached = isValidUserId(cached);
  if (hasCached && currentUserIdVerified) return cached;
  // Never (re)establish an identity for a client session that isn't logged in;
  // logout clears the store id, and an in-flight /user/info must not undo that.
  if (!hasClientSession()) return hasCached ? (cached as number) : null;
  if (currentUserIdRequest) return currentUserIdRequest;
  const keepCached = () => (hasCached ? (cached as number) : null);
  if (Date.now() - lastCurrentUserIdAttemptAt < CURRENT_USER_ID_RETRY_MS) return keepCached();
  lastCurrentUserIdAttemptAt = Date.now();
  const epoch = currentUserIdEpoch;
  currentUserIdRequest = (async () => {
    try {
      const response = await fetchMyBooks('/user/whoami');
      // Guest/share access answers with a sentinel id; that is not an
      // identity and must never be adopted.
      if (response.is_guest === true) return keepCached();
      const id = response.userId;
      if (!isValidUserId(id)) return keepCached();
      // A login/logout happened while the request was in flight.
      if (epoch !== currentUserIdEpoch) return null;
      useMyBooksStatusStore.getState().setCurrentUserId(id);
      writeCachedUserId(id);
      currentUserIdVerified = true;
      return id;
    } catch (e) {
      console.warn(
        '[MyBooks] whoami failed:',
        e instanceof MyBooksApiError ? e.err : e instanceof Error ? e.message : String(e),
      );
      // Unreachable server: a previously known id is better than none.
      return keepCached();
    } finally {
      if (epoch === currentUserIdEpoch) {
        currentUserIdSettled = true;
        currentUserIdRequest = null;
      }
    }
  })();
  return currentUserIdRequest;
}

export async function getUserInfo(): Promise<MyBooksUserInfo | null> {
  try {
    const response = await fetchMyBooks('/user/info');
    updateSysInfo(response.sys);
    const user = response.user;
    updateUserPrefs(user);
    if (typeof window !== 'undefined') {
      if (user?.is_login || user?.is_guest) {
        const knownId = useMyBooksStatusStore.getState().currentUserId;
        writeCachedUserInfo(user, isValidUserId(knownId) ? knownId : undefined);
      } else {
        localStorage.removeItem(MYBOOKS_USER_INFO_CACHE_KEY);
      }
    }
    if (user?.is_login && !isValidUserId(user.id)) {
      // Fill `currentUserId` from the only endpoint that exposes it.
      void ensureCurrentUserId();
    }
    if (!user?.is_login && !user?.is_guest) return null;
    return user;
  } catch (error) {
    // The server responded and told us the real current state (e.g. an
    // explicit error) — trust that over a possibly stale cache.
    if (error instanceof MyBooksApiError) throw error;

    const cached = readCachedUserInfo();
    if (cached) {
      return cached;
    }
    throw error;
  }
}

export async function signOut(): Promise<void> {
  if (typeof window !== 'undefined') {
    const remember = localStorage.getItem('mybooks_remember') === 'true';
    if (!remember) {
      localStorage.removeItem('mybooks_username');
      localStorage.removeItem('mybooks_password');
    }
  }
  // Best effort and not awaited: an unreachable server must not delay signing out locally.
  fetchMyBooks('/user/sign_out', undefined, 'GET').catch(() => {});
}

/**
 * 搜索书籍
 * @param query - 搜索关键词
 * @param page - 页码
 * @param num - 每页数量
 */
export async function searchBooks(
  query: string,
  page: number = 1,
  num: number = 20,
): Promise<{ books: MyBooksBook[]; total: number }> {
  const response = await fetchMyBooks<{ books: MyBooksBook[]; total: number }>('/search', {
    name: query,
    start: (page - 1) * num,
    size: num,
  });

  return {
    books: response.books || [],
    total: response.total || 0,
  };
}

/**
 * 获取图书详情
 * @param id - 图书ID
 */
export async function getBookDetail(
  id: number,
  options?: { track?: boolean; signal?: AbortSignal },
): Promise<MyBooksBook | null> {
  // MyBooks records a book visit on GET /book/{id} unless track=0. Prefetching
  // metadata for a shelf should not pollute reading history, while opening a
  // book keeps the server's default tracking.
  const params = options?.track === false ? { track: 0 } : undefined;
  const response = await fetchMyBooks<{ book: MyBooksBook }>(
    `/book/${id}`,
    params,
    'GET',
    null,
    undefined,
    undefined,
    options?.signal,
  );
  return response.data?.book || response.book || null;
}

/**
 * 获取当前用户的书单列表
 */
export async function getMyBooklistsMine(): Promise<MyBooksBooklist[]> {
  const response = await fetchMyBooks<{ booklists: MyBooksBooklist[] }>('/booklists/mine');
  return response.booklists || [];
}

/**
 * 获取公开书单（分页）
 */
export async function getMyBooklistsPublic(
  page: number = 1,
  pageSize: number = 20,
): Promise<{ booklists: MyBooksBooklist[]; total: number }> {
  const response = await fetchMyBooks<{
    booklists: MyBooksBooklist[];
    total?: number;
  }>('/booklists/public', { page, page_size: pageSize });
  const booklists = response.booklists || [];
  return {
    booklists,
    total: response.total ?? booklists.length,
  };
}

/**
 * 获取当前用户点赞过的书单
 */
export async function getMyBooklistsLiked(): Promise<MyBooksBooklist[]> {
  const response = await fetchMyBooks<{ booklists: MyBooksBooklist[] }>('/booklists/liked');
  return response.booklists || [];
}

/**
 * 获取书单详情（含一页书籍封面卡片）
 */
export async function getMyBooklistDetail(
  booklistId: number,
  page: number = 1,
  pageSize: number = 60,
  signal?: AbortSignal,
): Promise<MyBooksBooklist | null> {
  const response = await fetchMyBooks<{ booklist: MyBooksBooklist }>(
    `/booklist/${booklistId}`,
    {
      page,
      page_size: pageSize,
    },
    'GET',
    null,
    undefined,
    undefined,
    signal,
  );
  return response.booklist || null;
}

/**
 * 删除图书（需要管理员权限）
 * @param id - 图书ID
 */
export async function deleteBookFromMyBooks(id: number): Promise<void> {
  await fetchMyBooks(`/book/${id}/delete`, undefined, 'POST');
}

/**
 * 添加/取消收藏
 * @param id - 图书ID
 * @param action - add 或 remove
 */
export async function toggleFavorite(id: number, action: 'add' | 'remove'): Promise<void> {
  await fetchMyBooks(`/book/${id}/favorite`, { action }, 'POST');
}

/**
 * 添加/取消待读
 * @param id - 图书ID
 * @param wants - true 为标记待读，false 为取消待读
 */
export async function toggleWants(id: number, wants: boolean): Promise<void> {
  await fetchMyBooks(
    `/book/${id}/wants`,
    undefined,
    'POST',
    JSON.stringify({ wants }),
    'application/json',
  );
}

/**
 * 更新阅读状态
 * @param id - 图书ID
 * @param state - 阅读状态（0=未读，1=在读，2=已读）
 */
export async function updateReadState(id: number, state: 0 | 1 | 2): Promise<void> {
  await fetchMyBooks(
    `/book/${id}/readstate`,
    undefined,
    'POST',
    JSON.stringify({ read_state: state }),
    'application/json',
  );
}

export interface MyBooksUserDetailResult {
  user: MyBooksUserDetailInfo;
  sys: MyBooksSysInfo | null;
}

const MYBOOKS_USER_DETAIL_CACHE_KEY = 'mybooks_user_detail_info';

// Lets the settings dialog show the last known profile immediately on open
// instead of blocking on a fresh request, then refresh in the background.
export function getCachedUserDetailInfo(): MyBooksUserDetailResult | null {
  if (typeof window === 'undefined') return null;
  const cached = localStorage.getItem(MYBOOKS_USER_DETAIL_CACHE_KEY);
  if (!cached) return null;
  try {
    return JSON.parse(cached) as MyBooksUserDetailResult;
  } catch {
    return null;
  }
}

export async function getUserDetailInfo(): Promise<MyBooksUserDetailResult | null> {
  const response = await fetchMyBooks('/user/info', { detail: 1 });
  updateSysInfo(response.sys);
  updateUserPrefs(response.user);
  if (response.user?.is_login && typeof response.user.id !== 'number') {
    void ensureCurrentUserId();
  }
  if (!response.user?.is_login && !response.user?.is_guest) return null;
  const result = { user: response.user as MyBooksUserDetailInfo, sys: response.sys ?? null };
  if (typeof window !== 'undefined') {
    localStorage.setItem(MYBOOKS_USER_DETAIL_CACHE_KEY, JSON.stringify(result));
  }
  return result;
}

export async function updateUserSettings(settings: MyBooksUpdateSettings): Promise<void> {
  await fetchMyBooks(
    '/user/update',
    undefined,
    'POST',
    JSON.stringify(settings),
    'application/json',
  );
}

export interface MyBooksReadingStats {
  totals: MyBooksReadingStatsTotals;
  weekly: MyBooksReadingStatsWeek[];
  book_status: MyBooksReadingStatsBookStatus;
}

/**
 * 获取阅读统计（首页“阅读统计”Banner 的数据源）
 * 参见 document/MyBooks_WebAPI.md 2.10 首页阅读统计
 *
 * Returns null when the feature is off server-side (`enabled: false`) —
 * callers should hide the stats UI silently rather than showing an error,
 * same as MyBooks' own ReadingStatsBanner.
 */
export async function getReadingStats(uid?: number): Promise<MyBooksReadingStats | null> {
  const response = await fetchMyBooks('/user/reading_stats', uid ? { uid } : undefined);
  if (!response.enabled || !response.totals || !response.weekly || !response.book_status) {
    return null;
  }
  return { totals: response.totals, weekly: response.weekly, book_status: response.book_status };
}

/**
 * Full reading dashboard returned by `/user/reading_stats` — the same payload
 * MyBooks' own `/history` page builds its overview cards from.
 *
 * The endpoint returns `enabled: false` (err still `ok`) when the server has
 * the homepage stats feature turned off for `?home=1` requests; we never send
 * that flag, so the reading-history page stays available like MyBooks' own.
 */
export interface MyBooksReadingDashboard extends MyBooksReadingStats {
  heatmap?: MyBooksReadingStatsHeatmap;
  first_reading_date?: string | null;
  total_days?: number;
  total_books?: number;
  streak?: MyBooksReadingStatsStreak;
  period?: MyBooksReadingStatsPeriod;
  near_finish_books?: MyBooksReadingStatsNearFinishBook[];
  near_finish_avg_percent?: number;
}

export async function getReadingDashboard(uid?: number): Promise<MyBooksReadingDashboard | null> {
  const response = await fetchMyBooks('/user/reading_stats', uid ? { uid } : undefined);
  if (response.enabled === false) return null;
  if (!response.totals || !response.weekly || !response.book_status) {
    throw new MyBooksApiError('invalid_response', 'Invalid reading statistics response');
  }
  return {
    totals: response.totals,
    weekly: response.weekly,
    book_status: response.book_status,
    heatmap: response.heatmap,
    first_reading_date: response.first_reading_date,
    total_days: response.total_days,
    total_books: response.total_books,
    streak: response.streak,
    period: response.period,
    near_finish_books: response.near_finish_books,
    near_finish_avg_percent: response.near_finish_avg_percent,
  };
}

/**
 * Daily reading totals for an inclusive `YYYY-MM-DD` range. The server caps
 * the span at ~10 years and silently moves the start forward when exceeded;
 * callers should pass `first_reading_date` from the dashboard so the common
 * case stays within the limit.
 */
export async function getReadingRange(
  start: string,
  end: string,
  uid?: number,
): Promise<MyBooksReadingRangeDay[]> {
  const params: Record<string, string | number> = { start, end };
  if (uid) params['uid'] = uid;
  // A decade of daily rows is a heavier query than the usual metadata call;
  // keep it from falling into the range fallback on a slow NAS link.
  const response = await fetchMyBooks('/user/reading_range', params, 'GET', null, undefined, 15000);
  if (response.enabled === false) return [];
  if (!Array.isArray(response.days)) {
    throw new MyBooksApiError('invalid_response', 'Invalid reading range response');
  }
  return response.days
    .filter((day) => typeof day?.date === 'string' && typeof day?.reading_seconds === 'number')
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 获取当前用户的设备列表
 * 参见 document/MyBooks_WebAPI.md 2.6 用户设备管理
 */
export async function getUserDevices(): Promise<MyBooksDevice[]> {
  const response = await fetchMyBooks<{ devices: MyBooksDevice[] }>('/user/devices');
  return response.devices || [];
}

/**
 * 全量覆盖保存当前用户的设备列表
 */
export async function updateUserDevices(devices: MyBooksDevice[]): Promise<void> {
  await fetchMyBooks(
    '/user/devices',
    undefined,
    'POST',
    JSON.stringify({ devices }),
    'application/json',
  );
}

/**
 * 推送图书到指定设备
 * 参见 document/MyBooks_WebAPI.md 3.15 推送图书到设备
 */
export async function sendBookToDevice(
  id: number,
  params: MyBooksSendToDeviceParams,
): Promise<void> {
  await fetchMyBooks(
    `/book/${id}/send_to_device`,
    undefined,
    'POST',
    JSON.stringify(params),
    'application/json',
  );
}

/**
 * 获取当前用户对某本书的评价（用于评价对话框预填充）
 */
export async function getOwnReview(id: number): Promise<MyBooksReview | null> {
  const response = await fetchMyBooks<{ review: MyBooksReview | null }>(`/book/${id}/review`);
  return response.review ?? null;
}

/**
 * 提交（新建或更新）对某本书的评价
 */
export async function submitReview(
  id: number,
  rating: number,
  comment: string,
): Promise<MyBooksReview> {
  const response = await fetchMyBooks<{ review: MyBooksReview }>(
    `/book/${id}/review`,
    undefined,
    'POST',
    JSON.stringify({ rating, comment }),
    'application/json',
  );
  return response.review as MyBooksReview;
}

/**
 * 获取某本书的评价列表（最近更新的最多 50 条，含自己未通过审核的评价）
 */
export async function getBookReviews(
  id: number,
): Promise<{ reviews: MyBooksReview[]; total: number }> {
  const response = await fetchMyBooks<{ reviews: MyBooksReview[]; total: number }>(
    `/book/${id}/reviews`,
  );
  return { reviews: response.reviews || [], total: response.total || 0 };
}

/**
 * 获取某本书按格式分别统计的阅读数据，参见 document/MyBooks_WebAPI.md 3.49
 * @param format - 只查询指定格式，不传则返回该书籍下所有格式的统计
 */
export async function getBookReadingStats(
  id: number,
  format?: string,
): Promise<MyBooksBookReadingStat[]> {
  const response = await fetchMyBooks<{ stats: MyBooksBookReadingStat[] }>(
    `/book/${id}/reading_stats`,
    format ? { format } : undefined,
  );
  return response.stats || [];
}

/**
 * Like fetchMyBooks, but returns the raw Response so callers can read a
 * streaming body (SSE). No retry and no JSON parsing — host resolution and
 * NAS cookie handling are shared with fetchMyBooks.
 */
export async function fetchMyBooksStream(
  endpoint: string,
  options: {
    method?: string;
    body?: BodyInit | null;
    contentType?: string;
    signal?: AbortSignal;
  } = {},
): Promise<Response> {
  const { url, fetchFn, host } = resolveMyBooksRequest(endpoint);
  const { method = 'GET', body, contentType, signal } = options;

  const fetchOptions: RequestInit = { credentials: 'include', method };
  if (body) fetchOptions.body = body;
  if (contentType) fetchOptions.headers = { 'Content-Type': contentType };
  attachNasCookieHeaders(fetchOptions, url, host);
  if (signal) fetchOptions.signal = signal;

  const startedAt = performance.now();
  let response: Response;
  try {
    response = await fetchFn(url.toString(), fetchOptions);
  } catch (error) {
    console.error(
      `[fetchMyBooksStream] Request to ${url.toString()} failed:`,
      error instanceof Error ? error.message : error,
    );
    if (host) useMyBooksStatusStore.getState().setOffline(true);
    throw error;
  }

  if (host && isTauriAppPlatform()) {
    try {
      const cookie = extractCookieHeaderFromResponse(response as unknown as Response);
      if (cookie) mergeTauriMyBooksCookie(cookie);
    } catch (e) {
      console.error('[fetchMyBooksStream] Failed to refresh the Tauri cookie store:', e);
    }
  }
  if (DEBUG_REQUEST_TIMING) {
    const cost = (performance.now() - startedAt).toFixed(2);
    console.log(
      `[MyBooks][${logTime()}][${response.status}][${cost}ms][${method}][${url.pathname}${url.search}]`,
    );
  }

  if (!response.ok) {
    if (host) useMyBooksStatusStore.getState().setOffline(false);
    let err = `http.${response.status}`;
    let message: string | undefined;
    try {
      const data = (await response.json()) as { err?: string; msg?: string };
      if (data?.err) err = data.err;
      message = data?.msg;
    } catch {
      // Response body wasn't JSON (e.g. an upstream error page).
    }
    throw new MyBooksApiError(err, message || 'Failed to fetch from MyReader');
  }
  if (host) useMyBooksStatusStore.getState().setOffline(false);
  return response;
}

/**
 * Whether MyBooks' MyNexus AI companion is usable for this book.
 * 参见 document/MyBooks_WebAPI.md 3.50 MyNexus AI 伴读
 */
export async function getMyNexusAvailability(
  bookId: number,
): Promise<{ available: boolean; readingGuide: string }> {
  const response = await fetchMyBooks<{ available: boolean; reading_guide: string }>(
    `/book/${bookId}/mynexus/availability`,
  );
  return { available: response.available === true, readingGuide: response.reading_guide || '' };
}

/**
 * Loads the logged-in user's existing MyNexus session for a book.
 * Returns an empty message list when no conversation exists yet.
 */
export async function getMyNexusSession(bookId: number): Promise<{
  sessionId: string | null;
  messages: MyNexusChatMessage[];
}> {
  const response = await fetchMyBooks<{
    session_id: string | null;
    messages: MyNexusChatMessage[];
  }>(`/book/${bookId}/mynexus/session`);
  return {
    sessionId: response.session_id ?? null,
    messages: (response.messages || []).map((m) => {
      const frame = (m.tool_results || []).find((t) => t.tool_name === 'generate_mindmap');
      return {
        role: m.role,
        content: m.content,
        citations: m.citations,
        context: m.context,
        toolResult: frame
          ? { toolName: frame.tool_name, resultJson: frame.result_json }
          : undefined,
      };
    }),
  };
}

/**
 * Streams a MyNexus chat answer over SSE from MyBooks' `/mynexus/chat`.
 * Frames are OpenAI-compatible: `choices[0].delta.content` / `citations`,
 * terminated by `[DONE]`, with `{"error": "..."}` for failures.
 */
export async function streamMyNexusChat(
  bookId: number,
  messages: MyNexusChatMessage[],
  callbacks: {
    onDelta?: (delta: string) => void;
    onCitations?: (citations: { content: string }[]) => void;
    onToolResult?: (tool: { toolName: string; resultJson: string }) => void;
    onDone?: () => void;
    signal?: AbortSignal;
  } = {},
): Promise<void> {
  console.log(`[MyNexus] chat stream start book=${bookId} messages=${messages.length}`);
  const response = await fetchMyBooksStream(`/book/${bookId}/mynexus/chat`, {
    method: 'POST',
    body: JSON.stringify({
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.context ? { context: m.context } : {}),
      })),
    }),
    contentType: 'application/json',
    signal: callbacks.signal,
  });
  if (!response.body) {
    throw new Error('MyNexus chat stream is unavailable');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedFirstChunk = false;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!receivedFirstChunk) {
      receivedFirstChunk = true;
      console.log('[MyNexus] chat stream first chunk received');
    }
    buffer += decoder.decode(value || new Uint8Array(), { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const payload = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      if (payload && payload !== '[DONE]') {
        const event = JSON.parse(payload) as {
          error?: string;
          choices?: { delta?: { content?: string } }[];
          citations?: { content: string }[];
          tool_result?: { tool_name?: string; result_json?: string };
        };
        if (event.error) throw new Error(event.error);
        const delta = event.choices?.[0]?.delta?.content;
        if (delta) callbacks.onDelta?.(delta);
        if (event.citations) callbacks.onCitations?.(event.citations);
        if (event.tool_result?.tool_name) {
          callbacks.onToolResult?.({
            toolName: event.tool_result.tool_name,
            resultJson: event.tool_result.result_json ?? '',
          });
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }

  console.log('[MyNexus] chat stream done');
  callbacks.onDone?.();
}

/**
 * 上传图书文件
 * 参见 document/MyBooks_WebAPI.md 3.47 上传图书：POST /api/book/upload，字段名 ebook
 */
export async function uploadBookToMyBooks(file: Blob, filename: string): Promise<number> {
  const formData = new FormData();
  formData.append('ebook', file, filename);
  const response = await fetchMyBooks(
    '/book/upload',
    undefined,
    'POST',
    formData,
    undefined,
    MYBOOKS_UPLOAD_TIMEOUT_MS,
  );
  return response.book_id ?? 0;
}

export async function uploadUserAvatar(file: File): Promise<string> {
  const formData = new FormData();
  formData.append('avatar', file, 'avatar.png');
  const response = await fetchMyBooks('/user/avatar', undefined, 'POST', formData);
  return response.avatar_url || '';
}

export function getMyBooksAvatarUrl(avatar: string): string {
  if (!avatar) return '';
  if (avatar.startsWith('blob:') || avatar.startsWith('data:')) return avatar;
  const host = typeof window !== 'undefined' ? localStorage.getItem('mybooks_host') : null;
  if (!host) return avatar;

  const isFullUrl = avatar.startsWith('http://') || avatar.startsWith('https://');
  let avatarPath: string;
  if (isFullUrl) {
    try {
      const parsed = new URL(avatar);
      avatarPath = parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : parsed.pathname;
    } catch {
      return avatar;
    }
  } else {
    avatarPath = avatar.startsWith('/') ? avatar.slice(1) : avatar;
  }

  const normalizedHost = host.endsWith('/') ? host.slice(0, -1) : host;
  if (isTauriAppPlatform()) {
    // Tauri has no API routes in production (static export) and the session
    // cookie lives in the HTTP plugin's own native jar, invisible to the
    // webview. Fetch the upstream URL directly via tauriFetch instead — the
    // plugin attaches the cookie automatically. See UserAvatar.tsx.
    return `${normalizedHost}/${avatarPath}`;
  }

  // Web mode: proxy through the Next.js API route to avoid browser CORS.
  // The proxy uses server-side fetch which has no CORS restrictions.
  return `/api/mybooks/avatar/${avatarPath}?host=${encodeURIComponent(host)}`;
}
