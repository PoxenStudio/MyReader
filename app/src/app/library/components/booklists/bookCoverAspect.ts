/**
 * Session + localStorage cache of measured cover aspect ratios (width / height).
 *
 * The 3D flow shelf sizes each book face from its real cover ratio. Remembering
 * the ratio avoids a layout jump when a cover remounts or the app restarts, and
 * also lets the shelf reserve the right box before the browser finishes
 * decoding the image.
 */

const STORAGE_KEY = 'myreader-booklist-cover-aspects';
const MAX_ENTRIES = 400;
const PERSIST_DELAY_MS = 400;

const memory = new Map<string, number>();
let hydrated = false;
let persistTimer: number | null = null;
let flushBound = false;

function normalizeKey(key: string | null | undefined): string {
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!trimmed) return '';
  // Relative cover paths (/get/cover/42.jpg) are only unique per MyBooks
  // host, so include the active host in the cache key.
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (typeof window === 'undefined') return trimmed;
  try {
    const host = (window.localStorage.getItem('mybooks_host') ?? '').trim().replace(/\/+$/, '');
    return `${host}|${trimmed}`;
  } catch {
    return trimmed;
  }
}

function isUsableRatio(ratio: unknown): ratio is number {
  return typeof ratio === 'number' && Number.isFinite(ratio) && ratio > 0.2 && ratio < 5;
}

function isUsableDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  if (typeof window === 'undefined') return;
  if (!flushBound) {
    flushBound = true;
    window.addEventListener('pagehide', flushPersist);
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [key, ratio] = entry;
      if (typeof key !== 'string' || !key || !isUsableRatio(ratio)) continue;
      if (memory.size >= MAX_ENTRIES && !memory.has(key)) continue;
      memory.set(key, ratio);
    }
  } catch {
    // Corrupt or unavailable storage must never break cover rendering.
  }
}

function persist(): void {
  if (typeof window === 'undefined') return;
  try {
    const entries = [...memory.entries()].slice(-MAX_ENTRIES);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Quota / private-mode failures fall back to the in-memory map.
  }
}

function flushPersist(): void {
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  persist();
}

// Batch localStorage serialization: a grid of covers loads many images at
// once, and writing the whole ratio map per image janks the main thread.
function schedulePersist(): void {
  if (typeof window === 'undefined' || persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    persist();
  }, PERSIST_DELAY_MS);
}

export function peekCoverAspectRatio(key: string | null | undefined): number | null {
  hydrate();
  const normalized = normalizeKey(key);
  if (!normalized) return null;
  return memory.get(normalized) ?? null;
}

export function rememberCoverAspectRatio(
  key: string | null | undefined,
  width: number,
  height: number,
): number | null {
  hydrate();
  const normalized = normalizeKey(key);
  if (!normalized || !isUsableDimension(width) || !isUsableDimension(height)) return null;
  const ratio = width / height;
  if (!isUsableRatio(ratio)) return null;
  const existing = memory.get(normalized);
  if (existing !== undefined && Math.abs(existing - ratio) < 0.0005) return existing;
  memory.delete(normalized);
  memory.set(normalized, ratio);
  while (memory.size > MAX_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
  schedulePersist();
  return ratio;
}

/** Test helper: drop only this localStorage key before re-hydrating. */
export function __resetCoverAspectRatioCacheForTests(): void {
  memory.clear();
  hydrated = false;
  if (persistTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(persistTimer);
  }
  persistTimer = null;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
