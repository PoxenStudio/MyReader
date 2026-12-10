// Word Lens known words: lemmas/surfaces the reader opted out of. Global across
// books and stored locally only (localStorage), deliberately NOT part of the
// synced ReadSettings so the list never travels between devices.

const STORAGE_KEY = 'wordlens:known-words';
export const KNOWN_WORDS_CHANGED = 'wordlens-known-words-changed';

const normalize = (word: string): string => word.trim().toLowerCase();

const read = (): string[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((w): w is string => typeof w === 'string' && !!w);
  } catch {
    return [];
  }
};

const write = (words: string[]): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(words));
    window.dispatchEvent(new CustomEvent(KNOWN_WORDS_CHANGED, { detail: { words } }));
  } catch {
    /* storage full / disabled: keep the in-memory behaviour to a no-op */
  }
};

export const getKnownWords = (): string[] => read();

export const getKnownWordSet = (): Set<string> => new Set(read());

export const isKnownWord = (word: string): boolean => {
  const w = normalize(word);
  return !!w && read().includes(w);
};

export const addKnownWord = (word: string, lemma?: string | null): string[] => {
  const candidates = [normalize(word), lemma ? normalize(lemma) : ''].filter(Boolean);
  if (!candidates.length) return read();
  const words = read();
  let changed = false;
  for (const candidate of candidates) {
    if (!words.includes(candidate)) {
      words.push(candidate);
      changed = true;
    }
  }
  if (changed) write(words);
  return words;
};

export const removeKnownWord = (word: string, lemma?: string | null): string[] => {
  const targets = new Set(
    [normalize(word), lemma ? normalize(lemma) : ''].filter(Boolean) as string[],
  );
  if (!targets.size) return read();
  const words = read();
  const next = words.filter((w) => !targets.has(w));
  if (next.length !== words.length) write(next);
  return next;
};

export const clearKnownWords = (): void => write([]);
