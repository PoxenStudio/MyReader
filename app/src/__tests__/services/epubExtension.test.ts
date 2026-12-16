import { describe, expect, it, vi, beforeEach } from 'vitest';
import { BookDoc } from '@/libs/document';
import { BookNote } from '@/types/book';
import {
  EPUB_EXTENSION_MEDIA_TYPE,
  EPUB_EXTENSION_SCHEMA,
  EPUB_SOCIAL_SCHEMA,
  buildSectionNotes,
  loadExtension,
  loadExtensionResource,
  mergeBooknotes,
  normalizeSocial,
  resolveAvatarUrl,
  resolveExtensionPath,
} from '@/services/epubExtension';

const VALID_EXTENSION = JSON.stringify({
  schema: EPUB_EXTENSION_SCHEMA,
  version: '1.0',
  variant: { id: 'share-20261215', hash: 'cloud-8502-epub-share-20261215', label: '共读漂流版' },
  files: { social: 'mybooks/social.json', style: 'mybooks/anno.css' },
});

const VALID_SOCIAL = JSON.stringify({
  schema: EPUB_SOCIAL_SCHEMA,
  version: '1.0',
  profiles: [{ id: 'p-1', nickname: '阿澈', avatar: 'mybooks/avatars/a.png' }],
  annotations: [
    {
      id: 'an-1',
      noteId: 'note-1',
      author: 'p-1',
      style: 'highlight',
      color: 'yellow',
      note: '这里的意象和第三章开头呼应',
      createdAt: '2026-11-20T21:08:00+08:00',
    },
  ],
  bottles: [
    {
      id: 'bt-1',
      author: 'p-1',
      address: '杭州',
      message: '愿你在这里遇到一段好故事。',
      createdAt: '2026-12-01T20:15:00+08:00',
    },
  ],
});

const makeOpf = (metadata: string, manifest: string) =>
  new DOMParser().parseFromString(
    `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata>${metadata}</metadata><manifest>${manifest}</manifest></package>`,
    'application/xml',
  );

interface FakeBookOptions {
  texts: Record<string, string>;
  metadata?: string;
  manifest?: Array<{ id?: string; href?: string; mediaType?: string }>;
  blobs?: Record<string, Blob>;
}

const makeBookDoc = ({ texts, metadata = '', manifest = [], blobs = {} }: FakeBookOptions) => {
  const loadText = vi.fn(async (path: string) =>
    Object.hasOwn(texts, path) ? texts[path]! : null,
  );
  const loadBlob = vi.fn(async (path: string) => blobs[path] ?? null);
  const manifestXml = manifest
    .map(
      (item) =>
        `<item id="${item.id ?? ''}" href="${item.href ?? ''}" media-type="${item.mediaType ?? ''}"/>`,
    )
    .join('');
  const resources =
    metadata || manifestXml ? { opf: makeOpf(metadata, manifestXml), manifest } : undefined;
  const doc = {
    opfPath: 'OEBPS/content.opf',
    resources,
    loadText,
    loadBlob,
  } as unknown as BookDoc;
  return { doc, loadText, loadBlob };
};

const makeSectionDoc = (body: string) =>
  new DOMParser().parseFromString(`<html><body>${body}</body></html>`, 'text/html');

