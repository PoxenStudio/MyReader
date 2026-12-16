# 技术方案：MyReader 消费 EPUB 扩展批注与漂流瓶

- task-id：20261216-epub-ext-reader
- 版本：v0.1
- 作者：架构师
- 日期：2026-12-16
- 需求来源：MyBooks `document/design/EPUB扩展协议需求说明.md`（v0.3，G1 已确认）
- 生产侧方案：MyBooks `document/design/EPUB派生版本与批注服务技术方案.md`
- 本方案范围：MyReader 消费侧，只做用户确认的两项

## 1. 方案概述与取舍

### 1.1 背景

MyBooks 把批注、漂流瓶、评论、作者档案与头像写进派生 EPUB：

- 批注以 `span.mbk-anno*` 内联到正文，有留言时附 `mbk-anno-ref` 与章末 `mbk-note`；
- 漂流瓶、评论、作者档案写 `mybooks/social.json`，头像内嵌到 `mybooks/avatars/`；
- 视觉规则写在 `mybooks/anno.css`，由章节 `<head>` 的 `<link>` 引用。

MyReader 目前对这些文件没有任何支持：`app/src` 里搜不到 `mbk-`、`epubExtension`、`social.json` 的任何实现。所以「避免批注显示被自定义样式替换」不是补丁，而是要在批注消费链路建好之后再加一层优先级保护。

### 1.2 本轮范围（用户已确认）

| 编号 | 内容 | 边界 |
| --- | --- | --- |
| 范围 A | 正文内联批注在 MyReader 显示，并保证不被书内 CSS、用户自定义正文样式、主题样式替换 | 含批注卡片，只读 |
| 范围 B | 阅读器内「书籍详情」的评价区域下方，书内有漂流瓶时显示按钮入口，点击以对话框展示漂流瓶（头像、昵称、地址、留言） | 仅阅读器内入口，书架不显示 |

明确不做（后续迭代）：

- 正文内联漂流瓶图标与定位卡片（需求 §10.3）；
- 侧栏「漂流瓶」面板与「书籍评论」面板（需求 §10.3、§10.4）；
- 「未定位批注」列表（需求 §7.5、§10.2 末段）；
- 派生版本下载、过期提示、`/api/book/<id>.epub?variant=current`（需求 §10.6）；
- 读者投瓶入口（需求 §8.4 已判定本期无服务端投瓶）。

### 1.3 核心思路

1. 扩展解析只读 EPUB 内的 `extension.json` / `social.json`，不新增网络接口，不依赖 MyBooks 服务端。
2. 批注定位不靠 CFI，也不靠引文搜索：生产者已经把范围写成了 `span.mbk-anno--id-<id>`，消费侧直接对 DOM 里的 span 取文本范围，再用 `view.getCFI(index, range)` 生成本地 CFI。这样绕开了阅读器内容转换（`BOOK_CONTENT_TRANSFORMERS`）造成的字符偏移。
3. 批注视觉仍由 foliate-js 的 SVG overlayer 绘制，`anno.css` 的背景与下划线必须被中和，否则同一处会叠两层视觉。
4. 优先级保护放在阅读器自己的样式表末尾（`getStyles` 输出），用高特异性 + `!important` 重新声明批注元素的可见性与几何，不用 DOM 剔除。

### 1.4 关键取舍

| 决策点 | 选择 | 备选与否决理由 |
| --- | --- | --- |
| 批注数据载体 | 直接读 EPUB 内 `social.json` | 走 MyBooks API 拉批注：派生文件是离线快照，服务端不保存漂流瓶，接口对不上；且需求 §10.1 已定本地解析 |
| 定位方式 | 扫 DOM 里的 `mbk-anno--id-*` 生成 CFI | 按 `locator.quote` 全文搜索：同一句出现多次会歧义（需求 A12），还要处理转换后的文本差异 |
| 样式保护手段 | 阅读器样式表末尾加守卫层 | 用 JS 给元素打内联样式：同样会被 `!important` 用户样式压掉，且每条批注都要写样式，成本更高 |
| 脚注元素处理 | 守卫层 `display:none !important` | 从 DOM 里删 `mbk-note` / `mbk-anno-ref`：删了就没法用章末留言兜底（需求 A28），而且改动渲染内容会污染 CFI |
| 批注对象复用 | 复用 `BookNote`，加 `origin: 'extension'` | 新建一套批注类型：Annotator、overlayer、卡片、索引全都要分叉，回归面太大 |
| 批注写入位置 | 只在内存里合并，不写 `config.booknotes` | 写进配置：会进同步、导出、笔记本、编辑入口，还要到处加过滤 |
| 漂流瓶入口范围 | 仅阅读器内，靠 `extensionBookKey` 传入 | 书架详情也显示：书架里的书多半没下载，读不到 `social.json`，入口会出现但点开是空 |

