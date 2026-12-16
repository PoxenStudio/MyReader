import { useEffect, useState } from 'react';
import {
  audiobookSessionManager,
  type AudiobookPlaybackInfo,
  type AudiobookSession,
} from '@/services/audiobook/audiobookSessionManager';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';

export interface UseAudiobookSessionResult {
  session: AudiobookSession | null;
  isPlaying: boolean;
  playbackInfo: AudiobookPlaybackInfo | null;
}

// Bridges the plain-EventTarget AudiobookSessionManager singleton into React
// state for the player sheet / mini bar. Polls getPlaybackInfo() at 1s
// cadence while a session is active (the manager has no per-tick event of
// its own — <audio>'s native 'timeupdate' fires faster than the UI needs).
export function useAudiobookSession(): UseAudiobookSessionResult {
  const _ = useTranslation();
  const [session, setSession] = useState<AudiobookSession | null>(() =>
    audiobookSessionManager.getActiveSession(),
  );
  const [isPlaying, setIsPlaying] = useState(
    () => audiobookSessionManager.getPlaybackInfo()?.isPlaying ?? false,
  );
  const [playbackInfo, setPlaybackInfo] = useState<AudiobookPlaybackInfo | null>(() =>
    audiobookSessionManager.getPlaybackInfo(),
  );

  useEffect(() => {
    const onSessionChanged = () => {
      setSession(audiobookSessionManager.getActiveSession());
      setPlaybackInfo(audiobookSessionManager.getPlaybackInfo());
    };
    const onPlaybackState = (e: Event) => {
      const { state } = (e as CustomEvent<{ state: string }>).detail;
      setIsPlaying(state === 'playing');
    };
    // A failed track/stream leaves <audio> in a playing-looking state (the
    // spec does not pause on media errors), so reflect a real pause and tell
    // the user instead of showing a frozen progress bar.
    const onPlaybackError = () => {
      audiobookSessionManager.pause();
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('Audio playback failed'),
      });
    };
    audiobookSessionManager.addEventListener('session-changed', onSessionChanged);
    audiobookSessionManager.addEventListener('audiobook-playback-state', onPlaybackState);
    audiobookSessionManager.addEventListener('audiobook-playback-error', onPlaybackError);
    return () => {
      audiobookSessionManager.removeEventListener('session-changed', onSessionChanged);
      audiobookSessionManager.removeEventListener('audiobook-playback-state', onPlaybackState);
      audiobookSessionManager.removeEventListener('audiobook-playback-error', onPlaybackError);
    };
  }, [_]);

  useEffect(() => {
    if (!session) return;
    const tick = () => setPlaybackInfo(audiobookSessionManager.getPlaybackInfo());
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [session]);

  return { session, isPlaying, playbackInfo };
}
