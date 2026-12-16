# 20261216-epub-ext-reader 实施说明（开发工程师）

## 1. 实施范围

按 `document/design/MyReader_EPUBExtension_Annotation_Bottle_Design.md`（v0.1）完成 M1-M4 全部实现：

- DS-1 扩展发现与解析
- DS-2 扩展状态缓存与失效
- DS-3 章节批注扫描与本地 CFI 生成
- DS-4 批注合并、`noteId` 去重、只读标记、`own=1` 拉取
- DS-5 样式守卫层
- DS-6 脚注与引用元素隐藏
- DS-7 链接内批注长按
- DS-8 漂流瓶入口与可见性条件
- DS-9 漂流瓶对话框
- DS-10 头像资源解析与缓存
- DS-11 日志与诊断
- DS-12 暴露 `opfPath`
- DS-13 `footnote` 转换器 class 合并

未实现范围与方案一致：正文漂流瓶图标、侧栏漂流瓶/评论面板、未定位批注列表、派生版本下载、投瓶入口。

## 2. 变更清单

### 新增

| 文件 | 变更要点 |
| --- | --- |
| `app/src/services/epubExtension.ts` | 类型定义、`loadExtension`（OPF 四条发现顺序、schema/version 校验、social 加载）、`loadExtensionResource`、路径安全校验与百分号解码、`normalizeSocial`、`buildSectionNotes`、`parseAnnotationClasses`、`mergeBooknotes`、`resolveAvatarUrl` |
| `app/src/store/epubExtensionStore.ts` | 按 `bookHash` 缓存条目（`status/extension/profileById/annotationById/bottles/sectionNotes/avatarUrls`），`ensureLoaded` 并发复用同一个 Promise，`setSectionNotes`，`ensureAvatarUrl` 缓存与失败记录，`disposeBook`/`reset` 回收 blob URL |
| `app/src/components/metadata/EpubBottleDialog.tsx` | 漂流瓶对话框，按 `createdAt` 倒序，头像 blob URL + 昵称首字占位，头像加载失败回退，状态被清空时自动关闭 |
| `app/src/__tests__/services/epubExtension.test.ts` | 发现顺序、非法 JSON/版本、缺 social、路径安全、social 归一化、头像解析、合并去重、章内扫描与跨段合并、章末脚注兜底、自定义色 |
| `app/src/__tests__/utils/style-extension-guard.test.ts` | 守卫层位于 `userStylesheet` 之后、特异性与 `!important` 规则、footnote class 合并、sanitizer 保留 `mbk-*` 类名 |
| `app/src/__tests__/store/epubExtensionStore.test.ts` | 加载去重、missing 不重试、章节缓存、头像缓存与回收 |
| `app/src/__tests__/components/BookDetailView-bottle-entry.test.tsx` | 漂流瓶入口在有瓶子时显示计数并可点击，无瓶子、loading、书架（无 `extensionBookKey`）时隐藏 |

### 修改

