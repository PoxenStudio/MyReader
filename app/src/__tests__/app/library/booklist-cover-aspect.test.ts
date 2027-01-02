import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  __resetCoverAspectRatioCacheForTests,
  peekCoverAspectRatio,
  rememberCoverAspectRatio,
} from '@/app/library/components/booklists/bookCoverAspect';

describe('bookCoverAspect cache', () => {
  afterEach(() => {
    __resetCoverAspectRatioCacheForTests();
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('remembers real decoded pixel dimensions instead of rejecting them as ratios', () => {
    expect(rememberCoverAspectRatio('/get/cover/1.jpg', 300, 600)).toBeCloseTo(0.5);
    expect(peekCoverAspectRatio('/get/cover/1.jpg')).toBeCloseTo(0.5);

    expect(rememberCoverAspectRatio('/get/cover/2.jpg', 320, 467)).toBeCloseTo(320 / 467);
    expect(peekCoverAspectRatio('/get/cover/2.jpg')).toBeCloseTo(320 / 467);
  });

  it('rejects invalid dimensions and implausible ratios', () => {
    expect(rememberCoverAspectRatio('/get/cover/1.jpg', 0, 600)).toBeNull();
    expect(rememberCoverAspectRatio('/get/cover/1.jpg', 300, Number.NaN)).toBeNull();
    expect(rememberCoverAspectRatio('/get/cover/1.jpg', -300, 600)).toBeNull();
    expect(rememberCoverAspectRatio('/get/cover/1.jpg', 1000, 100)).toBeNull();
    expect(peekCoverAspectRatio('/get/cover/1.jpg')).toBeNull();
  });

  it('scopes relative cover paths by the active MyBooks host', () => {
    localStorage.setItem('mybooks_host', 'http://a.local/');
    rememberCoverAspectRatio('/get/cover/1.jpg', 300, 600);

    expect(peekCoverAspectRatio('/get/cover/1.jpg')).toBeCloseTo(0.5);
    localStorage.setItem('mybooks_host', 'http://b.local');
    expect(peekCoverAspectRatio('/get/cover/1.jpg')).toBeNull();
  });

  it('debounces persistence and hydrates back from localStorage', () => {
    vi.useFakeTimers();
    rememberCoverAspectRatio('https://cdn.example.com/cover.jpg', 400, 800);
    expect(localStorage.getItem('myreader-booklist-cover-aspects')).toBeNull();

    vi.advanceTimersByTime(400);
    const stored = localStorage.getItem('myreader-booklist-cover-aspects');
    expect(stored).toContain('https://cdn.example.com/cover.jpg');
    expect(stored).toContain('0.5');
  });
});
