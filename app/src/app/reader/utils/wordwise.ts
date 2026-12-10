// EPUB-native Word Wise (produced by the Calibre WordDumb plugin): the book
// already carries its hints as <ruby class="wordwise"> and a word_wise.xhtml
// glossary page linked from <a class="wordwise">. These helpers make the reader
// display it correctly without touching the book file.

const WORD_WISE_SECTION = /(^|\/)word_wise\.xhtml$/i;

interface SpineLike {
  id?: string;
  linear?: string;
}

export const isWordWiseSection = (section: SpineLike): boolean =>
  WORD_WISE_SECTION.test(section.id ?? '');

/**
 * Mark the glossary page non-linear so pagination, progress, and book search
 * skip it. The page is still loadable as a link target (the popup opener).
 */
export const hideWordWiseSections = (sections?: SpineLike[] | null): void => {
  if (!sections) return;
  for (const section of sections) {
    if (isWordWiseSection(section)) section.linear = 'no';
  }
};

/**
 * Tag a loaded section with the Word Wise marker class (for line-height
 * overrides), apply the show/hide state, and turn its links into noteref
 * references so the footnote popup renders the definition instead of jumping
 * to word_wise.xhtml.
 */
export const applyWordWiseDoc = (doc: Document, enabled: boolean): boolean => {
  const body = doc.body;
  if (!body) return false;
  const links = doc.querySelectorAll('a.wordwise, ruby.wordwise a');
  const rubies = doc.querySelectorAll('ruby.wordwise');
  if (!links.length && !rubies.length) {
    body.classList.remove('wr-wordwise', 'wr-wordwise-off');
    return false;
  }
  body.classList.toggle('wr-wordwise', enabled);
  body.classList.toggle('wr-wordwise-off', !enabled);
  links.forEach((link) => {
    if (!link.getAttribute('epub:type')) link.setAttribute('epub:type', 'noteref');
    if (!link.getAttribute('role')) link.setAttribute('role', 'doc-noteref');
  });
  return true;
};
