import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppService } from '@/types/system';

const isTauriMock = vi.fn();
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => isTauriMock(),
}));

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const cookieHeadersMock = vi.fn();
vi.mock('@/services/mybooks/cookieHeaders', () => ({
  buildMyBooksCookieHeaders: (...args: unknown[]) => cookieHeadersMock(...args),
}));

import {
  ensureAudiobookStreamTransport,
  invalidateAudiobookStreamTransport,
  refreshAudiobookStreamAuth,
  resetAudiobookStreamTransport,
  stopAudiobookStream,
} from '@/services/audiobook/audiobookStream';

const resolveFilePathMock = vi.fn().mockResolvedValue('C:\\Reader\\Books');
const appService = {
  resolveFilePath: resolveFilePathMock,
} as unknown as AppService;

beforeEach(() => {
  vi.clearAllMocks();
  resetAudiobookStreamTransport();
  localStorage.clear();
  isTauriMock.mockReturnValue(true);
  resolveFilePathMock.mockResolvedValue('C:\\Reader\\Books');
  cookieHeadersMock.mockReturnValue({ Cookie: 'session=abc', 'User-Agent': 'MyBooks NAS UA' });
  invokeMock.mockResolvedValue({ port: 34567, token: 'tok123' });
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('audiobook stream transport', () => {
  it('returns null on the web platform without invoking Rust', async () => {
    isTauriMock.mockReturnValue(false);
    localStorage.setItem('mybooks_host', 'http://mybooks.local');

    await expect(ensureAudiobookStreamTransport(appService)).resolves.toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('returns null when no MyBooks host is configured', async () => {
    await expect(ensureAudiobookStreamTransport(appService)).resolves.toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('starts the loopback server and builds encoded media URLs', async () => {
    localStorage.setItem('mybooks_host', 'http://mybooks.local/');

    const transport = await ensureAudiobookStreamTransport(appService);

    expect(invokeMock).toHaveBeenCalledWith('audiobook_stream_start', {
      upstreamBase: 'http://mybooks.local',
      cookie: 'session=abc',
      userAgent: 'MyBooks NAS UA',
      localRoot: 'C:\\Reader\\Books',
    });
    expect(resolveFilePathMock).toHaveBeenCalledWith('audiobooks', 'Books');
    expect(cookieHeadersMock).toHaveBeenCalledWith('http://mybooks.local/api/audio/0/stream', {
      alwaysSession: true,
    });
    expect(transport!.remoteUrl(5, '第一章 a.mp3')).toBe(
      `http://127.0.0.1:34567/s/tok123/r/5/${encodeURIComponent('第一章 a.mp3')}`,
    );
    expect(transport!.localUrl('C:\\Reader\\Books\\audiobooks\\5\\a b.mp3')).toBe(
      `http://127.0.0.1:34567/s/tok123/l?path=${encodeURIComponent(
        'C:\\Reader\\Books\\audiobooks\\5\\a b.mp3',
      )}`,
    );
    // The token is not a credential and must not be persisted.
    expect(JSON.stringify(localStorage)).not.toContain('tok123');
  });

  it('returns null and keeps the blob fallback when Rust fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    invokeMock.mockRejectedValueOnce(new Error('bind failed'));

    await expect(ensureAudiobookStreamTransport(appService)).resolves.toBeNull();
    expect(consoleError).toHaveBeenCalled();
  });

  it('reuses the running server until the MyBooks host changes', async () => {
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    const first = await ensureAudiobookStreamTransport(appService);
    const second = await ensureAudiobookStreamTransport(appService);
    expect(second).toBe(first);
    expect(invokeMock).toHaveBeenCalledTimes(1);

    localStorage.setItem('mybooks_host', 'http://other.local');
    await ensureAudiobookStreamTransport(appService);
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'audiobook_stream_start',
      expect.objectContaining({ upstreamBase: 'http://other.local' }),
    );
  });

  it('re-invokes start after a failed loopback attempt invalidates the cache', async () => {
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    const first = await ensureAudiobookStreamTransport(appService);
    expect(invokeMock).toHaveBeenCalledTimes(1);

    invalidateAudiobookStreamTransport();
    const second = await ensureAudiobookStreamTransport(appService);

    // Rust returns the same live port/token; what matters is that `start` ran
    // again, because that is the only path that rebuilds a dead accept loop.
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);
    expect(second!.remoteUrl(5, 'ch1.mp3')).toBe(first!.remoteUrl(5, 'ch1.mp3'));
  });

  it('refreshes the cookie only after the server has started', async () => {
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    await refreshAudiobookStreamAuth();
    expect(invokeMock).not.toHaveBeenCalled();

    await ensureAudiobookStreamTransport(appService);
    invokeMock.mockClear();
    await refreshAudiobookStreamAuth();

    expect(invokeMock).toHaveBeenCalledWith('audiobook_stream_update_auth', {
      cookie: 'session=abc',
      userAgent: 'MyBooks NAS UA',
    });
  });

  it('re-starts once appService becomes available so the local route works', async () => {
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    await ensureAudiobookStreamTransport(null);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'audiobook_stream_start',
      expect.objectContaining({ localRoot: null }),
    );

    await ensureAudiobookStreamTransport(appService);
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'audiobook_stream_start',
      expect.objectContaining({ localRoot: 'C:\\Reader\\Books' }),
    );
  });

  it('re-invokes start when the session cookie changes', async () => {
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    await ensureAudiobookStreamTransport(appService);
    expect(invokeMock).toHaveBeenCalledTimes(1);

    cookieHeadersMock.mockReturnValue({ Cookie: 'session=def' });
    await ensureAudiobookStreamTransport(appService);
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'audiobook_stream_start',
      expect.objectContaining({ cookie: 'session=def' }),
    );
  });

  it('re-invokes start when the Books root changes', async () => {
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    resolveFilePathMock.mockResolvedValue('C:\\Old\\Books\\audiobooks');
    await ensureAudiobookStreamTransport(appService);

    resolveFilePathMock.mockResolvedValue('D:\\New\\Books\\audiobooks');
    await ensureAudiobookStreamTransport(appService);

    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(invokeMock).toHaveBeenLastCalledWith(
      'audiobook_stream_start',
      expect.objectContaining({ localRoot: 'D:\\New\\Books\\audiobooks' }),
    );
  });

  it('stops a server whose start completes after logout', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    let resolveStart!: (value: unknown) => void;
    invokeMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStart = resolve;
      }),
    );

    const pending = ensureAudiobookStreamTransport(appService);
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));

    await stopAudiobookStream();
    resolveStart({ port: 1, token: 'late' });

    await expect(pending).resolves.toBeNull();
    expect(invokeMock).toHaveBeenCalledWith('audiobook_stream_stop');
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('does not let a stale failed start clear a newer transport', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem('mybooks_host', 'http://old.local');
    let rejectStart!: (reason: Error) => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectStart = reject;
        }),
    );

    const stale = ensureAudiobookStreamTransport(appService);
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));

    localStorage.setItem('mybooks_host', 'http://new.local');
    const fresh = await ensureAudiobookStreamTransport(appService);

    rejectStart(new Error('old server failed'));
    await expect(stale).resolves.toBeNull();

    const cached = await ensureAudiobookStreamTransport(appService);
    expect(cached).toBe(fresh);
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(consoleError).toHaveBeenCalled();
  });

  it('stops the server and forgets the transport on account change', async () => {
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    await ensureAudiobookStreamTransport(appService);
    invokeMock.mockClear();

    await stopAudiobookStream();
    expect(invokeMock).toHaveBeenCalledWith('audiobook_stream_stop');

    await ensureAudiobookStreamTransport(appService);
    expect(invokeMock).toHaveBeenCalledWith(
      'audiobook_stream_start',
      expect.objectContaining({ upstreamBase: 'http://mybooks.local' }),
    );
  });
});
