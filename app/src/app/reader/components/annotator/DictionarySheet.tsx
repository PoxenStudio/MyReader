'use client';

import React from 'react';

import Dialog from '@/components/Dialog';
import {
  useDictionaryResults,
  DictionaryResultsHeader,
  DictionaryResultsBody,
} from './DictionaryResultsView';

interface DictionarySheetProps {
  word: string;
  lang?: string;
  onDismiss: () => void;
  onManage?: () => void;
  onAddNote?: (text: string) => void;
  isKnownWord?: boolean;
  onToggleKnownWord?: () => void;
}

const DictionarySheet: React.FC<DictionarySheetProps> = ({
  word,
  lang,
  onDismiss,
  onManage,
  onAddNote,
  isKnownWord,
  onToggleKnownWord,
}) => {
  const state = useDictionaryResults({ word, lang, onAddNote });
  return (
    <Dialog
      isOpen
      snapHeight={0.75}
      dismissible
      header={
        <DictionaryResultsHeader
          // The -mt-4 compensates for Dialog's drag handle, which is `sm:hidden`
          // (shown only below sm). Mirror that breakpoint so on sm+ (no handle)
          // the header isn't pulled up into the top edge.
          headerClassName='-mt-4 sm:mt-0'
          currentWord={state.currentWord}
          canGoBack={state.canGoBack}
          goBack={state.goBack}
          onManage={onManage}
          onSpeak={state.speakWord}
          speaking={state.isSpeaking}
          isKnownWord={isKnownWord}
          onToggleKnownWord={onToggleKnownWord}
        />
      }
      contentClassName='!px-0 !mt-0'
      onClose={onDismiss}
    >
      <DictionaryResultsBody {...state} onAddNote={onAddNote} />
    </Dialog>
  );
};

export default DictionarySheet;