const fakeCfi = (value: string) => vi.fn(() => value);

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('extension discovery', () => {
  it('uses meta property first and resolves relative to OPF dir', async () => {
    const { doc, loadText } = makeBookDoc({
      texts: {
        'OEBPS/mybooks/ext-meta.json': VALID_EXTENSION,
        'OEBPS/mybooks/social.json': VALID_SOCIAL,
        'OEBPS/mybooks/extension.json': JSON.stringify({
          schema: EPUB_EXTENSION_SCHEMA,
          version: '1.0',
          files: {},
        }),
      },
      metadata: '<meta property="mybooks:extension">mybooks/ext-meta.json</meta>',
    });
    const extension = await loadExtension(doc, 'hash-1');
    expect(extension?.variant?.label).toBe('共读漂流版');
    expect(extension?.social?.bottles).toHaveLength(1);
    expect(loadText).toHaveBeenCalledWith('OEBPS/mybooks/ext-meta.json');
  });

  it('falls back to meta name, then manifest media-type, then sibling default path', async () => {
    const metaName = makeBookDoc({
      texts: { 'OEBPS/mybooks/ext-name.json': VALID_EXTENSION },
      metadata: '<meta name="mybooks:extension" content="mybooks/ext-name.json"/>',
    });
    expect(await loadExtension(metaName.doc, 'h')).not.toBeNull();

    const manifestDoc = makeBookDoc({
      texts: { 'OEBPS/mybooks/ext-manifest.json': VALID_EXTENSION },
      manifest: [
        {
          id: 'mybooks-extension',
          href: 'mybooks/ext-manifest.json',
          mediaType: EPUB_EXTENSION_MEDIA_TYPE,
        },
      ],
    });
    expect(await loadExtension(manifestDoc.doc, 'h')).not.toBeNull();

    const fallback = makeBookDoc({
      texts: { 'OEBPS/mybooks/extension.json': VALID_EXTENSION },
    });
    expect(await loadExtension(fallback.doc, 'h')).not.toBeNull();
  });

  it('returns null for invalid JSON, wrong schema, or unsupported major version', async () => {
    const invalid = makeBookDoc({ texts: { 'OEBPS/mybooks/extension.json': '{bad' } });
    expect(await loadExtension(invalid.doc, 'h')).toBeNull();

    const wrongSchema = makeBookDoc({
      texts: {
        'OEBPS/mybooks/extension.json': JSON.stringify({
          schema: 'other',
          version: '1.0',
          files: {},
        }),
      },
    });
    expect(await loadExtension(wrongSchema.doc, 'h')).toBeNull();

    const unsupported = makeBookDoc({
      texts: {
        'OEBPS/mybooks/extension.json': JSON.stringify({
          schema: EPUB_EXTENSION_SCHEMA,
          version: '2.0',
          files: {},
        }),
      },
    });
    expect(await loadExtension(unsupported.doc, 'h')).toBeNull();
  });

  it('keeps the extension when social.json is missing', async () => {
    const { doc } = makeBookDoc({
      texts: { 'OEBPS/mybooks/extension.json': VALID_EXTENSION },
    });
    const extension = await loadExtension(doc, 'h');
    expect(extension).not.toBeNull();
    expect(extension?.social).toBeUndefined();
  });

  it('ignores social.json whose schema does not match', async () => {
    const { doc } = makeBookDoc({
      texts: {
        'OEBPS/mybooks/extension.json': VALID_EXTENSION,
        'OEBPS/mybooks/social.json': JSON.stringify({
          schema: 'https://evil.example/ns#social',
          profiles: [{ id: 'p-1', nickname: '阿澈' }],
          annotations: [],
          bottles: [],
        }),
      },
    });
    const extension = await loadExtension(doc, 'h');
    expect(extension).not.toBeNull();
    expect(extension?.social).toBeUndefined();
  });

  it('resolves parent-relative OPF references inside the archive', async () => {
    const { doc } = makeBookDoc({ texts: {} });
    expect(resolveExtensionPath(doc, '../mybooks/social.json')).toBe('mybooks/social.json');
    expect(resolveExtensionPath(doc, '../../etc/passwd')).toBeNull();
    expect(resolveExtensionPath(doc, '%2e%2e/mybooks/a.png')).toBe('mybooks/a.png');
  });

  it('prefers OPF-relative manifest paths and falls back to archive root', async () => {
    const both = makeBookDoc({
      texts: {
        'OEBPS/mybooks/ext.json': VALID_EXTENSION,
        'mybooks/ext.json': JSON.stringify({
          schema: EPUB_EXTENSION_SCHEMA,
          version: '1.0',
          files: {},
          variant: { label: 'root' },
        }),
      },
      manifest: [
        { id: 'mybooks-extension', href: 'mybooks/ext.json', mediaType: EPUB_EXTENSION_MEDIA_TYPE },
      ],
    });
    expect((await loadExtension(both.doc, 'h'))?.variant?.label).toBe('共读漂流版');

    const parentRelative = makeBookDoc({
      texts: { 'mybooks/ext.json': VALID_EXTENSION },
      manifest: [
        {
          id: 'mybooks-extension',
          href: '../mybooks/ext.json',
          mediaType: EPUB_EXTENSION_MEDIA_TYPE,
        },
      ],
    });
    expect(await loadExtension(parentRelative.doc, 'h')).not.toBeNull();
  });

  it('discovers the default extension at the archive root when OPF sits in a subdirectory', async () => {
    const { doc } = makeBookDoc({ texts: { 'mybooks/extension.json': VALID_EXTENSION } });
    expect(await loadExtension(doc, 'h')).not.toBeNull();
  });

  it('falls back to the archive root when package-relative files are absent', async () => {
    const { doc, loadText } = makeBookDoc({
      texts: { 'mybooks/social.json': '{}' },
    });
    await expect(loadExtensionResource(doc, 'mybooks/social.json')).resolves.toBe('{}');
    expect(loadText).toHaveBeenNthCalledWith(1, 'OEBPS/mybooks/social.json');
    expect(loadText).toHaveBeenNthCalledWith(2, 'mybooks/social.json');
  });

  it('rejects unsafe paths', async () => {
    const { doc, loadText } = makeBookDoc({ texts: {} });
    expect(resolveExtensionPath(doc, '../../secret.json')).toBeNull();
    expect(resolveExtensionPath(doc, '/etc/passwd')).toBeNull();
    expect(resolveExtensionPath(doc, 'https://evil.example/a.json')).toBeNull();
    expect(resolveExtensionPath(doc, '../../../secret.json')).toBeNull();
    expect(resolveExtensionPath(doc, 'mybooks/%61vatar.png')).toBe('OEBPS/mybooks/avatar.png');
    expect(await loadExtensionResource(doc, '../../secret.json')).toBeNull();
    expect(loadText).not.toHaveBeenCalled();
  });
});

