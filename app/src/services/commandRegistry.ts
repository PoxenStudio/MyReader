import { Fzf, FzfResultItem, byLengthAsc } from 'fzf';
import { SettingsPanelType } from '@/components/settings/SettingsDialog';
import { RiFontSize, RiDashboardLine, RiTranslate, RiShareLine } from 'react-icons/ri';
import { VscSymbolColor } from 'react-icons/vsc';
import { LiaHandPointerSolid } from 'react-icons/lia';
import { IoAccessibilityOutline } from 'react-icons/io5';
import { PiRobot, PiSpeakerHigh, PiSun, PiMoon } from 'react-icons/pi';
import { TbSunMoon } from 'react-icons/tb';
import { MdRefresh } from 'react-icons/md';
import { IconType } from 'react-icons';
import { stubTranslation as _ } from '@/utils/misc';

export type CommandCategory = 'settings' | 'actions' | 'navigation';

export interface CommandItem {
  id: string;
  labelKey: string;
  localizedLabel: string;
  keywords: string[];
  category: CommandCategory;
  panel?: SettingsPanelType;
  panelLabel?: string;
  section?: string;
  icon?: IconType;
  shortcut?: string[];
  action: () => void;
  isAvailable?: () => boolean;
}

export interface CommandSearchResult {
  item: CommandItem;
  score: number;
  positions: Set<number>;
  highlightIndices: Set<number>;
  matchContext?: string;
}

type TranslationFunc = (key: string) => string;

// Availability predicates for settings whose rows only render in a specific
// context (mobile app, updater build, NAS enabled, ...). Keeping them here next
// to the index entries mirrors the conditions in the settings panels.
function isAndroidOrWebPlatform(o: CommandRegistryOptions): boolean {
  return !!o.isAndroidApp || !!o.isWebPlatform;
}
function isMobileAppOnly(o: CommandRegistryOptions): boolean {
  return !!o.isMobileApp;
}
function hasScreenBrightnessMode(o: CommandRegistryOptions): boolean {
  return !!o.hasScreenBrightness;
}
function hasOrientationLockOnly(o: CommandRegistryOptions): boolean {
  return !!o.hasOrientationLock;
}
function hasUpdaterOnly(o: CommandRegistryOptions): boolean {
  return !!o.hasUpdater;
}
function isAndroidAppOnly(o: CommandRegistryOptions): boolean {
  return !!o.isAndroidApp;
}
function isTauriNonIOS(o: CommandRegistryOptions): boolean {
  return !!o.isTauriApp && !o.isIOSApp;
}
function isNasSubpageAvailable(o: CommandRegistryOptions): boolean {
  return isTauriNonIOS(o) && !!o.nasEnabled;
}
function isWebDAVConfigured(o: CommandRegistryOptions): boolean {
  return !!o.webdavConfigured;
}
function isWebDAVNotConfigured(o: CommandRegistryOptions): boolean {
  return !o.webdavConfigured;
}

// selector for fzf - combines all searchable text
const getSearchableText = (item: CommandItem): string => {
  return [
    item.localizedLabel,
    item.labelKey,
    item.panel ?? '',
    item.panelLabel ?? '',
    item.section ?? '',
    ...item.keywords,
  ]
    .filter(Boolean)
    .join(' ');
};

// map fzf positions to display label positions
const mapPositionsToLabel = (entry: FzfResultItem<CommandItem>): Set<number> => {
  const searchText = getSearchableText(entry.item);
  const label = entry.item.localizedLabel;
  const labelStart = searchText.indexOf(label);

  if (labelStart === -1) return new Set();

  const labelEnd = labelStart + label.length;
  const mapped = new Set<number>();

  for (const pos of entry.positions) {
    if (pos >= labelStart && pos < labelEnd) {
      mapped.add(pos - labelStart);
    }
  }

  return mapped;
};

// find matched context from keywords/section/panel for secondary display
const findMatchContext = (entry: FzfResultItem<CommandItem>): string | undefined => {
  const searchText = getSearchableText(entry.item);
  const label = entry.item.localizedLabel;
  const labelStart = searchText.indexOf(label);
  const labelEnd = labelStart + label.length;

  // check if any match is outside the label
  for (const pos of entry.positions) {
    if (pos < labelStart || pos >= labelEnd) {
      // match is in keywords/section/panel area
      const parts = [
        entry.item.panelLabel ?? entry.item.panel,
        entry.item.section,
        ...entry.item.keywords,
      ].filter(Boolean);
      for (const part of parts) {
        if (part && searchText.includes(part)) {
          const partStart = searchText.indexOf(part, labelEnd);
          if (partStart !== -1) {
            for (const p of entry.positions) {
              if (p >= partStart && p < partStart + part.length) {
                return part;
              }
            }
          }
        }
      }
    }
  }
  return undefined;
};

export const searchCommands = (query: string, items: CommandItem[]): CommandSearchResult[] => {
  if (!query.trim()) return [];

  const availableItems = items.filter((item) => !item.isAvailable || item.isAvailable());

  const fzf = new Fzf(availableItems, {
    selector: getSearchableText,
    tiebreakers: [byLengthAsc],
    casing: 'smart-case',
    normalize: true,
    limit: 50,
  });

  const results = fzf.find(query);

  return results.map((entry) => ({
    item: entry.item,
    score: entry.score,
    positions: entry.positions,
    highlightIndices: mapPositionsToLabel(entry),
    matchContext: findMatchContext(entry),
  }));
};

// group results by category
export const groupResultsByCategory = (
  results: CommandSearchResult[],
): Record<CommandCategory, CommandSearchResult[]> => {
  const grouped: Record<CommandCategory, CommandSearchResult[]> = {
    settings: [],
    actions: [],
    navigation: [],
  };

  for (const result of results) {
    grouped[result.item.category].push(result);
  }

  return grouped;
};

