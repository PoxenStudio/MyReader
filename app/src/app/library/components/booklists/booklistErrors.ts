import { MyBooksApiError } from '@/services/mybooksService';
import { stubTranslation as _ } from '@/utils/misc';

/**
 * Maps a booklist request failure to an i18n key. Callers translate at render
 * time via `_()` so async loading state/effects never depend on the
 * translation function's identity.
 */
export function getBooklistErrorKey(error: unknown, fallback: string): string {
  if (error instanceof MyBooksApiError) {
    if (error.err === 'module.disabled') {
      return _('Booklists are not enabled on this MyBooks server');
    }
    if (error.err === 'booklist.not_found') {
      return _('This booklist no longer exists');
    }
    if (error.err === 'permission.denied') {
      return _('You do not have permission to view this booklist');
    }
  }
  return fallback;
}