describe('normalizeSocial', () => {
  it('skips invalid entries and keeps valid ones', () => {
    const social = normalizeSocial({
      profiles: [
        { id: 'p-1', nickname: ' 阿澈 ', avatar: 'mybooks/avatars/a.png' },
        { id: 'p-2', nickname: '' },
        { id: 'p-1', nickname: 'dup' },
        { id: 'p-3', avatar: 'https://evil.example/a.png' },
        { id: 'p-4', avatar: '../escape.png' },
        { id: 'p-5', avatar: 'mybooks/../avatars/b.png' },
        'bad',
      ],
      annotations: [
        { id: 'an-1', noteId: 'n1', note: 'hello', style: 'underline', color: '#ff8800' },
        { id: 'Bad Id', note: 'x' },
        { id: 'an-1', note: 'dup' },
      ],
      bottles: [
        {
          id: 'bt-1',
          author: 'p-1',
          address: '杭州',
          message: 'hi',
          createdAt: '2026-12-01T00:00:00Z',
        },
        { id: 'bt-2', author: 'p-unknown', message: 'hi', createdAt: '2026-12-01T00:00:00Z' },
        { id: 'bt-3', author: 'p-1', message: '', createdAt: '2026-12-01T00:00:00Z' },
        { id: 'bt-4', author: 'p-1', message: 'hi', createdAt: 'not-a-date' },
      ],
    });
    expect(social.profiles).toHaveLength(5);
    expect(social.profiles.find((p) => p.id === 'p-1')?.nickname).toBe('阿澈');
    expect(social.profiles.find((p) => p.id === 'p-2')?.nickname).toBe('匿名读者');
    expect(social.profiles.find((p) => p.id === 'p-3')?.avatar).toBeUndefined();
    expect(social.profiles.find((p) => p.id === 'p-4')?.avatar).toBeUndefined();
    expect(social.profiles.find((p) => p.id === 'p-5')?.avatar).toBe('avatars/b.png');
    expect(social.annotations).toHaveLength(1);
    expect(social.annotations[0]?.color).toBe('#ff8800');
    expect(social.bottles).toHaveLength(1);
    expect(social.bottles[0]?.address).toBe('杭州');
  });
});

describe('resolveAvatarUrl', () => {
  it('passes blob/data URLs through and converts zip entries to blob URLs', async () => {
    const blob = new Blob(['img'], { type: 'image/png' });
    const { doc } = makeBookDoc({
      texts: {},
      blobs: { 'OEBPS/mybooks/avatars/a.png': blob },
    });
    expect(await resolveAvatarUrl('h', doc, 'data:image/png;base64,abc')).toBe(
      'data:image/png;base64,abc',
    );
    expect(await resolveAvatarUrl('h', doc, 'blob:https://x/1')).toBe('blob:https://x/1');

    const createObjectURL = vi.fn(() => 'blob:mock-avatar');
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    expect(await resolveAvatarUrl('h', doc, 'mybooks/avatars/a.png')).toBe('blob:mock-avatar');
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(await resolveAvatarUrl('h', doc, 'mybooks/avatars/missing.png')).toBe('');
    expect(await resolveAvatarUrl('h', doc, 'https://evil.example/a.png')).toBe('');
    vi.unstubAllGlobals();
  });
});

describe('mergeBooknotes', () => {
  it('drops own sync note with the same id as extension noteId', () => {
    const own = [
      { id: 'note-1', type: 'annotation', cfi: 'c1', note: '', createdAt: 1, updatedAt: 1 },
      { id: 'local-1', type: 'annotation', cfi: 'c2', note: '', createdAt: 1, updatedAt: 1 },
    ] as BookNote[];
    const ext = [
      {
        id: 'ext-an-1',
        type: 'annotation',
        cfi: 'c1',
        note: 'snapshot',
        createdAt: 1,
        updatedAt: 1,
        origin: 'extension',
        sourceKey: 'an-1',
        noteId: 'note-1',
      },
    ] as BookNote[];
    const merged = mergeBooknotes(own, ext);
    expect(merged.map((n) => n.id)).toEqual(['local-1', 'ext-an-1']);
    expect(mergeBooknotes(own, [])).toBe(own);
  });
});

