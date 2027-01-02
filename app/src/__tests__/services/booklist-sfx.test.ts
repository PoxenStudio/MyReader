import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const importFresh = async () => {
  vi.resetModules();
  const mod = await import('@/services/booklistSfx');
  return mod.booklistSfx;
};

interface FakeSource {
  buffer: AudioBuffer | null;
  playbackRate: { value: number };
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

class FakeAudioContext {
  state: AudioContextState = 'running';
  currentTime = 0;
  destination = {};
  sources: FakeSource[] = [];
  filters: {
    type: string;
    frequency: { setValueAtTime: ReturnType<typeof vi.fn> };
    Q: { value: number };
    connect: ReturnType<typeof vi.fn>;
  }[] = [];
  slowBuffer = { duration: 0.67 } as AudioBuffer;
  fastBuffer = { duration: 1.99 } as AudioBuffer;
  resume = vi.fn(async () => {
    this.state = 'running';
  });
  decodeAudioData = vi.fn(async (data: ArrayBuffer) =>
    data.byteLength === 100 ? this.slowBuffer : this.fastBuffer,
  );
  createGain = vi.fn(() => ({
    gain: {
      value: 1,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn(),
    },
    connect: vi.fn(),
  }));
  createBufferSource = vi.fn(() => {
    const source: FakeSource = {
      buffer: null,
      playbackRate: { value: 1 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    this.sources.push(source);
    return source;
  });
  createBiquadFilter = vi.fn(() => {
    const filter = {
      type: 'lowpass',
      frequency: { setValueAtTime: vi.fn() },
      Q: { value: 1 },
      connect: vi.fn(),
    };
    this.filters.push(filter);
    return filter;
  });
}

describe('booklistSfx', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('defaults to enabled at 60% volume when nothing is stored', async () => {
    const sfx = await importFresh();
    expect(sfx.getSettings()).toEqual({ enabled: true, volume: 0.6 });
  });

  it('reads stored settings and clamps out-of-range volume', async () => {
    localStorage.setItem('readest:booklist-sfx', JSON.stringify({ enabled: false, volume: 5 }));
    const sfx = await importFresh();
    expect(sfx.getSettings()).toEqual({ enabled: false, volume: 1 });
  });

  it('falls back to defaults on malformed storage', async () => {
    localStorage.setItem('readest:booklist-sfx', '{oops');
    const sfx = await importFresh();
    expect(sfx.getSettings()).toEqual({ enabled: true, volume: 0.6 });
  });

  it('persists enabled and volume changes and clamps the setter', async () => {
    const sfx = await importFresh();
    sfx.setVolume(0.25);
    sfx.setEnabled(false);
    expect(JSON.parse(localStorage.getItem('readest:booklist-sfx')!)).toEqual({
      enabled: false,
      volume: 0.25,
    });
    expect(sfx.getSettings()).toEqual({ enabled: false, volume: 0.25 });
    sfx.setVolume(2);
    expect(sfx.getSettings().volume).toBe(1);
  });

  it('play methods are safe no-ops without an AudioContext', async () => {
    const sfx = await importFresh();
    expect(() => {
      sfx.unlock();
      sfx.playTick(0.8);
      sfx.playSnap();
      sfx.playFlip();
    }).not.toThrow();
  });

  it('does not create an AudioContext while disabled', async () => {
    const ctor = vi.fn();
    const win = window as unknown as { AudioContext?: unknown };
    const previous = win.AudioContext;
    win.AudioContext = ctor;
    try {
      const sfx = await importFresh();
      sfx.setEnabled(false);
      sfx.unlock();
      expect(ctor).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete win.AudioContext;
      else win.AudioContext = previous;
    }
  });

  it('preloads both clips without creating an AudioContext', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(String(input).includes('slow') ? 100 : 200),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const ctor = vi.fn();
    const win = window as unknown as { AudioContext?: unknown };
    const previous = win.AudioContext;
    win.AudioContext = ctor;
    try {
      const sfx = await importFresh();
      sfx.preload();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(ctor).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete win.AudioContext;
      else win.AudioContext = previous;
    }
  });

  it('does not retry failed clip loads on every gesture', async () => {
    const fetchMock = vi.fn(
      async () =>
        ({
          ok: false,
          status: 404,
          arrayBuffer: async () => new ArrayBuffer(0),
        }) as Response,
    );
    vi.stubGlobal('fetch', fetchMock);
    const instances: FakeAudioContext[] = [];
    class Ctor extends FakeAudioContext {
      constructor() {
        super();
        instances.push(this);
      }
    }
    const win = window as unknown as { AudioContext?: unknown };
    const previous = win.AudioContext;
    win.AudioContext = Ctor;
    try {
      const sfx = await importFresh();
      sfx.unlock();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 20));

      sfx.unlock();
      sfx.unlock();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(() => sfx.playFlip()).not.toThrow();
      expect(instances[0]?.sources).toHaveLength(0);
    } finally {
      if (previous === undefined) delete win.AudioContext;
      else win.AudioContext = previous;
    }
  });

