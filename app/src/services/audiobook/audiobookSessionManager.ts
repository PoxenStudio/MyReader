// Single-slot, global singleton audiobook playback session.
//
// Mirrors TTSSessionManager's shape (a per-webview singleton EventTarget
// that outlives whatever React UI is mounted) but drives one shared
// HTMLAudioElement instead of the TTS synthesis pipeline: audiobook tracks
// are plain remote (or, once step 4/5 wire up local downloads, local) media
// files, so there is no need for TTS's chunked WebAudio/native player.
//
// m4b files with embedded chapters arrive from the backend as several
// virtual tracks sharing one physical `url`, distinguished by `start_time`/
// `end_time` (see webserver/handlers/audio.py's _extract_m4b_chapters).
// loadTrack() only reloads `src` when the physical file actually changes;
// switching between virtual tracks of the same file is a plain seek.
//
// See document/MyReader_Audiobook_Feature_Design.md §5.3/§5.7/§5.8.

import { useMyBooksStatusStore } from '@/store/mybooksStatusStore';
import {
  getAudioBookDetail,
  resolveAudioTrackUrl,
  fetchRemoteAudioBlobUrl,
  type AudioBookDetail,
  type AudioTrack,
} from './audiobookService';
import { findActiveCueIndex, parseSubtitle, type SubtitleCue } from './audioSubtitle';
import {
  getLocalTrackPath,
  physicalFilename,
  resolveLocalPlaybackUrl,
} from './audiobookDownloader';
import {
  ensureAudiobookStreamTransport,
  invalidateAudiobookStreamTransport,
  refreshAudiobookStreamAuth,
} from './audiobookStream';
import { audiobookMediaBridge } from './audiobookMediaBridge';
import { isTauriAppPlatform } from '@/services/environment';
import type { AppService } from '@/types/system';

export interface AudiobookSessionMeta {
  title: string;
  author?: string;
  coverImageUrl?: string | null;
}

export interface AudiobookSession {
  bookId: number;
  meta: AudiobookSessionMeta;
  tracks: AudioTrack[];
  currentTrackIndex: number;
}

export interface AudiobookPlaybackInfo {
  trackIndex: number;
  position: number; // seconds, relative to the current track's own start
  duration: number; // seconds
  isPlaying: boolean;
  rate: number;
  currentSubtitle: string | null;
}

// The subset of HTMLAudioElement the manager depends on — narrow enough that
// tests can supply a plain EventTarget-based fake instead of a real element
// (jsdom's <audio> doesn't actually decode/play media).
export interface AudioElementLike extends EventTarget {
  src: string;
  currentTime: number;
  duration: number;
  playbackRate: number;
  paused: boolean;
  // Real elements always expose these; optional so the lightweight test fake
  // can stay minimal. A dead/reloading element reports readyState 0 and/or a
  // non-null error, and its currentTime is not trustworthy then.
  readyState?: number;
  error?: { code?: number } | null;
  play(): Promise<void> | void;
  pause(): void;
  load(): void;
}

interface SavedProgress {
  trackIndex: number;
  currentTime: number;
  timestamp: number;
}

export interface AudiobookSessionManagerDeps {
  createAudioElement?: () => AudioElementLike;
  fetchAudioDetail?: (bookId: number) => Promise<AudioBookDetail>;
  // Local-first playback source resolution hook (wired up to the on-device
  // download cache in a later step — see §5.11). Falls back to the track's
  // remote `url` when it resolves to null/undefined, or isn't provided.
  resolvePlaybackUrl?: (
    bookId: number,
    track: AudioTrack,
  ) => Promise<string | null> | string | null;
  now?: () => number;
  // Injectable so tests don't depend on a real network fetch; defaults to a
  // credentialed fetch of the (already host-resolved) subtitle URL.
  fetchSubtitle?: (url: string) => Promise<string>;
}

const PROGRESS_SAVE_INTERVAL_MS = 5000;

const trackDuration = (track: AudioTrack, fallback: number): number =>
  track.start_time !== undefined && track.end_time !== undefined
    ? track.end_time - track.start_time
    : fallback;

const BLOB_FETCH_TIMEOUT_MS = 90000;

const revokeBlobUrl = (url: string | null | undefined): void => {
  if (!url?.startsWith('blob:')) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Older engines may throw on an already-revoked URL.
  }
};

/**
 * Run a cancellable fallback download with a deadline. The AbortSignal makes
 * the underlying fetch stop too; a timeout that left a 1 GB download running
 * in the background would keep memory growing for a blob nobody uses.
 */
