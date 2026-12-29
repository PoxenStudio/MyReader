import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const importFresh = async () => {
  vi.resetModules();
  const mod = await import('@/services/booklistSfx');
  return mod.booklistSfx;
};

describe('booklistSfx', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
});
