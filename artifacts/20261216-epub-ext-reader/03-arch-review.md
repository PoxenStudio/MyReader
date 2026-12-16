# 评审记录：实现 review（G2）

- task-id：20261216-epub-ext-reader
- 评审角色：架构师
- 被审产物：`document/design/MyReader_EPUBExtension_Annotation_Bottle_Design.md`（v0.1）、`artifacts/20261216-epub-ext-reader/04-impl.md`、提交 `7fa1028` 的实际代码
- 日期：2026-12-16
- 轮次：第 1 轮 / 最多 3 轮

## 结论

需修改。

M1、M3 与 DS-1..DS-13 的解析层、样式守卫层实现与方案一致，单测覆盖到位。阻断在接入层：漂流瓶入口的 key 语义错位导致入口恒不出现（FR-5 未落地），扩展批注在首屏已渲染章节不会被补扫（FR-1/A1 不确定可见）。

## 阻塞项

| 编号 | 严重度 | 问题 | 依据（编号/文件:行） | 修改要求 |
| --- | --- | --- | --- | --- |
| R-1 | P0 | 类别：完整性缺失（FR-5/DS-8）。`extensionBookKey` 的语义在两层不一致：`ReaderContent` 传入的是阅读器 bookKey（`${hash}-${uniqueId()}`），`BookDetailView` 却直接拿它当 store 的 `bookHash` 去查 `state.entries[...]`，永远查不到条目，`bottleCount` 恒为 0，漂流瓶入口在任何情况下都不会渲染。`EpubBottleDialog` 反而把同一个值当 bookKey 用（内部再解析 hash），说明取值口径没有统一。 | `app/src/app/reader/components/ReaderContent.tsx:279`；`app/src/components/metadata/BookDetailView.tsx:73-76`、`:341`；`app/src/components/metadata/BookDetailModal.tsx:273`、`:298-302`；`app/src/components/metadata/EpubBottleDialog.tsx:57-60` | 统一成一种口径。建议 `BookDetailView` 内部用 `useBookDataStore().getBookData(extensionBookKey)?.book?.hash` 得到 hash 再查 store（与 `EpubBottleDialog` 一致），或让 `ReaderContent` 直接传 `showDetailsBook.hash` 并让 `EpubBottleDialog` 改为按 hash 取 `bookDoc`。改完补一条单测：给定 bookKey 与 ready 条目时入口可见、`bottles.length === 0` 或 `status !== 'ready'` 时不可见。 |
| R-2 | P0 | 类别：完整性缺失（FR-1/A1）。章节批注只在 `create-overlay` 事件里扫描。该书首次打开时 `ensureLoaded` 与首屏 render 是并行的，若 `create-overlay` 早于扩展进入 `ready`，本次扫描被 `entry?.status === 'ready'` 跳过；此后同章节翻页不会重建 overlay，`sectionNotes` 永远为空，`extensionNotes` 恒为 `[]`，当前章节的扩展批注不会显示，必须切章或触发重排才生效。这使 A1「派生书打开即见高亮」变成不确定行为。 | `app/src/app/reader/components/annotator/Annotator.tsx:159-179`（只 `ensureLoaded`，无 ready 后的补扫）、`:519-570`（仅在 `onCreateOverlay` 内扫描）、`:1201-1232`（绘制只依赖已存在的 `sectionNotes`） | 抽出单章节扫描函数 `scanSection(index, doc)`，在两个入口共用：`onCreateOverlay`，以及一个新增的 effect——当 `extensionEntry?.status === 'ready'` 时遍历 `view.renderer.getContents()`，对尚未缓存的 `index` 补扫并 `setSectionNotes`。补扫写入 store 后 `annotationIndex` 变化会驱动已有绘制 effect，无需额外画线。补一条集成级单测或至少覆盖「ready 晚于 create-overlay」的状态流转。 |

## 非阻塞建议