describe('buildSectionNotes', () => {
  it('merges fragments by annotation id and reads metadata from social', () => {
    const doc = makeSectionDoc(`
      <p>那年夏天，<span class="mbk-anno mbk-anno--highlight mbk-anno--yellow mbk-anno--id-an-1">所有的故事</span>都从</p>
      <p><span class="mbk-anno mbk-anno--highlight mbk-anno--yellow mbk-anno--id-an-1">一场雨开始</span>。</p>
    `);
    const social = normalizeSocial(JSON.parse(VALID_SOCIAL));
    const notes = buildSectionNotes(doc, 'OEBPS/Text/ch1.xhtml', social, {
      getCfi: fakeCfi('epubcfi(/6/2!/4/2,/1:4,/1:13)'),
    });
    expect(notes).toHaveLength(1);
    const note = notes[0]!;
    expect(note.cfi).toBe('epubcfi(/6/2!/4/2,/1:4,/1:13)');
    expect(note.text).toContain('所有的故事');
    expect(note.text).toContain('一场雨开始');
    expect(note.style).toBe('highlight');
    expect(note.color).toBe('yellow');
    expect(note.note).toBe('这里的意象和第三章开头呼应');
    expect(note.origin).toBe('extension');
    expect(note.sourceKey).toBe('an-1');
    expect(note.noteId).toBe('note-1');
    expect(note.author?.nickname).toBe('阿澈');
    expect(note.createdAt).toBe(Date.parse('2026-11-20T21:08:00+08:00'));
  });

  it('falls back to chapter-end mbk-note text and author when social is missing', () => {
    const doc = makeSectionDoc(`
      <p><span class="mbk-anno mbk-anno--noteonly mbk-anno--yellow mbk-anno--id-an-2">文字</span></p>
      <aside class="mbk-note" id="mbk-note-an-2">
        <p class="mbk-note-text">章末留言</p>
        <p class="mbk-note-meta">林间 · 2026-11-20</p>
      </aside>
    `);
    const notes = buildSectionNotes(doc, 'ch2.xhtml', undefined, {
      getCfi: fakeCfi('cfi-an-2'),
    });
    expect(notes).toHaveLength(1);
    const note = notes[0]!;
    expect(note.style).toBeUndefined();
    expect(note.color).toBe('yellow');
    expect(note.note).toBe('章末留言');
    expect(note.author?.nickname).toBe('林间');
  });

  it('resolves custom colors from social and defaults to yellow when social is missing', () => {
    const body = `<p><span class="mbk-anno mbk-anno--underline mbk-anno--c-8f14e45f mbk-anno--id-an-3">文字</span></p>`;
    const withSocial = buildSectionNotes(
      makeSectionDoc(body),
      'ch3.xhtml',
      { profiles: [], annotations: [{ id: 'an-3', color: '#ff8800' }], bottles: [] },
      { getCfi: fakeCfi('cfi-an-3') },
    );
    expect(withSocial[0]?.style).toBe('underline');
    expect(withSocial[0]?.color).toBe('#ff8800');

    const withoutSocial = buildSectionNotes(makeSectionDoc(body), 'ch3.xhtml', undefined, {
      getCfi: fakeCfi('cfi-an-3'),
    });
    expect(withoutSocial[0]?.color).toBe('yellow');
  });

  it('skips unlocated annotations and cfi failures', () => {
    const doc = makeSectionDoc(`
      <p><span class="mbk-anno mbk-anno--yellow mbk-anno--id-an-4">甲</span></p>
      <p><span class="mbk-anno mbk-anno--yellow mbk-anno--id-an-5">乙</span></p>
    `);
    const social = normalizeSocial({
      profiles: [],
      annotations: [{ id: 'an-4', unlocated: true }],
      bottles: [],
    });
    const skippedUnlocated = buildSectionNotes(doc, 'ch4.xhtml', social, {
      getCfi: fakeCfi('cfi'),
    });
    expect(skippedUnlocated.map((n) => n.sourceKey)).toEqual(['an-5']);

    const failedCfi = buildSectionNotes(doc, 'ch4.xhtml', undefined, {
      getCfi: vi.fn(() => null),
    });
    expect(failedCfi).toHaveLength(0);
  });
});
