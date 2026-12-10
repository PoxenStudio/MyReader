import type {
  GlossEntry,
  GlossOccurrence,
  GlossPos,
  GlossSource,
  WordLensSourceLang,
} from './types';
import { isDifficult } from './difficulty';
import { baseFormCandidates, cleanGloss, glossMentionsWord, glossesShareMeaning } from './gloss';

export interface PlanOptions {
  sourceLang: WordLensSourceLang;
  /** A word is glossed when its rank >= rankCutoff. */
  rankCutoff: number;
  /** Hard cap on occurrences per call (default 2000). Logged when hit. */
  maxOccurrences?: number;
  /** Chinese segmenter; injected for tests. Required for sourceLang 'zh'. */
  cutZh?: (text: string) => string[];
  /**
   * Monolingual pack (source === hint, e.g. en-en): the gloss is a definition
   * formatted at build time, so cleanGloss must preserve it (no sense-split / cut).
   */
  monolingual?: boolean;
  /** Known-word lemmas (and surfaces) to skip, from the global known-words list. */
  knownWords?: ReadonlySet<string>;
  /** Returns true when [start, end) stays inside a single text node. */
  sameNode?: (start: number, end: number) => boolean;
}

// A foliate "section" is usually a whole chapter, so this is a per-chapter bound:
// high enough to fully gloss a normal chapter, low enough to protect against a
// pathological single-section book (e.g. a whole novel in one HTML file).
const DEFAULT_CAP = 2000;

// WordDumb's EPUB threshold: skip a hint whose length exceeds this multiple of
// the source phrase, to keep short phrases from crowding the line above.
const MAX_PHRASE_GLOSS_RATIO = 2.5;
const MAX_PHRASE_WORDS = 3;

interface Token {
  word: string;
  start: number;
  end: number;
}

// Latin/English: Unicode letters with internal apostrophes/hyphens, offsets kept.
const tokenizeLatin = (text: string): Token[] => {
  const re = /[\p{L}][\p{L}\p{M}’'-]*/gu;
  const tokens: Token[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    tokens.push({ word: m[0], start: m.index, end: m.index + m[0].length });
  }
  return tokens;
};

// Chinese: jieba segments cover the text in order; walk a cursor to recover
// offsets. Segments that aren't found at/after the cursor (whitespace it
// dropped, etc.) are skipped without stalling.
const tokenizeChinese = (text: string, cutZh: (t: string) => string[]): Token[] => {
  const tokens: Token[] = [];
  let cursor = 0;
  for (const seg of cutZh(text)) {
    if (!seg) continue;
    const at = text.indexOf(seg, cursor);
    if (at === -1) continue;
    tokens.push({ word: seg, start: at, end: at + seg.length });
    cursor = at + seg.length;
  }
  return tokens;
};

const onlyWhitespace = (text: string, start: number, end: number): boolean =>
  start >= end || /^\s+$/.test(text.slice(start, end));

// Approximate POS from a word's suffix, when no inflection tag is available.
export const suffixPos = (word: string): GlossPos | null => {
  const w = word.toLowerCase();
  if (w.endsWith('ly') && w.length >= 4) return 'r';
  if (w.endsWith('tion') || w.endsWith('ness') || w.endsWith('ment') || w.endsWith('ity')) {
    return 'n';
  }
  return null;
};

const isKnown = (
  known: ReadonlySet<string> | undefined,
  word: string,
  entry: GlossEntry,
  source: GlossSource,
): boolean => {
  if (!known || known.size === 0) return false;
  const surface = word.toLowerCase();
  if (known.has(surface)) return true;
  const lemma = entry.lemma ?? source.lemmaOf?.(word) ?? null;
  return !!lemma && known.has(lemma.toLowerCase());
};

export const planGlosses = (
  text: string,
  source: GlossSource,
  opts: PlanOptions,
): GlossOccurrence[] => {
  if (!text) return [];
  const cap = opts.maxOccurrences ?? DEFAULT_CAP;
  const tokens =
    opts.sourceLang === 'zh'
      ? opts.cutZh
        ? tokenizeChinese(text, opts.cutZh)
        : []
      : tokenizeLatin(text);

  const occurrences: GlossOccurrence[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;

    let phraseHandled = false;
    if (opts.sourceLang !== 'zh' && source.lookupPhrase) {
      const maxLen = Math.min(MAX_PHRASE_WORDS, tokens.length - i);
      for (let len = maxLen; len >= 2; len--) {
        const group = tokens.slice(i, i + len);
        if (
          !group.every((tok, k) => k === 0 || onlyWhitespace(text, group[k - 1]!.end, tok.start))
        ) {
          continue;
        }
        const phrase = group.map((tok) => tok.word.toLowerCase()).join(' ');
        const entry = source.lookupPhrase(phrase);
        if (!entry) continue;
        if (entry.gloss.length / phrase.length > MAX_PHRASE_GLOSS_RATIO) continue;
        if (!isDifficult(entry.rank, opts.rankCutoff)) continue;
        const start = group[0]!.start;
        const end = group[group.length - 1]!.end;
        if (opts.sameNode && !opts.sameNode(start, end)) continue;
        if (
          isKnown(opts.knownWords, phrase, entry, source) ||
          group.some((tok) => isKnown(opts.knownWords, tok.word, entry, source))
        ) {
          // Consume the phrase span so its particles aren't glossed alone.
          i += len - 1;
          phraseHandled = true;
          break;
        }
        occurrences.push({
          start,
          end,
          word: text.slice(start, end),
          gloss: cleanGloss(entry.gloss, opts.monolingual),
        });
        i += len - 1;
        phraseHandled = true;
        break;
      }
    }
    if (phraseHandled) {
      if (occurrences.length >= cap) {
        console.warn(`[wordlens] occurrence cap (${cap}) hit; some hints omitted`);
        break;
      }
      continue;
    }

    const entry = source.lookup(t.word);
    if (!entry || !isDifficult(entry.rank, opts.rankCutoff)) continue;
    // English derivations inherit a known base's lower rank (lazily ⇐ lazy), so
    // they drop below the cutoff and aren't hinted. Gated to English source.
    if (
      opts.sourceLang === 'en' &&
      !isDifficult(effectiveRank(t.word, entry, source), opts.rankCutoff)
    ) {
      continue;
    }
    if (isKnown(opts.knownWords, t.word, entry, source)) continue;
    const pos = source.inflectionPos?.(t.word) ?? suffixPos(t.word);
    const posGloss = pos ? source.posGloss?.(t.word, pos) : null;
    occurrences.push({
      start: t.start,
      end: t.end,
      word: t.word,
      gloss: cleanGloss(posGloss || entry.gloss, opts.monolingual),
    });
    if (occurrences.length >= cap) {
      console.warn(`[wordlens] occurrence cap (${cap}) hit; some hints omitted`);
      break;
    }
  }
  return occurrences;
};

// Lowest rank among the word itself and any base form that exists in the index
// AND shares meaning with it (transparent derivation). A drifted form like
// `hardly` finds `hard` but their glosses don't overlap, so it keeps its own rank.
const effectiveRank = (word: string, entry: GlossEntry, source: GlossSource): number => {
  let rank = entry.rank;
  for (const base of baseFormCandidates(word)) {
    const b = source.lookup(base);
    if (b && (glossesShareMeaning(entry.gloss, b.gloss) || glossMentionsWord(entry.gloss, base))) {
      rank = Math.min(rank, b.rank);
    }
  }
  return rank;
};