## 2. 架构与模块

### 2.1 模块划分

| 模块 | 文件 | 职责 | 不负责 |
| --- | --- | --- | --- |
| 扩展解析 | `app/src/services/epubExtension.ts`（新增） | OPF 发现、路径解析、JSON 校验、`social` 归一化 | 渲染、缓存、UI |
| 扩展状态 | `app/src/store/epubExtensionStore.ts`（新增） | 按 `bookHash` 缓存解析结果、章节批注、头像 blob URL | 解析实现 |
| 批注接入 | `app/src/app/reader/components/annotator/Annotator.tsx`（改） | 合并扩展批注、章节扫描、点击命中、只读约束 | 解析、样式 |
| 批注卡片 | `app/src/app/reader/components/annotator/AnnotationNotes.tsx`（改） | 展示扩展批注的作者头像与昵称；扩展批注隐藏编辑入口 | 定位 |
| 样式守卫 | `app/src/utils/style.ts`（改） | 在 `getStyles` 输出末尾追加扩展元素守卫 CSS | 批注绘制 |
| 静态资源 | `packages/foliate-js/epub.js`（改） | 暴露 `opfPath`，供扩展路径按 OPF 目录解析 | 其他 |
| 内容转换 | `app/src/services/transformers/footnote.ts`（改） | 补 `epub:type` 脚注的 `class` 时与已有 `class` 合并，避免重复属性 | 扩展解析 |
| 漂流瓶入口 | `app/src/components/metadata/BookDetailView.tsx`（改） | 评价区域下方渲染入口按钮与数量 | 数据解析 |
| 漂流瓶对话框 | `app/src/components/metadata/EpubBottleDialog.tsx`（新增） | 列表展示头像、昵称、地址、留言、时间 | 头像解码 |
| 详情弹窗串联 | `app/src/components/metadata/BookDetailModal.tsx`、`app/src/app/reader/components/ReaderContent.tsx`（改） | 把当前书的 `extensionBookKey` 传进详情 | 业务逻辑 |

### 2.2 数据流

```mermaid
flowchart TD
    A[打开书籍 bookDoc] --> B[epubExtension.loadExtension]
    B --> C{extension.json 有效?}
    C -- 否 --> Z[记为 missing，正文按原样显示]
    C -- 是 --> D[读 social.json 并校验]
    D --> E[epubExtensionStore 缓存 profiles/bottles/annotations]
    E --> F[Annotator 章节扫描]
    F --> G[span.mbk-anno--id-* 分组]
    G --> H[view.getCFI 生成本地 CFI]
    H --> I[SVG overlayer 绘制 + 点击卡片]
    E --> J[BookDetailView 漂流瓶入口]
    J --> K[EpubBottleDialog]
    K --> L[头像 zip 条目转 blob URL]
```

### 2.3 设计条目

| 编号 | 条目 | 落点 |
| --- | --- | --- |
| DS-1 | 扩展发现与解析（OPF 四条发现顺序、归档内路径规范化、JSON 校验、资源按 OPF 相对优先/包根相对兜底读取） | `services/epubExtension.ts` |
| DS-2 | 扩展状态缓存与失效（按 `bookHash`，含头像 URL 回收） | `store/epubExtensionStore.ts` |
| DS-3 | 章节批注扫描与本地 CFI 生成（按 `mbk-anno--id-*` 分组） | `Annotator.tsx` |
| DS-4 | 批注合并、`noteId` 去重、只读标记、`own=1` 拉取 | `Annotator.tsx`、`AnnotationNotes.tsx`、`useNativeSync.ts` |
| DS-5 | 样式守卫层（可见性重声明、视觉中和、特异性与顺序） | `utils/style.ts` |
| DS-6 | 脚注与引用元素隐藏（`mbk-note`、`mbk-anno-ref`） | `utils/style.ts` |
| DS-7 | 链接内批注的点击策略（长按开卡片） | `iframeEventHandlers.ts` |
| DS-8 | 漂流瓶入口与可见性条件 | `BookDetailView.tsx`、`BookDetailModal.tsx`、`ReaderContent.tsx` |
| DS-9 | 漂流瓶对话框（列表、空态、e-ink、i18n） | `components/metadata/EpubBottleDialog.tsx` |
| DS-10 | 头像资源解析与缓存（zip → blob URL，`blob:` 直通） | `services/epubExtension.ts`、`mybooksService.ts` |
| DS-11 | 日志与诊断（失败不阻断，关键路径可定位） | 解析层与接入层 |
| DS-12 | 暴露 `opfPath`，供扩展路径按 OPF 目录解析 | `packages/foliate-js/epub.js` |
| DS-13 | `footnote` 转换器 class 合并防御，避免重复 `class` 丢标记 | `services/transformers/footnote.ts` |