| 文件 | 变更要点 |
| --- | --- |
| `packages/foliate-js/epub.js` | `EPUB.init()` 中挂载 `this.opfPath = opfPath` |
| `app/src/libs/document.ts` | `BookDoc` 增加可选 `opfPath`、`loadText`、`loadBlob`、`resources` 声明 |
| `app/src/types/book.ts` | `BookNote` 增加可选 `origin`、`sourceKey`、`noteId` |
| `app/src/app/reader/components/annotator/Annotator.tsx` | 加载扩展、章节渲染时扫描 DOM 并生成 CFI、合并扩展批注与本地批注、`noteId` 去重、点击命中支持扩展批注、长按事件处理、扩展批注只读（不进范围拖拽编辑） |
| `app/src/app/reader/components/annotator/AnnotationNotes.tsx` | 扩展批注固定展示作者、懒加载头像 blob URL、显示「快照」标记、点击不跳侧栏 |
| `app/src/app/reader/utils/iframeEventHandlers.ts` | `a > span.mbk-anno` 长按调度，派发 `mbk-anno-longpress`，并拦截长按后的链接点击 |
| `app/src/app/reader/hooks/useNativeSync.ts` | 拉取前等待扩展加载；扩展带批注时 `own=1` |
| `app/src/utils/style.ts` | 新增 `getExtensionGuardStyles()`，并在 `getStyles` 返回值末尾拼接 |
| `app/src/services/transformers/footnote.ts` | 正则改为解析 `<aside>` 属性，合并已有 `class`，避免重复 `class` 属性 |
| `app/src/services/mybooksService.ts` | `getMyBooksAvatarUrl` 对 `blob:` / `data:` 直接返回 |
| `app/src/components/metadata/BookDetailView.tsx` | 新增 `extensionBookKey` / `onOpenBottles`，评价列表下方渲染漂流瓶入口 |
| `app/src/components/metadata/BookDetailModal.tsx` | 透传 `extensionBookKey`，在弹窗层渲染 `EpubBottleDialog`，避免嵌套 `<dialog>` |
| `app/src/app/reader/components/ReaderContent.tsx` | 从 `showDetailsBook.hash` 匹配当前打开的 `bookKey` 传入详情；阅读器卸载时重置扩展 store |
| `app/src/__tests__/utils/style-get-styles.test.ts` | 更新旧断言：`userStylesheet` 之后追加了守卫层 |
| `app/public/locales/zh-CN/translation.json`、`zh-TW/translation.json` | 新增 `Drift Bottles`、`No drift bottles yet`、`Snapshot` 翻译 |

## 3. 需求映射

| 需求 | 设计条目 | 代码位置 | 自测方式 |
| --- | --- | --- | --- |
| FR-1 内联批注显示 | DS-1、DS-3、DS-4 | `epubExtension.ts` `buildSectionNotes`；`Annotator.tsx` `onCreateOverlay` | 单测：跨段合并、noteonly、自定义色；手工待用派生样书验 A1 |
| FR-2 不被书内/用户样式替换 | DS-5、DS-6、DS-13 | `style.ts` `getExtensionGuardStyles`/`getStyles`；`footnote.ts` | 单测：守卫层顺序与规则、class 合并、sanitizer 保留类名 |
| FR-3 卡片头像/昵称/留言/时间，只读 | DS-4、DS-10 | `AnnotationNotes.tsx`、`epubExtension.ts`、`epubExtensionStore.ts` | 单测：头像 blob 直通与缓存、social 归一化；手工待验 A5 |
| FR-4 `noteId` 去重、`own=1` | DS-2、DS-4 | `mergeBooknotes`；`Annotator.tsx`；`useNativeSync.ts` | 单测：`mergeBooknotes` 去重；`own=1` 需手工联调 `/api/sync` |
| FR-5 评价下方漂流瓶入口 | DS-8 | `BookDetailView.tsx`、`BookDetailModal.tsx`、`ReaderContent.tsx` | 组件测试：`BookDetailView-bottle-entry.test.tsx` 覆盖四种可见性；对话框渲染仍待手工 |
| FR-6 对话框四项信息 | DS-9、DS-10 | `EpubBottleDialog.tsx` | 单测：social 归一化；手工待验 A5、A7 |
| FR-7 缺失/损坏降级 | DS-1、DS-2、DS-11 | `epubExtension.ts`、`epubExtensionStore.ts` | 单测：缺 social、坏 JSON、unsupported version、missing 状态不重试 |
| FR-8 仅阅读器内入口 | DS-8 | `ReaderContent.tsx` 传入 `extensionBookKey`，书架不传 | 手工待验 |

### 验收用例（需求 §15）自测状态

单元测试已覆盖：扫描分组、跨段合并、自定义色回退、缺 social 时章末留言兜底、`mbk-*` 类名经 sanitizer 保留、footnote class 合并、守卫层顺序。

需要派生样书和运行环境手工验证（本环境未执行）：A1、A2/A4、A5、A7、A9、A13、A28、A29，以及设置中写入 `span{display:none!important}`、`aside{display:block!important}` 后的实际渲染效果。

## 4. 规范遵循

