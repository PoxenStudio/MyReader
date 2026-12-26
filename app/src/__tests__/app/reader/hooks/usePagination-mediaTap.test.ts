import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

// A touch tap on an image/table only opens the media viewer from the centre
// zone; in the page-turn zones it turns the page like any other tap, so paging
// through illustrated books doesn't keep opening the viewer by accident. A
// mouse or pen click on the media is deliberate and opens it wherever it lands.
const h = vi.hoisted(() => ({
  viewSettings: {} as Record<string, unknown>,
  viewState: { inited: true } as Record<string, unknown>,
  hoveredBookKey: null as string | null,
  setHoveredBookKey: vi.fn(),
  setTTSPlayerVisible: vi.fn(),
}));

vi.mock('@/utils/bridge', () => ({
  interceptKeys: vi.fn(),
  getScreenBrightness: vi.fn(),
  setScreenBrightness: vi.fn(),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobileApp: false } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    () => ({
      getViewSettings: () => h.viewSettings,
      getViewState: () => h.viewState,
      hoveredBookKey: h.hoveredBookKey,
      setHoveredBookKey: h.setHoveredBookKey,
    }),
    {
      getState: () => ({
        hoveredBookKey: h.hoveredBookKey,
        getViewState: () => h.viewState,
        setHoveredBookKey: h.setHoveredBookKey,
        setTTSPlayerVisible: h.setTTSPlayerVisible,
      }),
    },
  ),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getBookData: () => ({}) }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(
    (selector?: (s: unknown) => unknown) =>
      selector ? selector({ settings: {} }) : { settings: {} },
    { getState: () => ({ settings: {} }) },
  ),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: Object.assign(() => ({}), { getState: () => ({ sideBarBookKey: 'book-1' }) }),
}));

import { usePagination } from '@/app/reader/hooks/usePagination';
import type { FoliateView } from '@/types/view';

const BOOK_KEY = 'book-1';
const MEDIA = { elementType: 'image', src: 'blob:http://localhost/abc' };
// The view spans screen x 0..1000; the centre zone is 375..625.
const VIEW_WIDTH = 1000;

let postSpy: ReturnType<typeof vi.spyOn>;
let view: {
  renderer: { scrolled: boolean };
  book: { dir: 'ltr' };
  next: ReturnType<typeof vi.fn>;
  prev: ReturnType<typeof vi.fn>;
};

const setup = () => {
  view = { renderer: { scrolled: false }, book: { dir: 'ltr' }, next: vi.fn(), prev: vi.fn() };
  const viewRef = { current: view as unknown as FoliateView };
  const containerRef = {
    current: { getBoundingClientRect: () => ({ left: 0, width: VIEW_WIDTH }) } as HTMLDivElement,
  };
  return renderHook(() => usePagination(BOOK_KEY, viewRef, containerRef));
};

const tap = async (
  handlePageFlip: ReturnType<typeof usePagination>['handlePageFlip'],
  screenX: number,
  media?: typeof MEDIA,
  windowX?: number,
  pointerType?: string,
) => {
  await act(async () => {
    await handlePageFlip(
      new MessageEvent('message', {
        data: {
          type: 'iframe-single-click',
          bookKey: BOOK_KEY,
          screenX,
          ...(windowX !== undefined && { windowX }),
          ...(media && { media }),
          ...(pointerType && { pointerType }),
        },
      }),
    );
  });
};

const openedMedia = () =>
  postSpy.mock.calls
    .map((call: unknown[]) => call[0] as Record<string, unknown>)
    .filter((m: Record<string, unknown>) => m['type'] === 'iframe-open-media');

