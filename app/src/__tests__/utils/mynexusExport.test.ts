import { describe, expect, it } from 'vitest';

import {
  buildAssistantMarkdown,
  buildConversationMarkdown,
  buildMarkdownFilename,
} from '@/utils/mynexusExport';

describe('mynexusExport', () => {
  it('builds assistant markdown from content and mindmap', () => {
    expect(buildAssistantMarkdown('正文', { title: '导图', markdown: '# 根' })).toBe(
      '正文\n\n### 导图\n\n# 根',
    );
  });

  it('handles missing content and mindmap-only messages', () => {
    expect(buildAssistantMarkdown(null, undefined)).toBe('');
    expect(buildAssistantMarkdown('', { title: '', markdown: '# 根' }, '思维导图')).toBe(
      '### 思维导图\n\n# 根',
    );
  });

  it('builds conversation markdown and skips empty assistant placeholders', () => {
    const markdown = buildConversationMarkdown(
      '三体',
      [
        { role: 'user', content: '你好' },
        { role: 'assistant', content: '' },
        { role: 'assistant', content: '回答' },
      ],
      { aiCompanion: 'AI 伴读', you: '你', mindMap: '思维导图' },
    );
    expect(markdown).toBe('# 三体\n\n## 你\n\n你好\n\n## AI 伴读\n\n回答\n');
  });

  it('returns empty string when nothing is exportable', () => {
    expect(
      buildConversationMarkdown('书', [{ role: 'assistant', content: '' }], {
        aiCompanion: 'AI',
        you: '你',
      }),
    ).toBe('');
  });

  it('keeps the .md extension for long titles', () => {
    const name = buildMarkdownFilename(`${'很长的书名'.repeat(120)}-AI 伴读-1`);
    expect(name.endsWith('.md')).toBe(true);
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(253);
  });

  it('sanitizes unsafe characters and leading dots', () => {
    const name = buildMarkdownFilename('../con:bad');
    expect(name).not.toMatch(/[<>:"/\\|?*]/);
    expect(name.startsWith('.')).toBe(false);
    expect(name.endsWith('.md')).toBe(true);
    expect(buildMarkdownFilename('')).toBe('export.md');
  });

  it('avoids Windows reserved names after trimming trailing dots', () => {
    expect(buildMarkdownFilename('con')).toBe('con-.md');
    expect(buildMarkdownFilename('con.')).toBe('con-.md');
    expect(buildMarkdownFilename('con...')).toBe('con-.md');
    expect(buildMarkdownFilename('NUL')).toBe('NUL-.md');
  });
});
