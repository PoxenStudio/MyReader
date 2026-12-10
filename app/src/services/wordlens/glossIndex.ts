import type { GlossEntry, GlossIndexData, GlossPos, GlossSource, InflectionType } from './types';

const INFLECTION_POS: Record<InflectionType, GlossPos> = {
  p: 'v',
  d: 'v',
  i: 'v',
  '3': 'v',
  r: 'a',
  t: 'a',
  s: 'n',
};

const toPos = (
  posGlosses?: Record<string, string>,
): Partial<Record<GlossPos, string>> | undefined => {
  if (!posGlosses) return undefined;
  const out: Partial<Record<GlossPos, string>> = {};
  for (const [pos, gloss] of Object.entries(posGlosses)) {
    if ((pos === 'n' || pos === 'v' || pos === 'a' || pos === 'r') && gloss) out[pos] = gloss;
  }
  return Object.keys(out).length ? out : undefined;
};

/** In-memory, synchronous gloss lookup built from a downloaded gloss pack. */
export class GlossIndex implements GlossSource {
  #entries: Map<string, GlossEntry>;
  #phrases: Map<string, GlossEntry>;
  #inflections: Map<string, string>;
  #inflectionTypes: Map<string, InflectionType>;

  private constructor(
    entries: Map<string, GlossEntry>,
    phrases: Map<string, GlossEntry>,
    inflections: Map<string, string>,
    inflectionTypes: Map<string, InflectionType>,
  ) {
    this.#entries = entries;
    this.#phrases = phrases;
    this.#inflections = inflections;
    this.#inflectionTypes = inflectionTypes;
  }

  static fromData(data: GlossIndexData): GlossIndex {
    const entries = new Map<string, GlossEntry>();
    for (const [word, { r, g, p }] of Object.entries(data.entries)) {
      const pos = toPos(p);
      entries.set(word.toLowerCase(), pos ? { rank: r, gloss: g, pos } : { rank: r, gloss: g });
    }
    const phrases = new Map<string, GlossEntry>();
    for (const [phrase, { r, g }] of Object.entries(data.phrases ?? {})) {
      phrases.set(phrase.toLowerCase(), { rank: r, gloss: g, phrase: true });
    }
    const inflections = new Map<string, string>();
    for (const [form, lemma] of Object.entries(data.inflections)) {
      inflections.set(form.toLowerCase(), lemma.toLowerCase());
    }
    const inflectionTypes = new Map<string, InflectionType>();
    for (const [form, type] of Object.entries(data.inflectionTypes ?? {})) {
      if (type in INFLECTION_POS) inflectionTypes.set(form.toLowerCase(), type);
    }
    return new GlossIndex(entries, phrases, inflections, inflectionTypes);
  }

  lookup(word: string): GlossEntry | null {
    const w = word.trim().toLowerCase();
    if (!w) return null;
    const direct = this.#entries.get(w);
    if (direct) return direct;
    const lemma = this.#inflections.get(w);
    if (!lemma) return null;
    return this.#entries.get(lemma) ?? null;
  }

  lemmaOf(word: string): string | null {
    const w = word.trim().toLowerCase();
    return this.#inflections.get(w) ?? (this.#entries.has(w) ? w : null);
  }

  lookupPhrase(phrase: string): GlossEntry | null {
    return this.#phrases.get(phrase.trim().toLowerCase()) ?? null;
  }

  posGloss(word: string, pos: GlossPos): string | null {
    const entry = this.lookup(word);
    return entry?.pos?.[pos] ?? null;
  }

  inflectionPos(word: string): GlossPos | null {
    const type = this.#inflectionTypes.get(word.trim().toLowerCase());
    return type ? INFLECTION_POS[type] : null;
  }
}
