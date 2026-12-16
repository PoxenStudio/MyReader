import clsx from 'clsx';
import dayjs from 'dayjs';
import React, { useEffect, useMemo } from 'react';
import { PiUserCircle } from 'react-icons/pi';
import { BookNote } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { isOwnBooknoteId, useMyBooksStatusStore } from '@/store/mybooksStatusStore';
import { useEpubExtensionStore } from '@/store/epubExtensionStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useTranslation } from '@/hooks/useTranslation';
import { getMyBooksAvatarUrl } from '@/services/mybooksService';
import { resolveExtensionPath } from '@/services/epubExtension';
import UserAvatar from '@/components/UserAvatar';

interface AnnotationNotesProps {
  bookKey: string;
  isVertical: boolean;
  notes: BookNote[];
  toolsVisible: boolean;
  triangleDir: 'up' | 'down' | 'left' | 'right';
  popupWidth: number;
  popupHeight: number;
  onDismiss: () => void;
}

const AnnotationNotes: React.FC<AnnotationNotesProps> = ({
  bookKey,
  isVertical,
  notes,
  toolsVisible,
  triangleDir,
  popupWidth,
  popupHeight,
  onDismiss,
}) => {
  const { appService } = useEnv();
  const _ = useTranslation();
  const { getConfig, setConfig, getBookData } = useBookDataStore();
  const { setHoveredBookKey } = useReaderStore();
  const { setSideBarVisible } = useSidebarStore();
  const currentUserId = useMyBooksStatusStore((state) => state.currentUserId);
  const config = getConfig(bookKey);
  const maxSize = useResponsiveSize(250);
  const bookData = getBookData(bookKey);
  const bookHash = bookData?.book?.hash;
  const bookDoc = bookData?.bookDoc;
  const extensionEntry = useEpubExtensionStore((state) =>
    bookHash ? state.entries[bookHash] : undefined,
  );

  const snapshotLabel = extensionEntry?.extension?.variant?.label || _('Snapshot');

  const isOwnNote = (note: BookNote) =>
    note.origin === 'extension' ? false : isOwnBooknoteId(note.userId, currentUserId);

  const getNoteAvatarUrl = (note: BookNote): string => {
    if (note.origin !== 'extension') return getMyBooksAvatarUrl(note.author?.avatar ?? '');
    const meta = note.sourceKey ? extensionEntry?.annotationById.get(note.sourceKey) : undefined;
    const avatarPath = meta?.author
      ? extensionEntry?.profileById.get(meta.author)?.avatar
      : undefined;
    if (avatarPath && bookDoc) {
      const absPath = resolveExtensionPath(bookDoc, avatarPath);
      if (!absPath) return '';
      return extensionEntry?.avatarUrls.get(absPath) ?? '';
    }
    const avatar = note.author?.avatar ?? '';
    if (avatar.startsWith('blob:') || avatar.startsWith('data:')) return avatar;
    return '';
  };

  useEffect(() => {
    if (!bookHash || !bookDoc || !extensionEntry) return;
    const missing = new Set<string>();
    for (const note of notes) {
      if (note.origin !== 'extension' || !note.sourceKey) continue;
      const meta = extensionEntry.annotationById.get(note.sourceKey);
      const avatarPath = meta?.author
        ? extensionEntry.profileById.get(meta.author)?.avatar
        : undefined;
      if (!avatarPath) continue;
      const absPath = resolveExtensionPath(bookDoc, avatarPath);
      if (absPath && !extensionEntry.avatarUrls.has(absPath)) missing.add(avatarPath);
    }
    for (const avatarPath of missing) {
      void useEpubExtensionStore.getState().ensureAvatarUrl(bookHash, bookDoc, avatarPath);
    }
  }, [notes, bookHash, bookDoc, extensionEntry]);

  const sortedNotes = useMemo(() => {
    return [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [notes]);

  const handleShowAnnotation = (note: BookNote) => {
    if (!note.id) return;

    if (note.origin === 'extension') {
      if (appService?.isMobile) onDismiss();
      return;
    }

    if (appService?.isMobile) {
      onDismiss();
    }

    setHoveredBookKey('');
    setSideBarVisible(true);
    if (config?.viewSettings) {
      setConfig(bookKey, {
        viewSettings: { ...config.viewSettings, sideBarTab: 'annotations' },
      });
    }
  };

  return (
    <div
      className={clsx('annotation-notes absolute flex rounded-lg text-white')}
      style={{
        ...(isVertical
          ? {
              right: triangleDir === 'left' ? `${toolsVisible ? popupWidth + 16 : 0}px` : undefined,
              left: triangleDir === 'right' ? `${toolsVisible ? popupWidth + 16 : 0}px` : undefined,
              height: `${popupHeight}px`,
              maxWidth: `${maxSize}px`,
              overflowX: 'auto',
            }
          : {
              top: triangleDir === 'down' ? `${toolsVisible ? popupHeight + 16 : 0}px` : undefined,
              bottom: triangleDir === 'up' ? `${toolsVisible ? popupHeight + 16 : 0}px` : undefined,
              width: `${popupWidth}px`,
              maxHeight: `${maxSize}px`,
              overflowY: 'auto',
            }),
        scrollbarWidth: 'thin',
      }}
    >
      <div
        className={clsx('flex gap-4', isVertical ? 'h-full flex-row' : 'w-full flex-col')}
        style={
          isVertical
            ? {
                display: 'grid',
                gridAutoFlow: 'column',
                gridAutoColumns: 'max-content',
                minWidth: 'min-content',
                height: `${popupHeight}px`,
                maxHeight: `${popupHeight}px`,
              }
            : {}
        }
      >
        {sortedNotes.map((note, index) => (
          <div
            role='none'
            key={note.id || index}
            onClick={() => handleShowAnnotation?.(note)}
            className={clsx(
              'popup-container cursor-pointer rounded-lg bg-gray-600 shadow-lg transition-colors',
            )}
            style={
              isVertical
                ? {
                    minWidth: 'max-content',
                    height: `${popupHeight}px`,
                    maxHeight: `${popupHeight}px`,
                  }
                : {}
            }
          >
            {note.note && (
              <div
                dir='auto'
                className={clsx(
                  'm-4 hyphens-auto text-justify font-sans text-sm',
                  'not-eink:text-white eink:text-base-content',
                  isVertical && 'writing-vertical-rl',
                )}
                style={
                  isVertical
                    ? {
                        fontFeatureSettings: "'vrt2' 1, 'vert' 1",
                        minWidth: 'max-content',
                      }
                    : {}
                }
              >
                <div className={clsx('flex flex-col justify-between gap-2')}>
                  {!isOwnNote(note) && note.author && (
                    <span className='flex shrink-0 items-center gap-1 truncate text-sm text-white/50 sm:text-xs'>
                      {(note.author.avatar || note.origin === 'extension') && (
                        <span className='h-4 w-4 shrink-0'>
                          {getNoteAvatarUrl(note) ? (
                            <UserAvatar
                              url={getNoteAvatarUrl(note)}
                              size={16}
                              DefaultIcon={PiUserCircle}
                              fillContainer
                            />
                          ) : (
                            <span className='flex h-4 w-4 items-center justify-center rounded-full bg-white/20 text-[10px] leading-none'>
                              {(note.author.nickname ?? '').trim().charAt(0) || '?'}
                            </span>
                          )}
                        </span>
                      )}
                      {note.author.nickname && (
                        <span className='truncate'>{note.author.nickname}</span>
                      )}
                    </span>
                  )}
                  {note.note}
                  <span className='not-eink:text-white/50 eink:text-base-content/50 flex items-center gap-2 text-sm sm:text-xs'>
                    {dayjs(note.createdAt).fromNow()}
                    {note.origin === 'extension' && (
                      <span className='rounded border border-white/20 px-1.5 py-0.5 text-[10px] leading-none'>
                        {snapshotLabel}
                      </span>
                    )}
                  </span>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

export default AnnotationNotes;
