/**
 * Sound effects for the booklist 3D flow shelf.
 *
 * Two short clips are sliced from a page-turn recording: the slow page turn
 * backs a cover flip, and the fast page riffle supplies short ticks (and a
 * soft settle tail). Decoding through the shared Web Audio graph keeps latency
 * low and routes every effect through the single mute/volume gain node. The
 * context is created lazily on the first user gesture; if assets or the Audio
 * API are unavailable, every method is a safe no-op.
 */

const STORAGE_KEY = 'readest:booklist-sfx';
const DEFAULT_VOLUME = 0.6;
const MASTER_SCALE = 0.75;

const SAMPLE_URLS = {
  slow: '/assets/book-page-flip-slow.mp3',
  fast: '/assets/book-page-flip-fast.mp3',
} as const;

type SampleKey = keyof typeof SAMPLE_URLS;
const SAMPLE_KEYS: SampleKey[] = ['slow', 'fast'];
const PENDING_PLAY_MAX_MS = 300;

export interface BooklistSfxSettings {
  enabled: boolean;
  volume: number;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

function readStoredSettings(): BooklistSfxSettings {
  if (typeof window === 'undefined') {
    return { enabled: true, volume: DEFAULT_VOLUME };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { enabled: true, volume: DEFAULT_VOLUME };
    const parsed = JSON.parse(raw) as Partial<BooklistSfxSettings> | null;
    const volume =
      typeof parsed?.volume === 'number' && Number.isFinite(parsed.volume)
        ? clamp01(parsed.volume)
        : DEFAULT_VOLUME;
    return { enabled: parsed?.enabled !== false, volume };
  } catch {
    return { enabled: true, volume: DEFAULT_VOLUME };
  }
}

class BooklistSfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private rawSamples: Partial<Record<SampleKey, Promise<ArrayBuffer | null>>> = {};
  private sampleBuffers: Partial<Record<SampleKey, AudioBuffer>> = {};
  private decodePromise: Promise<void> | null = null;
  private samplesSettled = false;
  private pendingFlipAt: number | null = null;
  private pendingFastAt: number | null = null;
  private pendingSnapAt: number | null = null;
  private resumeRequested = false;
  private settings: BooklistSfxSettings = readStoredSettings();

  getSettings(): BooklistSfxSettings {
    return { ...this.settings };
  }

  setEnabled(enabled: boolean): void {
    this.settings.enabled = enabled;
    this.persist();
    this.applyGain();
    if (enabled) {
      // Explicitly re-enabling gives a previously failed clip one fresh chance.
      if (this.samplesSettled && (!this.sampleBuffers.slow || !this.sampleBuffers.fast)) {
        this.rawSamples = {};
        this.decodePromise = null;
        this.samplesSettled = false;
      }
      this.unlock();
    }
  }

  setVolume(volume: number): void {
    this.settings.volume = clamp01(volume);
    this.persist();
    this.applyGain();
  }

  /** Fetch the clips ahead of the first gesture (no AudioContext required). */
  preload(): void {
    if (typeof window === 'undefined') return;
    if (!this.settings.enabled) return;
    void this.fetchSample('slow');
    void this.fetchSample('fast');
  }

