import { useEffect, useState } from 'react';
import { isRemoteCoverUrl, fetchRemoteCoverObjectUrl } from '@/components/BookCover';
import { getOrCreateCoverObjectUrl, peekCachedCoverObjectUrl } from '@/utils/coverObjectUrlCache';

export interface ResolvedCoverState {
  url: string | null;
  loading: boolean;
  failed: boolean;
}

interface ResolveState {
  target: string | null;
  url: string | null;
  failed: boolean;
}

const resolveSync = (coverUrl: string | null): string | null => {
  if (!coverUrl) return null;
  if (!isRemoteCoverUrl(coverUrl)) return coverUrl;
  return peekCachedCoverObjectUrl(coverUrl) ?? null;
};

// Resolves a MyBooks cover URL for display outside the main library grid
// (mini player, player sheet, ...). On Tauri a direct MyBooks cover URL
// can't be used as a bare <img src> — see BookCover.tsx's
// fetchRemoteCoverObjectUrl — so it's fetched via tauriFetch and cached as
// a blob object URL instead.
export function useResolvedCoverUrlState(
  coverUrl: string | null | undefined,
  title: string,
  key: string,
): ResolvedCoverState {
  const target = coverUrl || null;
  const [state, setState] = useState<ResolveState>(() => ({
    target,
    url: resolveSync(target),
    failed: false,
  }));

  // When the requested URL changes, never expose the previous URL's resolved
  // blob during the render before the effect below updates state.
  const current: ResolveState =
    state.target === target ? state : { target, url: resolveSync(target), failed: false };

  useEffect(() => {
    if (!target) {
      setState((prev) =>
        prev.target === null && prev.url === null && !prev.failed
          ? prev
          : { target: null, url: null, failed: false },
      );
      return;
    }
    if (!isRemoteCoverUrl(target)) {
      setState((prev) =>
        prev.target === target && prev.url === target && !prev.failed
          ? prev
          : { target, url: target, failed: false },
      );
      return;
    }
    const cached = peekCachedCoverObjectUrl(target);
    if (cached) {
      setState((prev) =>
        prev.target === target && prev.url === cached && !prev.failed
          ? prev
          : { target, url: cached, failed: false },
      );
      return;
    }
    let cancelled = false;
    setState((prev) =>
      prev.target === target && prev.url === null && !prev.failed
        ? prev
        : { target, url: null, failed: false },
    );
    getOrCreateCoverObjectUrl(target, () => fetchRemoteCoverObjectUrl(target, title, key))
      .then((url) => {
        if (!cancelled) setState({ target, url, failed: false });
      })
      .catch(() => {
        if (!cancelled) setState({ target, url: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [target, title, key]);

  const loading = target !== null && current.url === null && !current.failed;
  return { url: current.url, loading, failed: current.failed };
}

export function useResolvedCoverUrl(
  coverUrl: string | null | undefined,
  title: string,
  key: string,
): string | null {
  return useResolvedCoverUrlState(coverUrl, title, key).url;
}
