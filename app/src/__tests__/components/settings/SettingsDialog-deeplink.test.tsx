/**
 * SettingsDialog deep-link behavior:
 * - requestedPanel wins over a stale activeSettingsItemId (palette picked on a
 *   route where the dialog never mounted, then OPDS close asks for Integrations)
 * - color/wordlens ids parse to their real panels
 * - activeSettingsItemId is cleared when the dialog closes/unmounts
 * - requestedPanel is consumed and persisted to lastConfigPanel
 */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor, fireEvent, act } from '@testing-library/react';
import { useSettingsStore } from '@/store/settingsStore';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: () => 16,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: {}, envConfig: {} }),
}));

vi.mock('@/services/environment', () => ({
  getCommandPaletteShortcut: () => 'Ctrl+Shift+P',
}));

vi.mock('@/utils/rtl', () => ({
  getDirFromUILanguage: () => 'ltr',
}));

vi.mock('@/components/command-palette', () => ({
  useCommandPalette: () => ({ open: vi.fn() }),
}));

vi.mock('react-icons/ri', () => ({
  RiFontSize: () => null,
  RiShareLine: () => null,
  RiDashboardLine: () => null,
  RiTranslate: () => null,
}));
vi.mock('react-icons/vsc', () => ({ VscSymbolColor: () => null }));
vi.mock('react-icons/pi', () => ({
  PiDotsThreeVerticalBold: () => null,
  PiRobot: () => null,
  PiSpeakerHigh: () => null,
}));
vi.mock('react-icons/lia', () => ({ LiaHandPointerSolid: () => null }));
vi.mock('react-icons/io5', () => ({ IoAccessibilityOutline: () => null }));
vi.mock('react-icons/md', () => ({
  MdArrowBackIosNew: () => null,
  MdArrowForwardIos: () => null,
  MdChevronLeft: () => null,
  MdChevronRight: () => null,
  MdClose: () => null,
}));
vi.mock('react-icons/fi', () => ({ FiSearch: () => null }));

vi.mock('@/components/Dialog', () => ({
  default: ({ children, header }: { children: React.ReactNode; header?: React.ReactNode }) => (
    <div>
      {header}
      <div>{children}</div>
    </div>
  ),
}));

vi.mock('@/components/Dropdown', () => ({
  default: ({
    children,
    toggleButton,
  }: {
    children: React.ReactNode;
    toggleButton: React.ReactNode;
  }) => (
    <div>
      {toggleButton}
      {children}
    </div>
  ),
}));

vi.mock('@/components/settings/DialogMenu', () => ({ default: () => null }));

vi.mock('@/components/settings/FontPanel', () => ({
  default: () => (
    <div data-testid='panel-Font'>
      <div data-setting-id='settings.font.overrideBookFont' />
    </div>
  ),
}));
vi.mock('@/components/settings/LayoutPanel', () => ({
  default: () => (
    <div data-testid='panel-Layout'>
      <div data-setting-id='settings.layout.overrideBookLayout' />
    </div>
  ),
}));
vi.mock('@/components/settings/ThemePanel', () => ({
  default: () => (
    <div data-testid='panel-Theme'>
      <div data-setting-id='settings.color.themeMode' />
    </div>
  ),
}));
vi.mock('@/components/settings/ControlPanel', () => ({
  default: () => (
    <div data-testid='panel-Control'>
      <div data-setting-id='settings.control.scrolledMode' />
    </div>
  ),
}));
// Target row appears ~150ms after mount so the retry poll (not a single
// 100ms timeout) is required to find it.
vi.mock('@/components/settings/TTSPanel', async () => {
  const React = await vi.importActual<typeof import('react')>('react');
  return {
    default: () => {
      const [ready, setReady] = React.useState(false);
      React.useEffect(() => {
        const timer = setTimeout(() => setReady(true), 150);
        return () => clearTimeout(timer);
      }, []);
      return (
        <div data-testid='panel-TTS'>
          {ready ? <div data-setting-id='settings.tts.audioCache' /> : null}
        </div>
      );
    },
  };
});
vi.mock('@/components/settings/LangPanel', () => ({
  default: () => (
    <div data-testid='panel-Language'>
      <div data-setting-id='settings.wordlens.hintSize' />
    </div>
  ),
}));
vi.mock('@/components/settings/AIPanel', () => ({
  default: () => (
    <div data-testid='panel-AI'>
      <div data-setting-id='settings.ai.enableAssistant' />
    </div>
  ),
}));
vi.mock('@/components/settings/IntegrationsPanel', () => ({
  default: () => (
    <div data-testid='panel-Integrations'>
      <div data-setting-id='settings.integrations.nas' />
    </div>
  ),
}));
vi.mock('@/components/settings/MiscPanel', () => ({
  default: () => (
    <div data-testid='panel-Custom'>
      <div data-setting-id='settings.custom.contentCss' />
    </div>
  ),
}));

