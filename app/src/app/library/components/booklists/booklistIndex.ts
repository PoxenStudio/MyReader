/**
 * Pure indexing, sorting and search helpers for the booklist 3D flow shelf.
 *
 * Kept free of React/DOM so alphabetical buckets, pinyin initials and search
 * matching can be unit tested with plain strings.
 */

export type IndexLetter =
  | 'A'
  | 'B'
  | 'C'
  | 'D'
  | 'E'
  | 'F'
  | 'G'
  | 'H'
  | 'I'
  | 'J'
  | 'K'
  | 'L'
  | 'M'
  | 'N'
  | 'O'
  | 'P'
  | 'Q'
  | 'R'
  | 'S'
  | 'T'
  | 'U'
  | 'V'
  | 'W'
  | 'X'
  | 'Y'
  | 'Z'
  | '#';

export const INDEX_LETTERS: readonly IndexLetter[] = [
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
  'M',
  'N',
  'O',
  'P',
  'Q',
  'R',
  'S',
  'T',
  'U',
  'V',
  'W',
  'X',
  'Y',
  'Z',
  '#',
];

export interface BooklistIndexGroup {
  letter: IndexLetter;
  /** Index of the first book in this group in the input array; -1 when empty. */
  startIndex: number;
  count: number;
  /** Titles in this group, in input order. */
  titles: string[];
}

interface PinyinBoundary {
  char: string;
  letter: IndexLetter;
}

/**
 * Representative Han characters that sort at (or just after) the start of a
 * pinyin initial. The zh collator orders Han characters by pinyin, so binary
 * searching these boundaries maps any Han character to its initial.
 *
 * Pinyin initials never include I, U or V, so those letters have no boundary.
 */
const PINYIN_BOUNDARIES: readonly PinyinBoundary[] = [
  { char: '吖', letter: 'A' },
  { char: '八', letter: 'B' },
  { char: '嚓', letter: 'C' },
  { char: '咑', letter: 'D' },
  { char: '妸', letter: 'E' },
  { char: '发', letter: 'F' },
  { char: '旮', letter: 'G' },
  { char: '哈', letter: 'H' },
  { char: '丌', letter: 'J' },
  { char: '咔', letter: 'K' },
  { char: '垃', letter: 'L' },
  { char: '妈', letter: 'M' },
  { char: '拏', letter: 'N' },
  { char: '喔', letter: 'O' },
  { char: '趴', letter: 'P' },
  { char: '七', letter: 'Q' },
  { char: '呥', letter: 'R' },
  { char: '仨', letter: 'S' },
  { char: '他', letter: 'T' },
  { char: '挖', letter: 'W' },
  { char: '夕', letter: 'X' },
  { char: '丫', letter: 'Y' },
  { char: '帀', letter: 'Z' },
];

const HAN_CHARACTER = /\p{Script=Han}/u;
const HAN_CACHE_LIMIT = 4096;
const QUERY_INITIALS_STRIP = /[^a-z0-9]/g;

const hanLetterCache = new Map<string, IndexLetter>();

let baseCollator: Intl.Collator | null | undefined;
let titleCollator: Intl.Collator | null | undefined;

function createCollator(options: Intl.CollatorOptions): Intl.Collator | null {
  if (typeof Intl === 'undefined' || typeof Intl.Collator !== 'function') {
    return null;
  }
  try {
    return new Intl.Collator('zh-Hans-CN', options);
  } catch {
    return null;
  }
}

function getBaseCollator(): Intl.Collator | null {
  if (baseCollator === undefined) {
    baseCollator = createCollator({ sensitivity: 'base' });
  }
  return baseCollator;
}

function getTitleCollator(): Intl.Collator | null {
  if (titleCollator === undefined) {
    titleCollator = createCollator({ sensitivity: 'base', numeric: true });
  }
  return titleCollator;
}

function resolveHanLetter(char: string): IndexLetter {
  const collator = getBaseCollator();
  if (!collator) return '#';

  const firstBoundary = PINYIN_BOUNDARIES[0];
  if (!firstBoundary) return '#';
  if (collator.compare(char, firstBoundary.char) < 0) return '#';

  let low = 0;
  let high = PINYIN_BOUNDARIES.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const boundary = PINYIN_BOUNDARIES[mid];
    if (!boundary) break;
    if (collator.compare(char, boundary.char) >= 0) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  if (found < 0) return '#';
  return PINYIN_BOUNDARIES[found]?.letter ?? '#';
}

function getHanLetter(char: string): IndexLetter {
  const cached = hanLetterCache.get(char);
  if (cached !== undefined) return cached;

  const letter = resolveHanLetter(char);
  if (hanLetterCache.size >= HAN_CACHE_LIMIT) {
    hanLetterCache.clear();
  }
  hanLetterCache.set(char, letter);
  return letter;
}

