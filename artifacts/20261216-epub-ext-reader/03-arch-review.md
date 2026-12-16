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

## 复核记录

- 第 1 轮：需修改。2 个 P0（R-1 入口 key 语义错位、R-2 首屏补扫缺失），9 条非阻塞建议。M1/M3 与对应 DS 一致，无需返工。