| 编号 | 建议 | 依据 |
| --- | --- | --- |
| S-1 | `getExtensionGuardStyles()` 落在 `utils/style.ts`，方案 §2.1 模块表与 §3.2 函数表都把它写在 `services/epubExtension.ts`。功能等价且放 style 更合理，但 04-impl 的「偏离说明」未记录。请补一条偏离说明，或按方案迁回服务层。 | 方案 §2.1、§3.2；`app/src/utils/style.ts:902-931`；`artifacts/.../04-impl.md` §4 |
| S-2 | `EpubExtensionVariant.label` 已解析但从未使用，「快照」标记固定渲染 i18n 的 `Snapshot`。方案 §3.1 写的是 label 用于卡片标记。要么用 `variant.label` 作为标记文案（缺省回退 `Snapshot`），要么在方案里删掉该字段，避免留未消费数据。 | 方案 §3.1；`app/src/services/epubExtension.ts:8-12`、`:291-301`；`AnnotationNotes.tsx` 的 Snapshot 徽标 |
| S-3 | `epubExtensionStore.disposeBook` 在产品代码里没有调用点（只有单测用到），`getOpfDir` 也只在模块内部使用却对外导出。属于方案没有要求的预留 API，建议删除或真正接进 `clearViewState`/`dismissBook`。 | `app/src/store/epubExtensionStore.ts:170-180`；`app/src/services/epubExtension.ts:75` |
| S-4 | `normalizeSocial` 未校验 `social.schema`，与需求 §10.1「校验 schema、version、JSON 结构」有差距；目前只有 `extension.json` 校验了 schema 与主版本。建议至少校验 `schema === ...#social`，不匹配时按 `social.invalid_json` 跳过。 | 需求 §10.1；`app/src/services/epubExtension.ts:310-312` |
| S-5 | 扩展批注卡片缺头像时回退到 `UserAvatar` 的通用人像图标，而 DS-10 与验收 A7 的口径是「昵称首字占位」。瓶对话框已实现首字，两处交互不一致。 | 方案 §3.2、§8.4、A7；`AnnotationNotes.tsx:44-75`、`:185-200`；`EpubBottleDialog.tsx:20-52` |
| S-6 | `mergedBooknotesRef.current = mergedBooknotes` 在渲染期赋值。当前可用，但属于渲染期副作用，建议移到 `useEffect` 里同步，避免并发渲染下读到未提交值。 | `app/src/app/reader/components/annotator/Annotator.tsx:178-179` |
| S-7 | 每次 `setSectionNotes` 都替换整个 entry → `extensionSectionNotes` 换新 Map → `mergedBooknotes` 换新数组 → `annotationIndex` 重算并触发当前页整体重画。章节数多、滚动模式下有重复绘制成本。建议 `setSectionNotes` 用结构共享或让绘制 effect 依赖章节维度。 | `Annotator.tsx:164-179`、`:1199-1232`；`epubExtensionStore.ts:110-123` |
| S-8 | 去重按 `config.booknotes[].id === meta.noteId` 实现。需要确认 `/api/sync` 落库时 `BookNote.id` 是否就是 `reading_records.id`；若服务端返回的 id 与 `noteId` 不同（例如被规范化成 cfi 或加前缀），A29 的去重会失效。请在 04-impl 写明依据或补一条联调验证项。 | 方案 §7.2；`app/src/services/epubExtension.ts:572-579`；`useNativeSync.ts:829-837` |
| S-9 | 入口与对话框的 e-ink、移动端实机效果仍未验证（04-impl 已列待验）。入口行没有 `eink-bordered`，靠 `hover:bg-base-200` 与文字区分，与既有 `metadata-others` 行一致，可接受；但「快照」徽标用 `border-white/20`，在 e-ink 浅底卡片上对比度需要看一眼。 | `BookDetailView.tsx:341-357`；`AnnotationNotes.tsx:209-213` |

## 第 2 轮复评（提交 f565186）

结论：需修改（仅 1 项回归）。R-1、R-2 已按第 1 轮要求修复，M1-M4 与 DS-1..DS-13 对齐。

### 上轮阻塞项核销

| 编号 | 状态 | 核验 |
| --- | --- | --- |
| R-1 | 已修复 | `BookDetailView.tsx:74-80` 先用 `getBookData(extensionBookKey)?.book?.hash` 求 hash 再查 store，与 `EpubBottleDialog` 的 bookKey 口径统一；新增 4 条组件测试覆盖有瓶子、无瓶子、loading、无 key |
| R-2 | 已修复 | `Annotator.tsx:524-553` 抽出 `scanExtensionSection`，`:555-564` 的 effect 在 `status === 'ready'` 与 `progress.location` 变化时遍历 `renderer.getContents()` 补扫；绘制 effect 依赖 `[progress, annotationIndex]`，补扫写入后可正常触发重绘 |