- 遵循 `document/coding/coding_standards.md`：TypeScript `strict`，未使用 `any` / `@ts-ignore`；新增业务逻辑均附单测；未添加注释；新增文件无无关改动。
- 遵循 `app/DESIGN.md`（MyReader Design Language）：
  - 入口行使用语义 token（`text-neutral-content`、`hover:bg-base-200`），未用硬编码颜色；补充 `focus-visible:ring-2`。
  - 对话框复用 `Dialog`，列表分隔使用 `divide-base-200 divide-y`，头像容器使用 `eink-bordered bg-base-200`。
  - 文案走 `useTranslation` key-as-content，并补充中繁体翻译。
  - 长按、点击逻辑无新增注释；调试日志统一 `[epub-ext]` 前缀。
- 偏离项：
  - 漂流瓶头像未直接复用 `UserAvatar`（它通过 fetch + localStorage 缓存远程头像，并回退为默认图标），改用组件内 `BottleAvatar`：`<img>` 渲染 blob URL，失败或缺失时显示昵称首字，满足 A7。
  - `EpubBottleDialog` 挂在 `BookDetailModal` 层而非 `BookDetailView` 内，避免 `<dialog>` 嵌套；`BookDetailView` 通过 `onOpenBottles` 触发。

## 5. UI 检查（impeccable）

- 调用 `impeccable context --target app/src/components/metadata/EpubBottleDialog.tsx`，按输出读取 `app/DESIGN.md` 的对话框、按钮、e-ink、焦点与反模式章节。
- 运行 `impeccable detect --json` 检查 `EpubBottleDialog.tsx`、`BookDetailView.tsx`、`AnnotationNotes.tsx`，结果为 `[]`。
- 自查发现并修正：
  - 入口按钮补充 `type='button'` 与 `focus-visible:ring-2 focus-visible:ring-base-content/15 focus-visible:outline-none`。
  - 入口标题去掉 `/85` 降透明度，改为 `text-neutral-content`，避免 e-ink 下变灰。
  - 「快照」标记由 `bg-white/15` 改为 `border border-white/20`，避免 e-ink 下背景不可见。
- 仍需运行态确认：Settings → Misc 打开 E-ink 后，入口、对话框边框与头像占位是否正常。

## 6. 运行/验证方式

```bash
cd app
pnpm exec tsgo --noEmit
pnpm exec biome check <changed files>
pnpm exec dotenv -e .env -e .env.test.local -- vitest run \
  src/__tests__/services/epubExtension.test.ts \
  src/__tests__/utils/style-extension-guard.test.ts \
  src/__tests__/store/epubExtensionStore.test.ts \
  src/__tests__/utils/style-get-styles.test.ts \
  src/__tests__/services/transformers/transformers.test.ts \
  src/__tests__/reader/utils/iframeEventHandlers.test.ts
```

结果：

- `tsgo --noEmit`：通过。
- `biome check`（全部改动文件）：通过。
- 上述 6 个测试文件：221 个用例全部通过。
- 全量单测在改动前已存在与本任务无关的失败（如 `goodreads.test.ts`、`TTSMiniPlayer.test.tsx`），本次未处理；`style-get-styles.test.ts` 中因守卫层追加导致的一条旧断言已同步更新。

手工验证步骤（待执行）：

1. 用派生 EPUB（含 social.json、头像、漂流瓶）导入并打开。
2. 检查高亮/下划线/波浪/仅笔记显示、点击卡片、`†` 与章末脚注块隐藏。
3. 设置 → 杂项写入抢样式 CSS，确认批注仍可见。
4. 阅读器内打开书籍详情，确认评价下方出现漂流瓶入口，打开后四项信息完整。
5. 删除头像文件重新打包，确认显示昵称首字。
6. 删除 `social.json` 重新打包，确认样式仍在、卡片用章末留言兜底。
7. 同一 `noteId` 同时存在同步批注与扩展批注时，确认只显示一层。

## 7. 调试日志位置

所有日志使用 `[epub-ext]` 前缀，默认输出到控制台：

