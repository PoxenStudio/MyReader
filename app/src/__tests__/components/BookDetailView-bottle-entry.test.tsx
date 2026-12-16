import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

import { Book } from '@/types/book';
import BookDetailView from '@/components/metadata/BookDetailView';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {
      metadataSeriesCollapsed: true,
      metadataOthersCollapsed: true,
      metadataDescriptionCollapsed: true,
    },
  }),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

vi.mock('@/helpers/settings', () => ({
  saveSysSettings: vi.fn(),
}));

vi.mock('@/components/BookCover', () => ({
  __esModule: true,
  default: () => null,
}));

vi.mock('@/store/mybooksStatusStore', () => ({
  useMyBooksBookReviewAllowed: () => false,
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));

const { entryState } = vi.hoisted(() => ({
  entryState: {
    current: { status: 'ready', bottles: [{ id: 'bt-1' }, { id: 'bt-2' }] } as
      | { status: string; bottles: unknown[] }
      | undefined,
  },
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (state: { getBookData: () => unknown }) => unknown) =>
    selector({ getBookData: () => ({ book: { hash: 'cloud-1-epub-share-1' } }) }),
}));

vi.mock('@/store/epubExtensionStore', () => ({
  useEpubExtensionStore: (selector: (state: { entries: Record<string, unknown> }) => unknown) =>
    selector({ entries: { 'cloud-1-epub-share-1': entryState.current } }),
}));

afterEach(() => {
  cleanup();
  entryState.current = { status: 'ready', bottles: [{ id: 'bt-1' }, { id: 'bt-2' }] };
});

const makeBook = (overrides?: Partial<Book>): Book =>
  ({
    hash: 'cloud-1-epub-share-1',
    title: 'Test Book',
    author: 'Test Author',
    format: 'EPUB',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    storageType: 'cloud',
    bookId: 42,
    ...overrides,
  }) as Book;

describe('BookDetailView drift bottle entry', () => {
  it('shows the entry with the bottle count when the reader book has bottles', () => {
    const onOpenBottles = vi.fn();
    const { container } = render(
      <BookDetailView
        book={makeBook()}
        metadata={null}
        fileSize={null}
        extensionBookKey='cloud-1-epub-share-1-1728'
        onOpenBottles={onOpenBottles}
      />,
    );
    const button = container.querySelector('.book-bottles button');
    expect(button).toBeTruthy();
    expect(button?.textContent).toContain('2');
    fireEvent.click(button!);
    expect(onOpenBottles).toHaveBeenCalledTimes(1);
  });

  it('hides the entry when no bottles exist', () => {
    entryState.current = { status: 'ready', bottles: [] };
    const { container } = render(
      <BookDetailView
        book={makeBook()}
        metadata={null}
        fileSize={null}
        extensionBookKey='cloud-1-epub-share-1-1728'
        onOpenBottles={vi.fn()}
      />,
    );
    expect(container.querySelector('.book-bottles')).toBeNull();
  });

  it('hides the entry while the extension is still loading', () => {
    entryState.current = { status: 'loading', bottles: [] };
    const { container } = render(
      <BookDetailView
        book={makeBook()}
        metadata={null}
        fileSize={null}
        extensionBookKey='cloud-1-epub-share-1-1728'
        onOpenBottles={vi.fn()}
      />,
    );
    expect(container.querySelector('.book-bottles')).toBeNull();
  });

  it('hides the entry outside the reader (no extensionBookKey)', () => {
    const { container } = render(
      <BookDetailView book={makeBook()} metadata={null} fileSize={null} />,
    );
    expect(container.querySelector('.book-bottles')).toBeNull();
  });
});