### 本轮阻塞项

| 编号 | 严重度 | 问题 | 依据 | 修改要求 |
| --- | --- | --- | --- | --- |
| R-3 | P1 | 类别：其他（既有测试回归）。`AnnotationNotes` 新增 `useBookDataStore().getBookData(bookKey)` 调用，但既有回归测试 `annotation-notes-author.test.tsx` 的 `bookDataStore` mock 只提供 `getConfig/setConfig`，渲染即抛 `TypeError: getBookData is not a function`，该文件 2 条用例失败。产品运行不受影响，但 CI 变红。 | `app/src/app/reader/components/annotator/AnnotationNotes.tsx:47`；`app/src/__tests__/components/annotation-notes-author.test.tsx`（`@/store/bookDataStore` mock） | 在该测试的 `bookDataStore` mock 中补 `getBookData: () => undefined`（或返回带 `book.hash` 的对象），不要为迁就测试改产品取数逻辑；改完重跑该文件与 `src/__tests__/components` 确认只剩已知的既有失败。 |

### 上轮非阻塞项核销

| 编号 | 状态 | 说明 |
| --- | --- | --- |
| S-1 | 已记录 | `getExtensionGuardStyles` 留在 `utils/style.ts` 的理由成立（纯常量、无 bookDoc 依赖），方案落点差异已写入 04-impl §10 |
| S-2 | 已修 | 卡片标记优先 `variant.label`，缺省回退 `Snapshot` |
| S-3 | 已修 | 删除未使用的 `disposeBook`，`getOpfDir` 收回模块内私有 |
| S-4 | 已修 | `social.json` 校验 `schema`，不匹配按 `social.invalid_json` 跳过，不影响正文标记 |
| S-5 | 已修 | 卡片缺头像改昵称首字，与瓶对话框一致 |
| S-6 | 已修 | `mergedBooknotesRef` 改在 `useEffect` 中同步 |
| S-7 | 接受 | 维持现状，后续按实测决定是否做结构共享 |
| S-8 | 口径成立 | `useNativeSync.ts:1003-1036` 用服务端 `remote.id` 作为 `BookNote.id`，需求 §12.3 规定 `noteId` 即该记录 id、批注 id 由 `noteId` 推导，`id === noteId` 去重成立；仍建议联调实证一次 |
| S-9 | 待实机 | e-ink 与移动端入口、对话框、长按手感仍需实机确认 |

### 本轮新增非阻塞

| 编号 | 建议 |
| --- | --- |
| S-10 | 需求 §10.5 的 `social.json` 24MB / 条目上限截断与 `reader.minVersion` 提示未实现。属方案范围外，建议在方案里显式写为后续项，避免被当成遗漏。 |
| S-11 | 长按只绑定在 `a > span.mbk-anno` 上，非链接片段依赖点击；需求 §10.2 允许「点击或长按」，当前满足，若后续要统一手感可扩展到所有 `span.mbk-anno`。 |
| S-12 | 扫描 effect 依赖 `progress?.location`，滚动模式下每次位置变化都会遍历已渲染章节；`sectionNotes.has()` 命中后不再写 store，成本可接受。可在 `social.annotations` 为空时提前返回，省掉没有批注的派生书的遍历。 |

## 第 3 轮复评（提交 2100cb9）

结论：通过。

### 上轮阻塞项核销

| 编号 | 状态 | 核验 |
| --- | --- | --- |
| R-3 | 已修复 | `annotation-notes-author.test.tsx` 的 `bookDataStore` mock 补上 `getBookData: () => undefined`，未改产品取数逻辑；该文件 2 条用例恢复通过，`src/__tests__/components` 475/478 通过，剩余 3 条为与本次无关的既有失败（10 星断言、login-dialog scheme、TTS 倍速） |

### 复核要点

