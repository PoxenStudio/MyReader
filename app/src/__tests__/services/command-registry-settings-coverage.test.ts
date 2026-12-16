import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';

// Mock react-icons before importing the module under test
vi.mock('react-icons/ri', () => ({
  RiFontSize: () => null,
  RiDashboardLine: () => null,
  RiTranslate: () => null,
  RiShareLine: () => null,
}));
vi.mock('react-icons/vsc', () => ({
  VscSymbolColor: () => null,
}));
vi.mock('react-icons/lia', () => ({
  LiaHandPointerSolid: () => null,
}));
vi.mock('react-icons/io5', () => ({
  IoAccessibilityOutline: () => null,
}));
vi.mock('react-icons/pi', () => ({
  PiRobot: () => null,
  PiSpeakerHigh: () => null,
  PiSun: () => null,
  PiMoon: () => null,
}));
vi.mock('react-icons/tb', () => ({
  TbSunMoon: () => null,
}));
vi.mock('react-icons/md', () => ({
  MdRefresh: () => null,
}));
vi.mock('react-icons', () => ({
  IconType: undefined,
}));
vi.mock('@/utils/misc', () => ({
  stubTranslation: (key: string) => key,
}));

import {
  buildCommandRegistry,
  searchCommands,
  CommandItem,
  CommandRegistryOptions,
} from '@/services/commandRegistry';

const settingsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../components/settings',
);

const collectSettingIdsFromSource = (): Set<string> => {
  const ids = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.tsx')) {
        const source = fs.readFileSync(full, 'utf8');
        for (const match of source.matchAll(/data-setting-id='([^']+)'/g)) {
          ids.add(match[1]!);
        }
        // Page-turner rows use a slot template:
        // `data-setting-id={`settings.control.pageTurner.${slot}`}`
        if (/data-setting-id=\{`settings\.control\.pageTurner\.\$\{slot\}`\}/.test(source)) {
          for (const slot of ['pagePrev', 'pageNext', 'sectionPrev', 'sectionNext', 'refresh']) {
            ids.add(`settings.control.pageTurner.${slot}`);
          }
        }
        // MiscPanel forwards `settingId` as a prop; the two CSS editors pass
        // these literal ids in.
        for (const match of source.matchAll(/'(settings\.custom\.[a-zA-Z]+)'/g)) {
          ids.add(match[1]!);
        }
      }
    }
  };
  walk(settingsDir);
  return ids;
};

// Section containers or nav rows that are intentionally represented by a
// child/deep-link entry in the index instead of by their own id.
const NON_INDEXED_CONTAINERS = new Set([
  'settings.control.device',
  'settings.language.dictionaries',
  'settings.language.wordlens',
]);

// Index ids that deliberately have no DOM counterpart: LangPanel consumes this
// id on mount to drill straight into the Manage Dictionaries sub-page.
const DEEP_LINK_ONLY_IDS = new Set(['settings.language.dictionaries.manage']);

const createMockOptions = (
  overrides: Partial<CommandRegistryOptions> = {},
): CommandRegistryOptions => ({
  _: (key: string) => key,
  openSettingsPanel: vi.fn(),
  toggleTheme: vi.fn(),
  toggleFullscreen: vi.fn(),
  toggleAlwaysOnTop: vi.fn(),
  toggleScreenWakeLock: vi.fn(),
  toggleAutoUpload: vi.fn(),
  reloadPage: vi.fn(),
  toggleOpenLastBooks: vi.fn(),
  showAbout: vi.fn(),
  toggleTelemetry: vi.fn(),
  isDesktop: false,
  ...overrides,
});

const allPlatformOptions = (overrides: Partial<CommandRegistryOptions> = {}) =>
  createMockOptions({
    isMobileApp: true,
    isAndroidApp: true,
    isWebPlatform: false,
    hasScreenBrightness: true,
    hasOrientationLock: true,
    hasUpdater: true,
    isTauriApp: true,
    isIOSApp: false,
    nasEnabled: true,
    webdavConfigured: false,
    ...overrides,
  });

const settingsIds = (options: CommandRegistryOptions): Set<string> =>
  new Set(
    buildCommandRegistry(options)
      .filter((item) => item.category === 'settings')
      .map((item) => item.id),
  );

const searchIds = (query: string, options: CommandRegistryOptions): string[] =>
  searchCommands(query, buildCommandRegistry(options)).map((r) => r.item.id);