## 3. 接口定义

### 3.1 类型

```ts
export interface EpubExtension {
  schema: string;
  version: string;
  variant?: { id: string; hash: string; label?: string }; // label 用于卡片「快照」标记
  files: { social?: string; style?: string };
  social?: EpubSocial;
}

export interface EpubSocial {
  profiles: EpubProfile[];
  annotations: EpubAnnotationMeta[];
  bottles: EpubBottle[];
}

export interface EpubProfile {
  id: string;
  nickname: string;
  avatar?: string;
}

export interface EpubAnnotationMeta {
  id: string;
  noteId?: string;
  author?: string;
  style?: HighlightStyle;
  color?: HighlightColor;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
  unlocated?: boolean;
}

export interface EpubBottle {
  id: string;
  author: string;
  address: string;
  message: string;
  createdAt: string;
}
```

`BookNote` 增加两个可选字段，只用于扩展批注：

```ts
export interface BookNote {
  // 现有字段不变
  origin?: 'extension';
  sourceKey?: string; // social.annotations[].id，或章末兜底时为 mbk-note 的 id
}
```

### 3.2 服务函数

| 函数 | 入参 | 返回 | 失败行为 |
| --- | --- | --- | --- |
| `loadExtension(bookDoc, bookHash)` | `BookDoc`、书 hash | `Promise<EpubExtension \| null>` | 任何解析失败返回 `null` 并打日志，不抛异常（需求 §10.1） |
| `loadExtensionResource(bookDoc, relPath)` | 相对路径（先按 OPF 目录解析，再按归档根解析） | `Promise<string \| null>` | 路径越出归档根或均不存在返回 `null` |
| `buildSectionNotes(doc, sectionHref, social)` | 章节 Document、章节路径、`social` 元数据 | `BookNote[]` | 单条失败只跳过该条（需求 §10.5） |
| `resolveAvatarUrl(bookHash, bookDoc, avatarPath)` | 书 hash、`bookDoc`、头像相对路径（双基路径解析） | `Promise<string>` | 失败返回空串，UI 用昵称首字占位 |
| `getExtensionGuardStyles()` | 无 | `string` | 纯常量拼接，无失败分支 |

### 3.3 错误与诊断码

| 码 | 触发 | 处理 |
| --- | --- | --- |
| `extension.missing` | OPF 未声明且无 `mybooks/extension.json` | 静默，按普通书处理 |
| `extension.invalid_json` | `extension.json` 解析失败 | 忽略扩展，日志 |
| `extension.version_unsupported` | 主版本大于 1 | 忽略扩展，日志 |
| `social.missing` | `extension` 有但 `files.social` 文件缺失 | 正文样式仍显示，卡片无内容（需求 A28） |
| `social.invalid_item` | 单条瓶子或档案字段非法 | 跳过该条，计数日志 |
| `extension.path_unsafe` | 绝对路径、协议头，或 `..` 归约后越出归档根 | 拒绝该路径，日志 |

## 4. 数据模型与存储

### 4.1 内存模型

```ts
interface EpubExtensionEntry {
  status: 'idle' | 'loading' | 'ready' | 'missing' | 'error';
  extension?: EpubExtension;
  profileById: Map<string, EpubProfile>;
  annotationById: Map<string, EpubAnnotationMeta>;
  bottles: EpubBottle[];
  sectionNotes: Map<string, BookNote[]>; // key: sectionHref
  avatarUrls: Map<string, string>; // key: 头像绝对路径
}
```

存储位置：`useEpubExtensionStore` 的 `entries: Record<bookHash, EpubExtensionEntry>`。

不落盘、不进 `config.booknotes`、不参与同步与导出。原因是这些内容是发行方快照，用户不可编辑，混入本地批注会污染同步载荷（`app/src/app/reader/hooks/useNativeSync.ts`）与 `.mrexpt` 导出。

### 4.2 字段映射

| `social` 字段 | `BookNote` 字段 | 说明 |
| --- | --- | --- |
| `annotations[].note` | `note` | 缺失时回退章末 `mbk-note` 文本（需求 A28） |
| `annotations[].style` | `style` | 与正文类名不一致时以类名为准（需求 §8.3） |
| `annotations[].color` | `color` | 类名只承载哈希，`#RRGGBB` 原值取这里 |
| `annotations[].author` + `profiles[]` | `author: { nickname, avatar }` | `avatar` 存解析后的 `blob:` URL，不存相对路径 |
| `annotations[].createdAt` | `createdAt` | ISO 8601 转毫秒 |
| `annotations[].noteId` | 去重键 | 与 `/api/sync` 批注的 `id` 比对 |
| `bottles[]` | 无 | 只服务详情对话框，不进批注系统 |
| `profiles[]` | 无 | 按 `id` 建索引供瓶子与批注共用 |