const withDeadline = async <T>(
  task: (signal: AbortSignal) => Promise<T>,
  ms: number,
  message: string,
): Promise<T> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await task(controller.signal);
  } catch (err) {
    if (controller.signal.aborted) throw new Error(message);
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

export class AudiobookSessionManager extends EventTarget {
  #createAudioElement: () => AudioElementLike;
  #fetchAudioDetail: (bookId: number) => Promise<AudioBookDetail>;
  #resolvePlaybackUrl?: AudiobookSessionManagerDeps['resolvePlaybackUrl'];
  #fetchSubtitle: (url: string) => Promise<string>;
  #now: () => number;

  #audio: AudioElementLike | null = null;
  #session: AudiobookSession | null = null;
  #loadedUrl: string | null = null;
  #loadedSrc: string | null = null;
  // Last position observed while the element was healthy. A failed recovery
  // reloads src (resetting currentTime to 0), so a later "play" must not
  // resume from the reset value.
  #lastKnownPosition: { trackIndex: number; currentTime: number } | null = null;
  #rate = 1;
  #saveTimer: ReturnType<typeof setInterval> | null = null;
  #openGeneration = 0;
  #subtitleCache = new Map<string, SubtitleCue[]>();
  #subtitleCues: SubtitleCue[] = [];
  #subtitleUrl: string | null = null;
  #subtitleGeneration = 0;
  #sleepTimer: ReturnType<typeof setTimeout> | null = null;
  #sleepTimeoutSec = 0;
  #sleepFiresAt = 0;
  // Once the loopback URL has definitively failed on this device, stop
  // retrying it for the rest of the playback session (reset by openBook).
  #streamingDisabled = false;
  // One mid-playback refresh retry per physical track file.
  #streamErrorRetried = new Set<string>();
  // Owner captured when the book was opened, so logout/account switch (which
  // resets currentUserId before the async stop lands) still writes progress
  // to the account that actually listened.
  #progressOwnerId: string | number | null = null;
  // Bumped by every #loadTrack/stop so a slow, superseded load cannot write
  // src/currentTime/#loadedUrl after a newer load has taken over.
  #loadGeneration = 0;
  // Identifies the active recovery. A recovery that is superseded by a track
  // switch must still clear its own flags (unlike generation-based cleanup,
  // which would leave #handlingPlaybackError stuck forever).
  #recoverySeq = 0;
  #handlingPlaybackError = false;
  #recovering = false;
  #recoveryUserPaused = false;
  #recoverySeekTo: number | null = null;
  // Set once from the library page root (see AudiobookPlayerSheet's mount)
  // so #loadTrack can prefer an already-downloaded local file over the
  // remote URL without every test needing to inject resolvePlaybackUrl.
  #appService: AppService | null = null;

  #onTimeUpdate = () => this.#handleTimeUpdate();
  #onEnded = () => this.#handleTrackEnded();
  #onPlay = () => this.#emitPlaybackState('playing');
  #onPause = () => {
    this.#emitPlaybackState('paused');
    this.#savePosition();
  };
  #onError = () => {
    void this.#handlePlaybackError();
  };

  constructor(deps: AudiobookSessionManagerDeps = {}) {
    super();
    this.#createAudioElement =
      deps.createAudioElement ?? (() => new Audio() as unknown as AudioElementLike);
    this.#fetchAudioDetail = deps.fetchAudioDetail ?? getAudioBookDetail;
    this.#resolvePlaybackUrl = deps.resolvePlaybackUrl;
    this.#fetchSubtitle =
      deps.fetchSubtitle ??
      (async (url) => {
        // On Tauri the subtitle URL is a direct MyBooks URL; the webview's
        // native fetch has no session cookie, so replay it via plugin-http.
        if (isTauriAppPlatform()) {
          const [{ fetch: tauriFetch }, { buildMyBooksCookieHeaders }] = await Promise.all([
            import('@tauri-apps/plugin-http'),
            import('@/services/mybooks/cookieHeaders'),
          ]);
          const res = await tauriFetch(url, {
            headers: buildMyBooksCookieHeaders(url, { alwaysSession: true }),
          });
          if (!res.ok) throw new Error(`Failed to fetch subtitle: ${res.status}`);
          return res.text();
        }
        const res = await fetch(url, { credentials: 'include' });
        if (!res.ok) throw new Error(`Failed to fetch subtitle: ${res.status}`);
        return res.text();
      });
    this.#now = deps.now ?? Date.now;
  }

  // Called once from the library page root so local-first playback works
  // without every caller having to pass resolvePlaybackUrl (that hook stays
  // available for tests/overrides and takes priority when set).
  configureAppService(appService: AppService | null): void {
    this.#appService = appService;
  }

  getActiveSession(): AudiobookSession | null {
    return this.#session;
  }

  getPlaybackInfo(): AudiobookPlaybackInfo | null {
    const session = this.#session;
    const audio = this.#audio;
    if (!session || !audio) return null;
    const track = session.tracks[session.currentTrackIndex];
    if (!track) return null;
    const position = Math.max(0, audio.currentTime - (track.start_time ?? 0));
    const cueIndex = findActiveCueIndex(this.#subtitleCues, audio.currentTime);
    return {
      trackIndex: session.currentTrackIndex,
      position,
      duration: trackDuration(track, audio.duration || 0),
      isPlaying: !audio.paused,
      rate: this.#rate,
      currentSubtitle: cueIndex >= 0 ? this.#subtitleCues[cueIndex]!.text : null,
    };
  }

  async openBook(bookId: number, meta: AudiobookSessionMeta): Promise<void> {
    this.stop();
    const generation = ++this.#openGeneration;

    const detail = await this.#fetchAudioDetail(bookId);
    if (generation !== this.#openGeneration) return; // superseded by a later openBook/stop
    if (!detail.audios.length) {
      throw new Error(`No audio tracks found for book ${bookId}`);
    }

    const audio = this.#createAudioElement();
    audio.addEventListener('timeupdate', this.#onTimeUpdate);
    audio.addEventListener('ended', this.#onEnded);
    audio.addEventListener('play', this.#onPlay);
    audio.addEventListener('pause', this.#onPause);
    audio.addEventListener('error', this.#onError);
    this.#audio = audio;
    this.#loadedUrl = null;
    this.#loadedSrc = null;
    this.#lastKnownPosition = null;
    this.#streamingDisabled = false;
    this.#streamErrorRetried.clear();

    this.#session = { bookId, meta, tracks: detail.audios, currentTrackIndex: 0 };
    this.#progressOwnerId = useMyBooksStatusStore.getState().currentUserId ?? 'guest';

    const saved = this.#readSavedProgress(bookId);
    const startIndex =
      saved && saved.trackIndex >= 0 && saved.trackIndex < detail.audios.length
        ? saved.trackIndex
        : 0;
    try {
      await this.#loadTrack(startIndex, saved?.trackIndex === startIndex ? saved.currentTime : 0);
    } catch (err) {
      // A session that never loaded must not linger: otherwise a later stop()
      // (opening another book, TTS taking over) would save track 0 / time 0
      // over the user's real saved progress. Only tear down when this open is
      // still the current one — a superseded open that finally fails must not
      // kill the book the user switched to.
      if (generation === this.#openGeneration) this.stop();
      throw err;
    }
    if (generation !== this.#openGeneration) return;

    this.#emitSessionChanged();
    audiobookMediaBridge.bind(this);
  }

  play(): void {
    if (!this.#audio) return;
    // Only one system media-session slot exists; audiobook and TTS playback
    // are mutually exclusive (design doc §5.7/§6.1). Best-effort and
    // fire-and-forget — a failure to stop TTS must not block playback.
    void import('@/services/tts')
      .then(({ ttsSessionManager }) => ttsSessionManager.stopActive('audiobook'))
      .catch(() => {});
    // A terminal playback error clears #loadedUrl (the element's src is dead).
    // Treat play as "retry this track" instead of calling play() on a media
    // element that can only reject.
    const session = this.#session;
    const track = session?.tracks[session.currentTrackIndex];
    if (session && track && !this.#loadedUrl) {
      const resume =
        this.#lastKnownPosition?.trackIndex === session.currentTrackIndex
          ? this.#lastKnownPosition.currentTime
          : 0;
      void this.#loadTrack(session.currentTrackIndex, resume)
        .then(() => {
          if (this.#session === session && session.tracks[session.currentTrackIndex] === track) {
            this.play();
          }
        })
        .catch(() => this.#emitPlaybackError('Failed to load audio track'));
      return;
    }
    void this.#audio.play();
    this.#startSaveTimer();
  }

  pause(): void {
    if (this.#recovering) this.#recoveryUserPaused = true;
    this.#audio?.pause();
    this.#stopSaveTimer();
  }

  togglePlay(): void {
    if (!this.#audio) return;
    if (this.#audio.paused) this.play();
    else this.pause();
  }

  selectTrack(index: number): void {
    const session = this.#session;
    if (!session) return;
    if (index === session.currentTrackIndex) {
      this.togglePlay();
      return;
    }
    const wasPlaying = !!this.#audio && !this.#audio.paused;
    this.#savePosition();
    void this.#loadTrack(index, 0)
      .then(() => {
        if (wasPlaying && this.#session === session && session.currentTrackIndex === index) {
          this.play();
        }
      })
      .catch(() => {
        // A load superseded by another track/book must not toast an error for
        // a track the user has already left.
        if (this.#session === session && session.currentTrackIndex === index) {
          this.#emitPlaybackError('Failed to load audio track');
        }
      });
  }

  next(forcePlay = false): void {
    const session = this.#session;
    if (!session || session.currentTrackIndex >= session.tracks.length - 1) return;
    const wasPlaying = forcePlay || (!!this.#audio && !this.#audio.paused);
    const target = session.currentTrackIndex + 1;
    this.#savePosition();
    void this.#loadTrack(target, 0)
      .then(() => {
        if (wasPlaying && this.#session === session && session.currentTrackIndex === target) {
          this.play();
        }
      })
      .catch(() => {
        if (this.#session === session && session.currentTrackIndex === target) {
          this.#emitPlaybackError('Failed to load audio track');
        }
      });
  }

  previous(): void {
    const session = this.#session;
    if (!session || session.currentTrackIndex <= 0) return;
    const wasPlaying = !!this.#audio && !this.#audio.paused;
    const target = session.currentTrackIndex - 1;
    this.#savePosition();
    void this.#loadTrack(target, 0)
      .then(() => {
        if (wasPlaying && this.#session === session && session.currentTrackIndex === target) {
          this.play();
        }
      })
      .catch(() => {
        if (this.#session === session && session.currentTrackIndex === target) {
          this.#emitPlaybackError('Failed to load audio track');
        }
      });
  }

  seekTo(seconds: number): void {
    const session = this.#session;
    const audio = this.#audio;
    if (!session || !audio) return;
    const track = session.tracks[session.currentTrackIndex];
    if (!track) return;
    const start = track.start_time ?? 0;
    const end = track.end_time ?? start + (audio.duration || Infinity);
    audio.currentTime = Math.min(Math.max(seconds + start, start), end);
    this.#lastKnownPosition = {
      trackIndex: session.currentTrackIndex,
      currentTime: Math.max(0, audio.currentTime - start),
    };
    if (this.#recovering) this.#recoverySeekTo = audio.currentTime;
  }

  setRate(rate: number): void {
    this.#rate = rate;
    if (this.#audio) this.#audio.playbackRate = rate;
  }

  // Sleep timer, mirroring TTSSessionManager's (see its doc comment): lives
  // here so it survives sheet/mini-bar unmount and can actually stop
  // playback in the background.
  setSleepTimer(seconds: number): void {
    this.#clearSleepTimer();
    if (seconds > 0) {
      this.#sleepTimeoutSec = seconds;
      this.#sleepFiresAt = Date.now() + seconds * 1000;
      this.#sleepTimer = setTimeout(() => {
        this.#sleepTimer = null;
        this.stop();
      }, seconds * 1000);
    }
  }

  getSleepTimer(): { timeoutSec: number; firesAt: number } | null {
    return this.#sleepTimer
      ? { timeoutSec: this.#sleepTimeoutSec, firesAt: this.#sleepFiresAt }
      : null;
  }

  #clearSleepTimer(): void {
    if (this.#sleepTimer) {
      clearTimeout(this.#sleepTimer);
      this.#sleepTimer = null;
    }
    this.#sleepTimeoutSec = 0;
    this.#sleepFiresAt = 0;
  }

  stop(): void {
    this.#clearSleepTimer();
    this.#stopSaveTimer();
    // Persist before the recovery flags are cleared. A recovery reloads src
    // (resetting currentTime to 0); saving after the flags are gone would
    // overwrite the user's real position with 0. While flags are still set
    // #savePosition refuses, keeping the last good value.
    this.#savePosition();
    this.#openGeneration++; // invalidate any in-flight openBook
    this.#loadGeneration++; // invalidate any in-flight track load/recovery
    this.#recoverySeq++; // a new recovery may start after this stop
    this.#handlingPlaybackError = false;
    this.#recovering = false;
    this.#recoveryUserPaused = false;
    this.#recoverySeekTo = null;
    const audio = this.#audio;
    if (audio) {
      audio.pause();
      audio.removeEventListener('timeupdate', this.#onTimeUpdate);
      audio.removeEventListener('ended', this.#onEnded);
      audio.removeEventListener('play', this.#onPlay);
      audio.removeEventListener('pause', this.#onPause);
      audio.removeEventListener('error', this.#onError);
    }
    this.#audio = null;
    this.#session = null;
    this.#loadedUrl = null;
    this.#lastKnownPosition = null;
    this.#releaseLoadedBlob();
    this.#loadedSrc = null;
    this.#streamErrorRetried.clear();
    this.#progressOwnerId = null;
    this.#subtitleCues = [];
    this.#subtitleUrl = null;
    this.#subtitleGeneration++;
    audiobookMediaBridge.unbind();
    this.dispatchEvent(new CustomEvent('session-changed', { detail: { active: false } }));
  }

  // ---------------------------------------------------------------------

  async #loadTrack(index: number, initialTime: number): Promise<void> {
    const session = this.#session;
    const audio = this.#audio;
    if (!session || !audio) return;
    const track = session.tracks[index];
    if (!track) return;
    const loadGeneration = ++this.#loadGeneration;
    session.currentTrackIndex = index;

    const targetTime = initialTime + (track.start_time ?? 0);
    const sameFile = this.#loadedUrl === track.url;

    if (sameFile) {
      audio.currentTime = targetTime;
      // A recovery may have called load() (which resets playbackRate) before
      // being superseded by this same-file chapter switch.
      audio.playbackRate = this.#rate;
      this.#lastKnownPosition = { trackIndex: index, currentTime: initialTime };
    } else {
      this.#loadedUrl = null;
      // Priority: explicit test/override hook → loopback streaming (Tauri) →
      // legacy local Blob / whole-file download. Streaming failures always
      // have a final blob fallback: on platforms where the WebView refuses
      // http://127.0.0.1 the old path must keep working.
      const resolved = await this.#resolvePlaybackUrl?.(session.bookId, track);
      if (
        loadGeneration !== this.#loadGeneration ||
        this.#session !== session ||
        this.#audio !== audio
      )
        return;
      const remoteUrl = resolveAudioTrackUrl(track.url);
      const streamTransport =
        !resolved && isTauriAppPlatform() && !this.#streamingDisabled
          ? await ensureAudiobookStreamTransport(this.#appService)
          : null;
      if (
        loadGeneration !== this.#loadGeneration ||
        this.#session !== session ||
        this.#audio !== audio
      )
        return;

      const sources: string[] = [];
      let isLoopback = false;
      if (resolved) {
        sources.push(resolved);
      } else if (streamTransport) {
        // Loopback server replays the session cookie and Range headers, so
        // <audio> can seek and start playing before the file is fully sent.
        const localPath = this.#appService
          ? await getLocalTrackPath(this.#appService, session.bookId, track)
          : null;
        if (
          loadGeneration !== this.#loadGeneration ||
          this.#session !== session ||
          this.#audio !== audio
        )
          return;
        const streamed = streamTransport.remoteUrl(session.bookId, physicalFilename(track));
        if (localPath) {
          // Missing/renamed cache file: fall back to the same chapter over
          // the remote route instead of failing playback.
          sources.push(streamTransport.localUrl(localPath), streamed);
        } else {
          sources.push(streamed);
        }
        isLoopback = true;
      } else {
        const localBlob = this.#appService
          ? await resolveLocalPlaybackUrl(this.#appService, session.bookId, track)
          : null;
        if (
          loadGeneration !== this.#loadGeneration ||
          this.#session !== session ||
          this.#audio !== audio
        ) {
          // Superseded before the blob could be adopted: else it is never
          // revoked and holds the whole chapter in memory.
          revokeBlobUrl(localBlob);
          return;
        }
        const blob =
          localBlob ||
          (isTauriAppPlatform()
            ? await withDeadline(
                (signal) => fetchRemoteAudioBlobUrl(remoteUrl, signal),
                BLOB_FETCH_TIMEOUT_MS,
                'Audio download timed out',
              )
            : remoteUrl);
        if (
          loadGeneration !== this.#loadGeneration ||
          this.#session !== session ||
          this.#audio !== audio
        ) {
          revokeBlobUrl(blob);
          return;
        }
        sources.push(blob);
      }

      const trySource = async (url: string, timeoutMs: number): Promise<void> => {
        this.#releaseLoadedBlob(url);
        audio.src = url;
        this.#loadedSrc = url;
        try {
          await this.#waitForMetadata(audio, timeoutMs);
        } catch {
          // Do not put the run-scoped token or absolute local path in logs.
          // The MediaError code is the fastest way to tell a rejected URL
          // (4 = SRC_NOT_SUPPORTED) from a network failure (2).
          const code = audio.error?.code;
          console.warn(
            `[audiobook] source failed (${this.#describeSource(url)}${
              code === undefined ? '' : `, media error ${code}`
            })`,
          );
          throw new Error(`Failed to load audio from ${this.#describeSource(url)}`);
        }
        if (loadGeneration !== this.#loadGeneration) {
          throw new Error('Audio load superseded');
        }
        audio.currentTime = targetTime;
      };

      let loaded = false;
      for (const candidate of sources) {
        try {
          await trySource(candidate, isLoopback ? 10000 : 20000);
          loaded = true;
          break;
        } catch {
          // Try the next source (local → remote, or the single candidate).
        }
        if (
          loadGeneration !== this.#loadGeneration ||
          this.#session !== session ||
          this.#audio !== audio
        )
          return;
      }

      if (!loaded && isLoopback) {
        // Expired session / server restart: refresh the MyBooks session,
        // replay the new cookie into the loopback server and retry once.
        try {
          const { refreshMyBooksSession } = await import('@/services/mybooks/sessionRefresh');
          await refreshMyBooksSession().catch(() => false);
          if (
            loadGeneration !== this.#loadGeneration ||
            this.#session !== session ||
            this.#audio !== audio
          )
            return;
          await refreshAudiobookStreamAuth();
          if (
            loadGeneration !== this.#loadGeneration ||
            this.#session !== session ||
            this.#audio !== audio
          )
            return;
          await trySource(sources[sources.length - 1]!, 10000);
          loaded = true;
        } catch {
          // Fall through to the legacy blob path below.
        }
      }
      if (
        loadGeneration !== this.#loadGeneration ||
        this.#session !== session ||
        this.#audio !== audio
      )
        return;

      if (!loaded && isLoopback) {
        // The WebView cannot load the loopback URL at all (ATS / cleartext /
        // platform media policy), or the cached transport points at a server
        // whose accept loop died. Forget the cache: the next openBook calls
        // start again, which reuses a live server and rebuilds a dead one.
        console.warn('[audiobook] loopback stream unusable; using whole-file blob fallback');
        invalidateAudiobookStreamTransport();
        // Stop retrying streaming for this playback session and replay through
        // the legacy whole-file blob path.
        this.#streamingDisabled = true;
        try {
          const blobSrc =
            (this.#appService
              ? await resolveLocalPlaybackUrl(this.#appService, session.bookId, track)
              : null) ||
            (isTauriAppPlatform()
              ? await withDeadline(
                  (signal) => fetchRemoteAudioBlobUrl(remoteUrl, signal),
                  BLOB_FETCH_TIMEOUT_MS,
                  'Audio download timed out',
                )
              : null);
          if (
            loadGeneration !== this.#loadGeneration ||
            this.#session !== session ||
            this.#audio !== audio
          ) {
            revokeBlobUrl(blobSrc);
            return;
          }
          if (blobSrc) {
            await trySource(blobSrc, 20000);
            loaded = true;
          }
        } catch {
          // Reported through the generic error below.
        }
      }
      if (
        loadGeneration !== this.#loadGeneration ||
        this.#session !== session ||
        this.#audio !== audio
      )
        return;

      if (!loaded) {
        this.#releaseLoadedBlob();
        this.#loadedSrc = null;
        throw new Error(`Failed to load audio from ${this.#describeSource(remoteUrl)}`);
      }
      this.#loadedUrl = track.url;
      this.#lastKnownPosition = { trackIndex: index, currentTime: initialTime };
      audio.playbackRate = this.#rate;
    }
    void this.#loadSubtitle(track.subtitle);
    this.dispatchEvent(new CustomEvent('session-changed', { detail: { active: true } }));
  }

  // Wait for either metadata or a terminal error, with a deadline so a hung
  // upstream cannot leave openBook() pending forever.
  #waitForMetadata(audio: AudioElementLike, timeoutMs = 20000): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      const cleanup = () => {
        clearTimeout(timer);
        audio.removeEventListener('loadedmetadata', onReady);
        audio.removeEventListener('error', onError);
      };
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };
      const onReady = () => finish(resolve);
      const onError = () => finish(() => reject(new Error('Audio element failed to load')));
      timer = setTimeout(
        () => finish(() => reject(new Error('Timed out waiting for audio metadata'))),
        timeoutMs,
      );
      audio.addEventListener('loadedmetadata', onReady);
      audio.addEventListener('error', onError);
      audio.load();
    });
  }

  // Log-safe description: the loopback URL carries a run-scoped token and
  // local route URLs carry absolute paths. Only the origin is useful in an
  // error message and safe to print.
  #describeSource(url: string): string {
    if (url.startsWith('blob:')) return 'local blob';
    try {
      return new URL(url).origin;
    } catch {
      return 'source';
    }
  }

  #releaseLoadedBlob(nextUrl?: string): void {
    const previous = this.#loadedSrc;
    if (previous && previous !== nextUrl) revokeBlobUrl(previous);
  }

  // Mid-playback range request failed (session expired / loopback upstream
  // error). Refresh the cookie, reload once at the current position, and
  // finally fall back to the legacy blob path so a dead loopback route does
  // not kill a playing session.
  async #handlePlaybackError(): Promise<void> {
    const session = this.#session;
    const audio = this.#audio;
    const src = this.#loadedSrc;
    // #loadedUrl is only set after the initial load succeeded; errors during
    // #loadTrack's own attempts are handled by its promise chain.
    if (!session || !audio || !src || !this.#loadedUrl) return;
    if (this.#handlingPlaybackError) return;
    const track = session.tracks[session.currentTrackIndex];
    if (!track) return;
    const isLoopback = src.startsWith('http://127.0.0.1:');
    const isWebProxy = src.startsWith('/api/mybooks/proxy/');
    if (!isLoopback && !isWebProxy) {
      this.#emitPlaybackError('Audio playback failed');
      return;
    }
    const key = `${session.bookId}:${track.url}`;
    if (this.#streamErrorRetried.has(key)) {
      this.#emitPlaybackError('Audio playback failed after refresh');
      return;
    }
    this.#streamErrorRetried.add(key);

    this.#handlingPlaybackError = true;
    this.#recovering = true;
    this.#recoveryUserPaused = false;
    this.#recoverySeekTo = null;
    const recoveryId = ++this.#recoverySeq;
    const generation = this.#loadGeneration;
    const resumeAt = audio.currentTime;
    const wasPlaying = !audio.paused;
    const fresh = () =>
      generation === this.#loadGeneration && this.#session === session && this.#audio === audio;
    const applyResume = (position: number, play: boolean) => {
      audio.currentTime = position;
      // load() resets playbackRate to defaultPlaybackRate.
      audio.playbackRate = this.#rate;
      if (play) void audio.play();
    };

    try {
      const { refreshMyBooksSession } = await import('@/services/mybooks/sessionRefresh');
      await refreshMyBooksSession().catch(() => false);
      if (!fresh()) return;
      // The web proxy carries the browser cookie automatically; only the
      // loopback server needs its in-memory cookie refreshed.
      if (isLoopback) {
        await refreshAudiobookStreamAuth();
        if (!fresh()) return;
      }
      const position = this.#recoverySeekTo ?? resumeAt;
      this.#releaseLoadedBlob(src);
      audio.src = src;
      await this.#waitForMetadata(audio, 10000);
      if (!fresh()) return;
      applyResume(position, wasPlaying && !this.#recoveryUserPaused);
    } catch {
      if (!fresh()) return;
      // The loopback route is unusable for this device; remember that for
      // later tracks and replay through the old blob path. Also drop the
      // cached transport so the next book re-invokes start and can replace a
      // server whose accept loop died.
      this.#streamingDisabled = true;
      if (isLoopback) invalidateAudiobookStreamTransport();
      const position = this.#recoverySeekTo ?? resumeAt;
      try {
        const remoteUrl = resolveAudioTrackUrl(track.url);
        const blobSrc =
          (this.#appService
            ? await resolveLocalPlaybackUrl(this.#appService, session.bookId, track)
            : null) ||
          (isTauriAppPlatform()
            ? await withDeadline(
                (signal) => fetchRemoteAudioBlobUrl(remoteUrl, signal),
                BLOB_FETCH_TIMEOUT_MS,
                'Audio download timed out',
              )
            : null);
        if (!fresh()) {
          revokeBlobUrl(blobSrc);
          return;
        }
        if (blobSrc) {
          this.#releaseLoadedBlob(blobSrc);
          audio.src = blobSrc;
          this.#loadedSrc = blobSrc;
          await this.#waitForMetadata(audio, 20000);
          if (!fresh()) return;
          applyResume(position, wasPlaying && !this.#recoveryUserPaused);
          return;
        }
      } catch {
        if (!fresh()) return;
      }
      // The element is left on a dead src (currentTime was reset by the
      // failed reload). Clear the "loaded" marker so the 5 s timer cannot
      // persist 0 over the saved position and so selecting another chapter
      // reloads instead of taking the same-file seek shortcut. play() treats
      // a cleared #loadedUrl as "retry this track".
      this.#loadedUrl = null;
      this.#releaseLoadedBlob();
      this.#loadedSrc = null;
      this.#emitPlaybackError('Audio playback failed after refresh');
    } finally {
      // A newer recovery or stop owns the flags now. A merely superseded
      // track load does not bump #recoverySeq, so this recovery still clears
      // its own flags after the user switches tracks.
      if (recoveryId === this.#recoverySeq) {
        this.#handlingPlaybackError = false;
        this.#recovering = false;
        this.#recoveryUserPaused = false;
        this.#recoverySeekTo = null;
      }
    }
  }

  #emitPlaybackError(message: string): void {
    this.dispatchEvent(new CustomEvent('audiobook-playback-error', { detail: { message } }));
  }

  // Subtitle cues are keyed by the raw (unresolved) subtitle URL so the
  // cache survives host reconfiguration between loads. A generation guard
  // discards a slow fetch that resolves after the user has already skipped
  // to a track with a different (or no) subtitle.
  async #loadSubtitle(url: string | undefined): Promise<void> {
    const generation = ++this.#subtitleGeneration;
    this.#subtitleUrl = url ?? null;
    if (!url) {
      this.#subtitleCues = [];
      return;
    }
    const cached = this.#subtitleCache.get(url);
    if (cached) {
      this.#subtitleCues = cached;
      return;
    }
    try {
      const content = await this.#fetchSubtitle(resolveAudioTrackUrl(url));
      const cues = parseSubtitle(content);
      this.#subtitleCache.set(url, cues);
      if (generation === this.#subtitleGeneration && this.#subtitleUrl === url) {
        this.#subtitleCues = cues;
      }
    } catch {
      // Subtitle is a nice-to-have; a fetch failure must not affect playback.
      if (generation === this.#subtitleGeneration && this.#subtitleUrl === url) {
        this.#subtitleCues = [];
      }
    }
  }

  #handleTimeUpdate(): void {
    const session = this.#session;
    const audio = this.#audio;
    if (!session || !audio) return;
    const track = session.tracks[session.currentTrackIndex];
    if (track) {
      this.#lastKnownPosition = {
        trackIndex: session.currentTrackIndex,
        currentTime: Math.max(0, audio.currentTime - (track.start_time ?? 0)),
      };
    }
    if (track?.end_time !== undefined && audio.currentTime >= track.end_time) {
      this.#handleTrackEnded();
    }
  }

  #handleTrackEnded(): void {
    const session = this.#session;
    if (!session) return;
    this.#savePosition();
    if (session.currentTrackIndex < session.tracks.length - 1) {
      this.next(true);
    } else {
      this.pause();
    }
  }

  #emitPlaybackState(state: 'playing' | 'paused'): void {
    this.dispatchEvent(new CustomEvent('audiobook-playback-state', { detail: { state } }));
  }

  #emitSessionChanged(): void {
    this.dispatchEvent(new CustomEvent('session-changed', { detail: { active: true } }));
  }

  #startSaveTimer(): void {
    this.#stopSaveTimer();
    this.#saveTimer = setInterval(() => this.#savePosition(), PROGRESS_SAVE_INTERVAL_MS);
  }

  #stopSaveTimer(): void {
    if (this.#saveTimer !== null) {
      clearInterval(this.#saveTimer);
      this.#saveTimer = null;
    }
  }

  #storageKey(bookId: number): string {
    const uid = this.#progressOwnerId ?? useMyBooksStatusStore.getState().currentUserId ?? 'guest';
    return `audiobook_progress_${uid}_${bookId}`;
  }

  #savePosition(): void {
    const session = this.#session;
    const audio = this.#audio;
    if (!session || !audio || typeof window === 'undefined') return;
    // No successful load yet (or openBook failed): writing track 0 / time 0
    // would overwrite a real saved position.
    if (!this.#loadedUrl) return;
    // Recovery reloads src, which resets currentTime to 0; the 5s timer or a
    // pause event during that window must not persist the reset position.
    if (this.#recovering || this.#handlingPlaybackError) return;
    // Same reason, for elements that have already been reloaded by the time
    // the flags clear (or were left dead by a terminal failure): no metadata
    // or an error means currentTime is not a real position.
    if (audio.error || audio.readyState === 0) return;
    const track = session.tracks[session.currentTrackIndex];
    if (!track) return;
    const currentTime = Math.max(0, audio.currentTime - (track.start_time ?? 0));
    this.#lastKnownPosition = { trackIndex: session.currentTrackIndex, currentTime };
    const payload: SavedProgress = {
      trackIndex: session.currentTrackIndex,
      currentTime,
      timestamp: this.#now(),
    };
    try {
      localStorage.setItem(this.#storageKey(session.bookId), JSON.stringify(payload));
    } catch {
      // Best-effort; a full/blocked localStorage must not break playback.
    }
  }

  #readSavedProgress(bookId: number): SavedProgress | null {
    if (typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem(this.#storageKey(bookId));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<SavedProgress>;
      if (typeof parsed.trackIndex !== 'number' || typeof parsed.currentTime !== 'number') {
        return null;
      }
      return {
        trackIndex: parsed.trackIndex,
        currentTime: parsed.currentTime,
        timestamp: parsed.timestamp ?? 0,
      };
    } catch {
      return null;
    }
  }
}

export const audiobookSessionManager = new AudiobookSessionManager();