describe('settings search index coverage', () => {
  const domIds = collectSettingIdsFromSource();
  const registryIds = settingsIds(allPlatformOptions());

  it('indexes every data-setting-id rendered by settings panels', () => {
    const missing = [...domIds].filter(
      (id) => !NON_INDEXED_CONTAINERS.has(id) && !registryIds.has(id),
    );
    expect(missing).toEqual([]);
  });

  it('only indexes ids that exist in a settings panel or are intentional deep-links', () => {
    const orphaned = [...registryIds].filter(
      (id) => !domIds.has(id) && !DEEP_LINK_ONLY_IDS.has(id),
    );
    expect(orphaned).toEqual([]);
  });

  it('keeps container ids that are indexed backed by a DOM element', () => {
    for (const id of NON_INDEXED_CONTAINERS) {
      expect(domIds.has(id)).toBe(true);
    }
    for (const id of DEEP_LINK_ONLY_IDS) {
      expect(registryIds.has(id)).toBe(true);
    }
  });

  it('assigns each registry item a real panel and non-empty keywords', () => {
    const items = buildCommandRegistry(allPlatformOptions()).filter(
      (i) => i.category === 'settings',
    );
    for (const item of items) {
      expect(item.keywords.length).toBeGreaterThan(0);
      expect(item.panel).toBeTruthy();
      expect(item.section).toBeTruthy();
      expect(item.labelKey).toBeTruthy();
      // Second segment mapping used by SettingsDialog for panel switching.
      const segment = item.id.split('.')[1]!;
      if (segment === 'color') expect(item.panel).toBe('Theme');
      if (segment === 'tts') expect(item.panel).toBe('TTS');
      if (segment === 'integrations') expect(item.panel).toBe('Integrations');
      if (segment === 'wordlens') expect(item.panel).toBe('Language');
    }
  });
});

describe('settings search finds previously missing entries', () => {
  it('finds brightness settings in Chinese on mobile', () => {
    const options = allPlatformOptions();
    const results = searchIds('亮度', options);
    expect(results).toContain('settings.control.systemScreenBrightness');
    expect(results).toContain('settings.control.swipeBrightnessGesture');
  });

  it('hides mobile-only brightness/device rows when the context flags are absent', () => {
    const desktop = createMockOptions();
    expect(searchIds('亮度', desktop)).not.toContain('settings.control.systemScreenBrightness');
    expect(searchIds('亮度', desktop)).not.toContain('settings.control.swipeBrightnessGesture');
    expect(searchIds('eink', desktop)).not.toContain('settings.control.einkMode');
    expect(searchIds('orientation', desktop)).not.toContain('settings.layout.orientation');
    expect(searchIds('check updates', desktop)).not.toContain('settings.control.checkUpdates');
  });

  it('shows Android/web-only E-Ink rows on their platforms', () => {
    const android = allPlatformOptions();
    expect(searchIds('eink', android)).toContain('settings.control.einkMode');
    expect(searchIds('eink', android)).toContain('settings.control.colorEinkMode');

    const web = allPlatformOptions({ isAndroidApp: false, isWebPlatform: true });
    expect(searchIds('eink', web)).toContain('settings.control.einkMode');

    const ios = allPlatformOptions({ isAndroidApp: false, isWebPlatform: false });
    expect(searchIds('eink', ios)).not.toContain('settings.control.einkMode');
  });

  it('finds page-turner, scroll, toolbar, animation, update and margin rows', () => {
    const options = allPlatformOptions();
    expect(searchIds('翻页器', options)).toEqual(
      expect.arrayContaining([
        'settings.control.pageTurner',
        'settings.control.pageTurner.enabled',
        'settings.control.pageTurner.pagePrev',
        'settings.control.pageTurner.pageNext',
      ]),
    );
    expect(searchIds('音量键', options)).toContain('settings.control.pageTurner.volumeKeys');
    expect(searchIds('隐藏滚动条', options)).toContain('settings.control.scroll.hideScrollbar');
    expect(searchIds('滑动翻页', options)).toContain('settings.control.swipeToPaginate');
    expect(searchIds('自定义工具栏', options)).toContain('settings.control.customizeToolbar');
    expect(searchIds('动画样式', options)).toContain('settings.control.pageTurnStyle');
    expect(searchIds('参考总页数', options)).toContain('settings.layout.referencePageCount');
    expect(searchIds('显示进度条', options)).toContain('settings.layout.showStickyProgressBar');
    expect(searchIds('上边距', options)).toContain('settings.layout.marginTop');
    expect(searchIds('右边距', options)).toContain('settings.layout.marginRight');
    expect(searchIds('显示剩余时间', options)).toContain('settings.layout.showRemainingTime');
    expect(searchIds('24小时', options)).toContain('settings.layout.use24HourClock');
    expect(searchIds('小时制', options)).toContain('settings.layout.use24HourClock');
    expect(searchIds('显示电量百分比', options)).toContain('settings.layout.showBatteryPercentage');
  });

  it('finds TTS audio cache and media info entries', () => {
    const options = allPlatformOptions();
    expect(searchIds('音频缓存', options)).toEqual(
      expect.arrayContaining([
        'settings.tts.audioCache',
        'settings.tts.audioCacheEnabled',
        'settings.tts.storageLimit',
      ]),
    );
    expect(searchIds('更新频率', options)).toContain('settings.tts.mediaMetadata');
  });

  it('finds Word Lens sub-page settings and maps them to the Language panel', () => {
    const options = allPlatformOptions();
    const ids = searchIds('单词透镜', options);
    expect(ids).toEqual(
      expect.arrayContaining([
        'settings.wordlens.main',
        'settings.wordlens.enabled',
        'settings.wordlens.hintSize',
        'settings.wordlens.hintColor',
        'settings.wordlens.autoDownload',
        'settings.wordlens.wordwise',
        'settings.wordlens.lineheight',
      ]),
    );
    expect(searchIds('改编行距', options)).toEqual([]);
    expect(searchIds('调整行距', options)).toContain('settings.wordlens.lineheight');

    const items = buildCommandRegistry(options);
    const wordLensItem = items.find((i) => i.id === 'settings.wordlens.enabled')!;
    expect(wordLensItem.panel).toBe('Language');
  });

  it('finds dictionary management and sync entries', () => {
    const options = allPlatformOptions();
    expect(searchIds('管理词典', options)).toContain('settings.language.dictionaries.manage');
    expect(searchIds('同步词典设置', options)).toContain('settings.language.syncDictionaries');
    expect(searchIds('显示原文', options)).toContain('settings.language.showTranslateSource');
    expect(searchIds('转换模式', options)).toContain('settings.language.convertMode');
  });

  it('finds integrations top-level rows and sub-page fields when visible', () => {
    const options = allPlatformOptions();
    expect(searchIds('webdav', options)).toEqual(
      expect.arrayContaining([
        'settings.integrations.sync',
        'settings.integrations.webdav.storage',
        'settings.integrations.webdav.serverUrl',
      ]),
    );
    expect(searchIds('webdav', options)).not.toContain('settings.integrations.webdav.syncStrategy');
    expect(searchIds('服务器地址', options)).toContain('settings.integrations.webdav.serverUrl');
    expect(searchIds('NAS 地址', options)).toContain('settings.integrations.nas.address');
    expect(searchIds('网关', options)).toEqual([]);
  });

  it('gates WebDAV sub-page entries by connection state', () => {
    const configured = allPlatformOptions({ webdavConfigured: true });
    expect(searchIds('同步策略', configured)).toContain(
      'settings.integrations.webdav.syncStrategy',
    );
    expect(searchIds('webdav', configured)).not.toContain('settings.integrations.webdav.storage');
    expect(searchIds('webdav', configured)).not.toContain('settings.integrations.webdav.serverUrl');
  });

  it('gates NAS sub-page fields on NAS enabled and non-iOS Tauri', () => {
    const nasDisabled = allPlatformOptions({ nasEnabled: false });
    expect(searchIds('厂商', nasDisabled)).not.toContain('settings.integrations.nas.vendor');
    expect(searchIds('nas', nasDisabled)).not.toContain('settings.integrations.nas.vendor');
    expect(searchIds('nas', nasDisabled)).toContain('settings.integrations.nas');

    const ios = allPlatformOptions({ isTauriApp: true, isIOSApp: true });
    expect(searchIds('nas', ios)).not.toContain('settings.integrations.nas');
  });

  it('keeps AI entries searchable only in non-production builds', () => {
    const options = allPlatformOptions();
    expect(searchIds('reedy', options)).toEqual(
      expect.arrayContaining(['settings.ai.reedyRetrieval', 'settings.ai.reedyAgentRuntime']),
    );
    expect(searchIds('测试连接', options)).toContain('settings.ai.testConnection');
  });
});

