import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MyBooksBooklistCover } from '@/services/mybooksService';

vi.mock('@/hooks/useTranslation', () => {
  const translate = (key: string) => key;
  return { useTranslation: () => translate };
});

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasHaptics: false } }),
}));

vi.mock('@tauri-apps/plugin-haptics', () => ({
  impactFeedback: vi.fn(async () => undefined),
}));

const sfxSpies = vi.hoisted(() => ({
  tick: vi.fn(),
  snap: vi.fn(),
  flip: vi.fn(),
  fastFlip: vi.fn(),
  unlock: vi.fn(),
}));
vi.mock('@/services/booklistSfx', () => ({
  booklistSfx: {
    getSettings: () => ({ enabled: true, volume: 0.6 }),
    setEnabled: vi.fn(),
    setVolume: vi.fn(),
    unlock: () => sfxSpies.unlock(),
    playTick: () => sfxSpies.tick(),
    playSnap: () => sfxSpies.snap(),
    playFlip: () => sfxSpies.flip(),
    playFastFlip: () => sfxSpies.fastFlip(),
  },
}));

import BookFlowShelf, {
  type BookFlowShelfHandle,
} from '@/app/library/components/booklists/BookFlowShelf';

const books: MyBooksBooklistCover[] = [
  { book_id: 1, title: 'One', img: '/get/cover/1.jpg', thumb: '', href: '/book/1' },
  { book_id: 2, title: 'Two', img: '/get/cover/2.jpg', thumb: '', href: '/book/2' },
  { book_id: 3, title: 'Three', img: '/get/cover/3.jpg', thumb: '', href: '/book/3' },
  { book_id: 4, title: 'Four', img: '/get/cover/4.jpg', thumb: '', href: '/book/4' },
];

const renderBack = (
  book: MyBooksBooklistCover,
  _index: number,
  options: { flipped: boolean; compact: boolean; interactive: boolean },
) => (
  <div data-testid={`back-${book.book_id}`}>
    {book.title} back
    <button type='button' tabIndex={options.interactive ? undefined : -1}>
      Back Action
    </button>
  </div>
);

