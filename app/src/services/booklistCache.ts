/**
 * MyReader booklist cache: session memory + IndexedDB.
 *
 * Three cache families keyed by host and user scope:
 * - list tabs (mine / public / liked)
 * - booklist details with a bounded LRU
 * - compact book summaries with a TTL and bounded LRU
 *
 * Cover images are managed separately through the Cache API. Every async API
 * here fails open: persistence errors degrade to the in-memory layer and are
 * never thrown to callers.
 */

import type { MyBooksBook, MyBooksBooklist, MyBooksBooklistCover } from './mybooksService';

export const BOOKLIST_CACHE_SCHEMA_VERSION = 1;
export const BOOKLIST_LIST_TTL_MS = 5 * 60 * 1000;
export const BOOKLIST_SUMMARY_TTL_MS = 24 * 60 * 60 * 1000;
export const BOOKLIST_DETAIL_LRU_LIMIT = 20;
export const BOOKLIST_SUMMARY_LRU_LIMIT = 300;
export const BOOKLIST_SUMMARY_DESCRIPTION_MAX = 280;

export type BooklistTab = 'mine' | 'public' | 'liked';

export interface CachedBooklistList {
  key: string;
  tab: BooklistTab;
  booklists: MyBooksBooklist[];
  total?: number;
  fetchedAt: number;
  schemaVersion: number;
}

export interface CachedBooklistDetail {
  key: string;
  booklistId: number;
  booklist: MyBooksBooklist;
  books: MyBooksBooklistCover[];
  booksTotal: number;
  updateTime: string | null;
  fetchedAt: number;
  schemaVersion: number;
}

export interface CachedBookSummary {
  key: string;
  bookId: number;
  title: string;
  author?: string;
  pubdate?: string;
  publisher?: string;
  isbn?: string;
  description?: string;
  fetchedAt: number;
  schemaVersion: number;
}

export interface BooklistCacheContext {
  host: string;
  userScope: string | null;
}

export interface WriteBooklistDetailInput {
  booklistId: number;
  booklist: MyBooksBooklist;
  books: MyBooksBooklistCover[];
  booksTotal: number;
  updateTime: string | null;
}

export interface BookSummaryInput {
  bookId: number;
  title: string;
  author?: string;
  pubdate?: string;
  publisher?: string;
  isbn?: string;
  description?: string;
}

export type BooklistCacheStoreName = 'lists' | 'details' | 'summaries';

export interface BooklistCachePersistence {
  get<T>(store: BooklistCacheStoreName, key: string): Promise<T | null>;
  put<T>(store: BooklistCacheStoreName, value: T): Promise<void>;
  getAll<T>(store: BooklistCacheStoreName): Promise<T[]>;
  delete(store: BooklistCacheStoreName, key: string): Promise<void>;
}

const DB_NAME = 'myreader-booklists';
const DB_VERSION = 1;
const STORE_NAMES: readonly BooklistCacheStoreName[] = ['lists', 'details', 'summaries'];
const DEFAULT_HOST = 'default';
const HOST_STORAGE_KEY = 'mybooks_host';
const USER_INFO_STORAGE_KEY = 'mybooks_user_info';

const memoryLists = new Map<string, CachedBooklistList>();
const memoryDetails = new Map<string, CachedBooklistDetail>();
const memorySummaries = new Map<string, CachedBookSummary>();
/** True once the first IndexedDB summary table scan has populated memory. */
let summariesStoreHydrated = false;
let summariesStoreGeneration = 0;
let summariesHydration: Promise<void> | null = null;