### 4.3 缓存与失效

- 键为 `bookHash`（`Book.hash`，派生版本形如 `cloud-8502-epub-share-20261215`）。
- 书籍关闭（`dismissBook`）时不立即清理，避免来回切换重复解析；同一 `bookHash` 重新打开命中缓存。
- 头像 blob URL 在 `bookHash` 条目被替换时统一 revoke，避免泄漏。
- 派生产物被替换（同 hash 不同文件）极端情况下会读到旧缓存，退出阅读器即清空；不做文件指纹校验，成本不划算。

## 5. 对象生命周期

| 对象 | 创建 | 编辑 | 删除 | 状态流转 | 关联约束 |
| --- | --- | --- | --- | --- | --- |
| `EpubExtensionEntry` | 打开书籍且 `bookDoc` 就绪后调用 `loadExtension` | 不适用（发行方快照） | 阅读器卸载或 store 重置时清理 | `idle → loading → ready / missing / error`；`error` 不重试，避免反复 IO | 一个 `bookHash` 一条 |
| 扩展批注 `BookNote` | 章节渲染后扫描 DOM 生成 | 不适用，只读 | 章节切换时随 `sectionNotes` 缓存保留；卡片不提供删除 | 无状态流转；`unlocated` 条目不生成（本轮跳过） | 必须能取到文本范围，否则丢弃并日志 |
| 漂流瓶展示项 | `social.json` 解析后生成 | 不适用 | 随 `bookHash` 条目清理 | 无 | `author` 必须能在 `profiles` 命中，否则跳过 |
| 头像 blob URL | 第一次渲染头像时创建 | 不适用 | `bookHash` 条目销毁时 revoke | `pending → ready / failed` | 同一路径只创建一次 |

## 6. 样式优先级设计（范围 A 的核心）

### 6.1 当前事实

正文 iframe 里 CSS 的加载顺序是固定的：

1. 书籍自带 `<link rel="stylesheet">`，包括 `mybooks/anno.css`。foliate-js 在加载章节时把 `link[href]` 重写成 blob URL（`packages/foliate-js/epub.js:1145-1154`），所以 `anno.css` 一定会生效。
2. 阅读器样式表分两块注入：`$styleBefore` 前插、`$style` 后插（`packages/foliate-js/paginator.js:3804-3812`）。后插的这一块在文档顺序上晚于书籍 CSS，同特异性下胜出。
3. `getStyles` 的输出顺序是 `epubNamespace → 自定义字体 → 页面布局 → 段落布局 → 字体 → 颜色 → 翻译 → 割注 → 注音 → userStylesheet`（`app/src/utils/style.ts:983`）。**用户自定义正文样式排在最后**，这是最大的覆盖来源。
4. 内容进入 iframe 前会过一串转换器，其中 `sanitizer` 用 DOMPurify（`app/src/services/transformers/sanitizer.ts:18-64`），默认允许 `class`，`mbk-*` 类名能保留；`footnote` 转换器会给 `epub:type="footnote"` 的 `aside` 补 `class="epubtype-footnote"`（`app/src/services/transformers/footnote.ts:8-11`）。

### 6.2 覆盖风险矩阵

| 风险来源 | 典型写法 | 后果 | 处置 |
| --- | --- | --- | --- |
| 用户自定义正文样式 | `span { display:none }`、`* { opacity:0 }`、`.mbk-anno { background:none }` | 批注文字本体消失，或视觉与 SVG 重叠 | 守卫层重新声明可见性与几何 |
| 主题颜色样式 | 全局 `color` / 背景覆盖 | 批注文字与背景同色，看起来像空白 | 守卫层声明 `color: inherit` |
| 书内 `anno.css` | `background-color`、`text-decoration` | 与 SVG 高亮/下划线叠成两层，透明度变成 0.51 | 守卫层中和背景与文本装饰 |
| 书内其他 CSS | `aside { display:block }` | 章末脚注块露出来，和卡片重复 | 守卫层 `display:none !important` |
| 书籍自身排版 | 字体、字号、行高 | 正常，不需要干预 | 守卫层不碰这些属性 |

### 6.3 守卫层设计

新增 `getExtensionGuardStyles()`，在 `getStyles` 返回值的**最后**拼接（`app/src/utils/style.ts:983` 之后），内容固定：

