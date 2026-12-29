/**
 * Synthesized sound effects for the booklist 3D flow shelf.
 *
 * No audio assets ship with the app: every effect is generated with Web Audio
 * (short oscillators + a filtered noise buffer), so the bundle cost is zero
 * and there are no licensing concerns. The context is created lazily on the
 * first user gesture (browsers require a gesture before an AudioContext can
 * run), and each playback graph is fire-and-forget — it stops on its own and
 * is garbage-collected.
 */

const STORAGE_KEY = 'readest:booklist-sfx';
const DEFAULT_VOLUME = 0.6;
const MASTER_SCALE = 0.75;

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

interface NoiseBurstOptions {
  when: number;
  duration: number;
  level: number;
  filterType: BiquadFilterType;
  frequency: number;
  endFrequency?: number;
  q?: number;
}

class BooklistSfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private resumeRequested = false;
  private settings: BooklistSfxSettings = readStoredSettings();

  getSettings(): BooklistSfxSettings {
    return { ...this.settings };
  }

  setEnabled(enabled: boolean): void {
    this.settings.enabled = enabled;
    this.persist();
    this.applyGain();
    if (enabled) this.unlock();
  }

  setVolume(volume: number): void {
    this.settings.volume = clamp01(volume);
    this.persist();
    this.applyGain();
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
        this.noiseBuffer = this.createNoiseBuffer(this.ctx);
      } catch {
        this.ctx = null;
        this.master = null;
        this.noiseBuffer = null;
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
  }

  /** Soft mechanical click for each book boundary crossed while sliding. */
  playTick(intensity: number = 0.5): void {
    const output = this.getOutput();
    if (!output) return;
    const { ctx, master } = output;
    const now = ctx.currentTime;
    const level = 0.08 + 0.16 * clamp01(intensity);
    const pitch = 1150 + Math.random() * 380;

    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.55, now + 0.03);
    oscGain.gain.setValueAtTime(0.0001, now);
    oscGain.gain.exponentialRampToValueAtTime(level, now + 0.004);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
    osc.connect(oscGain);
    oscGain.connect(master);
    osc.start(now);
    osc.stop(now + 0.05);

    this.playNoiseBurst(ctx, master, {
      when: now,
      duration: 0.022,
      level: level * 0.7,
      filterType: 'bandpass',
      frequency: 2600,
      q: 1.1,
    });
  }

  /** Lower thunk when the shelf settles on a book. */
  playSnap(): void {
    const output = this.getOutput();
    if (!output) return;
    const { ctx, master } = output;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(82, now + 0.09);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.2, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
    osc.connect(gain);
    gain.connect(master);
    osc.start(now);
    osc.stop(now + 0.13);

    this.playNoiseBurst(ctx, master, {
      when: now,
      duration: 0.05,
      level: 0.09,
      filterType: 'lowpass',
      frequency: 700,
      q: 0.7,
    });
  }

  /** Papery swish + a soft card click when a cover flips over. */
  playFlip(): void {
    const output = this.getOutput();
    if (!output) return;
    const { ctx, master } = output;
    const now = ctx.currentTime;

    this.playNoiseBurst(ctx, master, {
      when: now,
      duration: 0.2,
      level: 0.11,
      filterType: 'bandpass',
      frequency: 2200,
      endFrequency: 650,
      q: 0.9,
    });

    const clickAt = now + 0.17;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(680, clickAt);
    osc.frequency.exponentialRampToValueAtTime(360, clickAt + 0.03);
    gain.gain.setValueAtTime(0.0001, clickAt);
    gain.gain.exponentialRampToValueAtTime(0.06, clickAt + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, clickAt + 0.04);
    osc.connect(gain);
    gain.connect(master);
    osc.start(clickAt);
    osc.stop(clickAt + 0.05);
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

  private createNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.5));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Deterministic LCG noise: sounds identical across runs and avoids
    // seeding from Math.random, which is irrelevant for a one-time buffer.
    let seed = 0x2f6e2b1;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    return buffer;
  }

  private playNoiseBurst(ctx: AudioContext, master: GainNode, options: NoiseBurstOptions): void {
    const buffer = this.noiseBuffer;
    if (!buffer) return;
    const { when, duration, level, filterType, frequency, endFrequency, q = 0.8 } = options;
    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(frequency, when);
    if (endFrequency) {
      filter.frequency.exponentialRampToValueAtTime(endFrequency, when + duration);
    }
    filter.Q.value = q;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(level, when + Math.min(0.008, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, when + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    const offset = Math.random() * Math.max(0, buffer.duration - duration - 0.02);
    src.start(when, offset, duration + 0.01);
  }
}

export const booklistSfx = new BooklistSfx();
