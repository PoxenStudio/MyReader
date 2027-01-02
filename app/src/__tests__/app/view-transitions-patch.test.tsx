import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { ViewTransitions } from 'next-view-transitions';

const navigationState = vi.hoisted(() => ({ pathname: '/library' }));

vi.mock('next/navigation', () => ({
  usePathname: () => navigationState.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('next/link', () => ({ default: () => null }));

describe('next-view-transitions patch', () => {
  const originalUrl = window.location.href;
  let startViewTransition: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    navigationState.pathname = '/library';
    window.history.replaceState(null, '', '/library?source=cloud&type=booklists');
    startViewTransition = vi.fn(() => ({
      ready: Promise.resolve(),
      finished: Promise.resolve(),
      updateCallbackDone: Promise.resolve(),
      skipTransition: vi.fn(),
    }));
    Object.defineProperty(document, 'startViewTransition', {
      value: startViewTransition,
      configurable: true,
    });
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', originalUrl);
    Reflect.deleteProperty(document, 'startViewTransition');
  });

  it('skips view transitions for query-only popstate traversals', () => {
    render(
      <ViewTransitions>
        <div />
      </ViewTransitions>,
    );
    window.history.replaceState(null, '', '/library?source=cloud&type=booklists&list=7');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(startViewTransition).not.toHaveBeenCalled();
  });

  it('keeps route view transitions when a popstate changes pathname', () => {
    render(
      <ViewTransitions>
        <div />
      </ViewTransitions>,
    );
    window.history.replaceState(null, '', '/reader');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(startViewTransition).toHaveBeenCalledTimes(1);
  });

  it('keeps route view transitions when a popstate changes hash', () => {
    window.history.replaceState(null, '', '/library#shelf');
    render(
      <ViewTransitions>
        <div />
      </ViewTransitions>,
    );
    window.history.replaceState(null, '', '/library#detail');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(startViewTransition).toHaveBeenCalledTimes(1);
  });
});