// settings panel icon map
const panelIcons: Record<SettingsPanelType, IconType> = {
  Font: RiFontSize,
  Layout: RiDashboardLine,
  Theme: VscSymbolColor,
  Control: LiaHandPointerSolid,
  TTS: PiSpeakerHigh,
  Language: RiTranslate,
  AI: PiRobot,
  Integrations: RiShareLine,
  Custom: IoAccessibilityOutline,
};

// font panel items
const fontPanelItems = [
  {
    id: 'settings.font.overrideBookFont',
    labelKey: _('Override Book Font'),
    keywords: ['font', 'override', 'book', 'custom'],
    section: 'Font',
  },
  {
    id: 'settings.font.defaultFontSize',
    labelKey: _('Default Font Size'),
    keywords: ['font', 'size', 'default', 'px', 'pixels', 'text'],
    section: 'Font Size',
  },
  {
    id: 'settings.font.minimumFontSize',
    labelKey: _('Minimum Font Size'),
    keywords: ['font', 'size', 'minimum', 'min', 'small'],
    section: 'Font Size',
  },
  {
    id: 'settings.font.fontWeight',
    labelKey: _('Font Weight'),
    keywords: ['font', 'weight', 'bold', 'light', 'thickness'],
    section: 'Font Weight',
  },
  {
    id: 'settings.font.defaultFont',
    labelKey: _('Default Font'),
    keywords: ['font', 'family', 'serif', 'sans', 'default'],
    section: 'Font Family',
  },
  {
    id: 'settings.font.cjkFont',
    labelKey: _('CJK Font'),
    keywords: ['font', 'cjk', 'chinese', 'japanese', 'korean', 'asian'],
    section: 'Font Family',
  },
  {
    id: 'settings.font.serifFont',
    labelKey: _('Serif Font'),
    keywords: ['font', 'serif', 'family', 'typeface'],
    section: 'Font Face',
  },
  {
    id: 'settings.font.sansSerifFont',
    labelKey: _('Sans-Serif Font'),
    keywords: ['font', 'sans', 'serif', 'family', 'typeface'],
    section: 'Font Face',
  },
  {
    id: 'settings.font.monospaceFont',
    labelKey: _('Monospace Font'),
    keywords: ['font', 'monospace', 'mono', 'code', 'fixed', 'width'],
    section: 'Font Face',
  },
  {
    id: 'settings.font.fonts',
    labelKey: _('Manage Fonts'),
    keywords: ['font', 'fonts', 'custom', 'manage', 'family', '字体', '自定义字体', '管理字体'],
    section: 'Custom Fonts',
  },
];