```css
html body span.mbk-anno {
  display: inline !important;
  visibility: visible !important;
  opacity: 1 !important;
  font-size: inherit !important;
  color: inherit !important;
  background-color: transparent !important;
  background-image: none !important;
  text-decoration: none !important;
}
html body a.mbk-anno-ref,
html body aside.mbk-note,
html body div.mbk-note {
  display: none !important;
}
html body span.mbk-rev {
  display: inline !important;
  visibility: visible !important;
  opacity: 1 !important;
  font-size: inherit !important;
}
```

说明：

- `html body span.mbk-anno` 的特异性是 1 个类 + 3 个元素（0,0,1,3），能压过常见的 `span`、`.mbk-anno`、`*` 规则；配合 `!important` 覆盖用户样式里的 `!important`（同为 `!important` 时比较特异性）。
- 中和 `background` 与 `text-decoration` 是**有意为之**：MyReader 用 SVG 绘制批注，不中和就会出现双层视觉。代价是从章节加载到 overlayer 绘制完成之间有一帧没有高亮，可接受。
- 链接文字上的批注：`text-decoration:none` 只作用于 `span` 自身，`a` 祖先的下划线仍会透出，不影响链接可读性。
- `mbk-rev` 一并保护：它包着的是被修订后的正文文字，被隐藏等于丢字。
- 守卫层常驻注入，不判断当前书有没有扩展。选择器只匹配 `mbk-*`，对普通书无副作用，省掉样式层和扩展状态的耦合。

### 6.4 为什么不用 DOM 剔除

需求原文要求「隐藏这两个元素」。DOM 剔除（`el.remove()`）能一劳永逸绕开 CSS 战争，但有两个硬伤：

1. 需求 A28 要求 `social.json` 缺失时回退读章末 `mbk-note` 文本，剔除后就没了兜底来源。
2. 剔除节点会改变章节 DOM 结构，`view.getCFI` 与后续 relayout 的路径索引可能漂移，影响批注定位与进度还原。

所以选择样式层压制，DOM 保持原样。

### 6.5 残留风险

- 用户显式写 `html body span.mbk-anno { display:none !important }` 仍能压过守卫层（特异性相同、后来者胜，而用户样式在守卫层之前）。这是用户主动破坏，不做对抗。
- 书籍自带 CSS 若在 `<head>` 里用 `<style>` 追加 `!important` 且特异性更高，理论上可覆盖。生产者侧的 `anno.css` 已禁用 `!important`（需求 §7.4），实际只剩第三方书源，概率低。
- 守卫层依赖类名存活。`sanitizer` 当前保留 `class`，但若后续新增会重写 `class` 的转换器，需要在这里补测试。

## 7. 批注显示链路

### 7.1 章节扫描与 CFI 生成

在 Annotator 处理 relocate 时（`app/src/app/reader/components/annotator/Annotator.tsx` 的 relocate 分支），对本节 `doc` 执行：

1. `doc.querySelectorAll('span[class*="mbk-anno--id-"]')`。
2. 从类名解析 `annotationId`、样式、颜色、`noteonly`。
3. 同 id 的片段合并成一个 `Range`：起点取第一个片段的首文本节点，终点取最后一个片段的尾文本节点。
4. `view.getCFI(index, range)` 得到本地 CFI（`packages/foliate-js/view.js:501`）。
5. 结果写入 `sectionNotes[sectionHref]`，同一 `bookHash` 下按章节缓存，重复 relocate 不再扫描。

`social` 元数据缺失时不丢弃：按类名照常画，只是没有卡片内容（需求 §7.5 末条）。`social.annotations[].unlocated === true` 的条目本轮跳过，只打日志。

颜色取值规则（需求 §8.3）：

- 预定义色由 `mbk-anno--red/yellow/green/blue/violet` 决定，缺失按 `yellow`；
- 自定义色由 `mbk-anno--c-<hash>` 标记，实际色值取 `social.annotations[].color` 的 `#RRGGBB`；`social` 缺失时该类片段回退 `yellow`；
- 类名与元数据不一致时以类名为准，并对该条打一次日志。

前置保障：`sanitizer` 转换器必须保留 `class`（`app/src/services/transformers/sanitizer.ts:42-62` 当前依赖 DOMPurify 默认允许列表）。M2 增加一条单测：含 `mbk-anno`、`mbk-note`、`mbk-anno-ref` 类名的章节经过 `transformBookContent` 后类名仍在，防止后续调 sanitizer 白名单时无声回归。

### 7.2 合并与去重