| 位置 | 日志 |
| --- | --- |
| `loadExtension` | `load start hash=...`、`load done hash=... annotations=N bottles=N` |
| `loadExtension` 失败 | `skip hash=... reason=extension.missing / extension.invalid_json / extension.version_unsupported / social.missing / social.invalid_json` |
| `loadExtensionResource` | `skip path=... reason=extension.path_unsafe`、`read failed path=...` |
| `normalizeSocial` | `skip social hash=... reason=social.invalid_item annotations=N bottles=N` |
| `buildSectionNotes` | `section=... notes=N skipped=M`、`skip fragment annotationId=... href=...`、`cfi failed annotationId=... href=...`、`class mismatch annotationId=...` |
| `resolveAvatarUrl` | `avatar miss hash=... path=...` |
| `Annotator` | `build section notes failed`、`long press resolve failed` |
| `BookDetailView` | `bottle entry render hash=... count=N` |
| `EpubBottleDialog` | `bottle dialog open hash=... count=N` |

## 8. 已知问题与偏离说明

- 守卫层无法对抗用户写出同等特异性的 `!important` 规则（方案 R1 已知边界）。
- 扩展批注头像在章节扫描时可能尚未解析完成，卡片打开时通过 `AnnotationNotes` 订阅 store 懒加载并在加载后重渲染；章节扫描时若尚未缓存则 `author.avatar` 为空串。
- `social.json` 解析结构错误时额外打了 `social.invalid_json` 日志，方案诊断码表未列该码；行为与失败隔离一致。
- `meta.note` 为空串时会回退读取章末 `mbk-note` 文本，比方案「social 缺失才兜底」略宽，避免生产侧写了空留言时卡片无内容。
- 扩展批注点击后不再跳转侧栏批注标签（当前侧栏列表不含扩展批注），移动端仅关闭弹层。
- 链接内批注长按通过解析本地 CFI 获取 Range 打开卡片，并临时拦截长按后的 click 事件；未在 iOS/Android 真机验证长按手感。
- 长按后的 `swallowClick` 使用 1000ms 超时自动解绑，极端慢速释放可能错过拦截窗口。

## 9. 发现但未处理

- 全量单测中存在与本次改动无关的既有失败（`goodreads.test.ts`、`TTSMiniPlayer.test.tsx`、`BookDetailView-upload-download-buttons.test.tsx` 的 10 星断言与 5 星组件不一致等），未顺手处理。
- 方案范围外的功能（正文漂流瓶图标、侧栏面板、未定位批注列表、派生版本下载、投瓶入口）按约定未实现。

## 10. 评审修复（第 1 轮 G2）

依据 `artifacts/20261216-epub-ext-reader/03-arch-review.md`：

| 编号 | 处理 | 变更 |
| --- | --- | --- |
| R-1（P0） | 已修 | `BookDetailView` 改为先由 `useBookDataStore().getBookData(extensionBookKey)` 取 `book.hash` 再查扩展 store，与 `EpubBottleDialog` 的 key 口径统一；新增 `BookDetailView-bottle-entry.test.tsx` 覆盖有瓶子/无瓶子/loading/书架无 key 四种情况 |
| R-2（P0） | 已修 | `Annotator` 抽出 `scanExtensionSection(index, doc)`；`onCreateOverlay` 与新增 effect（`extensionEntry.status === 'ready'` 时遍历 `renderer.getContents()`，并在 `progress.location` 变化时补扫）共用，解决扩展加载晚于首屏 overlay 导致本章节无批注的问题 |
| S-1 | 已记录 | `getExtensionGuardStyles()` 保留在 `utils/style.ts`，理由：纯常量拼接、无 bookDoc 依赖，放 style 层与 `getStyles` 同文件更内聚；方案 §3.2 的落点按此为准 |
| S-2 | 已修 | 「快照」标记优先用 `extension.variant.label`，缺省回退 i18n `Snapshot` |
| S-3 | 已修 | 删除未使用的 `disposeBook`，`reset` 承担全书目回收；`getOpfDir` 收回为模块内私有 |
| S-4 | 已修 | `social.json` 校验 `schema`，不匹配按 `social.invalid_json` 跳过，扩展本身仍加载 |
| S-5 | 已修 | 扩展批注卡片缺头像时改为昵称首字占位，与漂流瓶列表一致 |
| S-6 | 已修 | `mergedBooknotesRef` 改为在 `useEffect` 中同步 |
| S-7 | 不处理 | 每章节扫描触发一次全局重算属既有 `annotationIndex` 机制，实测章节内条目在数十量级，暂不做结构共享；若后续出现大量章节滚动卡顿再优化 |
| S-8 | 待确认 | 去重依赖 `BookNote.id === meta.noteId`，需联调 `/api/sync` 确认同步侧 `id` 就是 `reading_records.id`；已在手工验证清单第 7 项 |
| S-9 | 待验证 | e-ink 与移动端入口、对话框仍需实机确认，见 §6 手工步骤 |
| R-3（P1，第 2 轮） | 已修 | `annotation-notes-author.test.tsx` 的 `bookDataStore` mock 补 `getBookData`，消除 `AnnotationNotes` 新增取数导致的 `TypeError` 回归；未改产品取数逻辑 |

