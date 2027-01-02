import { beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ tauri: false }));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => platform.tauri,
}));

import { resolveMyBooksCoverUrl } from '@/utils/bookConverter';

describe('resolveMyBooksCoverUrl', () => {
  beforeEach(() => {
    localStorage.clear();
    platform.tauri = false;
  });

  it('returns null for empty paths', () => {
    expect(resolveMyBooksCoverUrl(null)).toBeNull();
    expect(resolveMyBooksCoverUrl('')).toBeNull();
    expect(resolveMyBooksCoverUrl('   ')).toBeNull();
  });

  it('returns absolute URLs unchanged', () => {
    expect(resolveMyBooksCoverUrl('https://cdn.example.com/get/cover/1.jpg')).toBe(
      'https://cdn.example.com/get/cover/1.jpg',
    );
    platform.tauri = true;
    expect(resolveMyBooksCoverUrl('http://cdn.example.com/get/cover/1.jpg')).toBe(
      'http://cdn.example.com/get/cover/1.jpg',
    );
  });

  it('routes relative paths through the local proxy on web with a host param', () => {
    localStorage.setItem('mybooks_host', 'https://books.example.com');
    expect(resolveMyBooksCoverUrl('/get/cover/1.jpg')).toBe(
      '/api/mybooks/cover/get/cover/1.jpg?host=https%3A%2F%2Fbooks.example.com',
    );
    expect(resolveMyBooksCoverUrl('get/cover/2.jpg?t=10')).toBe(
      '/api/mybooks/cover/get/cover/2.jpg?t=10&host=https%3A%2F%2Fbooks.example.com',
    );
  });

  it('builds direct host URLs on Tauri', () => {
    platform.tauri = true;
    localStorage.setItem('mybooks_host', 'http://mybooks.local/');
    expect(resolveMyBooksCoverUrl('/get/cover/1.jpg')).toBe('http://mybooks.local/get/cover/1.jpg');
  });

  it('returns the relative path when no host is configured', () => {
    expect(resolveMyBooksCoverUrl('/get/cover/1.jpg')).toBe('/get/cover/1.jpg');
  });
});