- Annotator 的当前批注列表来自 `getConfig(bookKey).booknotes`（`Annotator.tsx:499-520`）。改为 `[...config.booknotes, ...extensionNotes]`，只在渲染与命中的计算里合并，配置不变。
- 去重：以「扩展为准」。若 `config.booknotes` 里存在 `id === meta.noteId` 的批注，把它从合并列表中剔除，避免同一处叠两层高亮（需求 A29）。
- 阅读派生版本且 `social.annotations` 非空时，同步拉取改为 `own=1`（需求 §7.5）：在 `app/src/app/reader/hooks/useNativeSync.ts:820-823` 的 `own` 计算处增加「是否有扩展批注」的判断。

### 7.3 卡片与只读约束

- 点击命中沿用现有链路：`findAnnotationAtCfi` 找到批注后打开 `AnnotationPopup` → `AnnotationNotes`。
- `AnnotationNotes` 已支持展示他人批注的头像与昵称（`AnnotationNotes.tsx:139-156`）。扩展批注把 `author.avatar` 预先解析成 `blob:` URL，渲染前需要让 `getMyBooksAvatarUrl` 对 `blob:` / `data:` 直接返回（`app/src/services/mybooksService.ts:1607-1611`），否则会被拼成 `https://<host>/blob:...`。
- 只读：`AnnotationNotes` 里对 `origin === 'extension'` 的条目隐藏编辑、改色、删除入口，并显示「快照」标记（需求 §10.6 对派生版本的口径一致）。
- 扩展批注不进入笔记本侧栏列表、不参与导出与同步，因为数据源不写进 `config.booknotes`。

### 7.4 落在链接内的批注

需求要求保留链接点击（A25）。处理方式：

- 普通批注：单击 span 打开卡片。
- span 位于 `<a>` 内：单击走链接默认行为；卡片改由长按打开，即在 `app/src/app/reader/utils/iframeEventHandlers.ts` 的长按分支里补一个 `mbk-anno` 判定，派发 `annotation-card` 事件给 Annotator。

口径偏差说明：需求 §10.2 写的是「点击或长按片段弹出卡片；点击 `†` 打开卡片」。本方案由守卫层隐藏 `mbk-anno-ref`，`†` 不可见也不可点，卡片入口只剩「点高亮 + 长按」。这是为保证「`†` 与章末脚注块不露出」而做的取舍，需要领域专家在 G1 确认该口径变更。

### 7.5 降级

| 场景 | 行为 |
| --- | --- |
| 无 `extension.json` | 不加载任何内容，正文按普通书渲染 |
| 有 `extension.json`、无 `social.json` | 按类名画高亮，卡片内容回退章末 `mbk-note` |
| 类名存在、范围取不到 | 跳过该条，不画不弹，日志 |
| 旧版 MyReader 打开派生文件 | 类名与守卫层都不存在，`anno.css` 生效，看到 CSS 高亮与 `†` 脚注，和需求 A13 一致 |

## 8. 漂流瓶详情对话框

### 8.1 入口与可见性

- 位置：`BookDetailView` 中 `BookReviewList` 之后（`app/src/components/metadata/BookDetailView.tsx:324`）。
- 显示条件全部满足：`extensionBookKey` 存在、该 `bookHash` 的扩展状态为 `ready`、`bottles.length > 0`。只看文件内是否有瓶子，不做「是否有漂流瓶能力开关」这类预留配置。
- 按钮形态沿用现有列表行风格：左侧标题「漂流瓶」，右侧数量与箭头，整行可点。
- 书架（`app/src/app/library/page.tsx`）不传 `extensionBookKey`，入口自然不出现，满足「仅阅读器内」。

### 8.2 组件结构

新增 `EpubBottleDialog`，复用 `Dialog` 基础组件（与 `BookDetailModal` 一致）：

```text
Dialog（标题：漂流瓶）
└─ 列表，按 createdAt 倒序
   └─ 每项
      ├─ 左：UserAvatar（40px，失败回退昵称首字）
      └─ 右
         ├─ 第一行：昵称 + 时间（弱化）
         ├─ 第二行：地址（缺失则不渲染该行）
         └─ 第三行：留言（纯文本，保留换行）
```

- 文案全部走 i18n key-as-content，新增英文串即 key。
- 留言按纯文本渲染，不用 `dangerouslySetInnerHTML`（需求 §14）。
- e-ink：列表项分隔用现有 `divide-base-200`，头像容器补 `eink-bordered`；不使用阴影与渐变。

### 8.3 头像取用

头像在 EPUB 内，是 zip 条目：