修复后验证：

- `pnpm exec tsgo --noEmit`：通过。
- `pnpm exec biome check`（改动文件）：通过。
- 新增/更新测试：`BookDetailView-bottle-entry.test.tsx` 4 条、`epubExtension.test.ts` 13 条（新增 schema 不匹配用例）、`epubExtensionStore.test.ts` 4 条、`style-extension-guard.test.ts` 6 条全部通过。
- `src/__tests__/app/reader` 与既有详情页测试：除上述与本次无关的 10 星断言外通过。

## 11. Web 实机验证（2026-12-16，sample-variant.epub）

使用 `pnpm dev-web` + Playwright 导入 `webserver/test/epub_variants/output/sample-variant.epub` 验证：

- 扩展加载：`annotations=6 bottles=2`；ch1 扫描 4 条、ch2 扫描 1 条，`skipped=0`。
- 正文：黄色高亮、蓝色下划线、绿色波浪线、黄色气泡均显示；守卫层生效，未被书籍 `anno.css` 改写。
- 点击高亮：弹出批注卡片，显示昵称「阿澈」、批注正文、日期与「本地派生测试版」快照标记，无编辑入口。
- 书籍详情：评价下方出现「漂流瓶 2」；对话框展示 2 条留言、昵称、地区、日期，头像缺失时显示昵称首字。
- 书架详情不传 `extensionBookKey`，不显示入口。

验证中发现并修复：

1. manifest href 与 `files.*` 路径被错误地要求相对 OPF 且禁止 `..`。实际样例 OPF 位于 `OEBPS/`、扩展位于包根 `mybooks/`，manifest 为 `../mybooks/...`。改为先规范化解析 OPF 相对路径（允许不越出 ZIP 根的 `..`），manifest 条目同时尝试包根相对。
2. `files.social` / 头像路径增加「OPF 相对优先、包根相对兜底」，兼容生成器把 `files.*` 写成包根路径的情况；头像缓存键统一为原始 `avatarPath`。
3. Web 端首次点击批注时 `progress` 尚为 `null`，`onShowAnnotation` 读 `progress.page` 抛 `TypeError`，导致卡片不弹出；改为 `progress?.page || 0`。

## 12. 第 4 轮非阻塞建议处理

| 编号 | 处理 | 变更 |
| --- | --- | --- |
| S-13 | 已修 | manifest 发现改为 OPF 相对优先、包根兜底，与 EPUB 规范及 `files.*` 顺序一致；新增同路径双文件优先级与 `../` 用例 |
| S-14 | 已修 | 发现兜底 `mybooks/extension.json` 复用 `resolveExtensionPathCandidates`，覆盖 OPF 在子目录、扩展在包根的情况；补用例 |
| S-15 | 已修 | 设计文档 DS-1、§3.2、§3.3、§8.3 更新为双基路径解析与归档根越界判定口径 |
| S-16 | 已修 | `normalizeSocial` 解析阶段用 `normalizeArchivePath(avatar, '')` 归一化，越出归档根返回 `undefined`；补用例 |
| S-17 | 已修 | `loadExtensionResource` / `resolveAvatarUrl` 候选读取失败时记录路径与错误对象，最终仍输出汇总日志 |

验证：`tsgo --noEmit`、`biome check` 通过；`epubExtension.test.ts` 17 条、`epubExtensionStore.test.ts` 4 条全部通过。

