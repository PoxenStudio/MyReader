// Word Lens: inline native-language hints above difficult words.
// See docs/superpowers/specs/2026-06-14-word-lens-design.md

/** Book source language as an ISO-639-1 base code (en, zh, es, …). */
export type WordLensSourceLang = string;

/** Simplified part-of-speech code used by the v2 pack's per-POS glosses. */
export type GlossPos = 'n' | 'v' | 'a' | 'r';

/** ECDICT `exchange` tag for an inflected form; maps to a part of speech. */
export type InflectionType = 'p' | 'd' | 'i' | '3' | 'r' | 't' | 's';

/** A difficulty rank + native-language gloss for one headword. */
export interface GlossEntry {
  /** Frequency rank; lower = more common. Number.MAX_SAFE_INTEGER if unknown. */
  rank: number;
  /** Short native-language hint shown above the word. */
  gloss: string;
  /** Per-POS glosses (v2 packs); absent on v1 packs and on some headwords. */
  pos?: Partial<Record<GlossPos, string>>;
  /** Lemma this entry was resolved from (set only for an inflected surface form). */
  lemma?: string;
  /** True when the entry came from the pack's multi-word `phrases` table. */
  phrase?: boolean;
}

/** Anything the planner can ask "is this word difficult, and what's its gloss?". */
export interface GlossSource {
  /** Resolve a surface word (handling case + inflection) to its entry, or null. */
  lookup(word: string): GlossEntry | null;
  /** Resolve a 2-3 word phrase, or null when the pack has no such phrase. */
  lookupPhrase?(phrase: string): GlossEntry | null;
  /** Gloss for `word` under `pos`, falling back to the caller's default. */
  posGloss?(word: string, pos: GlossPos): string | null;
  /** Part of speech implied by the inflected surface form, or null. */
  inflectionPos?(word: string): GlossPos | null;
  /** Lemma a surface form resolves to (itself for a direct hit), or null. */
  lemmaOf?(word: string): string | null;
}

/** One word to gloss, located by character offsets into the section's plain text. */
export interface GlossOccurrence {
  /** Inclusive start offset into the section text model string. */
  start: number;
  /** Exclusive end offset. */
  end: number;
  /** Surface form as it appears in the text. */
  word: string;
  /** Native-language gloss to render in <rt>. */
  gloss: string;
}

/** On-disk shape of a downloaded gloss pack (data/wordlens/<pair>.json). */
export interface GlossIndexData {
  meta: { source: string; target: string; metric: string; version: number; count: number };
  /** headword -> { r: rank, g: gloss, p?: per-POS glosses }. Compact keys to shrink the asset. */
  entries: Record<string, { r: number; g: string; p?: Record<string, string> }>;
  /** multi-word phrase -> { r: rank, g: gloss }; 2-3 lowercase space-separated words. */
  phrases?: Record<string, GlossEntryData>;
  /** inflected form -> lemma, e.g. { running: "run" }. */
  inflections: Record<string, string>;
  /** inflected form -> ECDICT exchange tag, e.g. { running: "i" }. */
  inflectionTypes?: Record<string, InflectionType>;
}

type GlossEntryData = { r: number; g: string };