1. 由 `social.profiles[].avatar` 拿到相对路径（归档内规范化，越出归档根视为缺失）。
2. 候选路径先按 OPF 目录解析，再按归档根解析；用 `bookDoc.loadBlob(绝对路径)` 取字节（`packages/foliate-js/epub.js:1269-1272`）。
3. `URL.createObjectURL` 生成 `blob:` URL，按 `bookHash + 路径` 缓存。
4. 失败或文件缺失时返回空串，UI 用昵称首字占位（需求 A7）。

`bookDoc` 从 `useBookDataStore().getBookData(extensionBookKey)?.bookDoc` 取。

### 8.4 空态与失败

| 场景 | 表现 |
| --- | --- |
| 有扩展、无瓶子 | 不渲染入口 |
| 列表打开时扩展状态被清空 | 关闭对话框，不弹错 |
| 单条瓶子字段非法 | 解析阶段已跳过，列表里看不到该条 |
| 头像全部失败 | 列表照常显示，全部用首字占位 |

## 9. 依赖与集成

| 依赖 | 用途 | 备注 |
| --- | --- | --- |
| `packages/foliate-js` 的 `view.getCFI` | 生成本地 CFI | 现有能力，`view.js:501` |
| `view.renderer.getContents()` | 取当前章节 Document | 现有能力 |
| `bookDoc.loadText` / `loadBlob` | 读 `extension.json`、`social.json`、头像 | 现有能力，`epub.js:1269-1272` |
| `resources.manifest` / `resources.opf` | 扩展发现 | `manifest[].href` 已是完整 zip 路径（`epub.js:856-862`） |
| `Dialog`、`UserAvatar`、`StarRating` | UI 基础组件 | 现有组件 |
| `useNativeSync` 的 `own` 参数 | 派生版本只拉自己的批注 | `useNativeSync.ts:820-823` |

需要向 foliate-js 补一个字段：`EPUB.init()` 里把 `opfPath` 挂到实例上（`epub.js:1294` 处已有局部变量）。原因是 `social.json` 里的路径全部相对 OPF 解析，而 `resources.opf` 是 `Document`，拿不到自身路径；不补这一行就得靠猜目录。

## 10. 异常、降级、幂等与并发

- 解析幂等：`ensureLoaded(bookHash, bookDoc)` 以 `status` 做闸门，`loading` 阶段的重复调用复用同一个 Promise。
- 章节扫描幂等：同一 `sectionHref` 只扫一次，结果缓存；relayout 不重复扫。
- 并发：`loadExtension` 与章节扫描互不阻塞；首屏不等社交内容（需求 §10.5）。
- 失败隔离：单条批注、单条瓶子、单张头像失败只跳过自身（需求 §10.5）。
- 不重试：`error` 状态保持到下次打开书籍，避免坏文件反复触发 IO。

## 11. 安全与隐私

- 扩展内容按不可信输入处理：不执行脚本，不根据内容发起网络请求（需求 §14）。
- 留言、昵称、地址一律按纯文本渲染，React 默认转义。
- 头像只接受内嵌 zip 条目，不解析 `http://`、`https://`、`data:` 外链；路径含 `..` 或协议头直接拒绝。
- 不写任何 `reader_id`、邮箱、IP 到本地存储；扩展数据只读不写回。
- 派生版本标记为「快照」，避免用户误以为是实时共读。

## 12. 性能与容量

| 指标 | 目标 | 手段 |
| --- | --- | --- |
| 打开书籍额外耗时 | 不阻塞首屏 | 解析延后到 `bookDoc` 就绪后异步执行 |
| 单章节扫描 | 单次 `querySelectorAll` + 按 id 分组，O(该章 span 数) | 结果按章节缓存 |
| `social.json` 体积 | 最大 24MB（生产侧上限） | 只解析一次，不重复 `loadText` |
| 头像 | 单张 ≤200KB，总量 ≤15MB | 按需解码，首次渲染才建 blob URL；命中缓存不重复解码 |
| 内存 | 每本书一份条目 + 头像 URL | 书籍切换不重复解析；阅读器卸载时统一 revoke |

## 13. 可观测性

关键路径打调试日志（项目惯例是 `console.log` 带前缀）：

| 位置 | 日志内容 |
| --- | --- |
| `loadExtension` | `[epub-ext] load start/done hash=..., annotations=N bottles=N` |
| `loadExtension` 失败 | `[epub-ext] skip hash=... reason=extension.missing / invalid_json` |
| `buildSectionNotes` | `[epub-ext] section=... notes=N skipped=N` |
| CFI 生成失败 | `[epub-ext] cfi failed annotationId=... href=...` |
| 头像解析 | `[epub-ext] avatar miss path=...` |
| 漂流瓶入口 | `[epub-ext] bottle entry render hash=... count=N` |

## 14. 实施拆分

