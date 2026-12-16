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
  getRecentCommands,
  CommandItem,
  CommandRegistryOptions,
} from '@/services/commandRegistry';

const settingsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../components/settings',
);
const localesDir = path.resolve(settingsDir, '../../../public/locales');

const readSettingsSource = (relPath: string): string =>
  fs.readFileSync(path.join(settingsDir, relPath), 'utf8');

const collectSettingIdsFromSource = (): Set<string> => {
  const ids = new Set<string>();
  const literalPatterns = [
    /data-setting-id='([^']+)'/g,
    /data-setting-id="([^"]+)"/g,
    /data-setting-id=\{\s*'([^']+)'\s*\}/g,
    /data-setting-id=\{\s*"([^"]+)"\s*\}/g,
  ];
  const slotPlaceholder = '$' + '{slot}';
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.tsx')) {
        const source = fs.readFileSync(full, 'utf8');
        for (const pattern of literalPatterns) {
          for (const match of source.matchAll(pattern)) {
            // Ignore runtime template expressions such as the querySelector
            // selector in SettingsDialog (`[data-setting-id="${id}"]`).
            if (match[1]!.includes('$')) continue;
            ids.add(match[1]!);
          }
        }
        // Page-turner rows use a slot template. Derive the slot list from the
        // `renderSlot('...')` calls in the source so adding a new slot does
        // not silently escape coverage.
        if (entry.name === 'PageTurnerSettings.tsx') {
          const slots = Array.from(source.matchAll(/renderSlot\('([^']+)'/g)).map((m) => m[1]!);
          expect(slots.length).toBeGreaterThan(0);
          for (const match of source.matchAll(/data-setting-id=\{`([^`]+)`\}/g)) {
            const template = match[1]!;
            expect(template).toContain(slotPlaceholder);
            for (const slot of slots) {
              ids.add(template.replace(slotPlaceholder, slot));
            }
          }
        }
        // MiscPanel forwards the id via a `settingId` prop; pick up the literal
        // ids its callers render.
        if (source.includes('data-setting-id={settingId}')) {
          for (const match of source.matchAll(/'(settings\.custom\.[\w.-]+)'/g)) {
            ids.add(match[1]!);
          }
        }
      }
    }
  };
  walk(settingsDir);
  return ids;
};

// Components that receive `data-setting-id` via props and must forward it to a
// rendered element, otherwise the static source scan sees an id that never
// reaches the DOM and SettingsDialog's querySelector misses it.
const PROP_FORWARDING_COMPONENTS = [
  'color/ThemeModeSelector.tsx',
  'color/ThemeColorSelector.tsx',
  'color/BackgroundTextureSelector.tsx',
  'color/HighlightColorsEditor.tsx',
  'color/TTSHighlightStyleEditor.tsx',
  'color/ReadingRulerSettings.tsx',
  'color/CodeHighlightingSettings.tsx',
];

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

// Mutually exclusive, realistic platform fixtures.
const desktopOptions = (overrides: Partial<CommandRegistryOptions> = {}) =>
  createMockOptions({
    isTauriApp: true,
    isMobileApp: false,
    isAndroidApp: false,
    isIOSApp: false,
    isWebPlatform: false,
    hasScreenBrightness: false,
    hasOrientationLock: false,
    hasUpdater: true,
    nasEnabled: true,
    webdavConfigured: false,
    isCJK: false,
    mightBeRTL: false,
    isVertical: false,
    isEink: false,
    showCurrentTime: false,
    referenceProgressEnabled: false,
    bookLangCode: 'en',
    aiProvider: 'ollama',
    ...overrides,
  });

const androidOptions = (overrides: Partial<CommandRegistryOptions> = {}) =>
  desktopOptions({
    isMobileApp: true,
    isAndroidApp: true,
    hasScreenBrightness: true,
    hasOrientationLock: true,
    hasUpdater: false,
    isEink: true,
    ...overrides,
  });

const iosOptions = (overrides: Partial<CommandRegistryOptions> = {}) =>
  desktopOptions({
    isMobileApp: true,
    isIOSApp: true,
    hasScreenBrightness: true,
    hasOrientationLock: true,
    hasUpdater: false,
    ...overrides,
  });

const webOptions = (overrides: Partial<CommandRegistryOptions> = {}) =>
  createMockOptions({
    isTauriApp: false,
    isMobileApp: false,
    isAndroidApp: false,
    isIOSApp: false,
    isWebPlatform: true,
    hasScreenBrightness: false,
    hasOrientationLock: false,
    hasUpdater: false,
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

const zhCN = JSON.parse(
  fs.readFileSync(path.join(localesDir, 'zh-CN/translation.json'), 'utf8'),
) as Record<string, string>;
const zhTW = JSON.parse(
  fs.readFileSync(path.join(localesDir, 'zh-TW/translation.json'), 'utf8'),
) as Record<string, string>;

const translateWith = (dict: Record<string, string>) => (key: string) => dict[key] ?? key;

const searchIdsZh = (query: string, options: CommandRegistryOptions, dict = zhCN): string[] =>
  searchCommands(query, buildCommandRegistry({ ...options, _: translateWith(dict) })).map(
    (r) => r.item.id,
  );

describe('settings search index coverage', () => {
  const domIds = collectSettingIdsFromSource();
  const registryIds = settingsIds(desktopOptions());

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

  it('keeps the allowlists consistent in both directions', () => {
    for (const id of NON_INDEXED_CONTAINERS) {
      expect(domIds.has(id)).toBe(true);
      expect(registryIds.has(id)).toBe(false);
    }
    for (const id of DEEP_LINK_ONLY_IDS) {
      expect(registryIds.has(id)).toBe(true);
      expect(domIds.has(id)).toBe(false);
    }
  });

  it('forwards data-setting-id props from every wrapper component', () => {
    for (const file of PROP_FORWARDING_COMPONENTS) {
      const source = readSettingsSource(file);
      expect(source, file).toMatch(/'data-setting-id'\?: string/);
      expect(source, file).toMatch(/data-setting-id=\{(?:dataSettingId|settingId)\}/);
    }
  });

  it('assigns each registry item a real panel, section, label and keywords', () => {
    const items = buildCommandRegistry(desktopOptions()).filter((i) => i.category === 'settings');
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

  it('has a zh-CN and zh-TW translation for every settings label', () => {
    const items = buildCommandRegistry(desktopOptions()).filter((i) => i.category === 'settings');
    for (const item of items) {
      expect(zhCN[item.labelKey], `zh-CN ${item.labelKey}`).toBeTruthy();
      expect(zhTW[item.labelKey], `zh-TW ${item.labelKey}`).toBeTruthy();
    }
  });

  it('has a zh-CN and zh-TW translation for every settings section', () => {
    const items = buildCommandRegistry(desktopOptions()).filter(
      (i) => i.category === 'settings' && i.section,
    );
    for (const item of items) {
      expect(zhCN[item.section!], `zh-CN section ${item.section}`).toBeTruthy();
      expect(zhTW[item.section!], `zh-TW section ${item.section}`).toBeTruthy();
    }
  });

  it('gives every settings item at least one Chinese keyword for discovery', () => {
    const items = buildCommandRegistry(desktopOptions()).filter((i) => i.category === 'settings');
    const missingCjk = items.filter(
      (item) => !item.keywords.some((kw) => /[\u4e00-\u9fff]/.test(kw)),
    );
    expect(missingCjk.map((i) => i.id)).toEqual([]);
  });
});

describe('settings search finds previously missing entries', () => {
  it('finds brightness settings in Chinese on mobile and by localized label', () => {
    const results = searchIdsZh('亮度', androidOptions());
    expect(results).toContain('settings.control.systemScreenBrightness');
    expect(results).toContain('settings.control.swipeBrightnessGesture');

    const byLabel = searchIdsZh('系统屏幕亮度', androidOptions());
    expect(byLabel).toContain('settings.control.systemScreenBrightness');
    // zh-TW label also resolves.
    const tw = searchIdsZh('系統螢幕亮度', androidOptions(), zhTW);
    expect(tw).toContain('settings.control.systemScreenBrightness');
  });

  it('gates mobile-only rows by the real platform conditions', () => {
    const desktop = desktopOptions();
    expect(searchIds('亮度', desktop)).not.toContain('settings.control.systemScreenBrightness');
    expect(searchIds('亮度', desktop)).not.toContain('settings.control.swipeBrightnessGesture');
    expect(searchIds('system screen brightness', desktop)).not.toContain(
      'settings.control.systemScreenBrightness',
    );

    expect(searchIds('system screen brightness', androidOptions())).toContain(
      'settings.control.systemScreenBrightness',
    );
    expect(searchIds('system screen brightness', iosOptions())).toContain(
      'settings.control.systemScreenBrightness',
    );
    expect(searchIds('system screen brightness', webOptions())).not.toContain(
      'settings.control.systemScreenBrightness',
    );
    expect(searchIds('swipe for brightness', androidOptions())).toContain(
      'settings.control.swipeBrightnessGesture',
    );
    expect(searchIds('swipe for brightness', iosOptions())).toContain(
      'settings.control.swipeBrightnessGesture',
    );
    expect(searchIds('swipe for brightness', desktopOptions())).not.toContain(
      'settings.control.swipeBrightnessGesture',
    );
  });

  it('gates E-Ink rows to Android and web only', () => {
    expect(searchIds('eink', androidOptions())).toEqual(
      expect.arrayContaining(['settings.control.einkMode', 'settings.control.colorEinkMode']),
    );
    expect(searchIds('eink', webOptions())).toContain('settings.control.einkMode');
    expect(searchIds('eink', iosOptions())).not.toContain('settings.control.einkMode');
    expect(searchIds('eink', desktopOptions())).not.toContain('settings.control.einkMode');
  });

  it('gates orientation and updater rows on their platform flags', () => {
    expect(searchIds('orientation', androidOptions())).toContain('settings.layout.orientation');
    expect(searchIds('orientation', iosOptions())).toContain('settings.layout.orientation');
    expect(searchIds('orientation', desktopOptions())).not.toContain('settings.layout.orientation');

    expect(searchIds('check updates', desktopOptions())).toContain('settings.control.checkUpdates');
    expect(searchIds('check updates', androidOptions())).not.toContain(
      'settings.control.checkUpdates',
    );
  });

  it('gates page-turner rows on mobile / Android E-Ink state', () => {
    expect(searchIds('音量键', androidOptions())).toContain(
      'settings.control.pageTurner.volumeKeys',
    );
    expect(searchIds('音量键', desktopOptions())).not.toContain(
      'settings.control.pageTurner.volumeKeys',
    );

    expect(searchIds('刷新页面', androidOptions({ isEink: true }))).toContain(
      'settings.control.pageTurner.refresh',
    );
    expect(searchIds('刷新页面', androidOptions({ isEink: false }))).not.toContain(
      'settings.control.pageTurner.refresh',
    );
    expect(searchIds('刷新页面', desktopOptions({ isEink: true }))).not.toContain(
      'settings.control.pageTurner.refresh',
    );
  });

  it('finds page-turner, scroll, toolbar, animation and margin rows', () => {
    const options = androidOptions();
    expect(searchIds('翻页器', options)).toEqual(
      expect.arrayContaining([
        'settings.control.pageTurner',
        'settings.control.pageTurner.enabled',
        'settings.control.pageTurner.pagePrev',
        'settings.control.pageTurner.pageNext',
      ]),
    );
    expect(searchIds('隐藏滚动条', options)).toContain('settings.control.scroll.hideScrollbar');
    expect(searchIds('滑动翻页', options)).toContain('settings.control.swipeToPaginate');
    expect(searchIds('自定义工具栏', options)).toContain('settings.control.customizeToolbar');
    expect(searchIds('动画样式', options)).toContain('settings.control.pageTurnStyle');
    expect(searchIds('上边距', options)).toContain('settings.layout.marginTop');
    expect(searchIds('右边距', options)).toContain('settings.layout.marginRight');
    expect(searchIds('显示剩余时间', options)).toContain('settings.layout.showRemainingTime');
    expect(searchIds('显示电量百分比', options)).toContain('settings.layout.showBatteryPercentage');
  });

  it('gates state-conditional layout and language rows', () => {
    expect(searchIds('reference page count', desktopOptions())).not.toContain(
      'settings.layout.referencePageCount',
    );
    expect(
      searchIds('reference page count', desktopOptions({ referenceProgressEnabled: true })),
    ).toContain('settings.layout.referencePageCount');

    expect(searchIds('24 hour clock', desktopOptions())).not.toContain(
      'settings.layout.use24HourClock',
    );
    expect(searchIds('24 小时制', desktopOptions({ showCurrentTime: true }))).toContain(
      'settings.layout.use24HourClock',
    );

    expect(searchIds('writing mode', desktopOptions())).not.toContain(
      'settings.layout.writingMode',
    );
    expect(searchIds('writing mode', desktopOptions({ mightBeRTL: true }))).toContain(
      'settings.layout.writingMode',
    );

    expect(searchIds('border frame', desktopOptions())).not.toContain(
      'settings.layout.borderFrame',
    );
    expect(searchIds('border frame', desktopOptions({ isVertical: true }))).toContain(
      'settings.layout.borderFrame',
    );

    expect(searchIds('word spacing', desktopOptions({ bookLangCode: 'zh' }))).not.toContain(
      'settings.layout.wordSpacing',
    );
    expect(searchIds('word spacing', desktopOptions({ bookLangCode: 'en' }))).toContain(
      'settings.layout.wordSpacing',
    );

    expect(searchIds('convert mode', desktopOptions())).not.toContain(
      'settings.language.convertMode',
    );
    expect(searchIds('quotation marks', desktopOptions())).not.toContain(
      'settings.language.quotationMarks',
    );
    expect(searchIds('cjk font', desktopOptions())).not.toContain('settings.font.cjkFont');
    expect(searchIds('转换模式', desktopOptions({ isCJK: true }))).toContain(
      'settings.language.convertMode',
    );
    expect(searchIds('替换引号', desktopOptions({ isCJK: true }))).toContain(
      'settings.language.quotationMarks',
    );
    expect(searchIds('中文字体', desktopOptions({ isCJK: true }))).toContain(
      'settings.font.cjkFont',
    );
  });

  it('finds TTS audio cache and media info entries', () => {
    const options = desktopOptions();
    expect(searchIds('音频缓存', options)).toEqual(
      expect.arrayContaining([
        'settings.tts.audioCache',
        'settings.tts.audioCacheEnabled',
        'settings.tts.storageLimit',
      ]),
    );
    expect(searchIds('更新频率', options)).toContain('settings.tts.mediaMetadata');
    expect(searchIds('粒度', options)).toContain('settings.tts.ttsHighlightStyle');
  });

  it('finds Word Lens sub-page settings and maps them to the Language panel', () => {
    const options = desktopOptions();
    const ids = searchIdsZh('单词透镜', options);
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
    expect(searchIdsZh('调整行距', options)).toContain('settings.wordlens.lineheight');

    const items = buildCommandRegistry(options);
    const wordLensItem = items.find((i) => i.id === 'settings.wordlens.enabled')!;
    expect(wordLensItem.panel).toBe('Language');
  });

  it('finds dictionary management, sync, font-size and translation entries', () => {
    const options = desktopOptions();
    expect(searchIdsZh('管理词典', options)).toContain('settings.language.dictionaries.manage');
    expect(searchIdsZh('同步词典设置', options)).toContain('settings.language.syncDictionaries');
    expect(searchIdsZh('词典字号', options)).toContain('settings.language.dictionaries.fontSize');
    expect(searchIdsZh('显示原文', options)).toContain('settings.language.showTranslateSource');
  });

  it('finds integrations top-level rows and sub-page fields when visible', () => {
    const options = desktopOptions();
    expect(searchIdsZh('webdav', options)).toEqual(
      expect.arrayContaining([
        'settings.integrations.sync',
        'settings.integrations.webdav.storage',
        'settings.integrations.webdav.serverUrl',
        'settings.integrations.webdav.username',
        'settings.integrations.webdav.password',
      ]),
    );
    expect(searchIdsZh('webdav', options)).not.toContain(
      'settings.integrations.webdav.syncStrategy',
    );
    expect(searchIdsZh('服务器地址', options)).toContain('settings.integrations.webdav.serverUrl');
    expect(searchIdsZh('密码', options)).toContain('settings.integrations.webdav.password');
    expect(searchIdsZh('NAS 地址', options)).toContain('settings.integrations.nas.address');
  });

  it('gates WebDAV sub-page entries by connection state', () => {
    const configured = desktopOptions({ webdavConfigured: true });
    expect(searchIdsZh('同步策略', configured)).toContain(
      'settings.integrations.webdav.syncStrategy',
    );
    expect(searchIdsZh('密码', configured)).not.toContain('settings.integrations.webdav.password');
    expect(searchIdsZh('webdav', configured)).not.toContain('settings.integrations.webdav.storage');
    expect(searchIdsZh('webdav', configured)).not.toContain(
      'settings.integrations.webdav.serverUrl',
    );
  });

  it('gates NAS rows by platform and NAS enabled state', () => {
    const nasDisabled = desktopOptions({ nasEnabled: false });
    // The enable switch is visible inside the NAS sub-page even while off.
    expect(searchIdsZh('远程访问', nasDisabled)).toContain('settings.integrations.nas.enabled');
    expect(searchIdsZh('nas', nasDisabled)).toContain('settings.integrations.nas');
    expect(searchIdsZh('厂商', nasDisabled)).not.toContain('settings.integrations.nas.vendor');

    const nasEnabled = desktopOptions({ nasEnabled: true });
    expect(searchIdsZh('厂商', nasEnabled)).toContain('settings.integrations.nas.vendor');

    expect(searchIdsZh('nas', iosOptions())).not.toContain('settings.integrations.nas');
    expect(searchIdsZh('nas', webOptions())).not.toContain('settings.integrations.nas');
  });

  it('gates AI provider sections by the active provider', () => {
    const ollama = desktopOptions({ aiProvider: 'ollama' });
    expect(searchIdsZh('网关', ollama)).not.toContain('settings.ai.gatewayApiKey');
    expect(searchIdsZh('openrouter', ollama)).not.toContain('settings.ai.openrouterApiKey');
    expect(searchIdsZh('ollama', ollama)).toEqual(
      expect.arrayContaining([
        'settings.ai.ollamaUrl',
        'settings.ai.ollamaModel',
        'settings.ai.ollamaEmbeddingModel',
      ]),
    );

    const gateway = desktopOptions({ aiProvider: 'ai-gateway' });
    expect(searchIdsZh('网关', gateway)).toEqual(
      expect.arrayContaining(['settings.ai.gatewayApiKey', 'settings.ai.gatewayModel']),
    );
    expect(searchIdsZh('自定义模型', gateway)).toContain('settings.ai.customModelId');
    expect(searchIdsZh('ollama', gateway)).not.toContain('settings.ai.ollamaUrl');

    const openrouter = desktopOptions({ aiProvider: 'openrouter' });
    expect(searchIdsZh('openrouter', openrouter)).toEqual(
      expect.arrayContaining([
        'settings.ai.openrouterApiKey',
        'settings.ai.openrouterBaseUrl',
        'settings.ai.openrouterModel',
        'settings.ai.openrouterEmbeddingModel',
      ]),
    );
    expect(searchIdsZh('网关', openrouter)).not.toContain('settings.ai.gatewayApiKey');

    expect(searchIdsZh('reedy', ollama)).toEqual(
      expect.arrayContaining([
        'settings.ai.reedyRetrieval',
        'settings.ai.reedyEnabled',
        'settings.ai.reedyAgentRuntime',
      ]),
    );
    expect(searchIdsZh('测试连接', ollama)).toContain('settings.ai.testConnection');
    expect(searchIdsZh('嵌入模型', openrouter)).toContain('settings.ai.openrouterEmbeddingModel');
  });

  it('omits AI entries from production builds', () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const items = buildCommandRegistry(desktopOptions());
      expect(items.some((i) => i.category === 'settings' && i.panel === 'AI')).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('finds legacy entries via Chinese synonyms', () => {
    const options = desktopOptions();
    expect(searchIdsZh('字体大小', options)).toEqual(
      expect.arrayContaining(['settings.font.defaultFontSize', 'settings.font.minimumFontSize']),
    );
    expect(searchIdsZh('深色', options)).toContain('settings.color.themeMode');
    expect(searchIdsZh('不透明度', options)).toEqual(
      expect.arrayContaining([
        'settings.color.backgroundTexture',
        'settings.color.highlightColors',
      ]),
    );
    expect(searchIdsZh('页边距', options)).toContain('settings.layout.pageMargins');
    expect(searchIdsZh('翻译服务', options)).toContain('settings.language.translationProvider');
  });
});

describe('settings index actions pass the right panel', () => {
  it('opens the owning panel for aliased, sub-page and deep-link ids', () => {
    const openSettingsPanel = vi.fn();
    const items: CommandItem[] = buildCommandRegistry(desktopOptions({ openSettingsPanel }));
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

    click('settings.language.dictionaries.fontSize');
    expect(openSettingsPanel).toHaveBeenLastCalledWith(
      'Language',
      'settings.language.dictionaries.fontSize',
    );

    click('settings.ai.reedyEnabled');
    expect(openSettingsPanel).toHaveBeenLastCalledWith('AI', 'settings.ai.reedyEnabled');

    click('settings.tts.audioCacheEnabled');
    expect(openSettingsPanel).toHaveBeenLastCalledWith('TTS', 'settings.tts.audioCacheEnabled');
  });

  it('does not assign TTS entries to the Theme panel', () => {
    const items = buildCommandRegistry(desktopOptions());
    const ttsItems = items.filter((i) => i.id.startsWith('settings.tts.'));
    expect(ttsItems.length).toBeGreaterThan(0);
    for (const item of ttsItems) {
      expect(item.panel).toBe('TTS');
    }
  });
});

describe('recent commands respect availability', () => {
  const originalLocalStorage = globalThis.localStorage;

  it('filters out items that are unavailable in the current context', () => {
    const store: Record<string, string> = {
      recentCommands: JSON.stringify([
        'settings.control.systemScreenBrightness',
        'settings.font.defaultFontSize',
      ]),
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => {
          store[key] = value;
        },
        removeItem: (key: string) => {
          delete store[key];
        },
      },
      writable: true,
      configurable: true,
    });
    try {
      const desktopItems = buildCommandRegistry(desktopOptions());
      const desktopRecent = getRecentCommands(desktopItems).map((i) => i.id);
      expect(desktopRecent).toEqual(['settings.font.defaultFontSize']);

      const mobileItems = buildCommandRegistry(androidOptions());
      const mobileRecent = getRecentCommands(mobileItems).map((i) => i.id);
      expect(mobileRecent).toEqual([
        'settings.control.systemScreenBrightness',
        'settings.font.defaultFontSize',
      ]);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        writable: true,
        configurable: true,
      });
    }
  });
});

describe('recent command filtering order', () => {
  const originalLocalStorage = globalThis.localStorage;

  it('filters unavailable entries before applying the limit', () => {
    const store: Record<string, string> = {
      recentCommands: JSON.stringify([
        'settings.control.systemScreenBrightness',
        'settings.font.defaultFontSize',
        'settings.font.minimumFontSize',
        'settings.font.fontWeight',
      ]),
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (key: string) => store[key] ?? null,
        setItem: (key: string, value: string) => {
          store[key] = value;
        },
        removeItem: (key: string) => {
          delete store[key];
        },
      },
      writable: true,
      configurable: true,
    });
    try {
      const recent = getRecentCommands(buildCommandRegistry(desktopOptions()), 2).map((i) => i.id);
      expect(recent).toEqual(['settings.font.defaultFontSize', 'settings.font.minimumFontSize']);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        writable: true,
        configurable: true,
      });
    }
  });
});

describe('context-dependent labels', () => {
  it('uses mobile tap labels and vertical column labels', () => {
    const android = buildCommandRegistry(androidOptions());
    expect(android.find((i) => i.id === 'settings.control.clickToPaginate')!.localizedLabel).toBe(
      'Tap to Paginate',
    );

    const desktop = buildCommandRegistry(desktopOptions());
    expect(desktop.find((i) => i.id === 'settings.control.clickToPaginate')!.localizedLabel).toBe(
      'Click to Paginate',
    );
    expect(desktop.find((i) => i.id === 'settings.layout.maxInlineSize')!.localizedLabel).toBe(
      'Maximum Column Width',
    );

    const vertical = buildCommandRegistry(desktopOptions({ isVertical: true }));
    expect(vertical.find((i) => i.id === 'settings.layout.maxInlineSize')!.localizedLabel).toBe(
      'Maximum Column Height',
    );
    expect(vertical.find((i) => i.id === 'settings.layout.maxBlockSize')!.localizedLabel).toBe(
      'Maximum Column Width',
    );
  });
});
