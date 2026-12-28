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
function isAndroidEinkView(o: CommandRegistryOptions): boolean {
  return !!o.isAndroidApp && !!o.isEink;
}
function isCJKOnly(o: CommandRegistryOptions): boolean {
  return !!o.isCJK;
}
function isMightBeRTL(o: CommandRegistryOptions): boolean {
  return !!o.mightBeRTL;
}
function isVerticalView(o: CommandRegistryOptions): boolean {
  return !!o.isVertical;
}
function isNotZhBook(o: CommandRegistryOptions): boolean {
  return o.bookLangCode !== 'zh';
}
function isReferenceProgress(o: CommandRegistryOptions): boolean {
  return !!o.referenceProgressEnabled;
}
function isShowCurrentTime(o: CommandRegistryOptions): boolean {
  return !!o.showCurrentTime;
}
function isOllamaProvider(o: CommandRegistryOptions): boolean {
  return (o.aiProvider ?? 'ollama') === 'ollama';
}
function isGatewayProvider(o: CommandRegistryOptions): boolean {
  return o.aiProvider === 'ai-gateway';
}
function isOpenRouterProvider(o: CommandRegistryOptions): boolean {
  return o.aiProvider === 'openrouter';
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
    keywords: ['font', 'override', 'book', 'custom', '覆盖', '覆盖书籍字体', '书籍字体'],
    section: 'Font',
  },
  {
    id: 'settings.font.defaultFontSize',
    labelKey: _('Default Font Size'),
    keywords: ['font', 'size', 'default', 'px', 'pixels', 'text', '默认字号', '字号', '字体大小'],
    section: 'Font Size',
  },
  {
    id: 'settings.font.minimumFontSize',
    labelKey: _('Minimum Font Size'),
    keywords: ['font', 'size', 'minimum', 'min', 'small', '最小字号', '字号', '字体大小'],
    section: 'Font Size',
  },
  {
    id: 'settings.font.fontWeight',
    labelKey: _('Font Weight'),
    keywords: ['font', 'weight', 'bold', 'light', 'thickness', '字重', '粗细', '字体粗细'],
    section: 'Font Weight',
  },
  {
    id: 'settings.font.defaultFont',
    labelKey: _('Default Font'),
    keywords: ['font', 'family', 'serif', 'sans', 'default', '默认字体', '正文字体', '字体'],
    section: 'Font Family',
  },
  {
    id: 'settings.font.cjkFont',
    labelKey: _('CJK Font'),
    keywords: [
      'font',
      'cjk',
      'chinese',
      'japanese',
      'korean',
      'asian',
      '中文字体',
      '中日韩字体',
      'CJK 字体',
      '字体',
    ],
    section: 'Font Family',
    isAvailable: isCJKOnly,
  },
  {
    id: 'settings.font.serifFont',
    labelKey: _('Serif Font'),
    keywords: ['font', 'serif', 'family', 'typeface', '衬线字体', '字体'],
    section: 'Font Face',
  },
  {
    id: 'settings.font.sansSerifFont',
    labelKey: _('Sans-Serif Font'),
    keywords: ['font', 'sans', 'serif', 'family', 'typeface', '无衬线字体', '字体'],
    section: 'Font Face',
  },
  {
    id: 'settings.font.monospaceFont',
    labelKey: _('Monospace Font'),
    keywords: [
      'font',
      'monospace',
      'mono',
      'code',
      'fixed',
      'width',
      '等宽字体',
      '代码字体',
      '字体',
    ],
    section: 'Font Face',
  },
  {
    id: 'settings.font.fonts',
    labelKey: _('Manage Fonts'),
    keywords: [
      'font',
      'fonts',
      'custom',
      'manage',
      'family',
      '字体',
      '自定义字体',
      '管理字体',
      'import',
      'download',
      '导入字体',
      '下载字体',
      '字体族',
    ],
    section: 'Custom Fonts',
  },
];

