import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppService } from '@/types/system';

vi.mock('@/services/tts', () => ({
  ttsSessionManager: { stopActive: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('@/store/mybooksStatusStore', () => ({
  useMyBooksStatusStore: { getState: () => ({ currentUserId: null }) },
}));

const isTauriMock = vi.fn().mockReturnValue(true);
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => isTauriMock(),
}));

const ensureStreamMock = vi.fn();
const refreshStreamAuthMock = vi.fn();
const invalidateStreamMock = vi.fn();
vi.mock('@/services/audiobook/audiobookStream', () => ({
  ensureAudiobookStreamTransport: (...args: unknown[]) => ensureStreamMock(...args),
  refreshAudiobookStreamAuth: (...args: unknown[]) => refreshStreamAuthMock(...args),
  invalidateAudiobookStreamTransport: (...args: unknown[]) => invalidateStreamMock(...args),
}));

const getLocalTrackPathMock = vi.fn();
const resolveLocalBlobMock = vi.fn();
vi.mock('@/services/audiobook/audiobookDownloader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/audiobook/audiobookDownloader')>();
  return {
    ...actual,
    getLocalTrackPath: (...args: unknown[]) => getLocalTrackPathMock(...args),
    resolveLocalPlaybackUrl: (...args: unknown[]) => resolveLocalBlobMock(...args),
  };
});

const fetchRemoteBlobMock = vi.fn();
vi.mock('@/services/audiobook/audiobookService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/audiobook/audiobookService')>();
  return {
    ...actual,
    fetchRemoteAudioBlobUrl: (...args: unknown[]) => fetchRemoteBlobMock(...args),
  };
});

const refreshSessionMock = vi.fn().mockResolvedValue(true);
vi.mock('@/services/mybooks/sessionRefresh', () => ({
  refreshMyBooksSession: () => refreshSessionMock(),
}));

import {
  AudiobookSessionManager,
  type AudioElementLike,
} from '@/services/audiobook/audiobookSessionManager';
import type { AudioBookDetail, AudioTrack } from '@/services/audiobook/audiobookService';

class FakeAudioElement extends EventTarget implements AudioElementLike {
  #src = '';
  currentTime = 0;
  duration = 0;
  playbackRate = 1;
  paused = true;
  readyState = 0;
  error: { code?: number } | null = null;
  failNextLoads = 0;

  get src(): string {
    return this.#src;
  }
  set src(value: string) {
    this.#src = value;
    // The HTML media load algorithm resets the position and readiness; model
    // it so progress-saving regressions around reloads are observable.
    this.currentTime = 0;
    this.readyState = 0;
    this.error = null;
  }