async function ensureSummariesStoreHydrated(): Promise<void> {
  if (summariesStoreHydrated) return;
  if (summariesHydration) return summariesHydration;
  const generation = summariesStoreGeneration;
  const task = (async () => {
    let storedEntries: CachedBookSummary[];
    try {
      const result = await activePersistence.getAll<CachedBookSummary>('summaries');
      // A failed scan must not mark the store hydrated, or batch reads would
      // stay disabled for the rest of the session.
      if (!Array.isArray(result) || generation !== summariesStoreGeneration) return;
      storedEntries = result;
    } catch {
      return;
    }
    for (const entry of storedEntries) {
      if (
        typeof entry !== 'object' ||
        entry === null ||
        typeof (entry as { key?: unknown }).key !== 'string'
      ) {
        continue;
      }
      const stored = entry as CachedBookSummary;
      const storedKey = stored.key;
      if (!hasCurrentSchema(stored)) {
        memorySummaries.delete(storedKey);
        await safeDelete('summaries', storedKey);
        continue;
      }
      const existing = memorySummaries.get(storedKey);
      if (existing && existing.fetchedAt > stored.fetchedAt) continue;
      memorySummaries.set(storedKey, stored);
    }
    summariesStoreHydrated = true;
  })();
  summariesHydration = task;
  try {
    await task;
  } finally {
    if (summariesHydration === task) summariesHydration = null;
  }
}

// ---- IndexedDB persistence (default) ----

const DB_OPEN_TIMEOUT_MS = 1200;
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);

  const promise = new Promise<IDBDatabase | null>((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }

    let settled = false;
    let openTimeout: ReturnType<typeof setTimeout> | null = null;
    const finish = (db: IDBDatabase | null) => {
      if (settled) {
        // A late success after timeout/blocked must not leak the connection.
        try {
          db?.close();
        } catch {
          // ignore close failure
        }
        return;
      }
      settled = true;
      if (openTimeout !== null) clearTimeout(openTimeout);
      if (db) {
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore close failure
          }
          dbPromise = null;
        };
      }
      resolve(db);
    };
    openTimeout = setTimeout(() => finish(null), DB_OPEN_TIMEOUT_MS);

    request.onupgradeneeded = () => {
      try {
        const db = request.result;
        for (const storeName of STORE_NAMES) {
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName, { keyPath: 'key' });
          }
        }
      } catch {
        // The version-change transaction aborts and request.onerror follows.
      }
    };
    request.onsuccess = () => finish(request.result);
    request.onerror = () => finish(null);
    request.onblocked = () => finish(null);
  });

  dbPromise = promise;
  void promise.then((db) => {
    if (!db && dbPromise === promise) {
      dbPromise = null;
    }
  });
  return promise;
}

