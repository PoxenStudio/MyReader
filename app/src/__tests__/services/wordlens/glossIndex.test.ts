import { describe, it, expect } from 'vitest';
import { GlossIndex } from '@/services/wordlens/glossIndex';
import fixture from '../../fixtures/wordlens/en-zh.fixture.json';
import type { GlossIndexData } from '@/services/wordlens/types';

const index = GlossIndex.fromData(fixture as GlossIndexData);

describe('GlossIndex', () => {
  it('looks up an exact headword', () => {
    expect(index.lookup('cryptic')).toEqual({ rank: 18000, gloss: '晦涩的' });
  });
  it('is case-insensitive', () => {
    expect(index.lookup('The')).toEqual({ rank: 1, gloss: '这' });
  });
  it('resolves inflected forms to the lemma', () => {
    expect(index.lookup('running')).toEqual({ rank: 312, gloss: '跑；经营' });
    expect(index.lookup('RAN')).toEqual({ rank: 312, gloss: '跑；经营' });
  });
  it('returns null for unknown words', () => {
    expect(index.lookup('zzzq')).toBeNull();
  });
});

describe('GlossIndex v2 data', () => {
  const data: GlossIndexData = {
    meta: { source: 'en', target: 'zh', metric: 'frq', version: 2, count: 3 },
    entries: {
      take: { r: 63, g: '拿；吃掉对方棋子', p: { v: '拿；取', n: '捕获量' } },
      run: { r: 312, g: '跑' },
    },
    phrases: { 'look after': { r: 1800, g: '照顾' } },
    inflections: { running: 'run', took: 'take' },
    inflectionTypes: { running: 'i', took: 'p', bikes: 's' },
  };
  const v2 = GlossIndex.fromData(data);

  it('loads per-POS glosses', () => {
    expect(v2.lookup('take')).toEqual({
      rank: 63,
      gloss: '拿；吃掉对方棋子',
      pos: { v: '拿；取', n: '捕获量' },
    });
    expect(v2.posGloss('take', 'v')).toBe('拿；取');
    expect(v2.posGloss('take', 'a')).toBeNull();
  });

  it('loads multi-word phrases', () => {
    expect(v2.lookupPhrase('Look After')).toEqual({ rank: 1800, gloss: '照顾', phrase: true });
    expect(v2.lookupPhrase('no such phrase')).toBeNull();
  });

  it('resolves an inflection to its lemma and exposes the lemma', () => {
    expect(v2.lookup('took')).toEqual({
      rank: 63,
      gloss: '拿；吃掉对方棋子',
      pos: { v: '拿；取', n: '捕获量' },
    });
    expect(v2.lemmaOf('took')).toBe('take');
    expect(v2.lemmaOf('take')).toBe('take');
    expect(v2.lemmaOf('zzz')).toBeNull();
  });

  it('maps inflection types to a part of speech', () => {
    expect(v2.inflectionPos('running')).toBe('v');
    expect(v2.inflectionPos('took')).toBe('v');
    expect(v2.inflectionPos('bikes')).toBe('n');
    expect(v2.inflectionPos('unknown')).toBeNull();
  });
});
