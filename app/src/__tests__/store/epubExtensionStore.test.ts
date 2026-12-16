import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookDoc } from '@/libs/document';
import {
  EPUB_EXTENSION_MEDIA_TYPE,
  EPUB_EXTENSION_SCHEMA,
  EPUB_SOCIAL_SCHEMA,
} from '@/services/epubExtension';
import { useEpubExtensionStore } from '@/store/epubExtensionStore';

const extensionJson = JSON.stringify({
  schema: EPUB_EXTENSION_SCHEMA,
  version: '1.0',
  variant: { id: 'share-1', hash: 'cloud-1-epub-share-1', label: '共读' },
  files: { social: 'mybooks/social.json' },
});

const socialJson = JSON.stringify({
  schema: EPUB_SOCIAL_SCHEMA,
  version: '1.0',
  profiles: [{ id: 'p-1', nickname: '阿澈', avatar: 'mybooks/avatars/a.png' }],
  annotations: [{ id: 'an-1', author: 'p-1', note: 'hi' }],
  bottles: [
    {
      id: 'bt-1',
      author: 'p-1',
      address: '杭州',
      message: '你好',
      createdAt: '2026-12-01T00:00:00Z',
    },
  ],
});

const makeBookDoc = () => {
  const blob = new Blob(['img'], { type: 'image/png' });
  const loadText = vi.fn(async (path: string) => {
    if (path === 'OEBPS/mybooks/extension.json') return extensionJson;
    if (path === 'OEBPS/mybooks/social.json') return socialJson;
    return null;
  });
  const loadBlob = vi.fn(async (path: string) =>
    path === 'OEBPS/mybooks/avatars/a.png' ? blob : null,
  );
  const doc = {
    opfPath: 'OEBPS/content.opf',
    resources: {
      manifest: [
        {
          id: 'mybooks-extension',
          href: 'mybooks/extension.json',
          mediaType: EPUB_EXTENSION_MEDIA_TYPE,
        },
      ],
    },
    loadText,
    loadBlob,
  } as unknown as BookDoc;
  return { doc, loadText, loadBlob, blob };
};

describe('epubExtensionStore', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    useEpubExtensionStore.getState().reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads once and dedupes concurrent ensureLoaded calls', async () => {
    const { doc, loadText } = makeBookDoc();
    const store = useEpubExtensionStore.getState();
    const [first, second] = await Promise.all([
      store.ensureLoaded('hash-1', doc),
      store.ensureLoaded('hash-1', doc),
    ]);
    expect(first).toBe(second);
    expect(first.status).toBe('ready');
    expect(first.bottles).toHaveLength(1);
    expect(first.annotationById.size).toBe(1);
    expect(loadText).toHaveBeenCalledTimes(2);

    const third = await store.ensureLoaded('hash-1', doc);
    expect(third).toBe(first);
    expect(loadText).toHaveBeenCalledTimes(2);
  });

  it('marks missing when no extension file exists', async () => {
    const doc = {
      opfPath: 'OEBPS/content.opf',
      loadText: vi.fn(async () => null),
    } as unknown as BookDoc;
    const entry = await useEpubExtensionStore.getState().ensureLoaded('hash-missing', doc);
    expect(entry.status).toBe('missing');
    expect(await useEpubExtensionStore.getState().ensureLoaded('hash-missing', doc)).toBe(entry);
  });

  it('caches section notes', async () => {
    const { doc } = makeBookDoc();
    await useEpubExtensionStore.getState().ensureLoaded('hash-1', doc);
    useEpubExtensionStore.getState().setSectionNotes('hash-1', 'OEBPS/Text/ch1.xhtml', []);
    const entry = useEpubExtensionStore.getState().entries['hash-1'];
    expect(entry?.sectionNotes.has('OEBPS/Text/ch1.xhtml')).toBe(true);
  });

  it('caches avatar blob URLs and revokes them on dispose', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-1');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
    const { doc, loadBlob } = makeBookDoc();
    await useEpubExtensionStore.getState().ensureLoaded('hash-1', doc);

    const url = await useEpubExtensionStore
      .getState()
      .ensureAvatarUrl('hash-1', doc, 'mybooks/avatars/a.png');
    expect(url).toBe('blob:mock-1');
    expect(loadBlob).toHaveBeenCalledTimes(1);

    const cached = await useEpubExtensionStore
      .getState()
      .ensureAvatarUrl('hash-1', doc, 'mybooks/avatars/a.png');
    expect(cached).toBe('blob:mock-1');
    expect(loadBlob).toHaveBeenCalledTimes(1);

    useEpubExtensionStore.getState().disposeBook('hash-1');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');
    expect(useEpubExtensionStore.getState().entries['hash-1']).toBeUndefined();
  });
});
