import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: vi.fn(() => false),
}));

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: vi.fn(),
}));

import { isTauriAppPlatform } from '@/services/environment';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { pullSync, pushSync, SyncApiError } from '@/services/mybooks/syncClient';
import { useMyBooksStatusStore } from '@/store/mybooksStatusStore';

const jsonResponse = (
  body: unknown,
  options: { ok?: boolean; status?: number; statusText?: string } = {},
): Response => {
  const text = JSON.stringify(body);
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    statusText: options.statusText ?? '',
    url: '',
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
    json: async () => body,
  } as unknown as Response;
};

const sysInfo = (version: string) => ({
  title: 'MyBooks',
  books: 0,
  version,
  upgrable: '',
  defaultPageSize: 20,
  aiEnabled: false,
});

describe('syncClient', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    useMyBooksStatusStore.setState({ sysInfo: null });
    vi.restoreAllMocks();
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
  });

  it('pullSync builds the proxy URL with since/type/book on web', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(jsonResponse({ books: [], notes: null, configs: null }));

    await pullSync(123, { type: 'configs', book: 'abcd', own: 0 });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, options] = fetchSpy.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/mybooks\/proxy\/sync\?/);
    expect(String(url)).toContain('host=http%3A%2F%2Fmybooks.local');
    expect(String(url)).toContain('since=123');
    expect(String(url)).toContain('type=configs');
    expect(String(url)).toContain('book=abcd');
    expect(options).toMatchObject({ method: 'GET' });
  });

  it('pullSync always sends own, whether 0 or 1', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(jsonResponse({ books: null, notes: [], configs: null }));

    await pullSync(0, { book: 'abcd', own: 1 });
    expect(String(fetchSpy.mock.calls[0]![0])).toContain('own=1');

    fetchSpy.mockClear();
    await pullSync(0, { book: 'abcd', own: 0 });
    expect(String(fetchSpy.mock.calls[0]![0])).toContain('own=0');
  });

  it('pullSync hits the mybooks host directly on Tauri', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    const tauriFetchMock = vi
      .mocked(tauriFetch)
      .mockResolvedValue(jsonResponse({ books: null, notes: null, configs: [] }));

    await pullSync(0, { own: 1 });

    expect(tauriFetchMock).toHaveBeenCalledTimes(1);
    const [url] = tauriFetchMock.mock.calls[0]!;
    expect(String(url)).toBe('http://mybooks.local/api/sync?since=0&own=1');
  });

  it('pushSync POSTs a JSON body and returns the merged envelope', async () => {
    const fetchSpy = vi
      .spyOn(global, 'fetch')
      .mockResolvedValue(jsonResponse({ books: null, notes: null, configs: [{ id: '1' }] }));

    const result = await pushSync({ configs: [{ id: '1', updatedAt: 1 }] });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, options] = fetchSpy.mock.calls[0]!;
    expect(options).toMatchObject({ method: 'POST' });
    expect(JSON.parse((options as RequestInit).body as string)).toEqual({
      configs: [{ id: '1', updatedAt: 1 }],
    });
    expect(result.configs).toEqual([{ id: '1' }]);
  });

  it('throws SyncApiError with the server-provided message on non-2xx', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse(
        { err: 'permission.denied' },
        { ok: false, status: 403, statusText: 'Forbidden' },
      ),
    );

    await expect(pullSync(0, { own: 1 })).rejects.toThrow(SyncApiError);
    await expect(pullSync(0, { own: 1 })).rejects.toThrow('permission.denied');
  });

  it('refreshes the session and replays once when sync reports need_login', async () => {
    localStorage.setItem('token', 'session-token');
    useMyBooksStatusStore.setState({ sysInfo: sysInfo('v4.8.0') });
    let syncCalls = 0;
    const fetchSpy = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/user/refresh')) return jsonResponse({ err: 'ok' });
      syncCalls++;
      return syncCalls === 1
        ? jsonResponse({ err: 'user.need_login' })
        : jsonResponse({ books: [], notes: null, configs: null });
    });

    const result = await pullSync(0, { own: 1 });

    expect(result.books).toEqual([]);
    expect(syncCalls).toBe(2);
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('/user/refresh'))).toBe(true);
  });

  it('does not retry when the session refresh itself fails', async () => {
    localStorage.setItem('token', 'session-token');
    useMyBooksStatusStore.setState({ sysInfo: sysInfo('v4.8.0') });
    let syncCalls = 0;
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/user/refresh')) return jsonResponse({ err: 'user.need_login' });
      syncCalls++;
      return jsonResponse({ err: 'user.need_login' }, { ok: false, status: 401 });
    });

    await expect(pullSync(0, { own: 1 })).rejects.toThrow('user.need_login');
    expect(syncCalls).toBe(1);
  });

  it('throws SyncApiError when no mybooks host is configured', async () => {
    localStorage.clear();
    await expect(pullSync(0, { own: 1 })).rejects.toThrow('MyBooks host is not configured');
  });
});
