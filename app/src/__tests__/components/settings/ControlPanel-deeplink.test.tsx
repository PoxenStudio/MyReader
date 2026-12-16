/**
 * ControlPanel deep-link: "Customize Toolbar" opens the annotation toolbar
 * customizer sub-page and clears the one-shot item id.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';
import { useSettingsStore } from '@/store/settingsStore';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: {} }),
}));

const baseViewSettings = {
  scrolled: false,
  noContinuousScroll: false,
  scrollingOverlap: 0,
  hideScrollbar: false,
  showPaginationButtons: false,
  disableClick: false,
  disableSwipe: false,
  fullscreenClickArea: false,
  swapClickArea: false,
  disableDoubleClick: false,
  enableAnnotationQuickActions: false,
  annotationQuickAction: '',
  copyToNotebook: false,
  animated: false,
  pageTurnStyle: 'push',
  isEink: false,
  isColorEink: false,
  allowScript: false,
  volumeKeysToFlip: false,
  isFixedLayout: false,
};

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => null,
    getViewSettings: () => baseViewSettings,
    recreateViewer: vi.fn(),
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getBookData: () => null }),
}));

vi.mock('@/hooks/useResetSettings', () => ({
  useResetViewSettings: () => vi.fn(),
}));

vi.mock('@/hooks/useEinkMode', () => ({
  useEinkMode: () => ({ applyEinkMode: vi.fn() }),
}));

vi.mock('@/utils/style', () => ({ getStyles: () => '' }));
vi.mock('@/utils/config', () => ({ getMaxInlineSize: () => 9999 }));
vi.mock('@/helpers/settings', () => ({
  saveSysSettings: vi.fn(),
  saveViewSettings: vi.fn(),
}));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));
vi.mock('@/utils/share', () => ({ canShareText: () => false }));
vi.mock('@/app/reader/components/annotator/AnnotationTools', () => ({
  annotationToolQuickActions: [],
}));
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({
  applyPageTurnAttributes: vi.fn(),
}));
vi.mock('@/utils/annotationToolbar', () => ({
  DEFAULT_ANNOTATION_TOOLBAR_ITEMS: [],
}));
vi.mock('@/components/settings/PageTurnerSettings', () => ({
  default: () => null,
}));
vi.mock('@/components/settings/AnnotationToolbarCustomizer', () => ({
  default: () => <div data-testid='toolbar-customizer' />,
}));

import ControlPanel from '@/components/settings/ControlPanel';

beforeEach(() => {
  useSettingsStore.setState({ activeSettingsItemId: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useSettingsStore.setState({ activeSettingsItemId: null });
});

describe('ControlPanel deep-links', () => {
  it('opens the toolbar customizer for settings.control.customizeToolbar', async () => {
    useSettingsStore.setState({ activeSettingsItemId: 'settings.control.customizeToolbar' });
    const { findByTestId } = render(<ControlPanel bookKey='bk' onRegisterReset={vi.fn()} />);

    expect(await findByTestId('toolbar-customizer')).toBeTruthy();
    await waitFor(() => {
      expect(useSettingsStore.getState().activeSettingsItemId).toBeNull();
    });
  });
});
