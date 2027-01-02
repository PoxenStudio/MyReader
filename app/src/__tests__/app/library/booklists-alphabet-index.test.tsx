import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  buildBooklistIndex,
  sortBooklistBooks,
} from '@/app/library/components/booklists/booklistIndex';

vi.mock('@/hooks/useTranslation', () => {
  const translate = (key: string, options?: Record<string, unknown>) =>
    options ? key.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(options[name])) : key;
  return { useTranslation: () => translate };
});

import BooklistAlphabetIndex from '@/app/library/components/booklists/BooklistAlphabetIndex';

const titles = ['Dune', '基督山伯爵', '百年孤独', '三体', '1984', 'Apple', '红楼梦'];
const groups = buildBooklistIndex(sortBooklistBooks(titles.map((title) => ({ title }))));

const getNav = () => screen.getByRole('navigation', { name: 'Alphabet index' });
const getLetter = (letter: string) =>
  getNav().querySelector(`[data-index-letter="${letter}"]`) as HTMLButtonElement;

describe('BooklistAlphabetIndex', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders all 27 letters with disabled empty groups, labels and aria-current', () => {
    render(<BooklistAlphabetIndex groups={groups} activeLetter='D' onSelect={vi.fn()} />);
    const nav = getNav();

    expect(nav.querySelectorAll('button')).toHaveLength(27);
    expect(getLetter('A').disabled).toBe(false);
    expect(getLetter('A').getAttribute('aria-label')).toBe('A · 1 book');
    expect(getLetter('I').disabled).toBe(true);
    expect(getLetter('D').getAttribute('aria-current')).toBe('true');
    expect(getLetter('A').getAttribute('aria-current')).toBeNull();
    // Roving tabindex centers on the active letter.
    expect(getLetter('D').tabIndex).toBe(0);
    expect(getLetter('A').tabIndex).toBe(-1);
  });

  it('shows a hover bubble with count and at most two titles, then hides after 600ms', () => {
    vi.useFakeTimers();
    const many: { title: string }[] = [
      { title: 'Apple' },
      { title: 'Apollo' },
      { title: 'Anchor' },
      { title: 'Dune' },
    ];
    const multiGroups = buildBooklistIndex(sortBooklistBooks(many));
    render(<BooklistAlphabetIndex groups={multiGroups} activeLetter={null} onSelect={vi.fn()} />);

    fireEvent.pointerEnter(getLetter('A'), { pointerType: 'mouse' });
    const bubble = screen.getByTestId('alphabet-index-bubble');
    expect(bubble.textContent).toContain('A');
    expect(bubble.textContent).toContain('3 books');
    expect(bubble.textContent).toContain('Anchor');
    expect(bubble.textContent).toContain('Apollo');
    expect(bubble.textContent).not.toContain('Apple');

    fireEvent.pointerLeave(getLetter('A'), { pointerType: 'mouse' });
    act(() => {
      vi.advanceTimersByTime(599);
    });
    expect(screen.getByTestId('alphabet-index-bubble')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByTestId('alphabet-index-bubble')).toBeNull();
  });

  it('commits a click on an enabled letter and ignores disabled letters', () => {
    const onSelect = vi.fn();
    render(<BooklistAlphabetIndex groups={groups} activeLetter={null} onSelect={onSelect} />);

    fireEvent.click(getLetter('J'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(
      'J',
      expect.objectContaining({ letter: 'J', startIndex: 4, count: 1 }),
    );

    onSelect.mockClear();
    fireEvent.pointerDown(getLetter('I'), { pointerId: 1, pointerType: 'touch', clientY: 5 });
    fireEvent.pointerUp(getLetter('I'), { pointerId: 1, pointerType: 'touch', clientY: 5 });
    fireEvent.click(getLetter('I'));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('previews throttled letters while dragging and commits once on release', () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    const onPreview = vi.fn();
    render(
      <BooklistAlphabetIndex
        groups={groups}
        activeLetter={null}
        onSelect={onSelect}
        onPreview={onPreview}
      />,
    );
    const nav = getNav();
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 28,
      bottom: 270,
      width: 28,
      height: 270,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerDown(getLetter('A'), {
      pointerId: 7,
      pointerType: 'touch',
      clientY: 5,
    });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onPreview).toHaveBeenLastCalledWith('A', expect.objectContaining({ letter: 'A' }));

    // Move to index 3 => letter D (27 rows over 270px = 10px each).
    fireEvent.pointerMove(nav, { pointerId: 7, pointerType: 'touch', clientY: 35 });
    expect(screen.getByTestId('alphabet-index-bubble').textContent).toContain('D');
    expect(onPreview).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(onPreview).toHaveBeenCalledTimes(2);
    expect(onPreview).toHaveBeenLastCalledWith(
      'D',
      expect.objectContaining({ letter: 'D', startIndex: 2, count: 1 }),
    );

    // Release on index 9 => letter J.
    fireEvent.pointerUp(nav, { pointerId: 7, pointerType: 'touch', clientY: 95 });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(
      'J',
      expect.objectContaining({ letter: 'J', startIndex: 4 }),
    );
  });

  it('moves focus with arrow keys and commits the focused letter', () => {
    const onSelect = vi.fn();
    render(<BooklistAlphabetIndex groups={groups} activeLetter='A' onSelect={onSelect} />);

    const a = getLetter('A');
    a.focus();
    fireEvent.keyDown(a, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(getLetter('B'));
    expect(onSelect).toHaveBeenLastCalledWith(
      'B',
      expect.objectContaining({ letter: 'B', startIndex: 1 }),
    );

    fireEvent.keyDown(getLetter('B'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(getLetter('A'));

    fireEvent.keyDown(getLetter('A'), { key: 'End' });
    expect(document.activeElement).toBe(getLetter('#'));
    expect(onSelect).toHaveBeenLastCalledWith(
      '#',
      expect.objectContaining({ letter: '#', startIndex: 6 }),
    );
  });

  it('shows a loading hint in the bubble while more pages are arriving', () => {
    render(
      <BooklistAlphabetIndex groups={groups} activeLetter={null} loadingMore onSelect={vi.fn()} />,
    );
    fireEvent.pointerEnter(getLetter('A'), { pointerType: 'mouse' });
    expect(screen.getByTestId('alphabet-index-bubble').textContent).toContain('Loading...');
  });

  it('keeps the last valid letter when a drag leaves the bar or releases on an empty letter', () => {
    const onSelect = vi.fn();
    render(<BooklistAlphabetIndex groups={groups} activeLetter={null} onSelect={onSelect} />);
    const nav = getNav();
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 28,
      bottom: 270,
      width: 28,
      height: 270,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerDown(getLetter('A'), {
      pointerId: 1,
      pointerType: 'touch',
      clientY: 5,
    });
    fireEvent.pointerMove(nav, { pointerId: 1, pointerType: 'touch', clientY: 400 });
    fireEvent.pointerUp(nav, { pointerId: 1, pointerType: 'touch', clientY: 400 });
    expect(onSelect).toHaveBeenLastCalledWith(
      'A',
      expect.objectContaining({ letter: 'A', startIndex: 0 }),
    );

    onSelect.mockClear();
    fireEvent.pointerDown(getLetter('B'), {
      pointerId: 2,
      pointerType: 'touch',
      clientY: 15,
    });
    // Index 4 => letter E, which has no books.
    fireEvent.pointerMove(nav, { pointerId: 2, pointerType: 'touch', clientY: 45 });
    // Empty letters must not replace the last valid bubble with "E · 0 books".
    const bubbleText = screen.getByTestId('alphabet-index-bubble').textContent ?? '';
    expect(bubbleText).toContain('百年孤独');
    expect(bubbleText).not.toContain('0 books');
    fireEvent.pointerUp(nav, { pointerId: 2, pointerType: 'touch', clientY: 45 });
    expect(onSelect).toHaveBeenLastCalledWith(
      'B',
      expect.objectContaining({ letter: 'B', startIndex: 1 }),
    );
  });

  it('ignores extra pointers and pointercancel commits nothing', () => {
    const onSelect = vi.fn();
    render(<BooklistAlphabetIndex groups={groups} activeLetter={null} onSelect={onSelect} />);
    const nav = getNav();
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 28,
      bottom: 270,
      width: 28,
      height: 270,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerDown(getLetter('A'), {
      pointerId: 1,
      pointerType: 'touch',
      clientY: 5,
    });
    fireEvent.pointerDown(getLetter('J'), {
      pointerId: 2,
      pointerType: 'touch',
      clientY: 95,
    });
    fireEvent.pointerMove(nav, { pointerId: 2, pointerType: 'touch', clientY: 185 });
    fireEvent.pointerUp(nav, { pointerId: 2, pointerType: 'touch', clientY: 185 });
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.pointerCancel(nav, { pointerId: 1, pointerType: 'touch', clientY: 5 });
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.pointerDown(getLetter('J'), {
      pointerId: 3,
      pointerType: 'touch',
      clientY: 95,
    });
    fireEvent.pointerUp(getLetter('J'), {
      pointerId: 3,
      pointerType: 'touch',
      clientY: 95,
    });
    expect(onSelect).toHaveBeenLastCalledWith(
      'J',
      expect.objectContaining({ letter: 'J', startIndex: 4 }),
    );
  });

  it('bends only the panel UI to follow the global mouse Y without altering labels', () => {
    render(<BooklistAlphabetIndex groups={groups} activeLetter={null} onSelect={vi.fn()} />);
    const nav = getNav();
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 36,
      bottom: 270,
      width: 36,
      height: 270,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const panel = nav.querySelector('[data-index-panel]') as SVGPathElement;
    const inner = (letter: string) =>
      nav.querySelector(`[data-index-letter="${letter}"] [data-index-inner]`) as HTMLElement;
    const flatPath = panel.getAttribute('d')!;

    fireEvent.pointerMove(window, { pointerType: 'mouse', clientY: 95 });
    expect(panel.getAttribute('d')).not.toBe(flatPath);
    // Letters are never transformed or scaled by the curve.
    expect(inner('J').style.transform).toBe('');
    expect(inner('A').style.transform).toBe('');
    const focusedLabel = inner('J').querySelector('[data-index-label]') as HTMLElement;
    expect(focusedLabel.className).toContain('text-primary');

    fireEvent.pointerMove(window, { pointerType: 'mouse', clientY: 5 });
    expect(panel.getAttribute('d')).not.toBe(flatPath);
    expect(inner('A').style.transform).toBe('');
    expect((inner('A').querySelector('[data-index-label]') as HTMLElement).className).toContain(
      'text-primary',
    );

    fireEvent.pointerOut(window, { pointerType: 'mouse', relatedTarget: null });
    expect(panel.getAttribute('d')).toBe(flatPath);
  });
});