export function getBooklistLetter(title: string): IndexLetter {
  const trimmed = title.trim();
  if (trimmed.length === 0) return '#';

  const normalized = trimmed.normalize('NFKC');
  const codePoint = normalized.codePointAt(0);
  if (codePoint === undefined) return '#';
  const char = String.fromCodePoint(codePoint);
  if (HAN_CHARACTER.test(char)) return getHanLetter(char);

  // Accented / full-width Latin letters fold to their base A–Z bucket.
  const latin = char.normalize('NFD').replace(/\p{M}+/gu, '');
  if (latin.length !== 1) return '#';
  const latinCode = latin.charCodeAt(0);
  if (latinCode >= 0x41 && latinCode <= 0x5a) return latin as IndexLetter;
  if (latinCode >= 0x61 && latinCode <= 0x7a) {
    return latin.toUpperCase() as IndexLetter;
  }
  return '#';
}

/**
 * Lowercase pinyin initials for a title: Han characters contribute their
 * pinyin initial, ASCII letters contribute themselves, everything else
 * (digits, spaces, punctuation, kana, emoji) is ignored.
 */
export function getBooklistInitials(title: string): string {
  let initials = '';
  for (const char of title.normalize('NFKC')) {
    const codePoint = char.codePointAt(0);
    if (codePoint === undefined) continue;
    if (codePoint >= 0x41 && codePoint <= 0x5a) {
      initials += String.fromCharCode(codePoint + 0x20);
      continue;
    }
    if (codePoint >= 0x61 && codePoint <= 0x7a) {
      initials += char;
      continue;
    }
    if (HAN_CHARACTER.test(char)) {
      const letter = getBooklistLetter(char);
      if (letter !== '#') initials += letter.toLowerCase();
      continue;
    }
    const latin = char.normalize('NFD').replace(/\p{M}+/gu, '');
    if (latin.length === 1 && /[A-Za-z]/.test(latin)) {
      initials += latin.toLowerCase();
    }
  }
  return initials;
}

/**
 * Returns a new array sorted by index-letter bucket (A..Z, '#') then by
 * title with the zh-Hans-CN collator (numeric-aware, base sensitivity).
 * Equal titles keep their original relative order.
 */
export function sortBooklistBooks<T extends { title: string }>(books: readonly T[]): T[] {
  const collator = getTitleCollator();
  const decorated = books.map((book, index) => ({
    book,
    index,
    rank: INDEX_LETTERS.indexOf(getBooklistLetter(book.title)),
  }));

  decorated.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (collator) {
      const compared = collator.compare(a.book.title, b.book.title);
      if (compared !== 0) return compared;
    } else if (a.book.title !== b.book.title) {
      return a.book.title < b.book.title ? -1 : 1;
    }
    return a.index - b.index;
  });

  return decorated.map((entry) => entry.book);
}

export function buildBooklistIndex(books: ReadonlyArray<{ title: string }>): BooklistIndexGroup[] {
  const groups: BooklistIndexGroup[] = INDEX_LETTERS.map((letter) => ({
    letter,
    startIndex: -1,
    count: 0,
    titles: [],
  }));

  for (let index = 0; index < books.length; index++) {
    const book = books[index];
    if (!book) continue;
    const letter = getBooklistLetter(book.title);
    const group = groups[INDEX_LETTERS.indexOf(letter)];
    if (!group) continue;
    if (group.count === 0) group.startIndex = index;
    group.count += 1;
    group.titles.push(book.title);
  }

  return groups;
}

interface QueryMatcher {
  /** NFKC + lower-cased, trimmed query used for plain title substring search. */
  normalized: string;
  /** `normalized` stripped to [a-z0-9], used for pinyin-initials matching. */
  initials: string;
}

function prepareQuery(query: string): QueryMatcher | null {
  const trimmed = query.trim();
  if (trimmed.length === 0) return null;
  const normalized = trimmed.normalize('NFKC').toLowerCase();
  return {
    normalized,
    initials: normalized.replace(QUERY_INITIALS_STRIP, ''),
  };
}

function matchesPreparedQuery(title: string, query: QueryMatcher): boolean {
  const normalizedTitle = title.normalize('NFKC').toLowerCase();
  if (normalizedTitle.includes(query.normalized)) return true;
  if (query.initials.length === 0) return false;
  return getBooklistInitials(title).includes(query.initials);
}

export function matchBooklistTitle(title: string, query: string): boolean {
  const prepared = prepareQuery(query);
  if (!prepared) return false;
  return matchesPreparedQuery(title, prepared);
}

export function filterBooklistBooks<T extends { title: string }>(
  books: readonly T[],
  query: string,
): Array<{ book: T; index: number }> {
  const prepared = prepareQuery(query);
  if (!prepared) return [];

  const matches: Array<{ book: T; index: number }> = [];
  for (let index = 0; index < books.length; index++) {
    const book = books[index];
    if (!book) continue;
    if (matchesPreparedQuery(book.title, prepared)) {
      matches.push({ book, index });
    }
  }
  return matches;
}