// layout panel items
const layoutPanelItems = [
  {
    id: 'settings.layout.overrideBookLayout',
    labelKey: _('Override Book Layout'),
    keywords: ['layout', 'override', 'book', 'custom', '覆盖', '覆盖书籍布局', '布局'],
    section: 'Layout',
  },
  {
    id: 'settings.layout.writingMode',
    labelKey: _('Writing Mode'),
    keywords: [
      'writing',
      'mode',
      'vertical',
      'horizontal',
      'direction',
      'rtl',
      'ltr',
      '书写模式',
      '排版方向',
      '竖排',
      '横排',
      '方向',
    ],
    section: 'Layout',
    isAvailable: isMightBeRTL,
  },
  {
    id: 'settings.layout.borderFrame',
    labelKey: _('Border Frame'),
    keywords: [
      'border',
      'frame',
      'vertical',
      'mode',
      '边框',
      '边框样式',
      '双线边框',
      '边框颜色',
      '双线',
      '颜色',
      'double',
      'color',
      'border color',
    ],
    section: 'Layout',
    isAvailable: isVerticalView,
  },
  {
    id: 'settings.layout.useBookLayout',
    labelKey: _('Use Book Layout'),
    keywords: [
      'paragraph',
      'book',
      'layout',
      'default',
      'original',
      'preserve',
      '使用书籍布局',
      '书籍布局',
      '排版',
    ],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.paragraphMargin',
    labelKey: _('Paragraph Margin'),
    keywords: ['paragraph', 'margin', 'spacing', 'gap', '段落间距', '段距', '间距'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.lineSpacing',
    labelKey: _('Line Spacing'),
    keywords: ['line', 'spacing', 'height', 'leading', '行距', '行间距', '行高'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.wordSpacing',
    labelKey: _('Word Spacing'),
    keywords: ['word', 'spacing', 'gap', '词间距', '字间距', '单词间距'],
    section: 'Paragraph',
    isAvailable: isNotZhBook,
  },
  {
    id: 'settings.layout.letterSpacing',
    labelKey: _('Letter Spacing'),
    keywords: ['letter', 'spacing', 'tracking', 'character', '字间距', '字符间距', '字母间距'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.paragraphIndent',
    labelKey: _('Text Indent'),
    keywords: ['paragraph', 'indent', 'first', 'line', '首行缩进', '缩进', '文本缩进'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.fullJustification',
    labelKey: _('Full Justification'),
    keywords: [
      'justify',
      'justification',
      'alignment',
      'text',
      'full',
      '两端对齐',
      '对齐',
      '对齐方式',
    ],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.hyphenation',
    labelKey: _('Hyphenation'),
    keywords: ['hyphen', 'hyphenation', 'break', 'word', '断词', '连字符', '分词', '换行'],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.removeBlankLines',
    labelKey: _('Remove Blank Lines'),
    keywords: [
      'blank',
      'empty',
      'line',
      'paragraph',
      'spacing',
      'br',
      '空行',
      '移除空行',
      '空白行',
    ],
    section: 'Paragraph',
  },
  {
    id: 'settings.layout.pageMargins',
    labelKey: _('Page Margins'),
    keywords: [
      'page',
      'margin',
      'edge',
      'border',
      '页边距',
      '边距',
      '页面',
      '上边距',
      '下边距',
      '左边距',
      '右边距',
    ],
    section: 'Page',
  },
  {
    id: 'settings.layout.pageGap',
    labelKey: _('Column Gap (%)'),
    keywords: ['page', 'gap', 'spacing', 'gutter', '列间距', '分栏间距', '栏距', '间距'],
    section: 'Page',
  },
  {
    id: 'settings.layout.maxColumnCount',
    labelKey: _('Maximum Number of Columns'),
    keywords: ['column', 'columns', 'max', 'count', 'multi', '分栏数', '最大列数', '列数', '分栏'],
    section: 'Page',
  },
  {
    id: 'settings.layout.maxInlineSize',
    labelKey: _('Maximum Column Width'),
    keywords: ['width', 'max', 'inline', 'size', 'column', '最大列宽', '列宽', '宽度', '最大宽度'],
    section: 'Page',
    verticalLabelKey: _('Maximum Column Height'),
  },
  {
    id: 'settings.layout.maxBlockSize',
    labelKey: _('Maximum Column Height'),
    keywords: ['height', 'max', 'block', 'size', '最大列高', '列高', '高度', '最大高度'],
    section: 'Page',
    verticalLabelKey: _('Maximum Column Width'),
  },
  {
    id: 'settings.layout.showHeader',
    labelKey: _('Show Header'),
    keywords: ['header', 'show', 'top', 'bar', 'title', '显示页眉', '页眉', '顶部栏'],
    section: 'Header & Footer',
  },
  {
    id: 'settings.layout.showFooter',
    labelKey: _('Show Footer'),
    keywords: ['footer', 'show', 'bottom', 'bar', 'page', 'number', '显示页脚', '页脚', '底部栏'],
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
    isAvailable: isReferenceProgress,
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
    isAvailable: isShowCurrentTime,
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
    keywords: [
      'theme',
      'mode',
      'dark',
      'light',
      'auto',
      'system',
      '主题模式',
      '深色',
      '浅色',
      '暗色',
      '深色模式',
      '浅色模式',
      '跟随系统',
      '自动',
      '外观',
    ],
    section: 'Theme',
  },
  {
    id: 'settings.color.invertImageInDarkMode',
    labelKey: _('Invert Image In Dark Mode'),
    keywords: [
      'invert',
      'image',
      'dark',
      'mode',
      'photo',
      '反色',
      '深色模式',
      '图片反色',
      '反转图片',
      '夜间',
    ],
    section: 'Theme',
  },
  {
    id: 'settings.color.overrideBookColor',
    labelKey: _('Override Book Color'),
    keywords: ['override', 'book', 'color', 'custom', '覆盖', '书籍颜色', '颜色', '自定义颜色'],
    section: 'Theme',
  },
  {
    id: 'settings.color.themeColor',
    labelKey: _('Theme Color'),
    keywords: [
      'theme',
      'color',
      'palette',
      'accent',
      '主题色',
      '主题颜色',
      '配色',
      '预设主题',
      '自定义主题',
      '颜色',
      '主题编辑器',
      'editor',
      'theme editor',
    ],
    section: 'Theme',
  },
  {
    id: 'settings.color.backgroundTexture',
    labelKey: _('Background Image'),
    keywords: [
      'background',
      'texture',
      'image',
      'paper',
      'pattern',
      '背景',
      '背景图',
      '背景图片',
      '背景透明度',
      '不透明度',
      '透明度',
      '背景尺寸',
      '图片',
      '壁纸',
      'opacity',
      'transparency',
      'size',
      'cover',
      'contain',
    ],
    section: 'Theme',
  },
  {
    id: 'settings.color.highlightColors',
    labelKey: _('Highlight Colors'),
    keywords: [
      'highlight',
      'color',
      'annotation',
      'marker',
      '高亮',
      '高亮颜色',
      '标注',
      '标注颜色',
      '自定义颜色',
      '不透明度',
      '透明度',
      'opacity',
      'custom colors',
      'custom',
    ],
    section: 'Highlight',
  },
  {
    id: 'settings.color.readingRuler',
    labelKey: _('Reading Ruler'),
    keywords: [
      'reading',
      'ruler',
      'line',
      'guide',
      'focus',
      '阅读尺',
      '阅读标尺',
      '行数',
      '颜色',
      '不透明度',
      '透明度',
      '启用',
      'enable',
      'lines',
      'color',
      'opacity',
    ],
    section: 'Reading',
  },
  {
    id: 'settings.color.codeHighlighting',
    labelKey: _('Code Highlighting'),
    keywords: [
      'code',
      'highlighting',
      'syntax',
      'programming',
      '代码',
      '代码高亮',
      '语法高亮',
      '代码语言',
      '语言',
      '启用',
      'enable',
      'language',
      'code language',
    ],
    section: 'Code',
  },
];

// tts panel items
const ttsPanelItems = [
  {
    id: 'settings.tts.ttsHighlightStyle',
    labelKey: _('TTS Highlighting'),
    keywords: [
      'tts',
      'highlight',
      'style',
      'speech',
      'read',
      'aloud',
      '高亮',
      '朗读高亮',
      '语音',
      'TTS 高亮',
      '粒度',
      '样式',
      '颜色',
      'granularity',
      'color',
      'quick colors',
    ],
    section: 'Highlight',
  },
  {
    id: 'settings.tts.mediaMetadata',
    labelKey: _('Update Frequency'),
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
    labelKey: _('Player Style'),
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
    keywords: [
      'scroll',
      'scrolled',
      'mode',
      'paginate',
      'continuous',
      '滚动模式',
      '翻页模式',
      '连续滚动',
    ],
    section: 'Scroll',
  },
  {
    id: 'settings.control.scroll.noContinuousScroll',
    labelKey: _('Single Section Scroll'),
    keywords: [
      'single',
      'section',
      'scroll',
      'continuous',
      'one',
      'chapter',
      '单章滚动',
      '单节',
      '单章节',
      '不连续',
      '章节滚动',
    ],
    section: 'Scroll',
  },
  {
    id: 'settings.control.overlapPixels',
    labelKey: _('Overlap Pixels'),
    keywords: ['overlap', 'pixels', 'scroll', 'offset', '重叠像素', '重叠', '重叠区域', '滚动重叠'],
    section: 'Scroll',
  },
  {
    id: 'settings.control.clickToPaginate',
    labelKey: _('Click to Paginate'),
    keywords: [
      'click',
      'tap',
      'paginate',
      'page',
      'turn',
      '点击翻页',
      '轻点翻页',
      '翻页',
      '点击',
      '禁用点击翻页',
    ],
    section: 'Pagination',
    mobileLabelKey: _('Tap to Paginate'),
  },
  {
    id: 'settings.control.clickBothSides',
    labelKey: _('Click Both Sides'),
    keywords: [
      'click',
      'tap',
      'both',
      'sides',
      'fullscreen',
      '点击两侧',
      '两侧点击',
      '全屏点击',
      '翻页区域',
      '点击区域',
    ],
    section: 'Pagination',
    mobileLabelKey: _('Tap Both Sides'),
  },
  {
    id: 'settings.control.swapClickSides',
    labelKey: _('Swap Click Sides'),
    keywords: [
      'swap',
      'click',
      'tap',
      'sides',
      'reverse',
      '交换点击区域',
      '交换',
      '左右互换',
      '翻页方向',
    ],
    section: 'Pagination',
    mobileLabelKey: _('Swap Tap Sides'),
  },
  {
    id: 'settings.control.disableDoubleClick',
    labelKey: _('Disable Double Click'),
    keywords: ['disable', 'double', 'click', 'tap', '禁用双击', '双击', '双击缩放'],
    section: 'Pagination',
    mobileLabelKey: _('Disable Double Tap'),
  },
  {
    id: 'settings.control.showPaginationButtons',
    labelKey: _('Show Page Navigation Buttons'),
    keywords: [
      'show',
      'pagination',
      'buttons',
      'navigation',
      'arrows',
      'chevron',
      'page',
      'turn',
      '显示翻页按钮',
      '翻页按钮',
      '导航按钮',
      '箭头',
    ],
    section: 'Pagination',
  },
  {
    id: 'settings.control.enableQuickActions',
    labelKey: _('Enable Quick Actions'),
    keywords: [
      'quick',
      'actions',
      'annotation',
      'enable',
      '启用快捷操作',
      '快捷操作',
      '标注工具',
      '快速操作',
    ],
    section: 'Annotation Tools',
  },
  {
    id: 'settings.control.quickAction',
    labelKey: _('Quick Action'),
    keywords: [
      'quick',
      'action',
      'annotation',
      'highlight',
      'copy',
      '快捷操作',
      '快捷动作',
      '标注',
    ],
    section: 'Annotation Tools',
  },
  {
    id: 'settings.control.copyToNotebook',
    labelKey: _('Copy to Notebook'),
    keywords: [
      'copy',
      'notebook',
      'annotation',
      'excerpt',
      '复制到笔记本',
      '复制',
      '笔记本',
      '摘录',
    ],
    section: 'Annotation Tools',
  },
  {
    id: 'settings.control.pagingAnimation',
    labelKey: _('Paging Animation'),
    keywords: [
      'paging',
      'animation',
      'transition',
      'effect',
      '翻页动画',
      '动画',
      '翻页效果',
      '过渡动画',
    ],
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
    keywords: [
      'screen',
      'wake',
      'lock',
      'awake',
      'sleep',
      'display',
      '保持屏幕常亮',
      '屏幕常亮',
      '唤醒锁',
      '息屏',
      '睡眠',
    ],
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
    keywords: [
      'toolbar',
      'customize',
      'buttons',
      'annotation',
      '自定义工具栏',
      '工具栏',
      '按钮',
      'quick',
      '快捷',
      '标注',
    ],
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
    isAvailable: isAndroidEinkView,
  },
];

// language panel items
const languagePanelItems = [
  {
    id: 'settings.language.interfaceLanguage',
    labelKey: _('Language'),
    keywords: [
      'interface',
      'language',
      'locale',
      'ui',
      'translation',
      '界面语言',
      '语言',
      '语言设置',
      '显示语言',
    ],
    section: 'Language',
  },
  {
    id: 'settings.language.translationEnabled',
    labelKey: _('Enable Translation'),
    keywords: ['translation', 'translate', 'enable', 'language', '启用翻译', '翻译', '开启翻译'],
    section: 'Translation',
  },
  {
    id: 'settings.language.translationProvider',
    labelKey: _('Translation Service'),
    keywords: ['translation', 'provider', 'edge', 'service', '翻译服务', '翻译引擎', '翻译提供方'],
    section: 'Translation',
  },
  {
    id: 'settings.language.targetLanguage',
    labelKey: _('Translate To'),
    keywords: [
      'target',
      'language',
      'translation',
      'destination',
      '翻译到',
      '目标语言',
      '翻译目标语言',
    ],
    section: 'Translation',
  },
  {
    id: 'settings.language.ttsTextTranslation',
    labelKey: _('TTS Text'),
    keywords: [
      'tts',
      'text',
      'translation',
      'speech',
      'read',
      'TTS 文本',
      '朗读文本',
      '朗读内容',
      '翻译文本',
    ],
    section: 'Translation',
  },
  {
    id: 'settings.language.quotationMarks',
    labelKey: _('Replace Quotation Marks'),
    keywords: [
      'quotation',
      'marks',
      'quotes',
      'punctuation',
      'cjk',
      '替换引号',
      '引号',
      '标点',
      '中文引号',
    ],
    section: 'Punctuation',
    isAvailable: isCJKOnly,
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
      '简体',
      '繁体',
      '转换',
    ],
    section: 'Chinese',
    isAvailable: isCJKOnly,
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
    isAvailable: isCJKOnly,
  },
  {
    id: 'settings.language.dictionaries.fontSize',
    labelKey: _('Font Size'),
    keywords: [
      'dictionary',
      'dictionaries',
      'font',
      'size',
      'appearance',
      '词典字号',
      '字号',
      '字典',
      '外观',
    ],
    section: 'Dictionaries',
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
    keywords: [
      'opds',
      'catalog',
      'catalogs',
      'source',
      'book',
      '目录',
      '书源',
      '内容源',
      '订阅',
      'auto-download',
      'auto download',
      '自动下载',
    ],
    section: 'Content Sources',
  },
  {
    id: 'settings.integrations.nas.enabled',
    labelKey: _('Support remote NAS device access'),
    keywords: ['nas', 'remote', 'enable', 'support', 'nas 设备', '远程访问', '启用'],
    section: 'NAS Device',
    isAvailable: isTauriNonIOS,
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
      'history',
      'sort',
      'sync history',
      '同步历史',
      '排序',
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
  {
    id: 'settings.integrations.webdav.password',
    labelKey: _('Password'),
    keywords: ['webdav', 'password', 'credential', 'secret', '密码', '凭证', '认证'],
    section: 'WebDAV',
    isAvailable: isWebDAVNotConfigured,
  },
];

// ai panel items
const aiPanelItems = [
  {
    id: 'settings.ai.enableAssistant',
    labelKey: _('Enable AI Assistant'),
    keywords: [
      'ai',
      'assistant',
      'enable',
      'chatbot',
      'llm',
      '启用 AI 助手',
      'AI 助手',
      '助手',
      '人工智能',
    ],
    section: 'AI',
  },
  {
    id: 'settings.ai.provider',
    labelKey: _('Provider'),
    keywords: [
      'ai',
      'provider',
      'ollama',
      'gateway',
      'service',
      'AI 服务商',
      '服务商',
      '提供方',
      '模型提供方',
      'AI 提供商',
      '网关',
    ],
    section: 'Provider',
  },
  {
    id: 'settings.ai.ollamaUrl',
    labelKey: _('Server URL'),
    keywords: [
      'ollama',
      'url',
      'server',
      'endpoint',
      'api',
      'Ollama 地址',
      '服务器地址',
      '接口地址',
      '本地模型',
      'Ollama',
    ],
    section: 'Ollama Configuration',
    isAvailable: isOllamaProvider,
  },
  {
    id: 'settings.ai.ollamaModel',
    labelKey: _('AI Model'),
    keywords: [
      'ollama',
      'model',
      'llama',
      'mistral',
      'gemma',
      'Ollama 模型',
      'AI 模型',
      '本地模型',
      '模型',
    ],
    section: 'Ollama Configuration',
    isAvailable: isOllamaProvider,
  },
  {
    id: 'settings.ai.gatewayApiKey',
    labelKey: _('API Key'),
    keywords: ['api', 'key', 'gateway', 'token', 'secret', 'API 密钥', '密钥', 'AI 网关', '网关'],
    section: 'AI Gateway',
    isAvailable: isGatewayProvider,
  },
  {
    id: 'settings.ai.gatewayModel',
    labelKey: _('Model'),
    keywords: [
      'gateway',
      'model',
      'openai',
      'gpt',
      'claude',
      'AI 网关模型',
      '网关模型',
      '模型',
      'AI 网关',
      '网关',
      'custom model',
      '自定义模型',
    ],
    section: 'AI Gateway',
    isAvailable: isGatewayProvider,
  },
  {
    id: 'settings.ai.openrouterApiKey',
    labelKey: _('API Key'),
    keywords: [
      'openrouter',
      'api',
      'key',
      'token',
      'secret',
      'OpenRouter 密钥',
      'API 密钥',
      '密钥',
      '开放路由',
    ],
    section: 'OpenAI Compatible',
    isAvailable: isOpenRouterProvider,
  },
  {
    id: 'settings.ai.openrouterBaseUrl',
    labelKey: _('Base URL'),
    keywords: [
      'openrouter',
      'base',
      'url',
      'endpoint',
      'openai',
      'compatible',
      'OpenRouter 地址',
      '基础地址',
      '接口地址',
      '服务器地址',
    ],
    section: 'OpenAI Compatible',
    isAvailable: isOpenRouterProvider,
  },
  {
    id: 'settings.ai.openrouterModel',
    labelKey: _('LLM Model'),
    keywords: [
      'openrouter',
      'model',
      'claude',
      'gpt',
      'llama',
      'deepseek',
      'OpenRouter 模型',
      'LLM 模型',
      '模型',
      '大语言模型',
    ],
    section: 'OpenAI Compatible',
    isAvailable: isOpenRouterProvider,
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
  {
    id: 'settings.ai.ollamaEmbeddingModel',
    labelKey: _('Embedding Model'),
    keywords: [
      'ollama',
      'embedding',
      'model',
      'rag',
      'vector',
      '嵌入模型',
      '向量模型',
      'Ollama 嵌入模型',
      '嵌入',
    ],
    section: 'Ollama Configuration',
    isAvailable: isOllamaProvider,
  },
  {
    id: 'settings.ai.openrouterEmbeddingModel',
    labelKey: _('Embedding Model'),
    keywords: ['openrouter', 'embedding', 'model', 'rag', 'vector', '嵌入模型', '向量模型', '嵌入'],
    section: 'OpenAI Compatible',
    isAvailable: isOpenRouterProvider,
  },
  {
    id: 'settings.ai.reedyEnabled',
    labelKey: _('Use Reedy retrieval'),
    keywords: [
      'reedy',
      'retrieval',
      'rag',
      'vector',
      'search',
      'enable',
      '使用 Reedy 检索',
      'Reedy 检索',
      '检索',
      '向量',
    ],
    section: 'Reedy',
  },
  {
    id: 'settings.ai.customModelId',
    labelKey: _('Custom Model ID'),
    keywords: [
      'gateway',
      'custom',
      'model',
      'id',
      'custom model',
      '自定义模型',
      '模型 ID',
      '自定义模型 ID',
    ],
    section: 'AI Gateway',
    isAvailable: isGatewayProvider,
  },
];

// custom panel items
const customPanelItems = [
  {
    id: 'settings.custom.contentCss',
    labelKey: _('Custom Content CSS'),
    keywords: [
      'custom',
      'css',
      'content',
      'style',
      'book',
      '自定义 CSS',
      '内容样式',
      '书籍样式',
      'CSS',
    ],
    section: 'Custom CSS',
  },
  {
    id: 'settings.custom.readerUiCss',
    labelKey: _('Custom Reader UI CSS'),
    keywords: [
      'custom',
      'css',
      'reader',
      'ui',
      'interface',
      '自定义 CSS',
      '阅读器界面样式',
      '界面 CSS',
      'CSS',
    ],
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
  // Current-view context flags for rows that only render in certain books or
  // view settings (CJK, vertical/RTL writing, E-Ink, footer clock, ...).
  isCJK?: boolean;
  mightBeRTL?: boolean;
  isVertical?: boolean;
  isEink?: boolean;
  showCurrentTime?: boolean;
  referenceProgressEnabled?: boolean;
  bookLangCode?: string;
  aiProvider?: string;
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
      mobileLabelKey?: string;
      verticalLabelKey?: string;
      keywords: string[];
      section?: string;
      isAvailable?: (opts: CommandRegistryOptions) => boolean;
    },
    panel: SettingsPanelType,
    panelLabel?: string,
  ): CommandItem => {
    // Some rows change their visible label by platform / writing direction;
    // mirror that so search results match what the user sees in the panel.
    const labelKey =
      (options.isVertical && def.verticalLabelKey) ||
      (options.isMobileApp && def.mobileLabelKey) ||
      def.labelKey;
    return {
      id: def.id,
      labelKey,
      localizedLabel: _(labelKey),
      keywords: def.keywords,
      category: 'settings',
      panel,
      panelLabel: _(panelLabel ?? panel),
      section: def.section,
      icon: panelIcons[panel],
      action: () => openSettingsPanel(panel, def.id),
      isAvailable: def.isAvailable ? () => def.isAvailable!(options) : undefined,
    };
  };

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
      items.push(createSettingsItem(def, 'AI', 'AI Assistant'));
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
      .map((id) => items.find((item) => item.id === id))
      .filter(
        (item): item is CommandItem =>
          item !== undefined && (!item.isAvailable || item.isAvailable()),
      )
      .slice(0, limit);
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
