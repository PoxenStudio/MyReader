/**
 * 有声书相关 API 封装
 *
 * 复用 mybooksService.ts 的 fetchMyBooks/getBooksByType，独立成文件避免继续
 * 膨胀 mybooksService.ts。后端接口参见 document/MyBooks_WebAPI.md 3.4x /
 * webserver/handlers/audio.py：
 *   - GET /audiobooks  （即 /api/audiobooks）— 分页获取有声书列表
 *   - GET /audio/<id>  （即 /api/audio/<id>）— 获取某本书的音频/字幕文件列表
 */

import { fetchMyBooks } from '@/services/mybooksService';
import type { MyBooksBook } from '@/services/mybooksService';
import { getBooksByType } from '@/services/mybooksService';
import { isTauriAppPlatform } from '@/services/environment';

export interface AudioTrack {
  filename: string;
  url: string;
  size: number;
  // m4b 内嵌章节时才有：同一物理文件按时间片切出的虚拟分轨。
  start_time?: number;
  end_time?: number;
  // 该曲目对应字幕资源 URL（与音频同名 .srt，m4b 章节共享同一份外挂字幕）。
  subtitle?: string;
}

export interface AudioBookDetail {
  audios: AudioTrack[];
  total_files: number;
  is_paid: boolean;
}

interface AudioBookDetailResponse {
  audios?: AudioTrack[];
  total_files?: number;
  is_paid?: boolean;
}

/**
 * 分页获取有声书列表，即后端 /api/audiobooks。
 * `type='audiobooks'` 与 getBooksByType 的通用路径（`/${type}`，start/size
 * 分页参数）完全匹配，不需要单独的请求逻辑。
 */
export async function getAudiobooks(
  page: number = 1,
  num: number = 20,
): Promise<{ books: MyBooksBook[]; total: number }> {
  return getBooksByType('audiobooks', page, num);
}

/**
 * 获取某本书的音频文件列表（含 m4b 虚拟分轨、字幕 URL）。
 */
export async function getAudioBookDetail(bookId: number): Promise<AudioBookDetail> {
  const response = await fetchMyBooks<AudioBookDetailResponse>(`/audio/${bookId}`);
  const data = response as unknown as AudioBookDetailResponse;
  return {
    audios: data.audios ?? [],
    total_files: data.total_files ?? 0,
    is_paid: data.is_paid ?? true,
  };
}

/**
 * 把后端返回的曲目 `url`（形如 `/api/audio/<id>/<filename>`，相对于 MyBooks
 * 主机根路径）解析成当前平台可以直接播放/下载的完整地址：
 * - Tauri：直接拼接 `mybooks_host`。注意这个直连地址本身**不带认证**——
 *   audio 接口要求登录 cookie，而该 cookie 存在 tauriFetch 自己的原生
 *   jar 里，对 webview 原生请求（<audio src=...>）不可见，直接播放会
 *   401（同 avatar 直连图曾踩过的坑）。正常路径改由 audiobookStream.ts
 *   的回环服务器代发 Cookie + Range；`fetchRemoteAudioBlobUrl` 只保留为
 *   回环服务器启动失败时的兜底。
 * - Web：走 `/api/mybooks/proxy/<path>` 通用代理（同源，自动带上 Cookie，
 *   避免 CORS）。代理已透传 Range/If-Range 与 206 相关响应头，因此在线
 *   播放可以边下边播、拖动到未缓冲区间。
 * 没有配置 `mybooks_host`（理论上不会发生，音频功能本身依赖已登录的
 * MyBooks 连接）时原样返回，交给调用方兜底。
 */
export function resolveAudioTrackUrl(url: string): string {
  const host = typeof window !== 'undefined' ? localStorage.getItem('mybooks_host') : null;
  if (!host) return url;
  const normalizedHost = host.endsWith('/') ? host.slice(0, -1) : host;

  if (isTauriAppPlatform()) {
    return url.startsWith('http')
      ? url
      : `${normalizedHost}${url.startsWith('/') ? '' : '/'}${url}`;
  }
  const apiPath = url.replace(/^\/?api\//, '');
  return `/api/mybooks/proxy/${apiPath}?host=${encodeURIComponent(host)}`;
}

// Tauri-only: fetches a direct (unauthenticated-looking) audio URL through
// tauriFetch — which carries the session cookie from its own native jar,
// unlike a plain <audio src> request in the webview — and returns it as a
// Blob URL. See resolveAudioTrackUrl's Tauri branch above.
export async function fetchRemoteAudioBlobUrl(url: string, signal?: AbortSignal): Promise<string> {
  const [{ fetch: tauriFetch }, { buildMyBooksCookieHeaders }] = await Promise.all([
    import('@tauri-apps/plugin-http'),
    import('@/services/mybooks/cookieHeaders'),
  ]);
  // alwaysSession merges the MyBooks session cookie with the NAS relay
  // cookie/UA. Previously the NAS branch sent only the NAS cookie, which
  // suppressed plugin-http's own jar and 401'd the audio endpoint.
  const headers = buildMyBooksCookieHeaders(url, { alwaysSession: true });
  const response = await tauriFetch(url, {
    headers: Object.keys(headers).length ? headers : undefined,
    signal,
  });
  if (!response.ok) throw new Error(`Failed to fetch audio: ${response.status}`);
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}
