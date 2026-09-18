# HarmonyOS（鸿蒙）适配可行性评估

调研时间：2026-07-17。本文档只做技术预研与环境搭建，不产出可运行的 `.hap`/`.app` 安装包。

> **2026-09-18 二次核实**：距首次调研过去两个月，把 `ops/harmony/vendor/` 下 6 个仓库全部 `fetch` 到最新提交并逐项核实实际改动内容（不只看 commit 数量），结论见文末新增的[「二次核实记录」](#二次核实记录2026-09-18)。**核心结论不变**：`plugins-workspace` 的 `feat/open-harmony` 分支两个月里被强制推送过一次，但核实后仍然是**空的**（只是常规依赖/版本号 rebase，没有任何 `fs`/`http`/`os`/`process`/`websocket` 的鸿蒙代码），本文档路线 A 的最大风险点没有变化。唯一值得更新认知的是社区维护的 `openharmony-ability`（Rust↔ArkTS 桥接层）这两个月完成了一次较大重构，从单一 `RustAbility` 演进成插件化架构，新增了文件对话框、窗口/避让区、进程终止、权限、资源读取等现成插件——能省掉第三节 `native-bridge` 阶段三里一部分子功能的手工 NAPI 开发工作，但**不能**替代 `fs`/`http`/`websocket` 这三个核心插件的移植工作。

## 结论摘要

- Tauri 官方并**未**正式支持 HarmonyOS/OpenHarmony；但 `tauri-apps` 官方组织下的 `tauri`、`wry`、`tao` 三个仓库都已经有实打实合并进去的 `feat/open-harmony` 分支（已把这三个仓库拉到本地 `ops/harmony/vendor/` 核实过内容，不是只看到分支名字）。这条路线**可行但仍是实验性/预发布状态**，没有正式 release，API 和构建流程会变。
- 官方插件仓库 `tauri-apps/plugins-workspace` 的同名 `feat/open-harmony` 分支**是空的**（同样已本地核实：最新提交只是常规依赖升级，搜不到任何 ohos/harmony 相关代码）。也就是说本项目需要的 `fs`/`http`/`os`/`websocket`/`process` 这几个官方插件目前完全没有上游可借力，需要自己动手加。
- 逐项梳理本项目实际用到的插件后，**真正需要为鸿蒙做的工作比最初设想的"15+ 个插件全部移植"小很多**：`native-tts`（朗读主力是 Edge TTS，非必需）、`turso`（改用标准 SQLite）、`webview-upgrade`（Android 专属 hack，鸿蒙不适用）、`opener`/`deep-link`/`haptics`/`sharekit`/`device-info`（均已确认第一版不需要）都被排除掉了，剩下的核心工作集中在 `fs`/`http`/`os`/`websocket`/`process` 五个官方插件、一个新写的 SQLite 数据库实现、以及 `native-bridge` 里的后台朗读音频子功能（详见第三节）。
- 本项目还固定使用自己的 tauri fork（`packages/tauri` submodule 指向 `readest/tauri`，通过根 `Cargo.toml` 的 `[patch.crates-io]` 强制替换官方 tauri/tauri-plugin-fs），要接入 `feat/open-harmony` 必须先解决"两个 fork 只能存在一个"的冲突（rebase 或二选一，见第六节阶段二）。
- 建议：先做一个不依赖本项目代码的最小 Tauri OHOS "hello world" 环境验证（阶段一，见第六节），确认工具链能跑通，再决定是否投入插件移植（阶段二/三，工作量按周估算，非天级别）。

## 一、Tauri / OpenHarmony 现状调研

| 组件 | 状态 |
|---|---|
| `tauri-apps/tauri` `feat/open-harmony` 分支 | 存在，官方仓库下维护，最近提交 2026-06-08（"Move to `tauri-apps/*` `feat/open-harmony` branches"，即原来 `richerfu/tauri` 等社区 fork 迁移进官方组织） |
| `wry`（WebView 抽象层） | OHOS 支持通过 PR [`tauri-apps/wry#1607`](https://github.com/tauri-apps/wry/pull/1607)（2025-10-27 提交）推进，尚未合并进 `wry` 主干/正式 release |
| `tao`（窗口管理） | 对应 fork 分支 `feat-ohos-webview`，同样未合并主干 |
| `openharmony-ability`（`harmony-contrib/openharmony-ability`） | 提供 `RustAbility` 基类，用 NAPI 把 ArkTS Ability 生命周期转发给 Rust 侧，是 Rust↔ArkTS 的桥接层 |
| `ohrs`（crates.io） | 辅助 cargo 交叉编译到 OHOS 目标、打包 `.so` 的命令行工具 |
| Rust `aarch64-unknown-linux-ohos` | **官方 Tier 2 目标**，rustup 直接提供预编译 std，`rustup target add aarch64-unknown-linux-ohos` 即可，另有 `armv7-unknown-linux-ohos`、`x86_64-unknown-linux-ohos` |
| tauri-plugin-* 官方插件生态 | 对 HarmonyOS 基本零支持，需要逐个插件手工适配 |

已知问题（截至 2026-04）：
- `@ohos-rs/ability` 必须使用 `0.4.0-beta.0`，用 `0.2.1` 会白屏；
- Window API 在移动端本来就不完整，HarmonyOS 手机和 PC 形态目前无法区分；
- 构建链路：前端静态资源 → `cargo tauri ohos build` 交叉编译出 `libxxx.so` → hvigor 走 `BuildNativeWithCmake/Ninja → CompileArkTS → PackageHap` 打出 `entry-default-unsigned.hap`。

参考资料：
- https://github.com/tauri-apps/wry/pull/1607
- https://github.com/tauri-apps/tauri/issues/14397（HarmonyOS 需求，被标记为 #7287 的重复项）
- https://github.com/tauri-apps/tauri/issues/7287（原始 feature request，2023-06-24 提出）
- https://blog.hakochest.cn/blog/post-13/（2026-04-13，实测构建步骤与踩坑记录）
- https://blog.csdn.net/weixin_45822171/article/details/161314288（构建流程、签名配置示例）
- https://doc.rust-lang.org/rustc/platform-support/openharmony.html（Rust 官方 OHOS 平台支持说明）
- https://ohos.rs/en/docs/basic/quick-start（`ohos-rs` 生态文档）
- https://developer.huawei.com/consumer/en/doc/harmonyos-guides/ide-command-line-building-app（命令行构建指南）
- https://developer.huawei.com/consumer/en/doc/harmonyos-guides/arkweb（ArkWeb 官方文档）

## 二、三条可选技术路线对比

### 路线 A：接入官方 `feat/open-harmony`（原生 Tauri 路线，推荐的长期方向）

在 `Cargo.toml` 中把 wry/tao патch 到 OHOS 分支，用 `cargo tauri ohos init/build` 生成 `gen/ohos` 工程，本质上和现有 `gen/android`、`gen/apple` 是同一套模式：Rust 核心不变，换一层平台壳。

- 优点：能复用现有 Rust 业务逻辑（阅读器核心、turso 本地库等），架构上和 Android/iOS 平行，长期维护成本最低。
- 缺点：
  1. 插件生态几乎空白，本项目用到的插件基本都要重新实现 OHOS 端（见第三节清单）；
  2. 分支非官方 release，API 可能变化，需要绑定具体 commit/rev；
  3. 本项目自己 patch 了 tauri（`packages/tauri` → `readest/tauri`），要和 `feat/open-harmony` 的改动合并，需要先确认两边的 diff 是否冲突。

### 路线 B：ArkWeb 原生壳 + 本地静态资源（离线可用的 WebView 壳）

不碰 Tauri/wry，直接建一个 ArkTS/ArkUI 原生工程，用 `Web` 组件加载打包进 `rawfile` 的 `build-web` 静态导出产物，效果类似 Capacitor 的做法。

- 优点：不依赖任何实验性 fork，工具链只需要官方 DevEco Studio/SDK，风险和不确定性最低；离线可用。
- 缺点：完全没有 Rust 核心，本地数据库（turso）、原生 TTS、分享（sharekit）、深链接登录（deep-link + oauth）、触感反馈（haptics）等能力全部要用 ArkTS 重新实现，再通过一层自建的 JS Bridge 暴露给 Web 端——工作量和路线 A 里"移植插件"是同一数量级，只是不需要处理 Rust 交叉编译和 fork 冲突。

### 路线 C：ArkWeb 壳 + 加载远程部署的 Web 版

同路线 B，但 `Web` 组件直接指向线上部署的 `myreader` web 版 URL，不离线打包资源。

- 优点：搭建最快，几乎不需要维护 native 侧升级。
- 缺点：离线不可用；且仍然缺少本地文件系统访问等原生能力，需要的 JS Bridge 工作和路线 B 一样。

### 决策矩阵

| | 路线 A（原生 Tauri） | 路线 B（本地 ArkWeb 壳） | 路线 C（远程 ArkWeb 壳） |
|---|---|---|---|
| 离线可用 | ✅ | ✅ | ❌ |
| 复用现有 Rust 逻辑 | ✅ | ❌ | ❌ |
| 依赖实验性上游 | ✅（高风险） | ❌ | ❌ |
| 首个可运行版本所需工作量 | 大（含 fork 合并） | 中 | 小 |
| 达到"和 Android 版功能对等"所需工作量 | 大 | 大 | 大 |

三条路线**在"做到功能对等"这一步的工作量都集中在插件/原生能力移植上**，差别主要在起步阶段的风险和离线能力。

## 三、本项目需要移植/重新实现的能力清单

下表基于实际读代码得出（不是插件名字面意思），逐项列出真实用途、Android 现状和鸿蒙侧建议。**"建议"是初步判断，标 `待确认` 的几项需要你来定夺**，因为涉及产品取舍而不是纯技术判断。

### 官方插件

| 插件 | 本项目实际用途 | Android 现状 | 鸿蒙侧建议 | 证据 |
|---|---|---|---|---|
| `fs` | 备份导入导出、EPUB/OPF 读取等核心阅读链路 | 无条件使用 | **必需**，核心阅读功能依赖 | `services/backupService.ts:330`、`utils/file.ts` |
| `http` | 云同步、OPDS、翻译（azure/google/yandex）、AI 供应商、封面拉取、更新检查、WebDAV | 无条件使用 | **必需**，云同步/OPDS 依赖它 | `services/mybooksService.ts`、`syncClient.ts` 等 |
| `os` | 平台/架构检测，驱动全局 `isAndroidApp`/`isMobile` 分支 | 无条件使用 | **必需**，但鸿蒙上可以简单替换成一个平台常量，不算真正"移植" | `nativeAppService.ts:27,442-448` |
| `log` | 全局日志 | 无条件使用 | 建议保留（也可退化成 console，不算硬依赖） | `components/Providers.tsx:11` |
| `dialog` | 桌面端文件/目录选择、`ask()` 确认框 | **移动端大部分已绕过**，目录选择走 `native-bridge` 的 `selectDirectory`，导出另有 `sharekit` 兜底 | 待确认：鸿蒙上目录选择/确认框走 `native-bridge` 同款方案即可，可能不需要单独适配这个插件 | `nativeAppService.ts:578-588,647,672` |
| `shell` | 仅用于桌面更新器执行安装命令 | 已经是 `#[cfg(desktop)]` | **不需要**，桌面专属 | `UpdaterWindow.tsx:10` |
| `process` | 迁移/更新后 `relaunch`/`exit` | 各平台都用 | 建议保留，但非阅读核心，鸿蒙 API 需要另找对应方式（或做成 no-op） | `utils/window.ts:3` |
| `oauth` | 桌面端本地回环 HTTP 服务器接收 OAuth 回调 | 前端未见移动端调用，推测移动端走 `deep-link` 方案 | **不需要**，推测桌面专属，待确认移动端登录是否真的完全走 deep-link | `src-tauri/src/lib.rs:219`（`start_server` 命令） |
| `opener` | 打开外部链接、在文件管理器中定位文件 | 无条件使用，含移动端 | **已确认：不需要（第一版）** | `components/Link.tsx:2`、`DictionaryResultsView.tsx:6` |
| `deep-link` | URL scheme 打开文件/批注深链 | 无条件使用，含移动端 | **已确认：不需要（第一版）**，"用其他 App 打开书籍"这类入口留到后续版本 | `hooks/useAppUrlIngress.ts:3` |
| `haptics` | 触感反馈（对话框、滑动手势、拖拽导入） | Rust 侧本来就 `#[cfg(any(ios, android))]`，移动端专属 | **不需要**（第一版），纯体验加分项 | `src-tauri/src/lib.rs:362-363` |
| `persisted-scope` | 跨重启保留 fs/asset 协议授权范围，前端无直接调用 | 透明基础设施 | 视鸿蒙侧 Tauri fork 是否需要同等机制而定，不需要单独开发 | `nativeAppService.ts:599` 注释 |
| `websocket` | Edge TTS 语音流、mybooks 实时同步事件 | 均为"优选/锦上添花"路径，非唯一实现 | **已确认：需要**，保留 Edge TTS 流式朗读和实时同步事件 | `libs/edgeTTS.ts:408`、`services/mybooks/syncEvents.ts:114` |
| `sharekit` | 导出文件走系统分享面板，`saveDialog` 之前的优选路径 | 代码里已经有 `dialog` 兜底 | **不需要**（第一版），有现成 fallback | `nativeAppService.ts:28,647,672` |
| `device-info` | 仅用于电量显示 | 有 `navigator.getBattery` 前置判断 | **不需要**，纯状态展示 | `useCurrentBattery.ts:3,52` |

### 自研插件

| 插件 | 本项目实际用途 | Android 现状 | 鸿蒙侧建议 | 证据 |
|---|---|---|---|---|
| `native-tts` | 朗读的其中一个语音源 | **不是默认引擎**：`TTSController` 按 Edge → Native → Web 顺序探测，Edge TTS（云端/WebSocket）优先，Web Speech 兜底；`native-tts` 只在用户手动选择原生语音、或此前选过原生语音时才用到 | **不需要**（第一版），如你所说，朗读主力是 Edge TTS，Web Speech 还能兜底 | `services/tts/TTSController.ts:60-98,527-551` |
| `native-bridge` | 一个大杂烩：分享导入、后台朗读音频、APK 静默安装更新、状态栏/安全区/亮度/横竖屏控制、SD 卡路径与目录选择（替代 `dialog`）、密钥串存同步密码 | 移动端唯一的系统集成入口，功能点最多 | **已确认范围（阶段三优先级）**：鸿蒙首版只做"阅读必需"的子集，明确包含**后台朗读音频**（`use_background_audio`，`bridge.ts:112`）；APK 静默安装在鸿蒙上没有对应物（鸿蒙走 AppGallery/HAP 分发），不需要；其余（UI 安全区/状态栏、亮度与横竖屏、SD 卡与目录选择、密钥串存密码）留到阶段三细化拆分时逐项判断是否属于"阅读必需" | `utils/bridge.ts:104-264` |
| `turso` | 本地数据库，前端 `NativeDatabaseService` 无条件调用 `openDatabase` | **实际未在 Android 上启用**：Rust 侧是 `#[cfg(not(target_os = "android"))]`，即桌面/iOS 才注册这个插件，Android 构建里根本没有它 | **已决定：鸿蒙不用 turso，改用标准 SQLite**（桌面/iOS 继续用 turso，两套引擎并存）。turso 本身是 SQLite 协议兼容的重新实现，换成 `rusqlite`/原生 `libsqlite3` 风险较低——SQLite 的 C 库跨编译生态成熟，比 `turso_core`（一个从零实现、还在 `0.6.0-pre` 阶段的 Rust 数据库引擎）更适合往一个新目标平台（OHOS）上冒险。需要新写一个 `HarmonyDatabaseService`（对齐现有 `NativeDatabaseService`/`WebDatabaseService`/`NodeDatabaseService` 的 `DatabaseService` 接口），复用现有 `migrate.ts`/`getMigrations` 的 schema 迁移逻辑 | `src-tauri/src/lib.rs:313-314`、`services/database/nativeDatabaseService.ts` |
| `webview-upgrade` | 仅用于 Android：在 `Application.onCreate` 之前用 `androidx.startup` 把系统 WebView 换成新版本，避免旧机型渲染异常；Rust 侧本身是空插件，只为了让构建系统带上 Android 库 | Android 专属 hack | **不需要**，鸿蒙的 ArkWeb 是系统内置组件，不存在"系统 WebView 版本过旧需要 App 自己升级"这个问题，这个插件整个可以跳过 | `src-tauri/plugins/tauri-plugin-webview-upgrade/src/lib.rs` 头部注释 |

### 待确认项的排查结果

**1. `turso` 在 Android 上被排除——已决定绕开这个问题：鸿蒙不用 turso，改用标准 SQLite。**

排查过程（结论仍记录在这里，供后续排查 Android 那个缺口时参考，但已不再阻塞鸿蒙的推进）：
- `src-tauri/src/lib.rs` 中 `#[cfg(not(target_os = "android"))] let builder = builder.plugin(tauri_plugin_turso::init());` 这行来自 `git log --follow` 能追到的"Initial revision"提交，即继承自上游 readest 项目，不是 MyReader 自己引入的改动；
- 前端 `nativeAppService.ts:698-710` 的 `openDatabase()` **没有任何平台分支**，Android/iOS/桌面统一调用 `NativeDatabaseService.open()`；
- 平台判断本身是**构建期**的（`environment.ts:64` 靠 `NEXT_PUBLIC_APP_PLATFORM === 'tauri'` 决定用 `NativeAppService` 还是 `WebAppService`，不是运行期按 OS 切换），所以 Android Tauri 构建走的必然是 `NativeAppService` 这条路径；
- 这看起来是 Android 版本里一个未闭环的缺口，但既然鸿蒙决定不跟 turso 走，这个 Android 侧的问题就与本文档的范围解耦了，留给 Android 那条线自己排查（可以另开一个 issue 跟踪，不写在这份鸿蒙文档里）。

**决定：鸿蒙侧用标准 SQLite（如 `rusqlite`），桌面/iOS 继续用 turso，两套本地数据库引擎并存。** turso 本身是 SQLite 协议兼容的实现，schema/迁移逻辑（`migrate.ts`/`getMigrations`）不依赖 turso 的私有特性，理论上可以直接复用；需要新增一个 `HarmonyDatabaseService`，实现和 `NativeDatabaseService` 一样的 `DatabaseService` 接口（`execute`/`select`/`batch`/`close`）。选普通 SQLite 而不是硬啃 `turso_core`（一个还在 `0.6.0-pre` 阶段、从零实现的 Rust 数据库引擎）交叉编译到 OHOS，是因为 SQLite 的 C 库跨平台编译生态已经非常成熟，风险低得多。阶段三细化时可以再评估一下官方 `tauri-plugin-sql`（SQLite 插件）有没有人在做 OHOS 适配，能省掉自己维护一个插件的成本。

**2. `native-bridge` 阶段三范围——已确认：只做阅读必需的部分，但明确包含后台朗读音频。** 已经更新进上表。

**3、4. `oauth` / `dialog`** 仍待确认，留到阶段二/三再具体判断——不影响阶段一（工具链验证）的推进，不阻塞当前工作。

### 小结

按当前表格，**鸿蒙首版如果只做到"能读书、能同步、能朗读"**，明确需要动的插件/能力是 `fs`、`http`、`os`、`websocket`、`process`、一个新写的 SQLite 版 `HarmonyDatabaseService`，加上 `native-bridge` 里的后台朗读音频子功能——比最初设想的"15+ 个插件全部移植"小得多。`opener`、`deep-link` 已确认第一版不需要。

## 四、需要独立仓库迁移的组件

上面确认的必需项里，不是每一个都在本仓库（myreader）里能直接改——有几个是 git submodule，指向 readest 名下的独立仓库，要给它们加鸿蒙支持得先去 fork 那个仓库，而不是直接在 myreader 里改代码。按这个维度重新分类：

### 可以直接在本仓库开发，不需要碰任何外部仓库

- **`tauri-plugin-native-bridge`**（含后台朗读音频子功能）——`app/src-tauri/plugins/tauri-plugin-native-bridge`，不是 submodule，就在 myreader 自己的 git 历史里
- **新的 `HarmonyDatabaseService`**（替代 turso 的 SQLite 实现）——还不存在，可以直接新建在 `app/src-tauri/plugins/` 下，参照 `native-bridge`/`native-tts` 的组织方式，不需要依赖任何外部仓库

### 需要 fork/修改独立仓库

| 组件 | 来源仓库 | 说明 |
|---|---|---|
| Tauri 核心 | `packages/tauri` submodule → `github.com/readest/tauri.git` | 决定要不要跟官方 `tauri-apps/tauri` 的 `feat/open-harmony` 分支合并/rebase，是整个方案里最关键的一步（第五节"阶段二"） |
| `tauri-plugin-fs` | `packages/tauri-plugins` submodule → `github.com/readest/tauri-plugins-workspace.git` | 本项目已经在用自己的 fork（根 `Cargo.toml` 里 `[patch.crates-io]` 强制替换），加鸿蒙支持要在这个 fork 里做，和上面的 tauri 核心是同一批改动 |
| `tauri-plugin-http`、`tauri-plugin-os`、`tauri-plugin-process`、`tauri-plugin-websocket` | 不是 submodule，直接引用 crates.io 上 `tauri-apps` 官方发布的版本（源仓库是官方 `tauri-apps/plugins-workspace`，不是 readest 的东西） | **已把这几个仓库的 `feat/open-harmony` 分支拉到本地核实过（见下）：`tauri`/`wry`/`tao` 三个仓库都有实打实的鸿蒙适配代码，但 `plugins-workspace` 的同名分支目前是空的**——分支存在，但最新提交只是一次常规依赖升级（`chore(deps): update rust crate tar`），全仓库搜不到任何 `ohos`/`harmony` 字样，readest 自己那份 fork（`packages/tauri-plugins`）也一样，没有分叉出这个分支。也就是说 `http`/`os`/`process`/`websocket` 这四个插件**目前真的没有任何上游 OHOS 工作可以借力**，需要自己动手加，工作量要自己扛 |

### 已确认不需要、因此不用管的独立仓库

- `tauri-plugin-turso`（独立 submodule `app/src-tauri/plugins/tauri-plugin-turso` → `github.com/readest/tauri-plugin-turso.git`）——已决定鸿蒙不用 turso
- `tauri-plugin-webview-upgrade`（`app/src-tauri/plugins/tauri-plugin-webview-upgrade` → `github.com/readest/tauri-plugin-webview-upgrade.git`）——已确认鸿蒙不需要（Android 专属 hack）

**小结：真正需要"跑到外部仓库改代码"的，只有 tauri 核心 + `tauri-plugin-fs` 这一组（本来就是同一批 readest fork，一次性解决），以及 `http`/`os`/`process`/`websocket` 这四个目前完全没有 fork、需要自己从零开始加鸿蒙支持的官方插件。`native-bridge` 和新的数据库实现都留在本仓库里，不受外部仓库进度影响。**

### 本地已克隆的仓库

按上面的结论，把需要参考/后续 fork 的仓库先拉到了本地 `ops/harmony/vendor/`（已加入 `.gitignore`，不会被提交，纯本地工作副本，还没有在 GitHub 上建正式 fork）：

| 本地路径 | 来源 | 分支 | 验证结果（2026-07-17 首次） | 2026-09-18 复核 |
|---|---|---|---|---|
| `ops/harmony/vendor/tauri` | `github.com/tauri-apps/tauri.git` | `feat/open-harmony` | ✅ 真实有效，58 个文件含 `ohos`/`harmony` 关键字，最新提交 2026-06-08 | 最新提交 `e3bf6eb`（2026-07-30）。两个月内只是不断 merge 官方 `dev` 分支跟进版本（tao 0.36/wry 0.56），OHOS 专属改动仅 `open_harmony/build.rs` 1 行合并冲突修复，无新功能 |
| `ops/harmony/vendor/wry` | `github.com/tauri-apps/wry.git` | `feat/open-harmony` | ✅ 真实有效，来自已合并的 PR #1607（"feat: support openharmony platform"） | 最新提交 `6aaf4b8`（2026-07-30）。**有实质性 OHOS 更新**：社区贡献者补上了 `go forward` 导航 API、修了 `InnerWebView` 可见性警告（`src/ohos/mod.rs` 两次改动），说明这条 OHOS WebView 后端仍有人在维护补完，不是搁置状态 |
| `ops/harmony/vendor/tao` | `github.com/tauri-apps/tao.git` | `feat/open-harmony` | ✅ 真实有效，来自已合并的 PR #1128（"feat: add openharmony support"） | 最新提交 `813572f`（2026-07-29）。OHOS 相关改动只是跟进上游 `Suspended`/`Resumed` 事件模型重构，属于被动适配而非新能力 |
| `ops/harmony/vendor/plugins-workspace` | `github.com/tauri-apps/plugins-workspace.git` | `feat/open-harmony` | ⚠️ **分支存在但是空的**——最新提交只是一次常规依赖升级，全仓库搜不到 `ohos`/`harmony`，说明官方插件（含 `http`/`os`/`process`/`websocket`）还没人开始做 | 最新提交 `cc9ec9b`（2026-07-29），期间分支被**强制推送**（force-update）过一次。逐文件核实：**仍然是空的**——force-push 只是把分支 rebase 到最新 `v2` 主线（依赖升级、Android gradle 文件改名等常规维护），全仓库搜不到任何 `ohos`/`harmony` 关键字，`fs`/`http`/`os`/`process`/`websocket` 插件目录里没有任何鸿蒙相关文件。**本文档最大的风险点两个月后依然成立** |
| `ops/harmony/vendor/cargo-mobile2` | `github.com/tauri-apps/cargo-mobile2.git` | `feat/ohos` | ✅ 真实有效，含 `src/open_harmony` 模块；`tauri` 仓库根 `Cargo.toml` 的 `[patch.crates-io]` 把它和 `wry`/`tao` 都指向了对应分支，tauri-cli 的 `open-harmony` 子命令基于它实现设备探测/`hdc` 封装 | 最新提交 `549bb6d`（2026-07-30），只是与官方 `dev` 分支的例行合并，无 OHOS 专属改动 |
| `ops/harmony/vendor/openharmony-ability` | `github.com/harmony-contrib/openharmony-ability.git` | 默认分支 | ✅ 独立维护的社区仓库，最新提交 2026-06-30，提供 Rust↔ArkTS 的 NAPI 桥接（`RustAbility`） | 最新提交 `282425a`（2026-08-27，已发布 `1.0.0-beta.0`）。**这两个月里改动最大的一个仓库**：从单一 `RustAbility` 重构成插件化架构（"refactor: plugin module agnostic" #75、"feat: pluginize native bridge capabilities" #67），新增 `plugin-files`（文件选择对话框）、`plugin-window`（避让区/子窗口）、`plugin-app-control`（进程终止）、`plugin-permission`（运行时权限）、`plugin-resource`（rawfile 读取）、`plugin-url`（打开外部链接）、`plugin-webview`（ArkWeb facade）等成套 Rust crate + ArkTS HAR，详见文末复核记录 |

也顺带核实了 `packages/tauri-plugins`（readest 自己的 fork，本项目 `tauri-plugin-fs` 的来源）目前和官方 `plugins-workspace` 的 `main` 处于同一提交，没有分出鸿蒙分支——readest 也还没开始这块。

这几个本地克隆目前只是**只读参考副本**，还没有：在 GitHub 上建正式 fork（比如 `poxenstudio/tauri`）、也没有把 `packages/tauri`/`packages/tauri-plugins` 这两个 submodule 指向它们。要不要建正式 fork、以及是否要把 myreader 的 submodule 切过去，属于阶段二的决定，等阶段一工具链验证通过之后再动。

## 五、环境与工具链清单

| 项 | 是否可脚本化 | 说明 |
|---|---|---|
| Huawei 开发者账号（需实名/企业认证） | ❌ 需人工 | Command Line Tools 下载强制要求登录华为开发者账号，无法免登录自动化 |
| DevEco Studio 或 Command Line Tools（含 `hvigor`/`hvigorw`/`ohpm`/`sdkmgr`） | 部分 | 下载安装包需人工，安装完成后 SDK 组件可用 `sdkmgr` 命令行安装 |
| OpenHarmony SDK（API 12+） | ✅ | 通过 `sdkmgr` 安装，需先有上一步的 command line tools |
| JDK 17+（hvigor 依赖） | ✅ | 可用现有系统 JDK 或脚本检测 |
| Node.js 22+ / pnpm | ✅ | 项目已有 |
| Rust target：`aarch64-unknown-linux-ohos`（如需 armv7/x86_64 一并加） | ✅ | `rustup target add` 直接可用，Tier 2 已有预编译 std |
| `ohrs`（cargo 子命令，辅助交叉编译打包） | ✅ | `cargo install ohrs` |
| 签名证书/Profile（真机安装、AppGallery 分发用） | ❌ 需人工 | 走 AppGallery Connect 生成，或 DevEco Studio 自动生成调试证书 |

`ops/harmony/setup-env.ps1` 已实现上表中"可脚本化"的部分（检测 + 自动执行），并在检测到需要人工操作的项目时打印指引，见 [`ops/harmony/README.md`](../ops/harmony/README.md)。

## 六、建议的分阶段计划

1. **阶段一（环境验证，本次已完成脚本部分 + 本地仓库克隆）**：详细任务拆分见 [`HarmonyOS_阶段一任务清单.md`](./HarmonyOS_阶段一任务清单.md)。简述：跑通 `ops/harmony/setup-env.ps1`，人工完成 Huawei 账号注册 + DevEco Studio/SDK 安装，在本地已克隆的 `ops/harmony/vendor/tauri`（`feat/open-harmony` 分支）里编译出带 `open-harmony` 子命令的 `cargo-tauri`，用它给一个全新的空白 demo（不是 myreader 代码）跑 `open-harmony init/build`，验证能在本机打出 `.hap` 并装到模拟器。这一步**不涉及本项目代码**，只验证工具链；用到的 6 个上游子仓库本阶段只在本地开发，不回到 myreader 项目仓库（见第四节）。
2. **阶段二（fork 合并评估）—— ✅ 已完成合并验证（2026-09-18），结论：可行，风险比预期低很多**：详见文末「[阶段二实施记录](#阶段二实施记录2026-09-18)」。核心结论——`readest/tauri` 相对 `tauri-apps/tauri` 官方 `dev` 分支的真实自定义补丁只有 5 个文件、68 行（Windows/iOS 相关的小特性，跟鸿蒙代码零交集），实际 `git merge tauri-apps/feat/open-harmony` 只冲突了 1 个文件，已解决并验证**合并后的 tauri 分支能完整编译出 `.hap`**。
3. **阶段三（插件移植，按已确认优先级）—— 进行中（2026-09-18 起）**：`os`、`HarmonyDatabaseService`、`process`、`fs`、`http` 均已实现，详见文末「[阶段三实施记录](#阶段三实施记录2026-09-18)」。**关键发现：`fs`/`http` 的实际移植工作量远小于最初预估**——`http` 在鸿蒙目标上完全不需要改代码，`fs` 桌面实现只有 40 行、真正的读写逻辑是平台无关的公共代码，照抄一份就行，不是"参照 tauri/wry/tao 那种深度适配"级别的工作量。
   - ✅ 已实现：`os`（用一个极小的本地插件注入平台常量）、`HarmonyDatabaseService`（新写，标准 SQLite/`rusqlite`）、`process`（`exit` 直接可用，`relaunch` 暂时退化成 `exit(0)`，没找到鸿蒙侧重启 API）、`fs`（照抄 `desktop.rs` 加一个 `ohos.rs`）、`http`（零改动，仅需环境层面的空格路径规避）；
   - ✅ **`websocket` 经排查确认零改动即可用**（跟 `http`/`persisted-scope` 一样，源码里没有任何平台专属代码，用 `hello-world` 实测交叉编译+打包成功），而且它在 `app/src-tauri/src/lib.rs` 里本来就是无条件注册的，不需要额外改代码——严格说这一项"已经能用"，只是还没有接入真实鸿蒙工程做端到端验证（Edge TTS 流式朗读、mybooks 实时同步事件依赖它，按优先级排在 `native-bridge` 后台朗读音频之前）；
   - 待实现：`native-bridge` 里的后台朗读音频子功能——按你的要求暂不影响核心阅读体验，先不做；
   - 已确认不需要（第一版）：`opener`、`deep-link`、`haptics`、`sharekit`、`device-info`、`native-tts`、`turso`、`webview-upgrade`、`shell`（真的需要移动端原生桥接代码，且仅用于桌面更新器）；
   - 待定：`oauth`（桌面回环服务器，移动端是否完全走 deep-link 待确认）、`dialog`/`clipboard-manager`（源码里有 `mobile.rs`，需要真的写 ArkTS/NAPI 桥接才能用，先排除在鸿蒙构建之外）。
4. 每个阶段结束时重新评估是否继续，因为上游（`tauri`/`wry`/`tao` 官方 OHOS 分支）仍在快速变化，工作量估算会随之调整；`plugins-workspace` 分支目前是空的，值得定期回去看一眼上游有没有开始动。

本文档不包含阶段一之后的具体实现，待阶段一验证结果出来后再规划详细任务拆分。

## 二次核实记录（2026-09-18）

首次调研（2026-07-17）到今天过去两个月，把 `ops/harmony/vendor/` 下 6 个仓库 `git fetch` 到最新提交，逐个 `git log`/`git diff --stat` 核实实际改动内容（而不是只看有没有新 commit），本地快照已同步更新到下表的最新提交。

### 结论：路线选择不变，核心阻塞点没有解除

- **`plugins-workspace`（官方插件仓库）的 `feat/open-harmony` 分支两个月内被强制推送（force-update）过一次，容易误判为"有人开始做了"——实测逐文件比对后确认仍然是空的**：force-push 只是把该分支 rebase 到了最新的 `v2` 主线（依赖版本号、Android `proguard-rules` 改名等常规维护提交），全仓库搜索 `ohos`/`harmony` 关键字仍然是 0 命中，`plugins/fs`、`plugins/http`、`plugins/os`、`plugins/process`、`plugins/websocket` 目录下没有任何鸿蒙相关文件或子目录。**这意味着本文档第三节列的 5 个必需官方插件依然完全没有上游可借力，需要自己从零开始写，工作量估算不变。**
- `tauri`/`wry`/`tao`/`cargo-mobile2` 四个仓库的 OHOS 分支这两个月都在正常跟进官方 `dev` 主线（合并最新版本、跟进 API 重构），说明分支**没有被放弃**，但也没有大的新能力落地：
  - `wry` 是唯一有实质性 OHOS 专属新提交的仓库——社区贡献者在 7 月 30 日补上了 `go forward` 导航 API 并修了可见性警告，属于查漏补缺性质，说明这条 WebView 后端还有人在主动维护完善。
  - `tauri`/`tao`/`cargo-mobile2` 的 OHOS 相关代码改动都只是"跟着上游重构走"（比如 `tao` 的 `Suspended`/`Resumed` 事件模型迁移），没有新增能力。
  - 结论：**依然是实验性/预发布状态，仍需绑定具体 commit，API 仍可能变化**，这条判断不需要修正。
- **`openharmony-ability`（Rust↔ArkTS 桥接层，第一节里提到的 `openharmony-ability`）是这次复核里变化最大的仓库**，从单一的 `RustAbility` 基类演进成了插件化架构，已发布 `1.0.0-beta.0`，新增了一批开箱即用的能力插件：

  | 新插件 | 能力 | 与本文档第三节需求的关系 |
  |---|---|---|
  | `plugin-files` | 系统文件/文件夹选择对话框（open/save/folder） | 只是**对话框**，不是任意路径读写——对应第三节里"待确认"的 `dialog` 需求，**不能**替代 `fs` 插件（备份导入导出/EPUB 读取需要的是任意路径读写，不是选择器） |
  | `plugin-window` | 查询避让区（安全区）、创建/管理子窗口、最大化/最小化等 | 对应 `native-bridge` 里"状态栏/安全区/横竖屏"这部分子功能，如果阶段三决定要做，这里可以省掉一部分手写 NAPI 的工作 |
  | `plugin-app-control` | 以指定退出码终止进程 | 只覆盖 `process` 插件里 `exit` 这一半，**没有 `relaunch`**（迁移/更新后重启的场景覆盖不到） |
  | `plugin-permission` | 运行时权限申请（`abilityAccessCtrl`） | 属于新增的基础设施能力，本文档之前没单独列出这块需求，需要动 `fs`/文件相关功能时大概率会用到 |
  | `plugin-resource` | 直连 OpenHarmony C API 读取 rawfile/media/drawable（不经过 ArkTS） | 可用于读取打包进应用的静态资源，但不覆盖用户数据目录/外部存储的任意读写，**不能**替代 `fs` |
  | `plugin-url` | 打开外部 URL | 对应已确认"第一版不需要"的 `opener` 能力，用不上也不影响结论 |
  | `plugin-webview` | ArkWeb/WebView 的 Rust facade（controller、`evaluate-script`、挂载到 ArkUI 节点树） | 和 Tauri 自己的 `wry` OHOS 后端功能有重叠，如果走路线 A（原生 Tauri），webview 层已经由 `wry` 负责，这个插件更多是路线 B/C（不走 Tauri、纯 ArkWeb 原生壳）时才用得上 |

  **一句话总结：这批新插件能省掉的是 `native-bridge` 阶段三里"状态栏/安全区/横竖屏"、"进程退出（不含 relaunch）"、"目录选择对话框"这几个子功能的手工 NAPI 开发工作，但完全不触及本文档真正的核心工作量——`fs`（任意文件读写）、`http`（网络请求）、`websocket`（Edge TTS 流式朗读）这三个插件依然一行上游代码都没有，需要自己动手写，是本方案工作量的大头，这次复核没有改变这一点。**

### 对阶段划分的影响

- **阶段一（工具链验证）不受影响**：验证的是"能不能编译出 `open-harmony` 版 `cargo-tauri` 并跑通 hello world"，跟插件生态成熟度无关，仍然是当前唯一该做的下一步。
- **阶段三（插件移植）的优先级列表不需要改**，但 `native-bridge` 细化拆分时应该去看一眼 `openharmony-ability` 的 `plugin-window`/`plugin-app-control`/`plugin-files` 能不能直接拿来用，而不是从零手写 NAPI 绑定——这是新增的一个可以省力气的地方，值得在阶段三开始前再看一眼 `openharmony-ability` 是否发布了正式 `1.0.0`（目前是 `1.0.0-beta.0`）。
- **建议下次复核周期**：`plugins-workspace` 之前两个月只有一次无实质内容的 force-push，`openharmony-ability` 反而是变化最大的仓库，说明鸿蒙生态的活跃度更多在社区桥接层而不是 Tauri 官方插件层——下次复核可以间隔 1-2 个月，重点盯 `plugins-workspace`（一旦真的开始动 `fs`/`http` 就是本方案最大的利好）和 `openharmony-ability` 的正式 1.0 发布。

## 阶段二实施记录（2026-09-18）

阶段一验证通过（见阶段一任务清单文档）当天直接推进了阶段二：评估 `readest/tauri`（`packages/tauri` submodule）能否与官方 `feat/open-harmony` 合并。

### 关键发现：readest 的自定义补丁比想象中小得多

用 `git merge-base` 找到 `packages/tauri` 当前锁定的 commit（`readest-2.11` 分支）与 `tauri-apps/tauri` 官方 `dev` 分支的真实分叉点（`aebf38c8`，2026-07-11），再对比发现：**readest 相对官方 `dev` 分支的自定义改动只有 5 个文件、净增 68 行**——NSIS 安装包罗马尼亚语翻译、Windows 无边框窗口缩放（`undecorated_resizing.rs`）、iOS 隐藏 Home 指示条、一处 `event/mod.rs` 小改动。此前"要先确认两边 diff 是否冲突"的顾虑，基于这个结果可以判断风险很低——这些改动全部是桌面/iOS 相关，和鸿蒙代码路径没有交集。

### 实测合并结果

在本地 `packages/tauri` 里新建分支 `ohos-merge-eval`，执行 `git merge tauri-apps/feat/open-harmony`：
- `crates/tauri-runtime-wry/src/lib.rs`：自动合并成功，无需人工干预。
- `crates/tauri-runtime-wry/src/undecorated_resizing.rs`：唯一冲突。原因是 readest 和上游 `dev` 分支各自独立重写了同一个 Linux GTK 无边框缩放函数；由于整个文件在 `target_env = "ohos"` 时会被完全排除编译，冲突与鸿蒙适配本身无关，处理方式是保留 readest 的版本、补上 `not(target_env = "ohos")` 这一个 cfg 条件。

在这份合并出来的分支上编译 `tauri-cli`（含 `ohos` 子命令）成功，并且——把 `ops/harmony/hello-world` 的依赖从 `ops/harmony/vendor/tauri` 切到这份合并分支后——**完整走完 `ohos build` 全流程，产出了 `.hap`**，验证了合并结果真实可用，不只是文本上没有冲突标记。过程中额外发现：合并进来的 `packages/tauri` 里 `crates/tauri`、`crates/tauri-runtime` 的 `openharmony-ability` 依赖同样没锁定 commit，撞上了阶段一记录过的同一个 8 月 5 日破坏性重构，补了同样的 `rev` 锁定。

### 当前状态与待你决定的事

- 所有改动目前只存在于 `packages/tauri` 这个 submodule 自己的本地 git 历史里（分支 `ohos-merge-eval`），**没有推送到任何远程**，myreader 主仓库的 submodule 指针也没有改动——避免了"别人 clone 之后 submodule 拉不到 commit"的问题。
- `packages/tauri` 的 `[patch.crates-io]` 里 `wry`/`tao` 目前指向本地路径 `ops/harmony/vendor/wry`/`vendor/tao`（因为只有这两份本地副本打了 `openharmony-ability` 的锁定补丁，上游 `feat/open-harmony` 分支本身没有），这只是验证阶段的权宜写法，不能直接推送使用。
- **需要你决定**：要不要把这次合并推到 GitHub 上（推到 `readest/tauri` 需要该仓库的写权限；更规范的做法是先建 `poxenstudio/tauri`、`poxenstudio/wry`、`poxenstudio/tao` 三个正式 fork，把 `wry`/`tao` 的 `openharmony-ability` 锁定补丁也提交上去，再把 `packages/tauri` 的 `[patch.crates-io]` 从本地路径改成指向这些 fork 的 git rev）。这一步涉及创建/推送到外部仓库，我没有替你做。
- 阶段三（插件移植）现在有了一个已验证可用的 tauri 分支作为地基，理论上可以随时启动，不再卡在"fork 能不能合并"这个不确定性上。

## 阶段三实施记录（2026-09-18）

阶段二完成当天直接推进了阶段三，按"os → HarmonyDatabaseService → process → fs/http"的顺序做，全部实现在 `app/src-tauri/src/ohos/` 这个新模块下（`os_shim.rs`、`db.rs`、`process.rs`），前端对应新增/修改了少量文件。

### os、HarmonyDatabaseService、process：按预期完成

- **`os`**：`tauri-plugin-os` 官方鸿蒙分支是空的，不做真移植，用一个只有 `js_init_script` 的极小本地插件在 `target_env = "ohos"` 时注入和官方插件同名的 `window.__TAURI_OS_PLUGIN_INTERNALS__` 全局对象，前端 `type()`/`arch()` 调用完全不用改。同步给 `nativeAppService.ts` 里依赖 `OS_TYPE` 的 `isMobile`/`isAppDataSandbox`/`hasSafeAreaInset`/`hasUpdater` 等平台判定加上了 `ohos` 分类。
- **`HarmonyDatabaseService`**：`turso_core` 没有鸿蒙目标支持，改用标准 SQLite（`rusqlite`，`bundled` feature 自带编译 C 源码）。新写了 5 个 Tauri command（open/execute/select/batch/close），JSON↔SQL 值转换（尤其 blob 编码）对齐了 `tauri-plugin-turso` 的既有约定，保证两个引擎在 `select()` 返回值上形状一致。
- **`process`**：`exit(code)` 直接用 `std::process::exit`。`relaunch()` 目前没找到任何鸿蒙侧"重启当前 ability"的 API（`openharmony-ability` 的 app-control 插件也只有 `terminate`），先做成 `exit(0)` 的兜底，用户需要手动重新打开——这是已知限制，记在代码注释里。

这三项都无法在真实鸿蒙目标上跑通编译验证（`app/src-tauri` 当时还没打通完整的鸿蒙编译链），验证方式是：临时把 `#[cfg(target_env = "ohos")]` 替换成 `#[cfg(all())]`（强制启用）在桌面目标上跑 `cargo check` + `clippy`，确认 Rust 语法/类型/逻辑正确，再恢复真实门槛；桌面构建全程不受影响。

### fs / http：关键发现——实际工作量比预估小得多

这是本次阶段三最重要的发现。最初评估（第三节）认为 `fs`/`http` 和 `websocket`/`process`/`os` 一样"没有任何上游 OHOS 工作，需要参照 `tauri`/`wry`/`tao` 的鸿蒙适配方式自己动手"，暗示的工作量级别接近"给一个网络/文件系统库整体做平台移植"。实测下来**并不是这样**：

1. 用 `ops/harmony/hello-world` 直接把 `tauri-plugin-http = "2"`（官方 crates.io 版本）加进依赖、注册插件，交叉编译到 `aarch64-unknown-linux-ohos`——**一次编译错误都没有，直接过了**。唯一挡路的是一个和鸿蒙完全无关的环境问题：`ohrs` 拼接 C 编译器 `-I` 参数时没有给带空格的路径加引号（这台机器 DevEco Studio 装在 `Program Files` 下），导致 `ring`（`reqwest`/`rustls` 的传递依赖）的 C 代码编译失败。用 `New-Item -ItemType Junction` 建一个不含空格的目录联接（`D:\DevEcoStudio` → `D:\Program Files\Huawei\DevEco Studio`）绕过后，`http` 插件完整编译通过。
2. `tauri-plugin-fs` 确实有编译错误——但根因不是"逻辑需要重写"，而是这个 crate 的 `Fs<R>` 结构体只在 `android`/`desktop`/`ios` 三个平台模块里定义，鸿蒙压根没有对应模块可用。读了源码才发现，**桌面版 `desktop.rs` 只有 40 行**：一个 `Fs<R>` 元组结构体，加一个 `open()` 方法把路径转换成 `std::fs::File`。真正的读写/`mkdir`/`readDir`/`copy`/`remove`/`stat` 全部 1885 行逻辑在 `commands.rs` 里，是完全平台无关的公共代码，只是调用 `Fs<R>::open()` 或直接用 `std::fs`。鸿蒙有正常的 POSIX 文件系统访问（不像 Android 需要 SAF/content-URI 那一套间接层，也不像 iOS 需要 security-scoped resource），所以鸿蒙版 `ohos.rs` 可以**逐字照抄 `desktop.rs`**，只改了错误提示文案。
3. `tauri-plugin-persisted-scope` 同样零改动即可用（这个插件本来就没有任何平台专属代码）。
4. `tauri-plugin-shell` **确实需要真的移动端桥接代码**：它的 `mobile` cfg 分支（鸿蒙会命中，因为 `mobile = target_os=="ios" || target_os=="android" || target_env=="ohos"`）依赖一个当前并不完整的 handle 类型，编译报"cannot find value `handle`"和重复定义 `open` 两个错误。好在 `shell` 插件在本项目里只给桌面更新器的"执行安装命令"用（`UpdaterWindow.tsx` 里的 `Command`），而 `hasUpdater` 在鸿蒙上已经是 `false`（`os` 插件那次改动定的），这条 UI 路径鸿蒙上根本不会渲染，直接排除这个插件不影响功能。

改动落地：给 `packages/tauri-plugins/plugins/fs`（myreader 自己的 fork，`packages/tauri` 同款操作模式）加了 `ohos.rs` + `lib.rs` 里的 `#[cfg(target_env = "ohos")]` 分支，提交在该 submodule 本地新分支 `ohos-fs-support` 里（还没推送/没切换 myreader 的 submodule 指针，跟 `packages/tauri` 当初的处理方式一致）。`app/src-tauri/src/lib.rs` 原来 `fs`/`http`/`persisted-scope`/`shell`/`opener`/`dialog`/`sharekit`/`clipboard-manager`/`device-info` 九个插件绑在同一条 `.plugin(...)` 链上，拆成了两条：`fs`/`http`/`persisted-scope` 无条件启用，其余六个整体 `#[cfg(not(target_env = "ohos"))]`（`dialog`/`clipboard-manager` 源码里也有 `mobile.rs`，同样需要真实 NAPI 桥接才能在鸿蒙上用，先跟着排除）。用 `ops/harmony/hello-world` 实测这三个插件一起编译打包出了 `.hap`。

### 对本文档"待办工作量"判断的修正

- **`fs`/`http`/`websocket` 不应该再和"需要自己从零做鸿蒙适配"的 `process`（仅 relaunch 部分）归为一类**——`http`/`websocket`/`persisted-scope` 是零改动，`fs` 是"新增一个 40 行文件"，都不是"深度平台移植"级别的工作量。
- 这也提示一个可以复用的排查方法：官方插件在鸿蒙上报错时，先看是不是真的缺平台实现（像 `fs` 那样，能在源码里直接找到 `#[cfg(target_os = "android")]`/`#[cfg(desktop)]` 之类的分支，鸿蒙那个分支缺失），还是环境/工具链问题（像 `http` 那次的路径空格）——后者往往被误判成"鸿蒙不兼容"，其实换个思路很快能绕过去。
- **后续追加验证（同日）**：`websocket` 插件也用同样的 `hello-world` 实验方法测了一遍——源码里没有任何平台专属代码（跟 `persisted-scope` 一样），交叉编译到 `aarch64-unknown-linux-ohos` 直接打包成功，属于"http 这一类"（零改动）而不是"shell 这一类"。它在 `app/src-tauri/src/lib.rs` 里本来就是无条件注册的，代码层面不需要任何改动；`oauth` 插件（本地回环 HTTP 服务器）快速看了一眼源码，同样没有平台专属代码，大概率也是零改动，但这次没有实测验证。