describe('settings index actions pass the right panel', () => {
  it('opens the owning panel for aliased and sub-page ids', () => {
    const openSettingsPanel = vi.fn();
    const items: CommandItem[] = buildCommandRegistry(allPlatformOptions({ openSettingsPanel }));
    const click = (id: string) => items.find((i) => i.id === id)!.action();

    click('settings.color.themeMode');
    expect(openSettingsPanel).toHaveBeenLastCalledWith('Theme', 'settings.color.themeMode');

    click('settings.wordlens.hintSize');
    expect(openSettingsPanel).toHaveBeenLastCalledWith('Language', 'settings.wordlens.hintSize');

    click('settings.integrations.webdav.serverUrl');
    expect(openSettingsPanel).toHaveBeenLastCalledWith(
      'Integrations',
      'settings.integrations.webdav.serverUrl',
    );

    click('settings.tts.audioCacheEnabled');
    expect(openSettingsPanel).toHaveBeenLastCalledWith('TTS', 'settings.tts.audioCacheEnabled');
  });

  it('does not assign TTS entries to the Theme panel', () => {
    const items = buildCommandRegistry(allPlatformOptions());
    const ttsItems = items.filter((i) => i.id.startsWith('settings.tts.'));
    expect(ttsItems.length).toBeGreaterThan(0);
    for (const item of ttsItems) {
      expect(item.panel).toBe('TTS');
    }
  });
});