import SettingsDialog from '@/components/settings/SettingsDialog';

const scrollIntoViewMock = vi.fn();

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  if (!('ResizeObserver' in globalThis)) {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      value: ResizeObserverMock,
      writable: true,
      configurable: true,
    });
  }
  localStorage.clear();
  scrollIntoViewMock.mockReset();
  Element.prototype.scrollIntoView = scrollIntoViewMock;
  useSettingsStore.setState({
    isSettingsDialogOpen: true,
    activeSettingsItemId: null,
    requestedPanel: null,
    fontPanelView: 'main-fonts',
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSettingsStore.setState({
    isSettingsDialogOpen: false,
    activeSettingsItemId: null,
    requestedPanel: null,
  });
});

describe('SettingsDialog deep-links', () => {
  it('honors requestedPanel on mount, persists it and consumes the request', async () => {
    useSettingsStore.setState({ requestedPanel: 'Theme' });
    const { findByTestId } = render(<SettingsDialog bookKey='' />);

    expect(await findByTestId('panel-Theme')).toBeTruthy();
    expect(localStorage.getItem('lastConfigPanel')).toBe('Theme');
    expect(useSettingsStore.getState().requestedPanel).toBeNull();
  });

  it('parses color/wordlens ids to their real panels', async () => {
    localStorage.setItem('lastConfigPanel', 'Font');
    useSettingsStore.setState({ activeSettingsItemId: 'settings.color.themeMode' });
    const { findByTestId, unmount } = render(<SettingsDialog bookKey='' />);

    expect(await findByTestId('panel-Theme')).toBeTruthy();
    await waitFor(() => {
      expect(scrollIntoViewMock).toHaveBeenCalled();
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });
    unmount();

    localStorage.setItem('lastConfigPanel', 'Font');
    useSettingsStore.setState({ activeSettingsItemId: 'settings.wordlens.hintSize' });
    const second = render(<SettingsDialog bookKey='' />);
    expect(await second.findByTestId('panel-Language')).toBeTruthy();
    await waitFor(() => {
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });
  });

  it('does not let a stale item id hijack an explicit requestedPanel', async () => {
    useSettingsStore.setState({
      requestedPanel: 'Integrations',
      activeSettingsItemId: 'settings.wordlens.hintSize',
    });
    const { findByTestId, queryByTestId } = render(<SettingsDialog bookKey='' />);

    expect(await findByTestId('panel-Integrations')).toBeTruthy();
    expect(queryByTestId('panel-Language')).toBeNull();
    await waitFor(() => {
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });
  });

  it('switches panels when requestedPanel changes while already open', async () => {
    const { findByTestId } = render(<SettingsDialog bookKey='' />);
    expect(await findByTestId('panel-Font')).toBeTruthy();

    useSettingsStore.setState({ requestedPanel: 'TTS' });
    expect(await findByTestId('panel-TTS')).toBeTruthy();
    expect(useSettingsStore.getState().requestedPanel).toBeNull();
  });

  it('clears pending deep-link state on close', () => {
    localStorage.setItem('lastConfigPanel', 'Font');
    useSettingsStore.setState({
      activeSettingsItemId: 'settings.font.missingItem',
      requestedPanel: null,
      requestedSubPage: 'opds',
    });
    const { getAllByLabelText } = render(<SettingsDialog bookKey='' />);

    // The missing id leaves a pending retry timer; closing must cancel and clear.
    fireEvent.click(getAllByLabelText('Close')[0]!);
    expect(useSettingsStore.getState().isSettingsDialogOpen).toBe(false);
    expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    expect(useSettingsStore.getState().requestedPanel).toBeNull();
    expect(useSettingsStore.getState().requestedSubPage).toBeNull();
  });

  it('clears pending deep-link state after the dialog unmounts', async () => {
    localStorage.setItem('lastConfigPanel', 'Font');
    useSettingsStore.setState({
      activeSettingsItemId: 'settings.font.missingItem',
      requestedPanel: null,
    });
    const { unmount } = render(<SettingsDialog bookKey='' />);
    unmount();

    // Deferred cleanup runs after StrictMode's simulated unmount window.
    await waitFor(() => {
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });
  });

  it('honors a requestedPanel change while mounted even with a stale item id', async () => {
    const { findByTestId, queryByTestId } = render(<SettingsDialog bookKey='' />);
    expect(await findByTestId('panel-Font')).toBeTruthy();

    act(() => {
      useSettingsStore.setState({
        requestedPanel: 'Integrations',
        activeSettingsItemId: 'settings.font.defaultFontSize',
      });
    });

    expect(await findByTestId('panel-Integrations')).toBeTruthy();
    expect(queryByTestId('panel-Font')).toBeNull();
    await waitFor(() => {
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });
  });

  it('opens the Custom Fonts sub-page for the Manage Fonts deep-link', async () => {
    useSettingsStore.setState({
      requestedPanel: 'Font',
      activeSettingsItemId: 'settings.font.fonts',
      fontPanelView: 'main-fonts',
    });
    const { findByTestId } = render(<SettingsDialog bookKey='' />);

    expect(await findByTestId('panel-Font')).toBeTruthy();
    await waitFor(() => {
      expect(useSettingsStore.getState().fontPanelView).toBe('custom-fonts');
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });
  });

  it('polls for a late-rendered target instead of using a single 100ms timer', async () => {
    localStorage.setItem('lastConfigPanel', 'Font');
    useSettingsStore.setState({ activeSettingsItemId: 'settings.tts.audioCache' });
    render(<SettingsDialog bookKey='' />);

    await waitFor(
      () => {
        expect(scrollIntoViewMock).toHaveBeenCalled();
        expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
      },
      { timeout: 2000 },
    );
  });

  it('keeps deep-links and conflict resolution working under StrictMode', async () => {
    localStorage.setItem('lastConfigPanel', 'Font');
    useSettingsStore.setState({
      requestedPanel: 'Theme',
      activeSettingsItemId: 'settings.color.themeMode',
    });
    const first = render(
      <StrictMode>
        <SettingsDialog bookKey='' />
      </StrictMode>,
    );
    expect(await first.findByTestId('panel-Theme')).toBeTruthy();
    await waitFor(() => {
      expect(scrollIntoViewMock).toHaveBeenCalled();
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });

    cleanup();
    scrollIntoViewMock.mockReset();
    useSettingsStore.setState({
      requestedPanel: 'Integrations',
      activeSettingsItemId: 'settings.wordlens.hintSize',
    });
    const second = render(
      <StrictMode>
        <SettingsDialog bookKey='' />
      </StrictMode>,
    );
    expect(await second.findByTestId('panel-Integrations')).toBeTruthy();
    expect(second.queryByTestId('panel-Language')).toBeNull();
    await waitFor(() => {
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });
  });
});