describe('BookFlowShelf', () => {
  let rafQueue: FrameRequestCallback[] = [];
  let rafId = 0;
  let now = 1000;
  let activeChanges: number[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    rafQueue = [];
    rafId = 0;
    now = 1000;
    activeChanges = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb);
      return ++rafId;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      toJSON: () => ({}),
    } as DOMRect);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const flushFrame = (time: number) => {
    const callbacks = rafQueue;
    rafQueue = [];
    act(() => {
      callbacks.forEach((cb) => cb(time));
    });
  };

  const runFrames = (start = 16, maxFrames = 240) => {
    let time = start;
    for (let i = 0; i < maxFrames && rafQueue.length > 0; i++) {
      flushFrame(time);
      time += 16.7;
    }
  };

  const renderShelf = (ref?: React.RefObject<BookFlowShelfHandle | null>) =>
    render(
      <BookFlowShelf
        ref={ref}
        books={books}
        onActiveChange={(index) => activeChanges.push(index)}
        renderBack={renderBack}
      />,
    );

  it('renders the centered first book and flips it on tap or Enter', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const bookEl = stage.querySelector('[data-book-index="0"]') as HTMLElement;
    expect(bookEl).toBeTruthy();
    expect(bookEl.style.transform).toContain('translate3d(0.00px, 0.00px, 0.00px)');
    expect(bookEl.style.transform).toContain('rotateY(0.00deg)');

    const backFace = bookEl.querySelector('.bookflow-back') as HTMLElement;
    expect(backFace).toBeTruthy();
    expect(backFace.getAttribute('aria-hidden')).toBe('true');
    expect(backFace.hasAttribute('inert')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Back Action' })).toBeNull();

    fireEvent.pointerDown(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    expect(bookEl.querySelector('.bookflow-flip')?.className).toContain('is-flipped');
    expect(backFace.getAttribute('aria-hidden')).toBe('false');
    expect(backFace.hasAttribute('inert')).toBe(false);
    expect(screen.getByRole('button', { name: 'Back Action' })).toBeTruthy();
    expect(sfxSpies.flip).toHaveBeenCalledTimes(1);

    act(() => {
      fireEvent.keyDown(stage, { key: 'Enter' });
    });
    expect(bookEl.querySelector('.bookflow-flip')?.className).not.toContain('is-flipped');
    // Still mounted while the closing transition plays, but hidden from a11y.
    expect(bookEl.querySelector('.bookflow-back')).toBeTruthy();
    expect(bookEl.querySelector('.bookflow-back')?.getAttribute('aria-hidden')).toBe('true');
    expect(sfxSpies.flip).toHaveBeenCalledTimes(2);
  });

  it('does not intercept Enter pressed on a focused back-face control', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const bookEl = stage.querySelector('[data-book-index="0"]') as HTMLElement;

    fireEvent.pointerDown(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    const backButton = screen.getByRole('button', { name: 'Back Action' });

    act(() => {
      fireEvent.keyDown(backButton, { key: 'Enter' });
      fireEvent.keyDown(backButton, { key: ' ' });
    });

    expect(bookEl.querySelector('.bookflow-flip')?.className).toContain('is-flipped');
    expect(sfxSpies.flip).toHaveBeenCalledTimes(1);
  });

  it('keeps the closing back face mounted when navigating away from a flipped book', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const bookEl = stage.querySelector('[data-book-index="0"]') as HTMLElement;

    fireEvent.pointerDown(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    expect(bookEl.querySelector('.bookflow-flip')?.className).toContain('is-flipped');

    act(() => {
      fireEvent.keyDown(stage, { key: 'ArrowRight' });
    });
    // The old book is rotating back; its back face must stay in the DOM for
    // the first half of the transition.
    expect(bookEl.querySelector('.bookflow-flip')?.className).not.toContain('is-flipped');
    expect(screen.getByTestId('back-1')).toBeTruthy();
    runFrames();
  });

  it('keeps every hidden back face inert and out of the tab order', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const backs = Array.from(stage.querySelectorAll('.bookflow-back'));
    expect(backs.length).toBeGreaterThan(0);
    for (const face of backs) {
      expect(face.getAttribute('aria-hidden')).toBe('true');
      expect(face.hasAttribute('inert')).toBe(true);
      expect(face.querySelector('button')?.tabIndex).toBe(-1);
    }
  });

  it('does not cancel an in-flight snap when the stage is tapped', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    act(() => {
      fireEvent.keyDown(stage, { key: 'ArrowRight' });
    });
    flushFrame(16); // spring has started moving but is not settled
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 500, clientY: 300 });
    runFrames(40, 240);
    expect(activeChanges[activeChanges.length - 1]).toBe(1);
  });

  it('advances one book for a single pixel-mode mouse wheel notch', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    act(() => {
      stage.dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 }),
      );
    });
    expect(activeChanges).toContain(1);
  });

  it('normalizes line-mode wheel deltas and ignores Ctrl+wheel zoom', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    act(() => {
      stage.dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100, ctrlKey: true }),
      );
    });
    expect(activeChanges).toEqual([]);

    act(() => {
      stage.dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 3, deltaMode: 1 }),
      );
    });
    expect(activeChanges).toContain(1);
  });

  it('steps through books with the keyboard and settles with the snap sound', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });

    act(() => {
      fireEvent.keyDown(stage, { key: 'ArrowRight' });
    });
    expect(rafQueue.length).toBeGreaterThan(0);
    runFrames();

    expect(activeChanges).toContain(1);
    expect(sfxSpies.tick).toHaveBeenCalled();
    expect(sfxSpies.snap).toHaveBeenCalled();

    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    expect(second.style.transform).toContain('rotateY(0.00deg)');

    act(() => {
      fireEvent.keyDown(stage, { key: 'ArrowLeft' });
    });
    runFrames(16, 240);
    expect(activeChanges[activeChanges.length - 1]).toBe(0);
  });

  it('does not flip the old cover when Enter arrives during an in-flight navigation', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });

    act(() => {
      fireEvent.keyDown(stage, { key: 'ArrowRight' });
      fireEvent.keyDown(stage, { key: 'Enter' });
    });
    expect(document.querySelector('.bookflow-flip.is-flipped')).toBeNull();
    expect(sfxSpies.flip).not.toHaveBeenCalled();

    runFrames();
    expect(activeChanges[activeChanges.length - 1]).toBe(1);
    expect(document.querySelector('.bookflow-flip.is-flipped')).toBeNull();
    expect(sfxSpies.flip).not.toHaveBeenCalled();
  });

  it('closes a flipped cover with Escape from inside its back-face controls', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    act(() => {
      fireEvent.keyDown(stage, { key: 'Enter' });
    });
    const bookEl = stage.querySelector('[data-book-index="0"]') as HTMLElement;
    expect(bookEl.querySelector('.bookflow-flip')?.className).toContain('is-flipped');

    const backButton = bookEl.querySelector('.bookflow-back button') as HTMLButtonElement;
    act(() => {
      fireEvent.keyDown(backButton, { key: 'Escape' });
    });
    expect(bookEl.querySelector('.bookflow-flip')?.className).not.toContain('is-flipped');
  });

  it('drags horizontally, follows the pointer, and snaps to the next book', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const bookEl = stage.querySelector('[data-book-index="0"]') as HTMLElement;

    now = 1000;
    fireEvent.pointerDown(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    flushFrame(16);
    for (let i = 0; i < 4; i++) {
      now += 30;
      fireEvent.pointerMove(stage, { pointerId: 1, clientX: 500 - (i + 1) * 40, clientY: 300 });
      flushFrame(16 + (i + 1) * 30);
    }
    expect(bookEl.style.transform).not.toContain('translate3d(0.00px, 0.00px, 0.00px)');

    now += 30;
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 340, clientY: 300 });
    runFrames(100, 240);

    expect(activeChanges).toContain(1);
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    expect(second.style.transform).toContain('rotateY(0.00deg)');
    expect(sfxSpies.snap).toHaveBeenCalled();
  });

  it('keeps full cover URLs stable while books approach the center', () => {
    const shelves: MyBooksBooklistCover[] = [
      {
        book_id: 11,
        title: 'One',
        img: '/get/cover/11.jpg',
        thumb: '/get/thumb_240_320/11.jpg',
        href: '/book/11',
      },
      {
        book_id: 12,
        title: 'Two',
        img: '/get/cover/12.jpg',
        thumb: '/get/thumb_240_320/12.jpg',
        href: '/book/12',
      },
      {
        book_id: 13,
        title: 'Three',
        img: '/get/cover/13.jpg',
        thumb: '/get/thumb_240_320/13.jpg',
        href: '/book/13',
      },
    ];
    render(<BookFlowShelf books={shelves} renderBack={renderBack} />);
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const coverSrc = (index: number) =>
      stage.querySelector(`[data-book-index="${index}"] img`)?.getAttribute('src');

    expect(coverSrc(2)).toBe('/get/cover/13.jpg');

    act(() => {
      fireEvent.keyDown(stage, { key: 'ArrowRight' });
    });
    runFrames();

    expect(coverSrc(2)).toBe('/get/cover/13.jpg');
    expect(coverSrc(1)).toBe('/get/cover/12.jpg');
  });

  it('supports imperative next/prev and exposes the active index', () => {
    const ref = { current: null as BookFlowShelfHandle | null };
    renderShelf(ref);
    expect(ref.current?.getActiveIndex()).toBe(0);
    act(() => {
      ref.current?.next();
    });
    runFrames();
    expect(ref.current?.getActiveIndex()).toBe(1);
    expect(activeChanges[activeChanges.length - 1]).toBe(1);
    act(() => {
      ref.current?.prev();
    });
    runFrames(16, 240);
    expect(ref.current?.getActiveIndex()).toBe(0);
  });

  it('does not flip on a vertical drag', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const bookEl = stage.querySelector('[data-book-index="0"]') as HTMLElement;
    now = 1000;
    fireEvent.pointerDown(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    now += 20;
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 500, clientY: 330 });
    now += 20;
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 500, clientY: 330 });
    expect(bookEl.querySelector('.bookflow-flip')?.className).not.toContain('is-flipped');
  });

  it('drops stale drag velocity after holding still before release', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const bookEl = stage.querySelector('[data-book-index="0"]') as HTMLElement;

    now = 1000;
    fireEvent.pointerDown(bookEl, { pointerId: 1, clientX: 500, clientY: 300 });
    now = 1030;
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 400, clientY: 300 });
    flushFrame(50);
    now = 1060;
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 200, clientY: 300 });
    flushFrame(80);
    now = 1300; // held still for 240ms before releasing
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 200, clientY: 300 });
    runFrames(100, 240);

    // Position (~0.77) rounds to 1; stale velocity would have flung to 2.
    expect(activeChanges[activeChanges.length - 1]).toBe(1);
  });

  it('centers a side book and flips it only after the spring settles', () => {
    const intents: Array<number | null> = [];
    render(
      <BookFlowShelf
        books={books}
        onActiveChange={(index) => activeChanges.push(index)}
        onFlipIntent={(index) => intents.push(index)}
        renderBack={renderBack}
      />,
    );
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;

    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });

    expect(intents).toEqual([1]);
    expect(second.querySelector('.bookflow-flip')?.className).not.toContain('is-flipped');
    flushFrame(16);
    expect(second.querySelector('.bookflow-flip')?.className).not.toContain('is-flipped');

    runFrames(40, 240);
    expect(activeChanges[activeChanges.length - 1]).toBe(1);
    expect(second.querySelector('.bookflow-flip')?.className).toContain('is-flipped');
    expect(sfxSpies.flip).toHaveBeenCalledTimes(1);
    expect(intents[intents.length - 1]).toBeNull();
  });

  it('only flips the final target when another side book is tapped mid-flight', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    const third = stage.querySelector('[data-book-index="2"]') as HTMLElement;

    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });
    flushFrame(16);
    flushFrame(32);

    fireEvent.pointerDown(third, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(third, { pointerId: 1, clientX: 500, clientY: 300 });
    runFrames(60, 240);

    expect(activeChanges[activeChanges.length - 1]).toBe(2);
    expect(third.querySelector('.bookflow-flip')?.className).toContain('is-flipped');
    expect(second.querySelector('.bookflow-flip')?.className).not.toContain('is-flipped');
    expect(sfxSpies.flip).toHaveBeenCalledTimes(1);
  });

  it('flips immediately when reduced motion is preferred', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes('prefers-reduced-motion'),
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;

    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });

    expect(activeChanges[activeChanges.length - 1]).toBe(1);
    expect(second.querySelector('.bookflow-flip')?.className).toContain('is-flipped');
    expect(sfxSpies.flip).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending flip when a drag starts before arrival', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;

    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });
    flushFrame(16);

    now = 1200;
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 500, clientY: 300 });
    now += 20;
    fireEvent.pointerMove(stage, { pointerId: 2, clientX: 450, clientY: 300 });
    flushFrame(50);
    now += 20;
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 440, clientY: 300 });
    runFrames(100, 240);

    expect(document.querySelector('.bookflow-flip.is-flipped')).toBeNull();
    expect(sfxSpies.flip).not.toHaveBeenCalled();
  });

  it('cancels a pending flip on a blank stage tap without stopping navigation', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;

    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });
    flushFrame(16);

    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 40, clientY: 40 });
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 40, clientY: 40 });
    runFrames(40, 240);

    expect(activeChanges[activeChanges.length - 1]).toBe(1);
    expect(document.querySelector('.bookflow-flip.is-flipped')).toBeNull();
    expect(sfxSpies.flip).not.toHaveBeenCalled();
  });

  it('cancels a pending flip when the wheel takes over', () => {
    renderShelf();
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;

    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });
    flushFrame(16);

    act(() => {
      stage.dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 }),
      );
    });
    runFrames(40, 240);

    expect(document.querySelector('.bookflow-flip.is-flipped')).toBeNull();
    expect(sfxSpies.flip).not.toHaveBeenCalled();
  });

  it('fast-jumps far destinations without ticks and flips on arrival', () => {
    const many: MyBooksBooklistCover[] = Array.from({ length: 30 }, (_, index) => ({
      book_id: index + 1,
      title: `Book ${index + 1}`,
      img: `/get/cover/${index + 1}.jpg`,
      thumb: '',
      href: `/book/${index + 1}`,
    }));
    const ref = { current: null as BookFlowShelfHandle | null };
    render(
      <BookFlowShelf
        ref={ref}
        books={many}
        onActiveChange={(index) => activeChanges.push(index)}
        renderBack={renderBack}
      />,
    );

    act(() => {
      ref.current?.jumpTo(20, { flipOnArrive: true });
    });

    expect(activeChanges).toEqual([20]);
    expect(sfxSpies.tick).not.toHaveBeenCalled();
    expect(sfxSpies.fastFlip).toHaveBeenCalledTimes(1);
    expect(sfxSpies.flip).toHaveBeenCalledTimes(1);
    const target = document.querySelector('[data-book-index="20"]');
    expect(target?.querySelector('.bookflow-flip')?.className).toContain('is-flipped');
    expect(ref.current?.getActiveIndex()).toBe(20);
  });

  it('keeps the landing feedback for index jumps under reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes('prefers-reduced-motion'),
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
    const ref = { current: null as BookFlowShelfHandle | null };
    renderShelf(ref);

    act(() => {
      ref.current?.jumpTo(1, { feedback: true });
    });
    expect(activeChanges[activeChanges.length - 1]).toBe(1);
    expect(sfxSpies.fastFlip).toHaveBeenCalledTimes(1);
  });

  it('remaps a pending flip when the books array reorders', () => {
    const reordered: MyBooksBooklistCover[] = [
      { book_id: 9, title: 'Nine', img: '', thumb: '', href: '' },
      ...books,
    ];
    const ref = { current: null as BookFlowShelfHandle | null };
    const view = render(
      <BookFlowShelf
        ref={ref}
        books={books}
        onActiveChange={(index) => activeChanges.push(index)}
        renderBack={renderBack}
      />,
    );
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const second = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    fireEvent.pointerDown(second, { pointerId: 1, clientX: 500, clientY: 300 });
    fireEvent.pointerUp(second, { pointerId: 1, clientX: 500, clientY: 300 });

    view.rerender(
      <BookFlowShelf
        ref={ref}
        books={reordered}
        onActiveChange={(index) => activeChanges.push(index)}
        renderBack={renderBack}
      />,
    );
    runFrames(40, 240);

    const moved = document.querySelector('[data-book-index="2"]');
    expect(moved?.querySelector('.bookflow-flip')?.className).toContain('is-flipped');
  });

  it('springs to nearby destinations when jumping by index', () => {
    const ref = { current: null as BookFlowShelfHandle | null };
    renderShelf(ref);

    act(() => {
      ref.current?.jumpTo(2);
    });
    expect(sfxSpies.fastFlip).not.toHaveBeenCalled();
    runFrames();
    expect(ref.current?.getActiveIndex()).toBe(2);
  });

  it('sizes each book face from its natural cover aspect ratio', () => {
    const custom: MyBooksBooklistCover[] = [
      { book_id: 501, title: 'Tall', img: '/get/cover/aspect-tall.jpg', thumb: '', href: '' },
      { book_id: 502, title: 'Wide', img: '/get/cover/aspect-wide.jpg', thumb: '', href: '' },
    ];
    render(<BookFlowShelf books={custom} renderBack={renderBack} />);
    const stage = screen.getByRole('region', { name: 'Book Flow Shelf' });
    const tallEl = stage.querySelector('[data-book-index="0"]') as HTMLElement;
    const wideEl = stage.querySelector('[data-book-index="1"]') as HTMLElement;
    expect(tallEl.style.width).toBe('320px');
    expect(tallEl.style.height).toBe('467px');
    expect(tallEl.querySelector('img')?.className).toContain('object-contain');

    const tallImg = tallEl.querySelector('img') as HTMLImageElement;
    Object.defineProperty(tallImg, 'naturalWidth', { value: 300, configurable: true });
    Object.defineProperty(tallImg, 'naturalHeight', { value: 600, configurable: true });
    fireEvent.load(tallImg);

    expect(tallEl.style.width).toBe('234px');
    expect(tallEl.style.height).toBe('467px');
    expect(tallEl.style.getPropertyValue('--bf-t')).toBe('13px');
    expect(tallEl.style.transform).toContain('translate3d(0.00px, 0.00px, 0.00px)');

    const wideImg = wideEl.querySelector('img') as HTMLImageElement;
    Object.defineProperty(wideImg, 'naturalWidth', { value: 800, configurable: true });
    Object.defineProperty(wideImg, 'naturalHeight', { value: 400, configurable: true });
    fireEvent.load(wideImg);

    expect(wideEl.style.width).toBe('934px');
    expect(wideEl.style.height).toBe('467px');
  });
});
