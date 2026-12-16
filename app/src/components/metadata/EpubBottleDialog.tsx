import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useBookDataStore } from '@/store/bookDataStore';
import { useEpubExtensionStore } from '@/store/epubExtensionStore';
import { BookDoc } from '@/libs/document';
import { resolveExtensionPath } from '@/services/epubExtension';
import { formatDate } from '@/utils/book';
import Dialog from '@/components/Dialog';

interface EpubBottleDialogProps {
  isOpen: boolean;
  bookKey: string;
  onClose: () => void;
}

const BottleAvatar: React.FC<{
  bookHash: string;
  bookDoc: BookDoc;
  avatarPath?: string;
  nickname: string;
}> = ({ bookHash, bookDoc, avatarPath, nickname }) => {
  const [failed, setFailed] = useState(false);
  const absPath = avatarPath ? resolveExtensionPath(bookDoc, avatarPath) : null;
  const avatarUrl = useEpubExtensionStore((state) =>
    absPath ? (state.entries[bookHash]?.avatarUrls.get(absPath) ?? '') : '',
  );

  useEffect(() => {
    if (!avatarPath) return;
    void useEpubExtensionStore.getState().ensureAvatarUrl(bookHash, bookDoc, avatarPath);
  }, [bookHash, bookDoc, avatarPath]);

  useEffect(() => {
    setFailed(false);
  }, [avatarUrl]);

  const initial = nickname.trim().charAt(0) || '?';
  return (
    <span className='eink-bordered bg-base-200 flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full'>
      {avatarUrl && !failed ? (
        <img
          src={avatarUrl}
          alt={nickname}
          className='h-full w-full object-cover'
          onError={() => setFailed(true)}
        />
      ) : (
        <span className='text-base-content/70 text-sm font-semibold'>{initial}</span>
      )}
    </span>
  );
};

const EpubBottleDialog: React.FC<EpubBottleDialogProps> = ({ isOpen, bookKey, onClose }) => {
  const _ = useTranslation();
  const getBookData = useBookDataStore((state) => state.getBookData);
  const bookData = getBookData(bookKey);
  const bookHash = bookData?.book?.hash;
  const bookDoc = bookData?.bookDoc;
  const entry = useEpubExtensionStore((state) => (bookHash ? state.entries[bookHash] : undefined));
  const ready = entry?.status === 'ready';
  const bottles = useMemo(
    () =>
      [...(entry?.bottles ?? [])].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    [entry?.bottles],
  );

  useEffect(() => {
    if (isOpen && !ready) onClose();
  }, [isOpen, ready, onClose]);

  useEffect(() => {
    if (isOpen) {
      console.log(`[epub-ext] bottle dialog open hash=${bookHash ?? ''} count=${bottles.length}`);
    }
  }, [isOpen, bookHash, bottles.length]);

  if (!isOpen) return null;

  return (
    <Dialog
      title={_('Drift Bottles')}
      isOpen={isOpen}
      onClose={onClose}
      boxClassName='sm:min-w-[480px] sm:max-w-[480px] sm:h-auto sm:max-h-[90%]'
      contentClassName='!px-6 !py-4'
    >
      {bottles.length === 0 ? (
        <p className='text-neutral-content py-6 text-center text-sm'>{_('No drift bottles yet')}</p>
      ) : (
        <div className='divide-base-200 divide-y'>
          {bottles.map((bottle) => {
            const profile = entry?.profileById.get(bottle.author);
            const nickname = profile?.nickname ?? '';
            return (
              <div key={bottle.id} className='flex gap-3 py-3'>
                {bookHash && bookDoc && (
                  <BottleAvatar
                    bookHash={bookHash}
                    bookDoc={bookDoc}
                    avatarPath={profile?.avatar}
                    nickname={nickname}
                  />
                )}
                <div className='min-w-0 flex-1'>
                  <div className='flex flex-wrap items-baseline gap-2'>
                    <span className='font-bold'>{nickname}</span>
                    <span className='text-neutral-content text-xs'>
                      {formatDate(Date.parse(bottle.createdAt), true)}
                    </span>
                  </div>
                  {bottle.address && (
                    <p className='text-neutral-content text-xs'>{bottle.address}</p>
                  )}
                  <p className='mt-1 text-sm break-words whitespace-pre-wrap'>{bottle.message}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Dialog>
  );
};

export default EpubBottleDialog;