beforeEach(() => {
  vi.clearAllMocks();
  h.viewSettings = {};
  h.viewState = { inited: true };
  h.hoveredBookKey = null;
  postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('usePagination media taps', () => {
  test('a tap on an image in the centre zone opens the media viewer', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 500, MEDIA);

    expect(openedMedia()).toEqual([{ type: 'iframe-open-media', bookKey: BOOK_KEY, ...MEDIA }]);
    expect(view.next).not.toHaveBeenCalled();
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('a tap on an image in the right page-turn zone turns the page', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 900, MEDIA);

    expect(openedMedia()).toEqual([]);
    expect(view.next).toHaveBeenCalled();
    expect(h.setTTSPlayerVisible).not.toHaveBeenCalled();
  });

  test('a tap on an image in the left page-turn zone turns the page back', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 100, MEDIA);

    expect(openedMedia()).toEqual([]);
    expect(view.prev).toHaveBeenCalled();
    expect(h.setTTSPlayerVisible).not.toHaveBeenCalled();
  });

  test('a touch tap on an image in the left page-turn zone turns the page back', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 100, MEDIA, undefined, 'touch');

    expect(openedMedia()).toEqual([]);
    expect(view.prev).toHaveBeenCalled();
    expect(h.setTTSPlayerVisible).not.toHaveBeenCalled();
  });

  test('a mouse click on an image in the right page-turn zone opens the viewer', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 900, MEDIA, undefined, 'mouse');

    expect(openedMedia()).toEqual([{ type: 'iframe-open-media', bookKey: BOOK_KEY, ...MEDIA }]);
    expect(view.next).not.toHaveBeenCalled();
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('a mouse click on an image in the left page-turn zone opens the viewer', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 100, MEDIA, undefined, 'mouse');

    expect(openedMedia()).toEqual([{ type: 'iframe-open-media', bookKey: BOOK_KEY, ...MEDIA }]);
    expect(view.prev).not.toHaveBeenCalled();
  });

  test('a pen click on an image in a page-turn zone opens the viewer', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 900, MEDIA, undefined, 'pen');

    expect(openedMedia()).toEqual([{ type: 'iframe-open-media', bookKey: BOOK_KEY, ...MEDIA }]);
    expect(view.next).not.toHaveBeenCalled();
  });

  test('with tap-to-turn disabled, a tap anywhere on an image opens the viewer', async () => {
    h.viewSettings = { disableClick: true };
    const { result } = setup();
    await tap(result.current.handlePageFlip, 900, MEDIA);

    expect(openedMedia()).toHaveLength(1);
    expect(view.next).not.toHaveBeenCalled();
  });

  test('a tap in a window away from the screen origin uses window coordinates', async () => {
    const { result } = setup();
    // Split-screen puts the window in a right-hand pane: the screen position
    // is offset far to the right, but the tap is in the middle of the page in
    // window coordinates, so it must still toggle the toolbar.
    await tap(result.current.handlePageFlip, 1500, undefined, 500);

    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(view.next).not.toHaveBeenCalled();
    expect(view.prev).not.toHaveBeenCalled();
  });

  test('window coordinates also decide the page-turn side', async () => {
    const { result } = setup();
    // The screen position (left) and the window position (right) disagree;
    // the window one must win, otherwise this is a page turn the wrong way.
    await tap(result.current.handlePageFlip, 100, undefined, 900);

    expect(view.next).toHaveBeenCalled();
    expect(view.prev).not.toHaveBeenCalled();
    expect(h.setHoveredBookKey).not.toHaveBeenCalled();
  });

  test('a non-finite windowX falls back to screen coordinates', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 500, undefined, NaN);

    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
  });

  test('the screen fallback subtracts a non-zero window origin', async () => {
    const { result } = setup();
    const original = Object.getOwnPropertyDescriptor(window, 'screenX');
    Object.defineProperty(window, 'screenX', { configurable: true, value: 640 });
    try {
      // 1140 on screen = 500 inside a window whose left edge sits at 640.
      await tap(result.current.handlePageFlip, 1140);
    } finally {
      if (original) Object.defineProperty(window, 'screenX', original);
    }

    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(view.next).not.toHaveBeenCalled();
  });

  test('a centre tap without media still toggles the toolbar', async () => {
    const { result } = setup();
    await tap(result.current.handlePageFlip, 500);

    expect(openedMedia()).toEqual([]);
    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
  });

  test('a centre tap hides the TTS mini player together with the toolbar', async () => {
    h.viewState = { inited: true, ttsEnabled: true, ttsPlayerVisible: true };
    const { result } = setup();
    await tap(result.current.handlePageFlip, 500);

    expect(h.setHoveredBookKey).toHaveBeenCalledWith(null);
    expect(h.setTTSPlayerVisible).toHaveBeenCalledWith(BOOK_KEY, false);
  });

  test('a centre tap brings the toolbar and the mini player back when both are hidden', async () => {
    h.viewState = { inited: true, ttsEnabled: true, ttsPlayerVisible: false };
    const { result } = setup();
    await tap(result.current.handlePageFlip, 500);

    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(h.setTTSPlayerVisible).toHaveBeenCalledWith(BOOK_KEY, true);
  });

  test('a centre tap does not touch the mini player when TTS is not active', async () => {
    h.viewState = { inited: true, ttsPlayerVisible: false };
    const { result } = setup();
    await tap(result.current.handlePageFlip, 500);

    expect(h.setHoveredBookKey).toHaveBeenCalledWith(BOOK_KEY);
    expect(h.setTTSPlayerVisible).not.toHaveBeenCalled();
  });

  test('a centre tap hides the chrome when only the chrome is visible', async () => {
    h.hoveredBookKey = BOOK_KEY;
    h.viewState = { inited: true, ttsEnabled: true, ttsPlayerVisible: false };
    const { result } = setup();
    await tap(result.current.handlePageFlip, 500);

    expect(h.setHoveredBookKey).toHaveBeenCalledWith(null);
    expect(h.setTTSPlayerVisible).toHaveBeenCalledWith(BOOK_KEY, false);
  });
});