  it('retries a failed decode once after explicit re-enable with a fresh buffer', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(String(input).includes('slow') ? 100 : 200),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const instances: FakeAudioContext[] = [];
    let slowDecodeAttempts = 0;
    class Ctor extends FakeAudioContext {
      constructor() {
        super();
        this.decodeAudioData = vi.fn(async (data: ArrayBuffer) => {
          if (data.byteLength === 100) {
            slowDecodeAttempts++;
            if (slowDecodeAttempts === 1) throw new Error('bad decode');
            return this.slowBuffer;
          }
          return this.fastBuffer;
        });
        instances.push(this);
      }
    }
    const win = window as unknown as { AudioContext?: unknown };
    const previous = win.AudioContext;
    win.AudioContext = Ctor;
    try {
      const sfx = await importFresh();
      sfx.unlock();
      await vi.waitFor(() => expect(instances[0]?.decodeAudioData).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 10));
      sfx.playFlip();
      expect(instances[0]?.sources).toHaveLength(0);

      sfx.setEnabled(false);
      sfx.setEnabled(true);
      sfx.playFlip();
      await vi.waitFor(() => expect(slowDecodeAttempts).toBe(2));
      await vi.waitFor(() => expect(instances[0]?.sources).toHaveLength(1));
      expect(instances[0]?.sources[0]?.buffer).toBe(instances[0]?.slowBuffer);
    } finally {
      if (previous === undefined) delete win.AudioContext;
      else win.AudioContext = previous;
    }
  });

  it('plays only the pending flip when flip and settle were both queued', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(String(input).includes('slow') ? 100 : 200),
    }));
    vi.stubGlobal('fetch', fetchMock);
    let releaseDecode = () => {};
    const decodeGate = new Promise<void>((resolve) => {
      releaseDecode = resolve;
    });
    const instances: FakeAudioContext[] = [];
    class Ctor extends FakeAudioContext {
      constructor() {
        super();
        this.decodeAudioData = vi.fn(async (data: ArrayBuffer) => {
          await decodeGate;
          return data.byteLength === 100 ? this.slowBuffer : this.fastBuffer;
        });
        instances.push(this);
      }
    }
    const win = window as unknown as { AudioContext?: unknown };
    const previous = win.AudioContext;
    win.AudioContext = Ctor;
    try {
      const sfx = await importFresh();
      sfx.unlock();
      sfx.playFlip();
      sfx.playSnap();
      await vi.waitFor(() => expect(instances[0]?.decodeAudioData).toHaveBeenCalledTimes(2));
      releaseDecode();

      await vi.waitFor(() => expect(instances[0]?.sources).toHaveLength(1));
      expect(instances[0]?.sources[0]?.buffer).toBe(instances[0]?.slowBuffer);
      expect(instances[0]?.filters).toHaveLength(0);
    } finally {
      if (previous === undefined) delete win.AudioContext;
      else win.AudioContext = previous;
    }
  });

  it('plays one fast riffle for long jumps, even when queued before decode finishes', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(String(input).includes('slow') ? 100 : 200),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const instances: FakeAudioContext[] = [];
    class Ctor extends FakeAudioContext {
      constructor() {
        super();
        instances.push(this);
      }
    }
    const win = window as unknown as { AudioContext?: unknown };
    const previous = win.AudioContext;
    win.AudioContext = Ctor;
    try {
      const sfx = await importFresh();
      sfx.unlock();
      sfx.playFastFlip();
      await vi.waitFor(() => expect(instances[0]?.sources).toHaveLength(1));
      expect(instances[0]?.sources[0]?.buffer).toBe(instances[0]?.fastBuffer);
      expect(instances[0]?.sources[0]?.start).toHaveBeenCalledWith(
        0,
        expect.any(Number),
        expect.any(Number),
      );
      expect(() => sfx.playFastFlip()).not.toThrow();
      expect(instances[0]?.sources).toHaveLength(2);
    } finally {
      if (previous === undefined) delete win.AudioContext;
      else win.AudioContext = previous;
    }
  });

  it('decodes the slow/fast clips and uses them for flip, tick, and settle', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return {
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(url.includes('slow') ? 100 : 200),
      } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    const instances: FakeAudioContext[] = [];
    class Ctor extends FakeAudioContext {
      constructor() {
        super();
        instances.push(this);
      }
    }
    const win = window as unknown as { AudioContext?: unknown };
    const previous = win.AudioContext;
    win.AudioContext = Ctor;
    try {
      const sfx = await importFresh();
      sfx.unlock();
      sfx.playFlip();
      await vi.waitFor(() => expect(instances[0]?.sources.length).toBe(1));

      const ctx = instances[0]!;
      expect(fetchMock).toHaveBeenCalledWith('/assets/book-page-flip-slow.mp3');
      expect(fetchMock).toHaveBeenCalledWith('/assets/book-page-flip-fast.mp3');
      expect(ctx.sources[0]!.buffer).toBe(ctx.slowBuffer);
      expect(ctx.sources[0]!.start).toHaveBeenCalled();

      sfx.playTick(0.8);
      sfx.playSnap();
      expect(ctx.sources[1]!.buffer).toBe(ctx.fastBuffer);
      expect(ctx.sources[1]!.start).toHaveBeenCalledWith(0, expect.any(Number), expect.any(Number));
      expect(ctx.sources[2]!.buffer).toBe(ctx.slowBuffer);
      expect(ctx.filters).toHaveLength(1);
    } finally {
      if (previous === undefined) delete win.AudioContext;
      else win.AudioContext = previous;
    }
  });
});