// layout panel items
const layoutPanelItems = [
  {
    id: 'settings.layout.overrideBookLayout',
    labelKey: _('Override Book Layout'),
    keywords: ['layout', 'override', 'book', 'custom'],
    section: 'Layout',
  },
  {
    id: 'settings.layout.writingMode',
    labelKey: _('Writing Mode'),
    keywords: ['writing', 'mode', 'vertical', 'horizontal', 'direction', 'rtl', 'ltr'],
    section: 'Layout',
  },
  {
    id: 'settings.layout.borderFrame',
    labelKey: _('Border Frame'),
    keywords: ['border', 'frame', 'vertical', 'mode'],
    section: 'Layout',
  },
  {
    id: 'settings.layout.useBookLayout',
    labelKey: _('Use Book Layout'),
    keywords: ['paragraph', 'book', 'layout', 'default', 'original', 'preserve'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.paragraphMargin',
    labelKey: _('Paragraph Margin'),
    keywords: ['paragraph', 'margin', 'spacing', 'gap'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.lineSpacing',
    labelKey: _('Line Spacing'),
    keywords: ['line', 'spacing', 'height', 'leading'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.wordSpacing',
    labelKey: _('Word Spacing'),
    keywords: ['word', 'spacing', 'gap'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.letterSpacing',
    labelKey: _('Letter Spacing'),
    keywords: ['letter', 'spacing', 'tracking', 'character'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.paragraphIndent',
    labelKey: _('Text Indent'),
    keywords: ['paragraph', 'indent', 'first', 'line'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.fullJustification',
    labelKey: _('Full Justification'),
    keywords: ['justify', 'justification', 'alignment', 'text', 'full'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.hyphenation',
    labelKey: _('Hyphenation'),
    keywords: ['hyphen', 'hyphenation', 'break', 'word'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.pageMargins',
    labelKey: _('Page Margins'),
    keywords: ['page', 'margin', 'edge', 'border'],
    section: 'Page',
  },
  {
    id: 'settings.layout.pageGap',
    labelKey: _('Column Gap (%)'),
    keywords: ['page', 'gap', 'spacing', 'gutter'],
    section: 'Page',
  },
  {
    id: 'settings.layout.maxColumnCount',
    labelKey: _('Maximum Number of Columns'),
    keywords: ['column', 'columns', 'max', 'count', 'multi'],
    section: 'Page',
  },
  {
    id: 'settings.layout.maxInlineSize',
    labelKey: _('Maximum Column Width'),
    keywords: ['width', 'max', 'inline', 'size', 'column'],
    section: 'Page',
  },
  {
    id: 'settings.layout.maxBlockSize',
    labelKey: _('Maximum Column Height'),
    keywords: ['height', 'max', 'block', 'size'],
    section: 'Page',
  },
  {
    id: 'settings.layout.showHeader',
    labelKey: _('Show Header'),
    keywords: ['header', 'show', 'top', 'bar', 'title'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.showFooter',
    labelKey: _('Show Footer'),
    keywords: ['footer', 'show', 'bottom', 'bar', 'page', 'number'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.progressDisplay',
    labelKey: _('Reading Progress Style'),
    keywords: [
      'progress',
      'display',
      'page',
      'number',
      'percentage',
      '阅读进度',
      '进度样式',
      '页码',
    ],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.marginTop',
    labelKey: _('Top Margin (px)'),
    keywords: ['margin', 'top', 'page', 'edge', '上边距', '页边距', '边距'],
    section: 'Page',
  },
  {
    id: 'settings.layout.marginBottom',
    labelKey: _('Bottom Margin (px)'),
    keywords: ['margin', 'bottom', 'page', 'edge', '下边距', '页边距', '边距'],
    section: 'Page',
  },
  {
    id: 'settings.layout.marginLeft',
    labelKey: _('Left Margin (px)'),
    keywords: ['margin', 'left', 'page', 'edge', '左边距', '页边距', '边距'],
    section: 'Page',
  },
  {
    id: 'settings.layout.marginRight',
    labelKey: _('Right Margin (px)'),
    keywords: ['margin', 'right', 'page', 'edge', '右边距', '页边距', '边距'],
    section: 'Page',
  },
  {
    id: 'settings.layout.showRemainingTime',
    labelKey: _('Show Remaining Time'),
    keywords: ['footer', 'remaining', 'time', 'show', 'bar', '剩余时间', '页脚', '显示剩余时间'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.showRemainingPages',
    labelKey: _('Show Remaining Pages'),
    keywords: ['footer', 'remaining', 'pages', 'show', 'bar', '剩余页数', '页脚', '显示剩余页数'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.showReadingProgress',
    labelKey: _('Show Reading Progress'),
    keywords: ['footer', 'progress', 'show', 'reading', 'bar', '阅读进度', '页脚', '显示阅读进度'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.referencePageCount',
    labelKey: _('Reference Page Count'),
    keywords: ['reference', 'page', 'count', 'progress', 'pages', '参考总页数', '参考页数', '进度'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.showStickyProgressBar',
    labelKey: _('Show Progress Bar'),
    keywords: ['progress', 'bar', 'sticky', 'show', 'footer', '进度条', '显示进度条'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.showCurrentTime',
    labelKey: _('Show Current Time'),
    keywords: ['clock', 'time', 'current', 'show', 'footer', '当前时间', '显示当前时间', '时钟'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.use24HourClock',
    labelKey: _('Use 24 Hour Clock'),
    keywords: ['clock', '24', 'hour', 'time', 'format', '24小时', '24 小时制', '时间格式'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.showCurrentBatteryStatus',
    labelKey: _('Show Current Battery Status'),
    keywords: ['battery', 'status', 'current', 'show', 'footer', '电量', '电池', '显示当前电量'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.showBatteryPercentage',
    labelKey: _('Show Battery Percentage'),
    keywords: [
      'battery',
      'percentage',
      'show',
      'footer',
      '显示电量百分比',
      '电量百分比',
      '电池百分比',
      '百分比',
    ],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.orientation',
    labelKey: _('Orientation'),
    keywords: [
      'orientation',
      'screen',
      'portrait',
      'landscape',
      'auto',
      'rotate',
      '屏幕方向',
      '横屏',
      '竖屏',
      '旋转',
    ],
    section: 'Screen',
    isAvailable: hasOrientationLockOnly,
  },
];

// color panel items
const colorPanelItems = [
  {
    id: 'settings.color.themeMode',
    labelKey: _('Theme Mode'),
    keywords: ['theme', 'mode', 'dark', 'light', 'auto', 'system'],
    section: 'Theme',
  },
  {
    id: 'settings.color.invertImageInDarkMode',
    labelKey: _('Invert Image In Dark Mode'),
    keywords: ['invert', 'image', 'dark', 'mode', 'photo'],
    section: 'Theme',
  },
  {
    id: 'settings.color.overrideBookColor',
    labelKey: _('Override Book Color'),
    keywords: ['override', 'book', 'color', 'custom'],
    section: 'Theme',
  },
  {
    id: 'settings.color.themeColor',
    labelKey: _('Theme Color'),
    keywords: ['theme', 'color', 'palette', 'accent'],
    section: 'Theme',
  },
  {
    id: 'settings.color.backgroundTexture',
    labelKey: _('Background Image'),
    keywords: ['background', 'texture', 'image', 'paper', 'pattern'],
    section: 'Theme',
  },
  {
    id: 'settings.color.highlightColors',
    labelKey: _('Highlight Colors'),
    keywords: ['highlight', 'color', 'annotation', 'marker', '高亮', '高亮颜色', '标注'],
    section: 'Highlight',
  },
  {
    id: 'settings.color.readingRuler',
    labelKey: _('Reading Ruler'),
    keywords: ['reading', 'ruler', 'line', 'guide', 'focus'],
    section: 'Reading',
  },
  {
    id: 'settings.color.codeHighlighting',
    labelKey: _('Code Highlighting'),
    keywords: ['code', 'highlighting', 'syntax', 'programming', '代码', '代码高亮', '语法高亮'],
    section: 'Code',
  },
];

// tts panel items
const ttsPanelItems = [
  {
    id: 'settings.tts.ttsHighlightStyle',
    labelKey: _('TTS Highlighting'),
    keywords: ['tts', 'highlight', 'style', 'speech', 'read', 'aloud', '高亮', '朗读高亮', '语音'],
    section: 'Highlight',
  },
  {
    id: 'settings.tts.mediaMetadata',
    labelKey: _('TTS Media Info Update Frequency'),
    keywords: [
      'tts',
      'media',
      'metadata',
      'update',
      'frequency',
      'bluetooth',
      'notification',
      'chapter',
      'paragraph',
      '媒体信息',
      '更新频率',
      '通知',
    ],
    section: 'Media Info',
  },
  {
    id: 'settings.tts.playerStyle',
    labelKey: _('TTS Player Style'),
    keywords: [
      'tts',
      'player',
      'mini',
      'style',
      'cover',
      'full',
      'minimal',
      '播放器',
      '样式',
      '迷你',
    ],
    section: 'Media Info',
  },
  {
    id: 'settings.tts.audioCache',
    labelKey: _('Audio Cache'),
    keywords: ['tts', 'audio', 'cache', 'storage', '音频缓存', '语音缓存', '缓存'],
    section: 'Audio Cache',
  },
  {
    id: 'settings.tts.audioCacheEnabled',
    labelKey: _('Cache Synthesized Audio'),
    keywords: [
      'tts',
      'cache',
      'audio',
      'synthesized',
      'enable',
      '音频缓存',
      '缓存合成语音',
      '缓存语音',
      '缓存',
    ],
    section: 'Audio Cache',
  },
  {
    id: 'settings.tts.storageLimit',
    labelKey: _('Storage Limit'),
    keywords: [
      'tts',
      'cache',
      'storage',
      'limit',
      'size',
      'mb',
      '音频缓存',
      '存储上限',
      '缓存大小',
      '容量',
    ],
    section: 'Audio Cache',
  },
];

// control panel items
const controlPanelItems = [
  {
    id: 'settings.control.scrolledMode',
    labelKey: _('Scrolled Mode'),
    keywords: ['scroll', 'scrolled', 'mode', 'paginate', 'continuous'],
    section: 'Scroll',
  },
  {
    id: 'settings.control.scroll.noContinuousScroll',
    labelKey: _('Single Section Scroll'),
    keywords: ['single', 'section', 'scroll', 'continuous', 'one', 'chapter'],
    section: 'Scroll',
  },
  {
    id: 'settings.control.overlapPixels',
    labelKey: _('Overlap Pixels'),
    keywords: ['overlap', 'pixels', 'scroll', 'offset'],
    section: 'Scroll',
  },
  {
    id: 'settings.control.clickToPaginate',
    labelKey: _('Click to Paginate'),
    keywords: ['click', 'tap', 'paginate', 'page', 'turn'],
    section: 'Pagination',
  },
  {
    id: 'settings.control.clickBothSides',
    labelKey: _('Click Both Sides'),
    keywords: ['click', 'tap', 'both', 'sides', 'fullscreen'],
    section: 'Pagination',
  },
  {
    id: 'settings.control.swapClickSides',
    labelKey: _('Swap Click Sides'),
    keywords: ['swap', 'click', 'tap', 'sides', 'reverse'],
    section: 'Pagination',
  },
  {
    id: 'settings.control.disableDoubleClick',
    labelKey: _('Disable Double Click'),
    keywords: ['disable', 'double', 'click', 'tap'],
    section: 'Pagination',
  },
  {
    id: 'settings.control.showPaginationButtons',
    labelKey: _('Show Page Navigation Buttons'),
    keywords: ['show', 'pagination', 'buttons', 'navigation', 'arrows', 'chevron', 'page', 'turn'],
    section: 'Pagination',
  },
  {
    id: 'settings.control.enableQuickActions',
    labelKey: _('Enable Quick Actions'),
    keywords: ['quick', 'actions', 'annotation', 'enable'],
    section: 'Annotation Tools',
  },
  {
    id: 'settings.control.quickAction',
    labelKey: _('Quick Action'),
    keywords: ['quick', 'action', 'annotation', 'highlight', 'copy'],
    section: 'Annotation Tools',
  },
  {
    id: 'settings.control.copyToNotebook',
    labelKey: _('Copy to Notebook'),
    keywords: ['copy', 'notebook', 'annotation', 'excerpt'],
    section: 'Annotation Tools',
  },
  {
    id: 'settings.control.pagingAnimation',
    labelKey: _('Paging Animation'),
    keywords: ['paging', 'animation', 'transition', 'effect'],
    section: 'Animation',
  },
  {
    id: 'settings.control.einkMode',
    labelKey: _('E-Ink Mode'),
    keywords: ['eink', 'e-ink', 'kindle', 'e-reader', 'epaper', '墨水屏', '电子墨水', '电纸书'],
    section: 'Device',
    isAvailable: isAndroidOrWebPlatform,
  },
  {
    id: 'settings.control.colorEinkMode',
    labelKey: _('Color E-Ink Mode'),
    keywords: ['color', 'eink', 'e-ink', 'kaleido', '彩色墨水屏', '彩色电子墨水', '墨水屏'],
    section: 'Device',
    isAvailable: isAndroidOrWebPlatform,
  },
  {
    id: 'settings.control.screenWakeLock',
    labelKey: _('Keep Screen Awake'),
    keywords: ['screen', 'wake', 'lock', 'awake', 'sleep', 'display'],
    section: 'Device',
  },
  {
    id: 'settings.control.allowJavascript',
    labelKey: _('Allow JavaScript'),
    keywords: ['javascript', 'js', 'script', 'security', 'allow', '脚本', '安全', '允许'],
    section: 'Security',
  },
  {
    id: 'settings.control.scroll.hideScrollbar',
    labelKey: _('Hide Scrollbar'),
    keywords: ['scrollbar', 'hide', 'scroll', 'bar', '隐藏滚动条', '滚动条'],
    section: 'Scroll',
  },
  {
    id: 'settings.control.swipeToPaginate',
    labelKey: _('Swipe to Paginate'),
    keywords: ['swipe', 'paginate', 'page', 'turn', 'gesture', '滑动翻页', '翻页', '手势'],
    section: 'Pagination',
  },
  {
    id: 'settings.control.customizeToolbar',
    labelKey: _('Customize Toolbar'),
    keywords: ['toolbar', 'customize', 'buttons', 'annotation', '自定义工具栏', '工具栏', '按钮'],
    section: 'Annotation Tools',
  },
  {
    id: 'settings.control.pageTurnStyle',
    labelKey: _('Animation Style'),
    keywords: [
      'animation',
      'style',
      'page',
      'turn',
      'slide',
      'curl',
      'push',
      'fade',
      '动画样式',
      '翻页动画',
    ],
    section: 'Animation',
  },
  {
    id: 'settings.control.systemScreenBrightness',
    labelKey: _('System Screen Brightness'),
    keywords: [
      'brightness',
      'screen',
      'system',
      'auto',
      'follow',
      'display',
      '亮度',
      '屏幕亮度',
      '系统亮度',
      '跟随系统',
      '自动亮度',
    ],
    section: 'Device',
    isAvailable: isMobileAppOnly,
  },
  {
    id: 'settings.control.swipeBrightnessGesture',
    labelKey: _('Swipe for Brightness'),
    keywords: [
      'brightness',
      'swipe',
      'gesture',
      'screen',
      'edge',
      'slide',
      '亮度',
      '滑动调节亮度',
      '手势',
    ],
    section: 'Device',
    isAvailable: hasScreenBrightnessMode,
  },
  {
    id: 'settings.control.checkUpdates',
    labelKey: _('Check Updates on Start'),
    keywords: ['update', 'updates', 'start', 'check', 'version', '更新', '检查更新', '启动'],
    section: 'Update',
    isAvailable: hasUpdaterOnly,
  },
  {
    id: 'settings.control.pageTurner',
    labelKey: _('Page Turner'),
    keywords: [
      'page turner',
      'remote',
      'controller',
      'keyboard',
      'key',
      '翻页器',
      '遥控器',
      '按键',
    ],
    section: 'Page Turner',
  },
  {
    id: 'settings.control.pageTurner.volumeKeys',
    labelKey: _('Use Volume Keys'),
    keywords: ['volume', 'keys', 'page', 'turn', 'page turner', '翻页器', '音量键', '音量', '翻页'],
    section: 'Page Turner',
    isAvailable: isMobileAppOnly,
  },
  {
    id: 'settings.control.pageTurner.enabled',
    labelKey: _('Custom Page Turner'),
    keywords: ['page turner', 'custom', 'enable', 'key', 'bind', '自定义翻页器', '翻页器', '启用'],
    section: 'Page Turner',
  },
  {
    id: 'settings.control.pageTurner.pagePrev',
    labelKey: _('Previous Page'),
    keywords: [
      'page turner',
      'previous',
      'page',
      'key',
      'bind',
      '翻页器',
      '上一页',
      '翻页',
      '按键',
    ],
    section: 'Page Turner',
  },
  {
    id: 'settings.control.pageTurner.pageNext',
    labelKey: _('Next Page'),
    keywords: ['page turner', 'next', 'page', 'key', 'bind', '翻页器', '下一页', '翻页', '按键'],
    section: 'Page Turner',
  },
  {
    id: 'settings.control.pageTurner.sectionPrev',
    labelKey: _('Previous Section'),
    keywords: [
      'page turner',
      'previous',
      'section',
      'chapter',
      'key',
      'bind',
      '翻页器',
      '上一章',
      '章节',
      '按键',
    ],
    section: 'Page Turner',
  },
  {
    id: 'settings.control.pageTurner.sectionNext',
    labelKey: _('Next Section'),
    keywords: [
      'page turner',
      'next',
      'section',
      'chapter',
      'key',
      'bind',
      '翻页器',
      '下一章',
      '章节',
      '按键',
    ],
    section: 'Page Turner',
  },
  {
    id: 'settings.control.pageTurner.refresh',
    labelKey: _('Refresh Page'),
    keywords: [
      'page turner',
      'refresh',
      'e-ink',
      'eink',
      'refresh page',
      '翻页器',
      '刷新页面',
      '刷新',
      '墨水屏',
    ],
    section: 'Page Turner',
    isAvailable: isAndroidAppOnly,
  },
];

// language panel items
const languagePanelItems = [
  {
    id: 'settings.language.interfaceLanguage',
    labelKey: _('Interface Language'),
    keywords: ['interface', 'language', 'locale', 'ui', 'translation'],
    section: 'Language',
  },
  {
    id: 'settings.language.translationEnabled',
    labelKey: _('Enable Translation'),
    keywords: ['translation', 'translate', 'enable', 'language'],
    section: 'Translation',
  },
  {
    id: 'settings.language.translationProvider',
    labelKey: _('Translation Service'),
    keywords: ['translation', 'provider', 'edge', 'service'],
    section: 'Translation',
  },
  {
    id: 'settings.language.targetLanguage',
    labelKey: _('Translate To'),
    keywords: ['target', 'language', 'translation', 'destination'],
    section: 'Translation',
  },
  {
    id: 'settings.language.ttsTextTranslation',
    labelKey: _('TTS Text'),
    keywords: ['tts', 'text', 'translation', 'speech', 'read'],
    section: 'Translation',
  },
  {
    id: 'settings.language.quotationMarks',
    labelKey: _('Replace Quotation Marks'),
    keywords: ['quotation', 'marks', 'quotes', 'punctuation', 'cjk'],
    section: 'Punctuation',
  },
  {
    id: 'settings.language.chineseConversion',
    labelKey: _('Convert Simplified and Traditional Chinese'),
    keywords: [
      'chinese',
      'conversion',
      'simplified',
      'traditional',
      'cjk',
      '简繁转换',
      '繁简转换',
      '中文',
    ],
    section: 'Chinese',
  },
  {
    id: 'settings.language.dictionaries.manage',
    labelKey: _('Manage Dictionaries'),
    keywords: ['dictionary', 'dictionaries', 'manage', 'custom', '词典', '字典', '管理词典'],
    section: 'Dictionaries',
  },
  {
    id: 'settings.language.syncDictionaries',
    labelKey: _('Sync Dictionary Settings'),
    keywords: ['dictionary', 'dictionaries', 'sync', 'server', '词典', '同步词典设置', '同步'],
    section: 'Dictionaries',
  },
  {
    id: 'settings.language.showTranslateSource',
    labelKey: _('Show Source Text'),
    keywords: ['translation', 'source', 'show', 'original', 'text', '翻译', '原文', '显示原文'],
    section: 'Translation',
  },
  {
    id: 'settings.language.convertMode',
    labelKey: _('Convert Mode'),
    keywords: [
      'convert',
      'mode',
      'chinese',
      'simplified',
      'traditional',
      '转换模式',
      '简繁',
      '繁简',
    ],
    section: 'Chinese',
  },
];

// word lens sub-page items (rendered inside the Language panel)
const wordLensPanelItems = [
  {
    id: 'settings.wordlens.main',
    labelKey: _('Word Lens'),
    keywords: [
      'word lens',
      'vocabulary',
      'gloss',
      'dictionary',
      'hint',
      '单词透镜',
      '透镜',
      '词汇',
    ],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.enabled',
    labelKey: _('Enable Word Lens'),
    keywords: ['word lens', 'enable', 'vocabulary', 'gloss', 'hint', '启用单词透镜', '单词透镜'],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.level',
    labelKey: _('Level'),
    keywords: [
      'level',
      'cefr',
      'difficulty',
      'vocabulary',
      'word lens',
      '单词透镜',
      '级别',
      '难度',
      '词汇量',
    ],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.hintLanguage',
    labelKey: _('Language'),
    keywords: [
      'language',
      'hint',
      'translation',
      'word lens',
      '单词透镜',
      '语言',
      '提示语言',
      '翻译语言',
    ],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.hintSize',
    labelKey: _('Hint size'),
    keywords: [
      'hint',
      'size',
      'gloss',
      'font',
      'word lens',
      '单词透镜',
      '提示大小',
      '字号',
      '注释大小',
    ],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.hintColor',
    labelKey: _('Hint color'),
    keywords: ['hint', 'color', 'gloss', 'word lens', '单词透镜', '提示颜色', '颜色', '注释颜色'],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.dataPack',
    labelKey: _('Data pack'),
    keywords: [
      'data',
      'pack',
      'download',
      'offline',
      'word lens',
      '单词透镜',
      '数据包',
      '下载',
      '离线',
    ],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.autoDownload',
    labelKey: _('Auto-download'),
    keywords: ['auto', 'download', 'data', 'pack', 'word lens', '单词透镜', '自动下载', '数据包'],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.wordwise',
    labelKey: _('Show book Word Wise'),
    keywords: [
      'word wise',
      'wordwise',
      'hint',
      'show',
      'book',
      'display',
      '单词透镜',
      '单词提示',
      '提示',
      '显示',
    ],
    section: 'Word Lens',
  },
  {
    id: 'settings.wordlens.lineheight',
    labelKey: _('Adjust line spacing'),
    keywords: [
      'line',
      'spacing',
      'height',
      'adjust',
      'gloss',
      'hint',
      '单词透镜',
      '行距',
      '行间距',
      '调整行距',
    ],
    section: 'Word Lens',
  },
];

// integrations panel items (list rows open sub-pages; field ids deep-link in)
const integrationsPanelItems = [
  {
    id: 'settings.integrations.nas',
    labelKey: _('NAS Device'),
    keywords: ['nas', 'remote', 'login', 'device', 'storage', 'nas 设备', '远程登录', 'NAS'],
    section: 'Remote Login',
    isAvailable: isTauriNonIOS,
  },
  {
    id: 'settings.integrations.sync',
    labelKey: _('WebDAV'),
    keywords: ['webdav', 'sync', 'cloud', 'reading', 'remote', '同步', '云同步', '阅读同步'],
    section: 'Reading Sync',
  },
  {
    id: 'settings.integrations.catalogs',
    labelKey: _('OPDS Catalogs'),
    keywords: ['opds', 'catalog', 'catalogs', 'source', 'book', '目录', '书源', '内容源', '订阅'],
    section: 'Content Sources',
  },
  {
    id: 'settings.integrations.nas.enabled',
    labelKey: _('Support remote NAS device access'),
    keywords: ['nas', 'remote', 'enable', 'support', 'nas 设备', '远程访问', '启用'],
    section: 'NAS Device',
    isAvailable: isNasSubpageAvailable,
  },
  {
    id: 'settings.integrations.nas.vendor',
    labelKey: _('Vendor'),
    keywords: ['nas', 'vendor', 'fnos', 'ugreen', 'synology', 'zspace', '厂商', '品牌'],
    section: 'NAS Device',
    isAvailable: isNasSubpageAvailable,
  },
  {
    id: 'settings.integrations.nas.address',
    labelKey: _('NAS Address'),
    keywords: ['nas', 'address', 'url', 'host', 'nas 地址', '地址', '服务器'],
    section: 'NAS Device',
    isAvailable: isNasSubpageAvailable,
  },
  {
    id: 'settings.integrations.nas.sessionExpiry',
    labelKey: _('Session Expiry (minutes)'),
    keywords: ['nas', 'session', 'expiry', 'minutes', 'timeout', '会话过期时间', '过期', '会话'],
    section: 'NAS Device',
    isAvailable: isNasSubpageAvailable,
  },
  {
    id: 'settings.integrations.nas.autoOpenOnExpiry',
    labelKey: _('Auto-open login when expired'),
    keywords: ['nas', 'auto', 'login', 'expired', 'session', '过期时自动弹出登录窗口', '自动登录'],
    section: 'NAS Device',
    isAvailable: isNasSubpageAvailable,
  },
  {
    id: 'settings.integrations.webdav.syncStrategy',
    labelKey: _('Sync Strategy'),
    keywords: [
      'webdav',
      'sync',
      'strategy',
      'conflict',
      'latest',
      'sync strategy',
      '同步策略',
      '冲突',
    ],
    section: 'WebDAV',
    isAvailable: isWebDAVConfigured,
  },
  {
    id: 'settings.integrations.webdav.storage',
    labelKey: _('Storage'),
    keywords: ['webdav', 'storage', 'cloud', 'space', 'myreader', '云同步空间', '存储', '空间'],
    section: 'WebDAV',
    isAvailable: isWebDAVNotConfigured,
  },
  {
    id: 'settings.integrations.webdav.serverUrl',
    labelKey: _('Server URL'),
    keywords: ['webdav', 'server', 'url', 'endpoint', 'host', '服务器地址', '服务器 URL', '地址'],
    section: 'WebDAV',
    isAvailable: isWebDAVNotConfigured,
  },
  {
    id: 'settings.integrations.webdav.username',
    labelKey: _('Username'),
    keywords: ['webdav', 'username', 'user', 'account', '用户名', '账号'],
    section: 'WebDAV',
    isAvailable: isWebDAVNotConfigured,
  },
  {
    id: 'settings.integrations.webdav.rootDirectory',
    labelKey: _('Root Directory'),
    keywords: ['webdav', 'root', 'directory', 'path', 'folder', '根目录', '目录', '路径'],
    section: 'WebDAV',
    isAvailable: isWebDAVNotConfigured,
  },
];

// ai panel items
const aiPanelItems = [
  {
    id: 'settings.ai.enableAssistant',
    labelKey: _('Enable AI Assistant'),
    keywords: ['ai', 'assistant', 'enable', 'chatbot', 'llm'],
    section: 'AI',
  },
  {
    id: 'settings.ai.provider',
    labelKey: _('AI Provider'),
    keywords: ['ai', 'provider', 'ollama', 'gateway', 'service'],
    section: 'AI',
  },
  {
    id: 'settings.ai.ollamaUrl',
    labelKey: _('Ollama URL'),
    keywords: ['ollama', 'url', 'server', 'endpoint', 'api'],
    section: 'Ollama',
  },
  {
    id: 'settings.ai.ollamaModel',
    labelKey: _('Ollama Model'),
    keywords: ['ollama', 'model', 'llama', 'mistral', 'gemma'],
    section: 'Ollama',
  },
  {
    id: 'settings.ai.gatewayApiKey',
    labelKey: _('API Key'),
    keywords: ['api', 'key', 'gateway', 'token', 'secret'],
    section: 'AI Gateway',
  },
  {
    id: 'settings.ai.gatewayModel',
    labelKey: _('AI Gateway Model'),
    keywords: ['gateway', 'model', 'openai', 'gpt', 'claude'],
    section: 'AI Gateway',
  },
  {
    id: 'settings.ai.openrouterApiKey',
    labelKey: _('OpenRouter API Key'),
    keywords: ['openrouter', 'api', 'key', 'token', 'secret'],
    section: 'OpenRouter',
  },
  {
    id: 'settings.ai.openrouterBaseUrl',
    labelKey: _('OpenRouter Base URL'),
    keywords: ['openrouter', 'base', 'url', 'endpoint', 'openai', 'compatible'],
    section: 'OpenRouter',
  },
  {
    id: 'settings.ai.openrouterModel',
    labelKey: _('OpenRouter Model'),
    keywords: ['openrouter', 'model', 'claude', 'gpt', 'llama', 'deepseek'],
    section: 'OpenRouter',
  },
  {
    id: 'settings.ai.reedyRetrieval',
    labelKey: _('Reedy Retrieval (Beta)'),
    keywords: ['reedy', 'retrieval', 'rag', 'vector', 'search', 'beta', '检索', '向量', '搜索'],
    section: 'Reedy',
  },
  {
    id: 'settings.ai.reedyAgentRuntime',
    labelKey: _('Use agent runtime (experimental)'),
    keywords: ['agent', 'runtime', 'reedy', 'experimental', '推理', '智能体', '代理', '运行时'],
    section: 'Reedy',
  },
  {
    id: 'settings.ai.testConnection',
    labelKey: _('Test Connection'),
    keywords: ['test', 'connection', 'connect', 'ai', 'provider', '测试连接', '连接', '测试'],
    section: 'Connection',
  },
];

// custom panel items
const customPanelItems = [
  {
    id: 'settings.custom.contentCss',
    labelKey: _('Custom Content CSS'),
    keywords: ['custom', 'css', 'content', 'style', 'book'],
    section: 'Custom CSS',
  },
  {
    id: 'settings.custom.readerUiCss',
    labelKey: _('Custom Reader UI CSS'),
    keywords: ['custom', 'css', 'reader', 'ui', 'interface'],
    section: 'Custom CSS',
  },
];

const actionItems = [
  {
    id: 'action.toggleTheme',
    labelKey: _('Theme Mode'),
    keywords: ['theme', 'dark', 'light', 'auto', 'mode', 'toggle'],
  },
  {
    id: 'action.fullscreen',
    labelKey: _('Fullscreen'),
    keywords: ['fullscreen', 'full', 'screen', 'maximize', 'window'],
  },
  {
    id: 'action.alwaysOnTop',
    labelKey: _('Always on Top'),
    keywords: ['always', 'top', 'pin', 'window', 'float'],
  },
  {
    id: 'action.screenWakeLock',
    labelKey: _('Keep Screen Awake'),
    keywords: ['screen', 'wake', 'lock', 'awake', 'sleep', 'display'],
  },
  {
    id: 'action.autoUpload',
    labelKey: _('Auto Upload Books to Cloud'),
    keywords: ['auto', 'upload', 'cloud', 'sync', 'backup'],
  },
  {
    id: 'action.reload',
    labelKey: _('Reload Page'),
    keywords: ['reload', 'refresh', 'page'],
  },
  {
    id: 'action.openLastBooks',
    labelKey: _('Open Last Book on Start'),
    keywords: ['open', 'last', 'book', 'start', 'resume'],
  },
  {
    id: 'action.about',
    labelKey: _('About MyReader'),
    keywords: ['about', 'readest', 'version', 'info'],
  },
  {
    id: 'action.telemetry',
    labelKey: _('Help improve MyReader'),
    keywords: ['telemetry', 'analytics', 'improve', 'statistics'],
  },
];

export interface CommandRegistryOptions {
  _: TranslationFunc;
  openSettingsPanel: (panel: SettingsPanelType, itemId?: string) => void;
  toggleTheme: () => void;
  toggleFullscreen: () => void;
  toggleAlwaysOnTop: () => void;
  toggleScreenWakeLock: () => void;
  toggleAutoUpload: () => void;
  reloadPage: () => void;
  toggleOpenLastBooks: () => void;
  showAbout: () => void;
  toggleTelemetry: () => void;
  isDesktop: boolean;
  // Optional platform/state flags mirroring the conditions under which the
  // settings panels render a row. Omitted flags are treated as false, so
  // context-gated entries stay hidden unless the host opts in.
  isMobileApp?: boolean;
  isAndroidApp?: boolean;
  isIOSApp?: boolean;
  isWebPlatform?: boolean;
  hasScreenBrightness?: boolean;
  hasOrientationLock?: boolean;
  hasUpdater?: boolean;
  isTauriApp?: boolean;
  nasEnabled?: boolean;
  webdavConfigured?: boolean;
  // TODO: add reader-specific actions when reader is open (tts, bookmark, etc.)
}

export const buildCommandRegistry = (options: CommandRegistryOptions): CommandItem[] => {
  const { _, openSettingsPanel, isDesktop } = options;
  const items: CommandItem[] = [];

  // helper to create settings item
  const createSettingsItem = (
    def: {
      id: string;
      labelKey: string;
      keywords: string[];
      section?: string;
      isAvailable?: (opts: CommandRegistryOptions) => boolean;
    },
    panel: SettingsPanelType,
    panelLabel?: string,
  ): CommandItem => ({
    id: def.id,
    labelKey: def.labelKey,
    localizedLabel: _(def.labelKey),
    keywords: def.keywords,
    category: 'settings',
    panel,
    panelLabel: _(panelLabel ?? panel),
    section: def.section,
    icon: panelIcons[panel],
    action: () => openSettingsPanel(panel, def.id),
    isAvailable: def.isAvailable ? () => def.isAvailable!(options) : undefined,
  });

  // add font panel items
  for (const def of fontPanelItems) {
    items.push(createSettingsItem(def, 'Font'));
  }

  // add layout panel items
  for (const def of layoutPanelItems) {
    items.push(createSettingsItem(def, 'Layout'));
  }

  // add color panel items
  for (const def of colorPanelItems) {
    items.push(createSettingsItem(def, 'Theme'));
  }

  // add tts panel items
  for (const def of ttsPanelItems) {
    items.push(createSettingsItem(def, 'TTS'));
  }

  // add control panel items
  for (const def of controlPanelItems) {
    items.push(createSettingsItem(def, 'Control', 'Behavior'));
  }

  // add language panel items
  for (const def of languagePanelItems) {
    items.push(createSettingsItem(def, 'Language'));
  }

  // add word lens sub-page items (rendered inside the Language panel)
  for (const def of wordLensPanelItems) {
    items.push(createSettingsItem(def, 'Language'));
  }

  // add integrations panel items
  for (const def of integrationsPanelItems) {
    items.push(createSettingsItem(def, 'Integrations'));
  }

  // add ai panel items (only in dev, as of now atleast)
  if (process.env.NODE_ENV !== 'production') {
    for (const def of aiPanelItems) {
      items.push(createSettingsItem(def, 'AI'));
    }
  }

  // add custom panel items
  for (const def of customPanelItems) {
    items.push(createSettingsItem(def, 'Custom'));
  }

  // add action items
  const getThemeIcon = (): IconType => {
    const themeMode =
      typeof localStorage !== 'undefined' ? localStorage.getItem('themeMode') : 'auto';
    return themeMode === 'dark' ? PiMoon : themeMode === 'light' ? PiSun : TbSunMoon;
  };

  const createActionItem = (def: {
    id: string;
    action: () => void;
    icon?: IconType;
    isAvailable?: () => boolean;
  }): CommandItem => {
    const item = actionItems.find((item) => item.id === def.id);
    if (!item) throw new Error(`Action item definition not found for id: ${def.id}`);
    return {
      id: def.id,
      labelKey: item.labelKey,
      localizedLabel: _(item.labelKey),
      keywords: item.keywords,
      icon: def.icon ?? getThemeIcon(),
      category: 'actions',
      action: def.action,
      isAvailable: def.isAvailable,
    };
  };

  items.push(
    createActionItem({
      id: 'action.toggleTheme',
      action: options.toggleTheme,
    }),
  );

  items.push(
    createActionItem({
      id: 'action.fullscreen',
      action: options.toggleFullscreen,
      isAvailable: () => isDesktop,
    }),
  );

  items.push(
    createActionItem({
      id: 'action.alwaysOnTop',
      action: options.toggleAlwaysOnTop,
      isAvailable: () => isDesktop,
    }),
  );

  items.push(
    createActionItem({
      id: 'action.screenWakeLock',
      action: options.toggleScreenWakeLock,
    }),
  );

  items.push(
    createActionItem({
      id: 'action.autoUpload',
      action: options.toggleAutoUpload,
    }),
  );

  items.push(
    createActionItem({
      id: 'action.reload',
      icon: MdRefresh,
      action: options.reloadPage,
    }),
  );

  items.push(
    createActionItem({
      id: 'action.openLastBooks',
      action: options.toggleOpenLastBooks,
      isAvailable: () => isDesktop,
    }),
  );

  items.push(
    createActionItem({
      id: 'action.about',
      action: options.showAbout,
    }),
  );

  items.push(
    createActionItem({
      id: 'action.telemetry',
      action: options.toggleTelemetry,
    }),
  );

  return items;
};

// category labels for display
export const getCategoryLabel = (_: TranslationFunc, category: CommandCategory): string => {
  switch (category) {
    case 'settings':
      return _('Settings');
    case 'actions':
      return _('Actions');
    case 'navigation':
      return _('Navigation');
    default:
      return category;
  }
};

// get recent commands from localStorage
export const getRecentCommands = (items: CommandItem[], limit = 5): CommandItem[] => {
  if (typeof localStorage === 'undefined') return [];

  try {
    const recentIds = JSON.parse(localStorage.getItem('recentCommands') || '[]') as string[];
    return recentIds
      .slice(0, limit)
      .map((id) => items.find((item) => item.id === id))
      .filter((item): item is CommandItem => item !== undefined);
  } catch {
    return [];
  }
};

// track command usage for recent list
export const trackCommandUsage = (commandId: string): void => {
  if (typeof localStorage === 'undefined') return;

  try {
    const recentIds = JSON.parse(localStorage.getItem('recentCommands') || '[]') as string[];
    const updated = [commandId, ...recentIds.filter((id) => id !== commandId)].slice(0, 10);
    localStorage.setItem('recentCommands', JSON.stringify(updated));
  } catch {
    // ignore errors
  }
};
