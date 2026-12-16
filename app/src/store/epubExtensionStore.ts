import { create } from 'zustand';
import { BookDoc } from '@/libs/document';
import { BookNote } from '@/types/book';
import {
  EpubAnnotationMeta,
  EpubBottle,
  EpubExtension,
  EpubProfile,
  loadExtension,
  resolveAvatarUrl,
  resolveExtensionPath,
} from '@/services/epubExtension';

export type EpubExtensionStatus = 'idle' | 'loading' | 'ready' | 'missing' | 'error';

export interface EpubExtensionEntry {
  status: EpubExtensionStatus;
  extension?: EpubExtension;
  profileById: Map<string, EpubProfile>;
  annotationById: Map<string, EpubAnnotationMeta>;
  bottles: EpubBottle[];
  sectionNotes: Map<string, BookNote[]>;
  avatarUrls: Map<string, string>;
}

const createEntry = (status: EpubExtensionStatus): EpubExtensionEntry => ({
  status,
  profileById: new Map(),
  annotationById: new Map(),
  bottles: [],
  sectionNotes: new Map(),
  avatarUrls: new Map(),
});

interface EpubExtensionState {
  entries: Record<string, EpubExtensionEntry>;
  ensureLoaded: (bookHash: string, bookDoc: BookDoc) => Promise<EpubExtensionEntry>;
  setSectionNotes: (bookHash: string, sectionHref: string, notes: BookNote[]) => void;
  ensureAvatarUrl: (bookHash: string, bookDoc: BookDoc, avatarPath: string) => Promise<string>;
  disposeBook: (bookHash: string) => void;
  reset: () => void;
}

const loadPromises = new Map<string, Promise<EpubExtensionEntry>>();
const avatarPromises = new Map<string, Promise<string>>();

const revokeEntryAvatars = (entry: EpubExtensionEntry) => {
  for (const url of entry.avatarUrls.values()) {
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
};

export const useEpubExtensionStore = create<EpubExtensionState>((set, get) => ({
  entries: {},

  ensureLoaded: async (bookHash, bookDoc) => {
    const existing = get().entries[bookHash];
    if (existing && existing.status !== 'idle' && existing.status !== 'loading') {
      return existing;
    }
    const inflight = loadPromises.get(bookHash);
    if (inflight) return inflight;
    set((state) => ({
      entries: {
        ...state.entries,
        [bookHash]: createEntry('loading'),
      },
    }));
    const promise = (async () => {
      let entry: EpubExtensionEntry;
      try {
        const extension = await loadExtension(bookDoc, bookHash);
        if (!extension) {
          entry = createEntry('missing');
        } else {
          const profileById = new Map(
            (extension.social?.profiles ?? []).map((profile) => [profile.id, profile]),
          );
          const annotationById = new Map(
            (extension.social?.annotations ?? []).map((annotation) => [annotation.id, annotation]),
          );
          entry = {
            status: 'ready',
            extension,
            profileById,
            annotationById,
            bottles: extension.social?.bottles ?? [],
            sectionNotes: new Map(),
            avatarUrls: new Map(),
          };
        }
      } catch (error) {
        console.warn(`[epub-ext] load error hash=${bookHash}`, error);
        entry = createEntry('error');
      }
      set((state) => ({
        entries: {
          ...state.entries,
          [bookHash]: entry,
        },
      }));
      return entry;
    })().finally(() => {
      loadPromises.delete(bookHash);
    });
    loadPromises.set(bookHash, promise);
    return promise;
  },

  setSectionNotes: (bookHash, sectionHref, notes) => {
    set((state) => {
      const entry = state.entries[bookHash];
      if (!entry || entry.status !== 'ready') return state;
      const sectionNotes = new Map(entry.sectionNotes);
      sectionNotes.set(sectionHref, notes);
      return {
        entries: {
          ...state.entries,
          [bookHash]: { ...entry, sectionNotes },
        },
      };
    });
  },

  ensureAvatarUrl: async (bookHash, bookDoc, avatarPath) => {
    if (!avatarPath) return '';
    if (avatarPath.startsWith('blob:') || avatarPath.startsWith('data:')) return avatarPath;
    const absPath = resolveExtensionPath(bookDoc, avatarPath);
    if (!absPath) {
      console.warn(`[epub-ext] avatar miss hash=${bookHash} path=${avatarPath}`);
      return '';
    }
    const entry = get().entries[bookHash];
    const cached = entry?.avatarUrls.get(absPath);
    if (cached !== undefined) return cached;
    const key = `${bookHash}:${absPath}`;
    const inflight = avatarPromises.get(key);
    if (inflight) return inflight;
    const promise = resolveAvatarUrl(bookHash, bookDoc, avatarPath)
      .then((url) => {
        set((state) => {
          const current = state.entries[bookHash];
          if (!current || current.status !== 'ready') {
            if (url.startsWith('blob:')) URL.revokeObjectURL(url);
            return state;
          }
          if (current.avatarUrls.get(absPath) === url) return state;
          const avatarUrls = new Map(current.avatarUrls);
          avatarUrls.set(absPath, url);
          return {
            entries: {
              ...state.entries,
              [bookHash]: { ...current, avatarUrls },
            },
          };
        });
        return url;
      })
      .finally(() => {
        avatarPromises.delete(key);
      });
    avatarPromises.set(key, promise);
    return promise;
  },

  disposeBook: (bookHash) => {
    set((state) => {
      const entry = state.entries[bookHash];
      if (!entry) return state;
      revokeEntryAvatars(entry);
      const entries = { ...state.entries };
      delete entries[bookHash];
      return { entries };
    });
  },

  reset: () => {
    set((state) => {
      for (const entry of Object.values(state.entries)) {
        revokeEntryAvatars(entry);
      }
      return { entries: {} };
    });
  },
}));