  play = vi.fn(() => {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  pause = vi.fn(() => {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  });
  load = vi.fn(() => {
    // The HTML media load algorithm resets playbackRate; make the fake do
    // the same so recovery paths must restore it explicitly.
    this.playbackRate = 1;
    this.currentTime = 0;
    this.readyState = 0;
    queueMicrotask(() => {
      if (this.failNextLoads > 0) {
        this.failNextLoads--;
        this.error = { code: 4 };
        this.dispatchEvent(new Event('error'));
      } else {
        this.readyState = 1;
        this.dispatchEvent(new Event('loadedmetadata'));
      }
    });
  });
}

const track = (overrides: Partial<AudioTrack> = {}): AudioTrack => ({
  filename: 'ch1',
  url: 'https://mybooks.local/api/audio/5/ch1.mp3',
  size: 1000,
  ...overrides,
});

const detail = (audios: AudioTrack[]): AudioBookDetail => ({
  audios,
  total_files: audios.length,
  is_paid: true,
});

const appService = {} as AppService;
const LOOPBACK = 'http://127.0.0.1:34567/s/tok';
const transport = {
  remoteUrl: (bookId: number, filename: string) => `${LOOPBACK}/r/${bookId}/${filename}`,
  localUrl: (path: string) => `${LOOPBACK}/l/${path}`,
};

const openWith = async (audios: AudioTrack[], audio = new FakeAudioElement()) => {
  const manager = new AudiobookSessionManager({
    createAudioElement: () => audio,
    fetchAudioDetail: async () => detail(audios),
  });
  manager.configureAppService(appService);
  await manager.openBook(5, { title: 'Book' });
  return { manager, audio };
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  isTauriMock.mockReturnValue(true);
  ensureStreamMock.mockResolvedValue(transport);
  refreshSessionMock.mockResolvedValue(true);
  getLocalTrackPathMock.mockResolvedValue(null);
  resolveLocalBlobMock.mockResolvedValue(null);
  fetchRemoteBlobMock.mockResolvedValue('blob:fallback');
});

describe('audiobook session loopback streaming', () => {
  it('plays a downloaded track through the local route', async () => {
    getLocalTrackPathMock.mockResolvedValue('C:\\Books\\audiobooks\\5\\ch1.mp3');

    const { audio } = await openWith([track()]);

    expect(audio.src).toBe(`${LOOPBACK}/l/C:\\Books\\audiobooks\\5\\ch1.mp3`);
    expect(ensureStreamMock).toHaveBeenCalledWith(appService);
    expect(fetchRemoteBlobMock).not.toHaveBeenCalled();
  });

  it('streams a remote track by physical filename', async () => {
    const { audio } = await openWith([
      track({
        filename: '第一章',
        url: 'https://mybooks.local/api/audio/5/book.m4b',
      }),
    ]);

    expect(audio.src).toBe(`${LOOPBACK}/r/5/book.m4b`);
    expect(fetchRemoteBlobMock).not.toHaveBeenCalled();
  });

  it('keeps the blob fallback when the loopback server is unavailable', async () => {
    ensureStreamMock.mockResolvedValue(null);

    const { audio } = await openWith([track()]);

    expect(audio.src).toBe('blob:fallback');
    expect(fetchRemoteBlobMock).toHaveBeenCalledWith(track().url, expect.anything());
  });

  it('refreshes auth and retries once when a loopback load fails', async () => {
    const audio = new FakeAudioElement();
    audio.failNextLoads = 1;

    await openWith([track()], audio);

    expect(refreshSessionMock).toHaveBeenCalledTimes(1);
    expect(refreshStreamAuthMock).toHaveBeenCalledTimes(1);
    expect(audio.load).toHaveBeenCalledTimes(2);
    expect(audio.src).toBe(`${LOOPBACK}/r/5/ch1.mp3`);
  });

  it('falls back to the remote route when a cached file cannot load', async () => {
    getLocalTrackPathMock.mockResolvedValue('C:\\Books\\audiobooks\\5\\ch1.mp3');
    const audio = new FakeAudioElement();
    audio.failNextLoads = 1;

    await openWith([track()], audio);

    expect(audio.load).toHaveBeenCalledTimes(2);
    expect(audio.src).toBe(`${LOOPBACK}/r/5/ch1.mp3`);
  });

  it('replays through the legacy blob path when loopback keeps failing', async () => {
    const audio = new FakeAudioElement();
    audio.failNextLoads = 2;

    await openWith([track()], audio);

    expect(fetchRemoteBlobMock).toHaveBeenCalledWith(track().url, expect.anything());
    expect(audio.src).toBe('blob:fallback');
    expect(audio.load).toHaveBeenCalledTimes(3);
    // A dead/broken loopback server must not stay cached for the app run.
    expect(invalidateStreamMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces the error when loopback and the blob fallback both fail', async () => {
    const audio = new FakeAudioElement();
    audio.failNextLoads = 2;
    fetchRemoteBlobMock.mockRejectedValueOnce(new Error('blob download failed'));

    await expect(openWith([track()], audio)).rejects.toThrow(/Failed to load audio/);
    expect(audio.load).toHaveBeenCalledTimes(2);
  });

  it('skips loopback for later tracks once it has fallen back', async () => {
    const audio = new FakeAudioElement();
    audio.failNextLoads = 2;
    const { manager } = await openWith(
      [track(), track({ filename: 'ch2', url: 'https://mybooks.local/api/audio/5/ch2.mp3' })],
      audio,
    );
    expect(audio.src).toBe('blob:fallback');
    ensureStreamMock.mockClear();
    fetchRemoteBlobMock.mockClear();

    manager.next();

    await vi.waitFor(() =>
      expect(fetchRemoteBlobMock).toHaveBeenCalledWith(
        'https://mybooks.local/api/audio/5/ch2.mp3',
        expect.anything(),
      ),
    );
    expect(ensureStreamMock).not.toHaveBeenCalled();
  });

  it('refreshes and resumes once when a stream error happens mid-playback', async () => {
    const audio = new FakeAudioElement();
    const { manager } = await openWith([track()], audio);
    expect(manager.getPlaybackInfo()).not.toBeNull();
    refreshSessionMock.mockClear();
    refreshStreamAuthMock.mockClear();
    manager.setRate(1.5);
    audio.currentTime = 42;
    audio.paused = false;
    audio.load.mockClear();

    audio.dispatchEvent(new Event('error'));

    await vi.waitFor(() => expect(refreshStreamAuthMock).toHaveBeenCalledTimes(1));
    expect(refreshSessionMock).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(audio.load).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(audio.currentTime).toBe(42));
    expect(audio.playbackRate).toBe(1.5);
  });

  it('recovers a web proxy track after a mid-playback session error', async () => {
    isTauriMock.mockReturnValue(false);
    localStorage.setItem('mybooks_host', 'http://mybooks.local');
    const audio = new FakeAudioElement();
    const { manager } = await openWith([track({ url: '/api/audio/5/ch1.mp3' })], audio);
    expect(audio.src).toContain('/api/mybooks/proxy/audio/5/ch1.mp3');
    expect(manager.getPlaybackInfo()).not.toBeNull();
    refreshSessionMock.mockClear();
    refreshStreamAuthMock.mockClear();
    audio.currentTime = 33;
    audio.paused = false;
    audio.load.mockClear();

    audio.dispatchEvent(new Event('error'));

    await vi.waitFor(() => expect(refreshSessionMock).toHaveBeenCalledTimes(1));
    expect(refreshStreamAuthMock).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(audio.load).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(audio.currentTime).toBe(33));
  });

  it('aborts a mid-playback recovery when the user switches tracks', async () => {
    const audio = new FakeAudioElement();
    const { manager } = await openWith(
      [track(), track({ filename: 'ch2', url: 'https://mybooks.local/api/audio/5/ch2.mp3' })],
      audio,
    );
    let resolveRefresh!: (value: boolean) => void;
    refreshSessionMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    audio.currentTime = 10;

    audio.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(refreshSessionMock).toHaveBeenCalledTimes(1));

    manager.next();
    await vi.waitFor(() => expect(audio.src).toBe(`${LOOPBACK}/r/5/ch2.mp3`));

    resolveRefresh(true);
    await Promise.resolve();
    await Promise.resolve();

    // The superseded recovery must not swap the source back to chapter 1.
    expect(audio.src).toBe(`${LOOPBACK}/r/5/ch2.mp3`);
    expect(manager.getPlaybackInfo()?.trackIndex).toBe(1);

    // And it must have released the error-recovery guard: a later failure on
    // the new track still gets a refresh attempt instead of being swallowed.
    refreshSessionMock.mockClear();
    audio.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(refreshSessionMock).toHaveBeenCalledTimes(1));
  });

  it('does not save a reset position while recovering', async () => {
    const saved = { trackIndex: 0, currentTime: 3600, timestamp: 1 };
    localStorage.setItem('audiobook_progress_guest_5', JSON.stringify(saved));
    const audio = new FakeAudioElement();
    const { manager } = await openWith([track()], audio);
    let resolveRefresh!: (value: boolean) => void;
    refreshSessionMock.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    audio.currentTime = 42;

    audio.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(refreshSessionMock).toHaveBeenCalledTimes(1));

    // pause() fires the pause event -> #savePosition, but a recovery reload
    // resets currentTime to 0; that must not overwrite the saved 3600.
    manager.pause();
    resolveRefresh(false);
    await Promise.resolve();
    await Promise.resolve();

    expect(JSON.parse(localStorage.getItem('audiobook_progress_guest_5')!).currentTime).toBe(3600);
  });

  it('does not overwrite saved progress when opening a book fails', async () => {
    isTauriMock.mockReturnValue(false);
    const saved = { trackIndex: 2, currentTime: 3600, timestamp: 1 };
    localStorage.setItem('audiobook_progress_guest_5', JSON.stringify(saved));
    const audio = new FakeAudioElement();
    audio.failNextLoads = 1;
    const manager = new AudiobookSessionManager({
      createAudioElement: () => audio,
      fetchAudioDetail: async () => detail([track()]),
    });
    manager.configureAppService(appService);

    await expect(manager.openBook(5, { title: 'Book' })).rejects.toThrow(/Failed to load audio/);
    manager.stop();

    expect(manager.getActiveSession()).toBeNull();
    expect(JSON.parse(localStorage.getItem('audiobook_progress_guest_5')!)).toEqual(saved);
  });

  it('does not overwrite saved progress after a terminal recovery failure', async () => {
    const saved = { trackIndex: 0, currentTime: 3600, timestamp: 1 };
    localStorage.setItem('audiobook_progress_guest_5', JSON.stringify(saved));
    const audio = new FakeAudioElement();
    const { manager } = await openWith([track()], audio);
    audio.currentTime = 2;
    // Recovery reload fails, and the legacy blob fallback fails too.
    audio.failNextLoads = 2;

    audio.dispatchEvent(new Event('error'));

    await vi.waitFor(() => expect(audio.load).toHaveBeenCalledTimes(3));
    expect(manager.getActiveSession()).not.toBeNull();

    // pause() and stop() both save; neither may persist the element's reset 0.
    manager.pause();
    manager.stop();
    expect(JSON.parse(localStorage.getItem('audiobook_progress_guest_5')!).currentTime).toBe(3600);
  });

  it('retries the failed track when play is pressed after a terminal error', async () => {
    const audio = new FakeAudioElement();
    const { manager } = await openWith([track()], audio);
    audio.failNextLoads = 2;

    audio.dispatchEvent(new Event('error'));
    await vi.waitFor(() => expect(audio.load).toHaveBeenCalledTimes(3));
    audio.load.mockClear();
    fetchRemoteBlobMock.mockClear();

    manager.play();

    await vi.waitFor(() => expect(audio.load).toHaveBeenCalledTimes(1));
    expect(audio.src).toBe('blob:fallback');
    await vi.waitFor(() => expect(audio.paused).toBe(false));
  });

  it('does not tear down a newer book when a superseded open fails', async () => {
    isTauriMock.mockReturnValue(false);
    let rejectFirst!: (err: Error) => void;
    resolveLocalBlobMock.mockImplementationOnce(
      () =>
        new Promise<string | null>((_, reject) => {
          rejectFirst = reject;
        }),
    );
    const manager = new AudiobookSessionManager({
      createAudioElement: () => new FakeAudioElement(),
      fetchAudioDetail: async (bookId: number) =>
        detail([track({ url: `/api/audio/${bookId}/a.mp3` })]),
    });
    manager.configureAppService(appService);

    const first = manager.openBook(5, { title: 'A' });
    await vi.waitFor(() => expect(resolveLocalBlobMock).toHaveBeenCalledTimes(1));

    await manager.openBook(6, { title: 'B' });
    expect(manager.getActiveSession()?.bookId).toBe(6);

    rejectFirst(new Error('blob read failed'));
    await expect(first).rejects.toThrow('blob read failed');

    expect(manager.getActiveSession()?.bookId).toBe(6);
  });
});
