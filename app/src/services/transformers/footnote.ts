import type { Transformer } from './types';

const FOOTNOTE_TYPE_RE = /\bepub:type\s*=\s*["'](footnote|endnote|note|rearnote)["']/i;
const CLASS_ATTR_RE = /\bclass\s*=\s*(["'])(.*?)\1/i;

export const footnoteTransformer: Transformer = {
  name: 'footnote',

  transform: async (ctx) => {
    return ctx.content.replace(/<aside\b([^>]*)>/gi, (match, attrs: string) => {
      if (!FOOTNOTE_TYPE_RE.test(attrs)) return match;
      const classMatch = CLASS_ATTR_RE.exec(attrs);
      if (classMatch) {
        const classes = classMatch[2] ?? '';
        if (classes.split(/\s+/).includes('epubtype-footnote')) return match;
        const next = classes.trim() ? `${classes.trim()} epubtype-footnote` : 'epubtype-footnote';
        const merged = attrs.replace(
          CLASS_ATTR_RE,
          `class=${classMatch[1]}${next}${classMatch[1]}`,
        );
        return `<aside${merged}>`;
      }
      return `<aside class="epubtype-footnote"${attrs}>`;
    });
  },
};