  /** Call from a user-gesture handler (pointerdown/keydown) before playback. */
  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.settings.enabled) return;
    if (!this.ctx) {
      const w = window as Window & {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      };
      const Ctor = w.AudioContext ?? w.webkitAudioContext;
      if (!Ctor) return;
      try {
        this.ctx = new Ctor();
        const master = this.ctx.createGain();
        master.gain.value = this.targetGain();
        master.connect(this.ctx.destination);
        this.master = master;
      } catch {
        this.ctx = null;
        this.master = null;
        return;
      }
    }
    if (this.ctx.state !== 'running' && !this.resumeRequested) {
      this.resumeRequested = true;
      void this.ctx
        .resume()
        .then(() => {
          this.resumeRequested = false;
        })
        .catch(() => {
          this.resumeRequested = false;
        });
    }
    void this.ensureBuffers();
  }

  /** Slow paper flip for turning the active cover over. */
  playFlip(): void {
    const output = this.getOutput();
    if (!output) return;
    const buffer = this.sampleBuffers.slow;
    if (buffer) {
      this.playSlowFlip(output.ctx, output.master, buffer);
      return;
    }
    if (this.samplesSettled) return;
    // The first gesture starts decoding; play as soon as the clip is ready
    // instead of dropping the first flip silently.
    this.pendingFlipAt = Date.now();
    void this.ensureBuffers();
  }

  /** A short riffled-page tick for each book boundary crossed while sliding. */
  playTick(intensity: number = 0.5): void {
    const output = this.getOutput();
    if (!output) return;
    const buffer = this.sampleBuffers.fast;
    if (!buffer) return;
    this.playFastTick(output.ctx, output.master, buffer, intensity);
  }

  /** One quick page riffle for long direct jumps (instead of a tick storm). */
  playFastFlip(): void {
    const output = this.getOutput();
    if (!output) return;
    const buffer = this.sampleBuffers.fast;
    if (buffer) {
      this.playFastRiffle(output.ctx, output.master, buffer);
      return;
    }
    if (this.samplesSettled) return;
    this.pendingFastAt = Date.now();
    void this.ensureBuffers();
  }

  /** Soft paper settle when the shelf comes to rest on a book. */
  playSnap(): void {
    const output = this.getOutput();
    if (!output) return;
    const buffer = this.sampleBuffers.slow ?? this.sampleBuffers.fast;
    if (buffer) {
      this.playSettle(output.ctx, output.master, buffer);
      return;
    }
    if (this.samplesSettled) return;
    this.pendingSnapAt = Date.now();
    void this.ensureBuffers();
  }

  private getOutput(): { ctx: AudioContext; master: GainNode } | null {
    if (!this.settings.enabled) return null;
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return null;
    // Allow scheduling in the same gesture that called unlock(): the graph
    // starts as soon as the pending resume() resolves (avoids a silent first
    // flip). Without a pending gesture-driven resume, stay silent.
    if (ctx.state !== 'running' && !this.resumeRequested) return null;
    if (typeof document !== 'undefined' && document.hidden) return null;
    return { ctx, master };
  }

  private fetchSample(key: SampleKey): Promise<ArrayBuffer | null> {
    const existing = this.rawSamples[key];
    if (existing) return existing;
    if (typeof fetch !== 'function') return Promise.resolve(null);
    const request = fetch(SAMPLE_URLS[key])
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .catch(() => null)
      .then((data) => {
        if (!data) delete this.rawSamples[key];
        return data;
      });
    this.rawSamples[key] = request;
    return request;
  }

  private ensureBuffers(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve();
    if (this.decodePromise) return this.decodePromise;
    this.decodePromise = Promise.all(
      SAMPLE_KEYS.map(async (key) => {
        if (this.sampleBuffers[key]) return;
        const data = await this.fetchSample(key);
        if (!data) return;
        // decodeAudioData detaches its input; drop our fetched copy and hand
        // it a slice so a failed decode never poisons a later explicit retry.
        delete this.rawSamples[key];
        try {
          this.sampleBuffers[key] = await ctx.decodeAudioData(data.slice(0));
        } catch {
          // Decode failure leaves this clip unavailable; the other still plays.
        }
      }),
    ).then(() => {
      this.samplesSettled = true;
      this.flushPending();
    });
    return this.decodePromise;
  }

  private flushPending(): void {
    const now = Date.now();
    const flipAt = this.pendingFlipAt;
    this.pendingFlipAt = null;
    const fastAt = this.pendingFastAt;
    this.pendingFastAt = null;
    const snapAt = this.pendingSnapAt;
    this.pendingSnapAt = null;
    const output = this.getOutput();
    if (!output) return;
    let played = false;
    if (flipAt !== null && now - flipAt <= PENDING_PLAY_MAX_MS) {
      const buffer = this.sampleBuffers.slow;
      if (buffer) {
        this.playSlowFlip(output.ctx, output.master, buffer);
        played = true;
      }
    }
    if (!played && fastAt !== null && now - fastAt <= PENDING_PLAY_MAX_MS) {
      const buffer = this.sampleBuffers.fast;
      if (buffer) {
        this.playFastRiffle(output.ctx, output.master, buffer);
        played = true;
      }
    }
    if (!played && snapAt !== null && now - snapAt <= PENDING_PLAY_MAX_MS) {
      const buffer = this.sampleBuffers.slow ?? this.sampleBuffers.fast;
      if (buffer) this.playSettle(output.ctx, output.master, buffer);
    }
  }

  private playSlowFlip(ctx: AudioContext, master: GainNode, buffer: AudioBuffer): void {
    const now = ctx.currentTime;
    const rate = 0.98 + Math.random() * 0.06;
    const duration = buffer.duration / rate;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.9, now + 0.008);
    gain.gain.setValueAtTime(0.9, now + Math.max(0.008, duration - 0.03));
    gain.gain.linearRampToValueAtTime(0.0001, now + duration);
    source.connect(gain);
    gain.connect(master);
    source.start(now);
    source.stop(now + duration + 0.02);
  }

  private playFastTick(
    ctx: AudioContext,
    master: GainNode,
    buffer: AudioBuffer,
    intensity: number,
  ): void {
    const now = ctx.currentTime;
    const clamped = clamp01(intensity);
    const slice = 0.11 + clamped * 0.03;
    const maxOffset = Math.max(0, buffer.duration - slice - 0.02);
    const offset = Math.random() * maxOffset;
    const rate = 0.95 + Math.random() * 0.1;
    const level = 0.26 + clamped * 0.34;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(level, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + slice / rate);
    source.connect(gain);
    gain.connect(master);
    source.start(now, offset, slice);
  }

  private playFastRiffle(ctx: AudioContext, master: GainNode, buffer: AudioBuffer): void {
    const now = ctx.currentTime;
    const slice = 0.26;
    const maxOffset = Math.max(0, buffer.duration - slice - 0.02);
    const offset = Math.random() * maxOffset;
    const rate = 1.08 + Math.random() * 0.08;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.7, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + slice / rate);
    source.connect(gain);
    gain.connect(master);
    source.start(now, offset, slice);
  }

  private playSettle(ctx: AudioContext, master: GainNode, buffer: AudioBuffer): void {
    const now = ctx.currentTime;
    const duration = Math.min(0.24, buffer.duration);
    const offset = Math.max(0, buffer.duration - duration - 0.01);
    const rate = 0.92;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1800, now);
    filter.Q.value = 0.7;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.5, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration / rate);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    source.start(now, offset, duration);
  }

  private targetGain(): number {
    return this.settings.enabled ? this.settings.volume * MASTER_SCALE : 0;
  }

  private applyGain(): void {
    if (!this.master || !this.ctx) return;
    this.master.gain.setTargetAtTime(this.targetGain(), this.ctx.currentTime, 0.015);
  }

  private persist(): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Private-mode / quota failures must never break the shelf interaction.
    }
  }
}

export const booklistSfx = new BooklistSfx();