| 阶段 | 内容 | 独立验证方式 |
| --- | --- | --- |
| M1 | 解析层：`epubExtension.ts`、`opfPath` 暴露、`epubExtensionStore` | 单测：用 fixture EPUB 校验发现顺序、路径解析、非法 JSON、缺文件 |
| M2 | 批注接入：章节扫描、CFI 生成、合并去重、点击命中 | 单测：`buildSectionNotes` 分组与跨段合并；手动：打开派生书看高亮与卡片 |
| M3 | 样式守卫：`getExtensionGuardStyles`、`getStyles` 拼接、脚注隐藏 | 单测：`getStyles` 输出含守卫层且在 `userStylesheet` 之后；手动：设置里写一段抢样式的自定义 CSS 验证不生效 |
| M4 | 漂流瓶对话框：入口、`EpubBottleDialog`、头像 blob URL、只读标记 | 单测：入口显示条件、头像失败占位；手动：打开有瓶子的派生书走完整流程 |

每阶段完成单测与本地手测后再进入下一阶段。

## 15. 需求映射

| 需求 | 设计条目 | 覆盖说明 |
| --- | --- | --- |
| FR-1 内联批注显示（高亮/下划线/波浪/仅笔记） | DS-1、DS-3、DS-4 | 扫 span → 合并 Range → CFI → overlayer |
| FR-2 批注元素不被书内 CSS / 用户自定义样式 / 主题样式替换 | DS-5、DS-6、DS-13 | 守卫层中和视觉并重声明可见性；`footnote` 转换器补 class 合并 |
| FR-3 批注卡片展示头像、昵称、留言、时间，只读 | DS-4、DS-10 | 复用 `AnnotationNotes`，扩展批注隐藏编辑入口 |
| FR-4 与 `/api/sync` 批注按 `noteId` 去重，派生版本只拉 `own=1` | DS-4、DS-2 | 合并时剔除同 id 同步批注；`own` 判断复用扩展状态 |
| FR-5 详情评价下方显示漂流瓶入口（仅书内有瓶子时） | DS-8 | `bottles.length > 0` 且仅阅读器内传入 `extensionBookKey` |
| FR-6 漂流瓶对话框展示头像、昵称、地址、留言、时间 | DS-9、DS-10 | 地址缺失不渲染该行 |
| FR-7 缺失或损坏数据降级，不影响开书 | DS-1、DS-2、DS-11 | 全部失败路径静默 + 日志 |
| FR-8 入口仅在阅读器内书籍详情 | DS-8 | 书架不传 `extensionBookKey` |

| 验收用例（需求 §15） | 验证方式 |
| --- | --- |
| A1 | 派生书打开，纯高亮批注显示为 SVG 色块，文字不变 |
| A2 / A4 | 点批注出卡片，`†` 与章末脚注块不可见 |
| A5 | 详情里打开漂流瓶对话框，四项内容齐全 |
| A7 | 删掉头像文件重新打包，列表用首字占位 |
| A9 | `social.json` 留言含 `<script>` 时显示原文 |
| A13 | 旧版阅读器打开同一文件，看到 `anno.css` 高亮与 `†` |
| A28 | 删掉 `social.json` 重新打包，样式仍在，卡片用章末留言兜底 |
| A29 | 同一 `noteId` 既在同步批注又在扩展内，只出现一层高亮 |
| — | 设置 → 杂项写入 `span{display:none!important}`，批注文字仍可见；写入 `aside{display:block!important}`，章末脚注块仍不显示 |

## 16. 风险与未决问题

| 编号 | 类型 | 内容 | 处置 |
| --- | --- | --- | --- |
| R1 | 风险 | 守卫层无法防御用户写出同等特异性的 `!important` 规则 | 记为已知边界，文档说明，不对抗 |
| R2 | 风险 | 现有 `footnote` 转换器用正则替换 `<aside epub:type=...>`，若属性顺序变成 `epub:type` 在前且已有 `class`，会产出重复 `class` 属性，导致 `mbk-note` 类丢失、守卫层失效 | M3 顺带修成合并 class，并加单测 |
| R3 | 风险 | 派生 EPUB 的 `cfi` 与 MyReader 转换后的 DOM 不一致 | 本方案不依赖 `locator.cfi`，只用 DOM 扫描 |
| R4 | 未决 | 扩展批注是否进入笔记本侧栏列表 | 本轮不进，避免与本地批注的编辑/导出语义冲突；后续评估只读分组 |
| R5 | 未决 | 「未定位批注」列表的入口位置与文案 | 本轮不做，留待下一迭代 |
| R6 | 未决 | 正文漂流瓶图标与批注卡片的联动（`bottles[].annotationId`） | 本轮不做，字段先解析保留 |
