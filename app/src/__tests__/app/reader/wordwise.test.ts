import { describe, it, expect } from 'vitest';
import {
  applyWordWiseDoc,
  hideWordWiseSections,
  isWordWiseSection,
} from '@/app/reader/utils/wordwise';

const makeDoc = (html: string): Document => {
  const doc = document.implementation.createHTMLDocument('t');
  doc.body.innerHTML = html;
  return doc;
};

describe('isWordWiseSection', () => {
  it('matches word_wise.xhtml at the root or a nested path, case-insensitively', () => {
    expect(isWordWiseSection({ id: 'word_wise.xhtml' })).toBe(true);
    expect(isWordWiseSection({ id: 'Text/Word_Wise.xhtml' })).toBe(true);
    expect(isWordWiseSection({ id: 'chapter1.xhtml' })).toBe(false);
    expect(isWordWiseSection({})).toBe(false);
  });
});

describe('hideWordWiseSections', () => {
  it('marks only the glossary spine item non-linear', () => {
    const sections: { id: string; linear?: string }[] = [
      { id: 'chapter1.xhtml' },
      { id: 'word_wise.xhtml' },
      { id: 'chapter2.xhtml' },
    ];
    hideWordWiseSections(sections);
    expect(sections[0]!.linear).toBeUndefined();
    expect(sections[1]!.linear).toBe('no');
    expect(sections[2]!.linear).toBeUndefined();
  });

  it('tolerates a missing spine', () => {
    expect(() => hideWordWiseSections(null)).not.toThrow();
  });
});

describe('applyWordWiseDoc', () => {
  const html = `
    <p><ruby class="wordwise"><a class="wordwise" href="word_wise.xhtml#w1">cryptic</a>
      <rp>(</rp><rt>晦涩的</rt><rp>)</rp></ruby></p>
    <p><a class="wordwise" href="word_wise.xhtml#w2">esoteric</a></p>
    <p><ruby class="wordwise"><a href="word_wise.xhtml#w3">obscure</a>
      <rp>(</rp><rt>模糊的</rt><rp>)</rp></ruby></p>
  `;

  it('marks the body and turns wordwise links into noteref references', () => {
    const doc = makeDoc(html);
    expect(applyWordWiseDoc(doc, true)).toBe(true);
    expect(doc.body.classList.contains('wr-wordwise')).toBe(true);
    expect(doc.body.classList.contains('wr-wordwise-off')).toBe(false);
    for (const link of doc.querySelectorAll('a.wordwise')) {
      expect(link.getAttribute('epub:type')).toBe('noteref');
      expect(link.getAttribute('role')).toBe('doc-noteref');
    }
  });

  it('applies the off class while keeping the noteref wiring', () => {
    const doc = makeDoc(html);
    applyWordWiseDoc(doc, false);
    expect(doc.body.classList.contains('wr-wordwise-off')).toBe(true);
    expect(doc.body.classList.contains('wr-wordwise')).toBe(false);
    expect(doc.querySelector('a.wordwise')?.getAttribute('epub:type')).toBe('noteref');
  });

  it('does nothing for a book without Word Wise markup', () => {
    const doc = makeDoc('<p>plain text</p>');
    expect(applyWordWiseDoc(doc, true)).toBe(false);
    expect(doc.body.classList.contains('wr-wordwise')).toBe(false);
  });
});