- `progress.location` 为 `BookProgress` 必填字符串（`app/src/types/book.ts:492-493`），补扫 effect 的依赖合法；依赖只取 `extensionEntry?.status` 字符串与 `scanExtensionSection`，`setSectionNotes` 更新 entry 不会造成 effect 自激循环。
- `getBookData`/`getView` 均为 store 稳定方法引用，`scanExtensionSection` 的 `useCallback` 依赖稳定。
- `BookDetailView`、`EpubBottleDialog` 的 hash 口径共用同一 store 取数方式；无 `extensionBookKey` 时入口不渲染，满足「仅阅读器内」约束。
- 整体实现与方案 DS-1..DS-13 对齐，单测与组件测试覆盖 M1-M4 关键路径。

### 遗留（非阻塞，移交测试阶段）

- S-9：e-ink 开关、移动端入口/对话框、长按手感需实机验证。
- S-8：`noteId` 去重需在联调 `/api/sync` 时实证一次。
- S-10/S-11/S-12：范围外或体验优化项，记录备查。

## 第 4 轮复评（提交 12102b8，Web 实测修复代码）

结论：通过，无阻塞项。3 项修复（路径规范化、`files.*`/头像包根兜底、`progress?.page`）实现正确，单测与 Web 实测均覆盖。

### 核验

- `normalizeArchivePath`：对解码后的路径按段归约，`..` 越过 ZIP 根即判非法；`%2e%2e` 等编码形式先解码再归约，无法逃出归档。`isSafeExtensionRelativePath` 不再单独拦截 `..`，但唯一消费方 `normalizeArchivePath` 已做越界拦截，安全边界成立。
- 头像缓存键由绝对路径改为原始 `avatarPath`，`AnnotationNotes`、`Annotator`、`EpubBottleDialog` 三处读取与 `ensureAvatarUrl` 写入口径一致，空串结果也会缓存，避免失败重试。
- `progress?.page || 0` 修复了 Web 首屏 `progress` 为 `null` 时 `onShowAnnotation` 抛 `TypeError` 的路径，与现场证据一致。

### 非阻塞建议

| 编号 | 建议 |
| --- | --- |
| S-13 | `discoverExtensionCandidates` 中 manifest href 先试包根相对、再试 OPF 相对，与 EPUB 规范（href 相对 OPF）及 `files.*` 顺序不一致；样例因 `../` 在包根归约失败而无影响。建议改为 OPF 相对优先、包根兜底，并补一条带 `../` 的发现用例。 |
| S-14 | 发现兜底 `resolveCandidatePath(bookDoc, 'mybooks/extension.json')` 只产生 OPF 相对路径；若无 meta/manifest 且 OPF 在子目录、扩展在包根仍会漏发现。建议第四级兜底复用 `resolveExtensionPathCandidates`。 |
| S-15 | 方案 DS-1 写的是「按 opf 相对路径读文件」，现改为双基路径兜底，属行为偏离；04-impl §11 已记录，建议同步更新设计文档 §2.3/§3.2 的路径规则，避免后续实现按旧口径回退。 |
| S-16 | `normalizeSocial` 对个人头像仍只用 `isSafeExtensionRelativePath` 校验，会放行带 `..` 的写法；读取时能拦截越界，但建议解析阶段直接规范化为归档内路径，减少无效缓存与告警。 |
| S-17 | `loadExtensionResource` / `resolveAvatarUrl` 的候选失败 catch 未记录具体错误，仅在全部失败后输出一条汇总日志；排查损坏归档时建议保留每次失败原因。 |

## 复核记录

- 第 1 轮：需修改。2 个 P0（R-1 入口 key 语义错位、R-2 首屏补扫缺失），9 条非阻塞建议。M1/M3 与对应 DS 一致，无需返工。
- 第 2 轮：需修改。R-1、R-2 已核销；新增 1 个 P1（R-3 `AnnotationNotes` 改动导致既有测试回归）。修复后即可进入测试阶段。
- 第 3 轮：通过。R-3 已核销，无新增阻塞项，可移交测试专家做测试方案与验收。
- 第 4 轮（Web 实测修复代码）：通过。路径解析、包根兜底、`progress?.page` 修复正确，无阻塞项；5 条非阻塞建议（S-13..S-17）。
