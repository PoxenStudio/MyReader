import { describe, expect, it, vi } from 'vitest';
import { ViewSettings } from '@/types/book';
import {
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_SCREEN_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  DEFAULT_TTS_CONFIG,
  DEFAULT_VIEW_CONFIG,
} from '@/services/constants';
import { ThemeCode, getExtensionGuardStyles, getStyles } from '@/utils/style';
import type { TransformContext } from '@/services/transformers/types';

vi.mock('@/utils/misc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getOSPlatform: vi.fn(() => 'macos') };
});

const makeViewSettings = (overrides: Partial<ViewSettings> = {}): ViewSettings =>
  ({
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_TTS_CONFIG,
    ...DEFAULT_TRANSLATOR_CONFIG,
    ...DEFAULT_ANNOTATOR_CONFIG,
    ...DEFAULT_SCREEN_CONFIG,
    ...overrides,
  }) as ViewSettings;

const themeCode: ThemeCode = {
  bg: '#ffffff',
  fg: '#000000',
  primary: '#3366cc',
  isDarkMode: false,
  palette: {
    'base-100': '#ffffff',
    'base-200': '#f0f0f0',
    'base-300': '#e0e0e0',
    'base-content': '#000000',
    neutral: '#808080',
    'neutral-content': '#ffffff',
    primary: '#3366cc',
    secondary: '#6699cc',
    accent: '#33cc99',
  },
};

const makeCtx = (content: string): TransformContext => ({
  bookKey: 'test-book',
  viewSettings: { allowScript: false } as ViewSettings,
  userLocale: 'en',
  isFixedLayout: false,
  content,
  transformers: [],
});

describe('extension guard styles', () => {
  it('is appended after the user stylesheet', () => {
    const userStylesheet = '.user-custom-rule { color: rgb(1, 2, 3); }';
    const css = getStyles(makeViewSettings({ userStylesheet }), themeCode);
    const userIndex = css.indexOf(userStylesheet);
    const guardIndex = css.indexOf('html body span.mbk-anno');
    expect(userIndex).toBeGreaterThan(-1);
    expect(guardIndex).toBeGreaterThan(userIndex);
    expect(css).toContain('html body a.mbk-anno-ref');
    expect(css).toContain('html body span.mbk-rev');
  });

  it('declares high-specificity visible rules and hides note elements', () => {
    const css = getExtensionGuardStyles();
    expect(css).toContain('display: inline !important;');
    expect(css).toContain('visibility: visible !important;');
    expect(css).toContain('opacity: 1 !important;');
    expect(css).toContain('background-color: transparent !important;');
    expect(css).toContain('text-decoration: none !important;');
    expect(css).toContain('display: none !important;');
  });
});

describe('footnote transformer class merge', () => {
  it('merges existing class and avoids duplicate class attributes', async () => {
    const { footnoteTransformer } = await import('@/services/transformers/footnote');
    const html =
      '<aside class="mbk-note" id="mbk-note-an-1" epub:type="footnote"><p>note</p></aside>';
    const result = await footnoteTransformer.transform(makeCtx(html));
    expect(result.match(/class=/g)).toHaveLength(1);
    expect(result).toContain('class="mbk-note epubtype-footnote"');
    expect(result).toContain('id="mbk-note-an-1"');
  });

  it('is idempotent when epubtype-footnote already exists', async () => {
    const { footnoteTransformer } = await import('@/services/transformers/footnote');
    const html = '<aside epub:type="footnote" class="epubtype-footnote mbk-note">note</aside>';
    const result = await footnoteTransformer.transform(makeCtx(html));
    expect(result).toBe(html);
  });

  it('adds class attribute when none exists', async () => {
    const { footnoteTransformer } = await import('@/services/transformers/footnote');
    const html = '<aside epub:type="footnote" id="fn1">note</aside>';
    const result = await footnoteTransformer.transform(makeCtx(html));
    expect(result).toContain('class="epubtype-footnote"');
    expect(result).toContain('epub:type="footnote"');
  });
});

describe('sanitizer preserves extension classes', () => {
  it('keeps mbk-anno, mbk-anno-ref, mbk-note and mbk-rev classes', async () => {
    const { sanitizerTransformer } = await import('@/services/transformers/sanitizer');
    const html = `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p><span class="mbk-anno mbk-anno--highlight mbk-anno--yellow mbk-anno--id-an-1">文字<span class="mbk-rev mbk-rev--id-rv-1">修订</span></span><a class="mbk-anno-ref" href="#mbk-note-an-1">†</a></p><aside class="mbk-note" id="mbk-note-an-1"><p class="mbk-note-text">留言</p></aside></body></html>`;
    const result = await sanitizerTransformer.transform(makeCtx(html));
    expect(result).toContain('mbk-anno--id-an-1');
    expect(result).toContain('mbk-anno-ref');
    expect(result).toContain('class="mbk-note"');
    expect(result).toContain('mbk-rev--id-rv-1');
    expect(result).toContain('mbk-note-text');
  });
});