async function idbGet<T>(storeName: BooklistCacheStoreName, key: string): Promise<T | null> {
  try {
    const db = await openDatabase();
    if (!db) return null;
    return await new Promise<T | null>((resolve) => {
      let request: IDBRequest;
      try {
        const transaction = db.transaction(storeName, 'readonly');
        transaction.onerror = () => resolve(null);
        transaction.onabort = () => resolve(null);
        request = transaction.objectStore(storeName).get(key);
      } catch {
        resolve(null);
        return;
      }
      request.onsuccess = () => {
        const result = request.result as T | undefined;
        resolve(result ?? null);
      };
      request.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function idbGetAll<T>(storeName: BooklistCacheStoreName): Promise<T[]> {
  try {
    const db = await openDatabase();
    if (!db) return [];
    return await new Promise<T[]>((resolve) => {
      let request: IDBRequest;
      try {
        const transaction = db.transaction(storeName, 'readonly');
        transaction.onerror = () => resolve([]);
        transaction.onabort = () => resolve([]);
        request = transaction.objectStore(storeName).getAll();
      } catch {
        resolve([]);
        return;
      }
      request.onsuccess = () => {
        const result: unknown = request.result;
        resolve(Array.isArray(result) ? (result as T[]) : []);
      };
      request.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

async function idbPut<T>(storeName: BooklistCacheStoreName, value: T): Promise<void> {
  try {
    const db = await openDatabase();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const transaction = db.transaction(storeName, 'readwrite');
        transaction.objectStore(storeName).put(value);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => resolve();
        transaction.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // swallow persistence failures
  }
}

async function idbDelete(storeName: BooklistCacheStoreName, key: string): Promise<void> {
  try {
    const db = await openDatabase();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const transaction = db.transaction(storeName, 'readwrite');
        transaction.objectStore(storeName).delete(key);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => resolve();
        transaction.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // swallow persistence failures
  }
}

const defaultPersistence: BooklistCachePersistence = {
  get: idbGet,
  put: idbPut,
  getAll: idbGetAll,
  delete: idbDelete,
};

let activePersistence: BooklistCachePersistence = defaultPersistence;

export function setBooklistCachePersistenceForTests(
  persistence: BooklistCachePersistence | null,
): void {
  activePersistence = persistence ?? defaultPersistence;
  clearBooklistMemoryCache();
}

async function safeGet<T>(store: BooklistCacheStoreName, key: string): Promise<T | null> {
  try {
    const result = await activePersistence.get<T>(store, key);
    return result ?? null;
  } catch {
    return null;
  }
}

async function safePut<T>(store: BooklistCacheStoreName, value: T): Promise<void> {
  try {
    await activePersistence.put(store, value);
  } catch {
    // Memory layer has already been updated.
  }
}

async function safeGetAll<T>(store: BooklistCacheStoreName): Promise<T[]> {
  try {
    const result = await activePersistence.getAll<T>(store);
    return Array.isArray(result) ? result : [];
  } catch {
    return [];
  }
}

async function safeDelete(store: BooklistCacheStoreName, key: string): Promise<void> {
  try {
    await activePersistence.delete(store, key);
  } catch {
    // ignore
  }
}

// ---- Shared helpers ----

function hasCurrentSchema(entry: unknown): entry is { schemaVersion: number } {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    (entry as { schemaVersion?: unknown }).schemaVersion === BOOKLIST_CACHE_SCHEMA_VERSION
  );
}

function normalizeHost(raw: string | null): string {
  if (!raw) return DEFAULT_HOST;
  const host = raw.trim().replace(/\/+$/, '');
  return host || DEFAULT_HOST;
}

function readUserScope(): string | null {
  try {
    const raw = localStorage.getItem(USER_INFO_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const info = parsed as { id?: unknown; is_login?: unknown; is_guest?: unknown };
    if (info.is_login !== true || info.is_guest === true) return null;
    const id = info.id;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
    return `user:${id}`;
  } catch {
    return null;
  }
}

export function getBooklistCacheContext(): BooklistCacheContext {
  if (typeof window === 'undefined') {
    return { host: DEFAULT_HOST, userScope: null };
  }
  let host = DEFAULT_HOST;
  try {
    host = normalizeHost(localStorage.getItem(HOST_STORAGE_KEY));
  } catch {
    host = DEFAULT_HOST;
  }
  return { host, userScope: readUserScope() };
}

function isPublicScopeKey(key: string): boolean {
  return key.split('|')[1] === 'public';
}

function pruneMemoryMap<T extends { key: string }>(map: Map<string, T>, keepPublic: boolean): void {
  if (!keepPublic) {
    map.clear();
    return;
  }
  for (const key of [...map.keys()]) {
    if (!isPublicScopeKey(key)) {
      map.delete(key);
    }
  }
}

export function clearBooklistMemoryCache(options?: { keepPublic?: boolean }): void {
  const keepPublic = options?.keepPublic === true;
  pruneMemoryMap(memoryLists, keepPublic);
  pruneMemoryMap(memoryDetails, keepPublic);
  pruneMemoryMap(memorySummaries, keepPublic);
  summariesStoreGeneration += 1;
  summariesStoreHydrated = false;
  summariesHydration = null;
}

function buildKey(host: string, scope: string, suffix: string): string {
  return `${host}|${scope}|${suffix}`;
}

function listCacheKey(host: string, scope: string, tab: BooklistTab): string {
  return buildKey(host, scope, `list:${tab}`);
}

function detailCacheKey(host: string, scope: string, booklistId: number): string {
  return buildKey(host, scope, `booklist:${booklistId}`);
}

function summaryCacheKey(host: string, scope: string, bookId: number): string {
  return buildKey(host, scope, `book:${bookId}`);
}

function resolveListScope(
  tab: BooklistTab,
  context: BooklistCacheContext,
  hasExplicitContext: boolean,
): string | null {
  // Public tab responses are viewer-filtered by the server (private books in
  // a public list are hidden per reader), so they must be scoped by viewer
  // rather than shared across accounts. Signed-out guests share `public`.
  if (tab === 'public') return resolveSharedScope(context, hasExplicitContext);
  return context.userScope ?? null;
}

/**
 * A real session token exists but the reader id has not been resolved yet
 * (login -> resetCurrentUserId -> whoami). In that window private data must
 * never fall back to the shared `public` scope.
 */
function isIdentityPending(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (readUserScope() !== null) return false;
    if (localStorage.getItem('mybooks_is_guest') === 'true') return false;
    const token = localStorage.getItem('token');
    return typeof token === 'string' && token.length > 0 && token !== 'guest';
  } catch {
    return false;
  }
}

function resolveSharedScope(
  context: BooklistCacheContext,
  hasExplicitContext: boolean,
): string | null {
  if (context.userScope) return context.userScope;
  if (!hasExplicitContext && isIdentityPending()) return null;
  return 'public';
}

/** Public-scope detail entries must only ever contain public booklists. */
function isAllowedDetailForScope(scope: string, booklist: MyBooksBooklist | undefined): boolean {
  if (scope !== 'public') return true;
  return booklist?.is_public === true;
}

// ---- LRU ----

interface LruEntry {
  key: string;
  fetchedAt: number;
}

function getFetchedAt(entry: unknown): number {
  if (typeof entry === 'object' && entry !== null) {
    const value = (entry as { fetchedAt?: unknown }).fetchedAt;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return 0;
}

async function enforceLruLimit<T extends LruEntry>(
  store: BooklistCacheStoreName,
  memory: Map<string, T>,
  limit: number,
): Promise<void> {
  try {
    const stored = await safeGetAll<LruEntry>(store);
    const valid = stored.filter(
      (entry): entry is LruEntry =>
        typeof entry === 'object' && entry !== null && typeof entry.key === 'string',
    );
    if (valid.length > limit) {
      const sorted = [...valid].sort((a, b) => getFetchedAt(a) - getFetchedAt(b));
      const excessCount = valid.length - limit;
      for (const entry of sorted.slice(0, excessCount)) {
        memory.delete(entry.key);
        await safeDelete(store, entry.key);
      }
    }
  } catch {
    // Ignore; the memory pass below still bounds the in-memory layer.
  }

  if (memory.size > limit) {
    const sorted = [...memory.values()].sort((a, b) => getFetchedAt(a) - getFetchedAt(b));
    const excessCount = memory.size - limit;
    for (const entry of sorted.slice(0, excessCount)) {
      memory.delete(entry.key);
    }
  }
}

function pruneMemoryMapToLimit<T extends LruEntry>(memory: Map<string, T>, limit: number): void {
  if (memory.size <= limit) return;
  const sorted = [...memory.values()].sort((a, b) => getFetchedAt(a) - getFetchedAt(b));
  for (const entry of sorted.slice(0, memory.size - limit)) {
    memory.delete(entry.key);
  }
}

let detailWritesSincePrune = 0;
let summaryWritesSincePrune = 0;

// ---- Booklist list tab cache ----

const LIST_MIRROR_PREFIX = 'myreader:booklist-list-cache:v1:';
const LIST_MIRROR_MAX_CHARS = 512 * 1024;

function canUseListMirror(): boolean {
  // Custom persistence is a test seam; the sync mirror belongs to the real
  // browser storage stack only.
  return activePersistence === defaultPersistence;
}

function listMirrorKey(key: string): string {
  return `${LIST_MIRROR_PREFIX}${key}`;
}

function stripBooklistForMirror(booklist: MyBooksBooklist): MyBooksBooklist {
  const copy: MyBooksBooklist = { ...booklist };
  delete copy.books;
  if (Array.isArray(copy.cover_books)) {
    copy.cover_books = copy.cover_books.slice(0, 4);
  }
  return copy;
}

/**
 * Synchronous localStorage mirror of the list tabs. IndexedDB remains the
 * durable store; this layer lets a cold mount (return from the reader, page
 * reload, app restart) paint cached booklists on the very first frame instead
 * of flashing a spinner while the async IDB read resolves.
 */
function readBooklistListMirror(key: string, tab: BooklistTab): CachedBooklistList | null {
  if (!canUseListMirror() || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(listMirrorKey(key));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('invalid mirror entry');
    }
    const entry = parsed as Partial<CachedBooklistList>;
    if (
      entry.key !== key ||
      entry.tab !== tab ||
      entry.schemaVersion !== BOOKLIST_CACHE_SCHEMA_VERSION ||
      typeof entry.fetchedAt !== 'number' ||
      !Number.isFinite(entry.fetchedAt) ||
      !Array.isArray(entry.booklists)
    ) {
      throw new Error('invalid mirror entry');
    }
    return entry as CachedBooklistList;
  } catch {
    try {
      window.localStorage.removeItem(listMirrorKey(key));
    } catch {
      // ignore
    }
    return null;
  }
}

function writeBooklistListMirror(entry: CachedBooklistList): void {
  if (!canUseListMirror() || typeof window === 'undefined') return;
  try {
    const mirrorEntry: CachedBooklistList = {
      ...entry,
      booklists: entry.booklists.map(stripBooklistForMirror),
    };
    const serialized = JSON.stringify(mirrorEntry);
    const mirrorKey = listMirrorKey(entry.key);
    if (serialized.length > LIST_MIRROR_MAX_CHARS) {
      window.localStorage.removeItem(mirrorKey);
      return;
    }
    window.localStorage.setItem(mirrorKey, serialized);
  } catch {
    // Quota / private-mode failures fall back to memory + IndexedDB. Drop any
    // older mirror entry so it cannot shadow the fresher IndexedDB copy.
    try {
      window.localStorage.removeItem(listMirrorKey(entry.key));
    } catch {
      // ignore
    }
  }
}

function removeBooklistListMirror(key: string): void {
  if (!canUseListMirror() || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(listMirrorKey(key));
  } catch {
    // ignore
  }
}

export function peekBooklistListCache(
  tab: BooklistTab,
  context?: BooklistCacheContext,
): CachedBooklistList | null {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveListScope(tab, resolved, hasExplicit);
    if (!scope) return null;
    const key = listCacheKey(resolved.host, scope, tab);
    const entry = memoryLists.get(key);
    if (!entry) {
      const mirror = readBooklistListMirror(key, tab);
      if (!mirror) return null;
      memoryLists.set(key, mirror);
      return mirror;
    }
    if (!hasCurrentSchema(entry)) {
      memoryLists.delete(key);
      removeBooklistListMirror(key);
      void safeDelete('lists', key);
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

export async function readBooklistListCache(
  tab: BooklistTab,
  context?: BooklistCacheContext,
): Promise<CachedBooklistList | null> {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveListScope(tab, resolved, hasExplicit);
    if (!scope) return null;
    const key = listCacheKey(resolved.host, scope, tab);

    const memoryEntry = memoryLists.get(key);
    if (memoryEntry) {
      if (hasCurrentSchema(memoryEntry)) return memoryEntry;
      memoryLists.delete(key);
      removeBooklistListMirror(key);
      await safeDelete('lists', key);
      return null;
    }

    const mirrorEntry = readBooklistListMirror(key, tab);
    if (mirrorEntry) {
      memoryLists.set(key, mirrorEntry);
      return mirrorEntry;
    }

    const stored = await safeGet<CachedBooklistList>('lists', key);
    if (!stored) return null;
    if (!hasCurrentSchema(stored)) {
      await safeDelete('lists', key);
      removeBooklistListMirror(key);
      return null;
    }
    memoryLists.set(key, stored);
    writeBooklistListMirror(stored);
    return stored;
  } catch {
    return null;
  }
}

export async function writeBooklistListCache(
  tab: BooklistTab,
  booklists: MyBooksBooklist[],
  total: number,
  context?: BooklistCacheContext,
): Promise<void> {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveListScope(tab, resolved, hasExplicit);
    if (!scope) return;
    const key = listCacheKey(resolved.host, scope, tab);
    const entry: CachedBooklistList = {
      key,
      tab,
      booklists: [...booklists],
      total,
      fetchedAt: Date.now(),
      schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION,
    };
    memoryLists.set(key, entry);
    writeBooklistListMirror(entry);
    await safePut('lists', entry);
  } catch {
    // never throw
  }
}

export function isBooklistListCacheFresh(
  entry: CachedBooklistList,
  now: number = Date.now(),
): boolean {
  if (!hasCurrentSchema(entry)) return false;
  return now - entry.fetchedAt < BOOKLIST_LIST_TTL_MS;
}

// ---- Booklist detail cache ----

function cloneDetailEntry(entry: CachedBooklistDetail): CachedBooklistDetail {
  return {
    ...entry,
    books: Array.isArray(entry.books) ? [...entry.books] : [],
  };
}

export function peekBooklistDetailCache(
  booklistId: number,
  context?: BooklistCacheContext,
): CachedBooklistDetail | null {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveSharedScope(resolved, hasExplicit);
    if (!scope) return null;
    const key = detailCacheKey(resolved.host, scope, booklistId);
    const entry = memoryDetails.get(key);
    if (!entry) return null;
    if (!hasCurrentSchema(entry) || !isAllowedDetailForScope(scope, entry.booklist)) {
      memoryDetails.delete(key);
      void safeDelete('details', key);
      return null;
    }
    return cloneDetailEntry(entry);
  } catch {
    return null;
  }
}

export async function readBooklistDetailCache(
  booklistId: number,
  context?: BooklistCacheContext,
): Promise<CachedBooklistDetail | null> {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveSharedScope(resolved, hasExplicit);
    if (!scope) return null;
    const key = detailCacheKey(resolved.host, scope, booklistId);

    const memoryEntry = memoryDetails.get(key);
    if (memoryEntry) {
      if (hasCurrentSchema(memoryEntry) && isAllowedDetailForScope(scope, memoryEntry.booklist)) {
        return memoryEntry;
      }
      memoryDetails.delete(key);
      await safeDelete('details', key);
      return null;
    }

    const stored = await safeGet<CachedBooklistDetail>('details', key);
    if (!stored) return null;
    if (!hasCurrentSchema(stored) || !isAllowedDetailForScope(scope, stored.booklist)) {
      await safeDelete('details', key);
      return null;
    }
    const entry = cloneDetailEntry(stored);
    memoryDetails.set(key, entry);
    return entry;
  } catch {
    return null;
  }
}

export async function writeBooklistDetailCache(
  input: WriteBooklistDetailInput,
  context?: BooklistCacheContext,
  options?: { persist?: boolean },
): Promise<void> {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveSharedScope(resolved, hasExplicit);
    if (!scope) return;
    if (!isAllowedDetailForScope(scope, input.booklist)) return;
    const key = detailCacheKey(resolved.host, scope, input.booklistId);
    const entry: CachedBooklistDetail = {
      key,
      booklistId: input.booklistId,
      booklist: input.booklist,
      books: Array.isArray(input.books) ? [...input.books] : [],
      booksTotal: input.booksTotal,
      updateTime: input.updateTime,
      fetchedAt: Date.now(),
      schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION,
    };
    memoryDetails.set(key, entry);
    const persist = options?.persist !== false;
    if (persist) {
      await safePut('details', entry);
      const shouldPrunePersisted =
        memoryDetails.size > BOOKLIST_DETAIL_LRU_LIMIT || ++detailWritesSincePrune >= 8;
      if (shouldPrunePersisted) {
        detailWritesSincePrune = 0;
        await enforceLruLimit('details', memoryDetails, BOOKLIST_DETAIL_LRU_LIMIT);
        return;
      }
    }
    pruneMemoryMapToLimit(memoryDetails, BOOKLIST_DETAIL_LRU_LIMIT);
  } catch {
    // never throw
  }
}

export async function deleteBooklistDetailCache(
  booklistId: number,
  context?: BooklistCacheContext,
): Promise<void> {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveSharedScope(resolved, hasExplicit);
    if (!scope) return;
    const key = detailCacheKey(resolved.host, scope, booklistId);
    memoryDetails.delete(key);
    await safeDelete('details', key);
  } catch {
    // never throw
  }
}

// ---- Book detail summary cache ----

const SUMMARY_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

function decodeSummaryEntities(text: string): string {
  return text.replace(
    /&(?:nbsp|amp|lt|gt|quot|#39);/g,
    (match) => SUMMARY_ENTITIES[match] ?? match,
  );
}

function htmlToPlainText(html: string): string {
  const withoutTags = html.replace(/<[^>]*>/g, ' ');
  return decodeSummaryEntities(withoutTags).replace(/\s+/g, ' ').trim();
}

export function summarizeMyBooksBook(
  detail: Pick<
    MyBooksBook,
    'id' | 'title' | 'author' | 'pubdate' | 'publisher' | 'isbn' | 'comments'
  >,
): BookSummaryInput {
  const summary: BookSummaryInput = {
    bookId: detail.id,
    title: typeof detail.title === 'string' ? detail.title : '',
  };

  const author = typeof detail.author === 'string' ? detail.author : '';
  if (author.trim() !== '') summary.author = author;
  const pubdate = typeof detail.pubdate === 'string' ? detail.pubdate : '';
  if (pubdate.trim() !== '') summary.pubdate = pubdate;
  const publisher = typeof detail.publisher === 'string' ? detail.publisher : '';
  if (publisher.trim() !== '') summary.publisher = publisher;
  const isbn = typeof detail.isbn === 'string' ? detail.isbn : '';
  if (isbn.trim() !== '') summary.isbn = isbn;

  if (typeof detail.comments === 'string' && detail.comments.trim() !== '') {
    const text = htmlToPlainText(detail.comments);
    if (text) {
      summary.description =
        text.length > BOOKLIST_SUMMARY_DESCRIPTION_MAX
          ? text.slice(0, BOOKLIST_SUMMARY_DESCRIPTION_MAX).trimEnd()
          : text;
    }
  }

  return summary;
}

export function isBookSummaryCacheFresh(
  entry: CachedBookSummary,
  now: number = Date.now(),
): boolean {
  if (!hasCurrentSchema(entry)) return false;
  return now - entry.fetchedAt < BOOKLIST_SUMMARY_TTL_MS;
}

export function peekBookSummaryCache(
  bookId: number,
  context?: BooklistCacheContext,
): CachedBookSummary | null {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveSharedScope(resolved, hasExplicit);
    if (!scope) return null;
    const key = summaryCacheKey(resolved.host, scope, bookId);
    const entry = memorySummaries.get(key);
    if (!entry) return null;
    if (!hasCurrentSchema(entry)) {
      memorySummaries.delete(key);
      void safeDelete('summaries', key);
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

export async function readBookSummaryCache(
  bookId: number,
  options?: { context?: BooklistCacheContext; ignoreTtl?: boolean },
): Promise<CachedBookSummary | null> {
  try {
    const hasExplicit = options?.context !== undefined;
    const resolved = options?.context ?? getBooklistCacheContext();
    const ignoreTtl = options?.ignoreTtl === true;
    const scope = resolveSharedScope(resolved, hasExplicit);
    if (!scope) return null;
    const key = summaryCacheKey(resolved.host, scope, bookId);

    const memoryEntry = memorySummaries.get(key);
    if (memoryEntry) {
      if (!hasCurrentSchema(memoryEntry)) {
        memorySummaries.delete(key);
        await safeDelete('summaries', key);
        return null;
      }
      if (ignoreTtl || isBookSummaryCacheFresh(memoryEntry)) {
        return memoryEntry;
      }
    }

    const stored = await safeGet<CachedBookSummary>('summaries', key);
    if (!stored) return null;
    if (!hasCurrentSchema(stored)) {
      memorySummaries.delete(key);
      await safeDelete('summaries', key);
      return null;
    }
    if (!ignoreTtl && !isBookSummaryCacheFresh(stored)) {
      return null;
    }
    memorySummaries.set(key, stored);
    return stored;
  } catch {
    return null;
  }
}

export async function readBookSummaryCaches(
  bookIds: readonly number[],
  options?: { context?: BooklistCacheContext; ignoreTtl?: boolean },
): Promise<Map<number, CachedBookSummary>> {
  const result = new Map<number, CachedBookSummary>();
  try {
    if (bookIds.length === 0) return result;
    const hasExplicit = options?.context !== undefined;
    const resolved = options?.context ?? getBooklistCacheContext();
    const ignoreTtl = options?.ignoreTtl === true;
    const scope = resolveSharedScope(resolved, hasExplicit);
    if (!scope) return result;
    const now = Date.now();
    const uniqueIds = [...new Set(bookIds)];
    const keysById = new Map<number, string>();
    const found = new Map<number, CachedBookSummary>();
    const pendingIds: number[] = [];

    for (const bookId of uniqueIds) {
      const key = summaryCacheKey(resolved.host, scope, bookId);
      keysById.set(bookId, key);
      const memoryEntry = memorySummaries.get(key);
      if (memoryEntry) {
        if (!hasCurrentSchema(memoryEntry)) {
          memorySummaries.delete(key);
          await safeDelete('summaries', key);
          continue;
        }
        if (ignoreTtl || isBookSummaryCacheFresh(memoryEntry, now)) {
          found.set(bookId, memoryEntry);
          continue;
        }
      }
      pendingIds.push(bookId);
    }

    if (pendingIds.length > 0) {
      await ensureSummariesStoreHydrated();
      for (const bookId of pendingIds) {
        const key = keysById.get(bookId);
        if (!key) continue;
        const stored = memorySummaries.get(key);
        if (!stored) continue;
        if (!ignoreTtl && !isBookSummaryCacheFresh(stored, now)) {
          continue;
        }
        found.set(bookId, stored);
      }
    }

    for (const bookId of uniqueIds) {
      const entry = found.get(bookId);
      if (entry) result.set(bookId, entry);
    }
  } catch {
    // never throw
  }
  return result;
}

export async function writeBookSummaryCache(
  input: BookSummaryInput,
  context?: BooklistCacheContext,
): Promise<void> {
  try {
    const hasExplicit = context !== undefined;
    const resolved = context ?? getBooklistCacheContext();
    const scope = resolveSharedScope(resolved, hasExplicit);
    if (!scope) return;
    const key = summaryCacheKey(resolved.host, scope, input.bookId);
    const entry: CachedBookSummary = {
      key,
      bookId: input.bookId,
      title: input.title,
      ...(input.author !== undefined ? { author: input.author } : {}),
      ...(input.pubdate !== undefined ? { pubdate: input.pubdate } : {}),
      ...(input.publisher !== undefined ? { publisher: input.publisher } : {}),
      ...(input.isbn !== undefined ? { isbn: input.isbn } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      fetchedAt: Date.now(),
      schemaVersion: BOOKLIST_CACHE_SCHEMA_VERSION,
    };
    memorySummaries.set(key, entry);
    await safePut('summaries', entry);
    const shouldPrunePersisted =
      memorySummaries.size > BOOKLIST_SUMMARY_LRU_LIMIT || ++summaryWritesSincePrune >= 16;
    if (shouldPrunePersisted) {
      summaryWritesSincePrune = 0;
      await enforceLruLimit('summaries', memorySummaries, BOOKLIST_SUMMARY_LRU_LIMIT);
    } else {
      pruneMemoryMapToLimit(memorySummaries, BOOKLIST_SUMMARY_LRU_LIMIT);
    }
  } catch {
    // never throw
  }
}
