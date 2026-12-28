import { makeSafeFilename } from '@/utils/misc';

export interface MyNexusExportMindmap {
  title?: string;
  markdown?: string;
}

export interface MyNexusExportMessage {
  role: string;
  content?: string | null;
  mindmap?: MyNexusExportMindmap | null;
}

export const buildAssistantMarkdown = (
  content: string | null | undefined,
  mindmap?: MyNexusExportMindmap | null,
  mindMapLabel = 'Mind Map',
): string => {
  const parts: string[] = [];
  const text = content || '';
  if (text.trim()) parts.push(text);
  if (mindmap?.markdown) {
    parts.push(`### ${mindmap.title || mindMapLabel}\n\n${mindmap.markdown}`);
  }
  return parts.join('\n\n');
};

export const buildConversationMarkdown = (
  bookTitle: string,
  messages: MyNexusExportMessage[],
  labels: { aiCompanion: string; you: string; mindMap?: string },
): string => {
  const lines: string[] = [`# ${bookTitle}`, ''];
  messages.forEach((message) => {
    const body =
      message.role === 'assistant'
        ? buildAssistantMarkdown(message.content, message.mindmap, labels.mindMap)
        : (message.content || '').trim();
    if (!body) return;
    lines.push(`## ${message.role === 'user' ? labels.you : labels.aiCompanion}`, '', body, '');
  });
  if (lines.length <= 2) return '';
  return `${lines.join('\n').trimEnd()}\n`;
};

export const buildMarkdownFilename = (baseName: string): string => {
  const cleaned = makeSafeFilename(baseName, '-')
    .replace(/^\.+/, '_')
    .replace(/[. ]+$/g, '');
  const safeBase = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned) ? `${cleaned}-` : cleaned;
  return `${safeBase || 'export'}.md`;
};
