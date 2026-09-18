# HarmonyOS 适配 · 阶段一任务清单（环境验证）

本文档细化 [`HarmonyOS_适配可行性评估.md`](./HarmonyOS_适配可行性评估.md) 第六节"阶段一"的具体任务。

**阶段一的目标只有一个：不改动 myreader 任何业务代码，验证"本机工具链能把一个空白 Tauri 项目打成 `.hap` 并跑起来"。** 阶段一通不过，后面插件移植（阶段三）都无从谈起，所以先把这一步的任务和前置条件列清楚，避免中途卡在环境问题上返工。

> **2026-09-18 进度更新**：本机已安装 DevEco Studio（26.0，装在 `D:\Program Files\Huawei\DevEco Studio`）。重新跑通 `ops/harmony/setup-env.ps1` 发现脚本本身有个 bug——硬编码只找 `C:\Program Files\Huawei\DevEco Studio`，装在别的盘符就检测不到；已修好脚本（改成遍历所有盘符 + 认得 DevEco Studio 自带的 SDK/hvigorw/ohpm 路径），并顺手装好了 Rust OHOS target 三件套、`ohrs`，把 `hvigorw`/`ohpm` 目录和 `OHOS_SDK_HOME` 写进了用户级 PATH/环境变量。**下面 A/B 两节的可脚本化部分现在已经全部完成**，详见文末「执行记录」。剩下卡住阶段一的只有 A 节里真正需要人工登录/GUI 操作的那几条（华为账号状态待你确认、签名证书生成、模拟器实际启动验证），以及还没做的 C/D 两节（编译 `cargo-tauri` + 跑 hello world）。

## 一、前置要验证的工作（开始阶段一任务之前，先确认这些）

这些不是"任务"，是"任务能不能开始做"的前提条件。建议按顺序逐条确认，任何一条不满足就先解决它，不要跳过去做后面的步骤。

| # | 要确认的事 | 为什么重要 | 如何确认 | 状态（2026-09-18） |
|---|---|---|---|---|
| 1 | 华为开发者账号已注册并完成个人实名认证 | Command Line Tools / DevEco Studio 的下载**强制要求登录**，没有账号后面全部卡住；生成签名证书更是要求实名认证 | 登录 https://developer.huawei.com 检查账号状态 | ✅ 已确认——账号状态正常，实名认证已完成 |
| 2 | 开发机网络能正常访问 `developer.huawei.com` 及其下载 CDN | SDK + DevEco Studio 下载量在几 GB 量级，公司网络/代理策略可能拦截，需要提前确认不是等下载到一半才发现 | 手动打开下载页面试下载一个小文件 | ✅ 已具备——DevEco Studio 和 SDK 都已下载安装完成，说明网络没问题 |
| 3 | 磁盘空间预留 ≥ 30GB | DevEco Studio + OpenHarmony SDK + 模拟器镜像 + Rust OHOS target 加起来体积不小，本项目现有 `target/` 目录也已经不小 | `df -h` 检查可用空间 | ✅ 已确认——D 盘剩余 524GB，C 盘剩余 177GB，空间充足 |
| 4 | 已有 Rust/rustup、Node.js 22+/pnpm、JDK 17+ | 这些本项目 desktop/Android/iOS 构建已经依赖，理论上都已具备，只是要在鸿蒙这条线上重新确认版本满足要求（JDK 17+ 是 hvigor 的硬性要求） | 跑 `ops/harmony/setup-env.ps1`（见下） | ✅ 全部满足：Node v22.21.1、pnpm 11.1.1、JDK 21（`openjdk 21.0.10`）、rustup 1.29.0，外加三个 OHOS Rust target 和 `ohrs` 已装好 |
| 5 | 明确阶段一用**模拟器**验证，而不是真机 | HarmonyOS 上能跑 OpenHarmony/Tauri 的是 "HarmonyOS NEXT" 系统，和市面上大多数在用的 HarmonyOS 3.x/4.x（兼容 EMUI/AGC 生态）不是一回事，大概率没有现成真机可用；DevEco Studio 自带的模拟器（API 12+）足够验证工具链，真机验证可以往后放 | 确认手头没有 HarmonyOS NEXT 真机，按模拟器路线规划 | ✅ 已验证——**Mate X7** 模拟器已实测跑通一个简单应用，SDK 版本 HarmonyOS 26.0.0，签名证书也已生效 |
| 6 | 明确本阶段涉及的 6 个上游子仓库**只在本地开发，不合并回 myreader 仓库** | 避免有人以为要建 GitHub 正式 fork、或误把 submodule 指向切过去——阶段一只是验证，不是迁移 | 见下面第二节的清单 | ✅ 不变——本地克隆仍在 `.gitignore` 排除范围内 |

## 二、涉及的子仓库：本阶段仅本地开发，不回到项目仓库

以下 6 个仓库均已浅克隆（`--depth 1`）到 `ops/harmony/vendor/`，该目录已加入根 `.gitignore`。**本阶段（阶段一）明确只在本地读取/编译它们，不做以下任何事**：不在 GitHub 建正式 fork（如 `poxenstudio/tauri`）、不修改 `packages/tauri` 或 `packages/tauri-plugins` 这两个 myreader 自己的 submodule 指向、不把这些目录的任何内容提交进 myreader 的 git 历史。是否要正式接入是阶段二才决定的事。

| 本地路径 | 上游仓库 | 分支 | 在阶段一里的作用 | 阶段一是否要动它 |
|---|---|---|---|---|
| `ops/harmony/vendor/tauri` | `tauri-apps/tauri` | `feat/open-harmony` | **唯一需要真正编译的仓库**：官方 tauri-cli 发布版没有 `open-harmony` 子命令，必须从这个分支源码编译出一个带该子命令的 `cargo-tauri` 二进制 | ✅ 需要编译 |
| `ops/harmony/vendor/wry` | `tauri-apps/wry` | `feat/open-harmony` | OHOS WebView 后端。`tauri` 仓库根 `Cargo.toml` 的 `[patch.crates-io]` 已经把它指向这个分支，编译 `tauri` 时 Cargo 会**自动从 GitHub 拉取**，不需要手动指向本地这份克隆 | 不需要手动构建，仅供阅读参考 |
| `ops/harmony/vendor/tao` | `tauri-apps/tao` | `feat/open-harmony` | OHOS 窗口后端，同上，也是通过 `tauri` 的 `[patch.crates-io]` 自动拉取 | 不需要手动构建，仅供阅读参考 |
| `ops/harmony/vendor/cargo-mobile2` | `tauri-apps/cargo-mobile2` | `feat/ohos` | 提供 `open_harmony` 模块（设备探测、环境变量解析、`hdc` 封装），tauri-cli 的 `open-harmony` 子命令基于它。同样通过 `tauri` 的 `[patch.crates-io]` 自动拉取 | 不需要手动构建，仅供阅读参考 |
| `ops/harmony/vendor/plugins-workspace` | `tauri-apps/plugins-workspace` | `feat/open-harmony`（**空分支**，已核实无任何 OHOS 代码） | 官方插件仓库，阶段三移植 `fs`/`http`/`os`/`websocket`/`process` 时才用得上 | 阶段一不需要 |
| `ops/harmony/vendor/openharmony-ability` | `harmony-contrib/openharmony-ability` | 默认分支 | Rust↔ArkTS 的 NAPI 桥接封装，阶段三移植 `native-bridge` 时参考 | 阶段一不需要 |

> 补充说明：`wry`/`tao`/`cargo-mobile2` 三个仓库虽然本地也有克隆，但 `tauri` 仓库的 `[patch.crates-io]` 用的是 `git = "..."` 而不是本地路径，所以实际编译时 Cargo 会自己去 GitHub 拉取对应 commit（需要联网），**不会**读取 `ops/harmony/vendor/` 下这几份本地克隆。这几份本地克隆目前只是为了不用每次都重新 clone 就能翻源码看实现，如果后续想让编译真正走本地路径（离线可控、避免 Cargo 每次拉取不同的分支最新 commit），需要在阶段二里把这几行 `[patch.crates-io]` 改成 `path = "../ops/harmony/vendor/xxx"`——这也是"阶段二"要做的事，阶段一不用改。

## 三、详细任务列表

### A. 账号与 SDK 安装（人工操作，无法脚本化）

1. ✅ **已确认（2026-09-18，你本人核实）**：华为开发者账号状态正常，实名认证已完成。
2. ✅ **已完成**：DevEco Studio 已安装（26.0，`D:\Program Files\Huawei\DevEco Studio`）。
3. ✅ **已完成**：OpenHarmony SDK 组件已装好，版本 **HarmonyOS 26.0.0**（远高于 API 12+ 门槛），路径 `D:\Program Files\Huawei\DevEco Studio\sdk\default\openharmony`，内含 Rust 交叉编译需要的 `native/llvm` + `native/sysroot`。
4. ✅ **本次已完成**：已把 `OHOS_SDK_HOME` 设为上述 SDK 路径，并把 `tools\hvigor\bin`（`hvigorw`）、`tools\ohpm\bin`（`ohpm`）加入了用户级 PATH（`setx` 写入注册表，**需要重开一个新终端/重启 IDE 才会生效**，当前这个会话里的终端还读不到）。DevEco Studio 是完整安装（非单独 Command Line Tools），不带独立的 `sdkmgr` 命令，SDK 组件改由 DevEco Studio 自己的图形界面管理，这属于正常情况，不需要额外装 `sdkmgr`。
5. ✅ **已验证（2026-09-18，你本人核实）**：签名证书/Profile 已经生效——用一个简单应用在模拟器上跑通了，说明签名这一步没问题。
6. ✅ **已验证（2026-09-18，你本人核实）**：在 **Mate X7** 模拟器上运行简单应用成功，模拟器可以正常使用。

**A 节到此全部完成，阶段一唯一还没做的就是 C/D 两节——编译带 `open-harmony` 子命令的 `cargo-tauri`，再拿一个全新的空白 Tauri 项目（不是 myreader 代码）跑通 `open-harmony init/build`，验证能在 Mate X7 模拟器上装出 `.hap` 并启动。**

### B. 本机工具链自检（已有脚本，直接跑）

7. ✅ **本次已完成**（脚本本身也顺带修好了一个 bug：之前硬编码只找 `C:\Program Files\Huawei\DevEco Studio`，装在其他盘符就检测不到，现在会自动遍历所有盘符并认得 DevEco Studio 自带的 SDK/hvigorw/ohpm）：
   ```powershell
   ./ops/harmony/setup-env.ps1 -InstallRustTargets -InstallOhrs
   ```
   当前输出：Node.js/pnpm/JDK21/rustup/三个 `*-unknown-linux-ohos` Rust target/`ohrs`/OpenHarmony SDK 均为 `[OK]`；`hvigorw`/`ohpm` 因为是刚加进 PATH，**在新终端里重新跑一次这个脚本**应该也会变成 `[OK]`（旧终端读不到新写入的用户 PATH，属于 Windows 环境变量的正常限制，不是没配好）；`sdkmgr` 显示 `[OK]`（标注为"检测到走 DevEco Studio 完整安装，不需要独立 sdkmgr"）。

### C. 从源码编译带 `open-harmony` 子命令的 `cargo-tauri`

8. ✅ **已完成（2026-09-18）**：在 `ops/harmony/vendor/tauri` 里编译 CLI，通过 `[patch.crates-io]` 联网拉取了 `wry`/`tao`/`cargo-mobile2` 的对应分支并编译成功（`exit code 0`），产物在 `ops/harmony/vendor/tauri/target/release/cargo-tauri.exe`（约 15MB）：
   ```powershell
   cd ops/harmony/vendor/tauri
   cargo build --release -p tauri-cli
   ```
9. ✅ **已验证**：
   ```powershell
   ./target/release/cargo-tauri open-harmony --help
   ```
   命令实际输出的规范子命令名是 `ohos`（`open-harmony` 会被识别为它的别名），可以看到 `init`/`dev`/`build`/`help` 四个子命令，说明 CLI 编译成功。

### D. 生成并构建一个不依赖 myreader 代码的最小 Demo

10. ✅ **已完成（2026-09-18）**：在 `ops/harmony/hello-world/` 下用 `npm create tauri-app@latest`（vanilla 模板，Tauri v2）生成了一个全新的最小项目（该目录已加入 `.gitignore`，不进 myreader 主代码）。为了不引入无关变量，先移除了脚手架自带的 `tauri-plugin-opener`（第三节已确认这个官方插件仓库对鸿蒙零支持，第一版也用不到）。
11. ✅ **已完成**：用第 8 步编译出的 `cargo-tauri` 执行 `ohos init`（`open-harmony` 是它的别名），成功生成了 `src-tauri/gen/ohos` 工程骨架。
12. ✅ **已完成，产出 `.hap`**：`ohos build --debug` 最终执行成功，产物在 `ops/harmony/hello-world/src-tauri/gen/ohos/entry/build/default/outputs/default/entry-default-unsigned.hap`（约 10.9MB，未签名）。**这一步过程中实际踩到并修复了 5 个真实的、当前仍然存在的坑，详见下面「执行记录」——不是文档臆测，是这次跑通留下的第一手记录**，对阶段二/三评估工作量很有参考价值。
13. ⏳ **待做（需要 DevEco Studio GUI，你之前已经验证过签名+ Mate X7 模拟器可用）**：产物是未签名的 `entry-default-unsigned.hap`（`build-profile.json5` 里没配 `signingConfigs`，`hvigor` 直接跳过了签名步骤）。下一步是在 DevEco Studio 里打开 `ops/harmony/hello-world/src-tauri/gen/ohos` 这个工程，用你之前用过的 "Automatically generate signature" 生成签名配置，然后 Run 到 Mate X7 模拟器上，确认能启动并显示默认的 Tauri webview 页面。

### E. 记录结果，作为阶段二的输入

14. 把实际操作中遇到的报错、版本号、耗时记录下来（哪怕是失败的尝试也要记，避免下次重复踩坑），追加到本文档"四、执行记录"一节或反馈给相关负责人。
15. 阶段一"通过"的判定标准：**第 13 步的 `.hap` 能在模拟器上正常启动并渲染出 webview 内容**。达到这个标准才进入阶段二（fork 合并评估，见可行性评估文档第六节）。

## 四、执行记录

> 待阶段一实际执行时在这里追加：操作日期、遇到的报错、版本号、解决方式。目前本文档写就时尚未开始执行 A/D 两节（需要人工账号/SDK 操作），仅完成了子仓库本地克隆（第二节）。

### 2026-09-18

- 发现本机已安装 DevEco Studio 26.0（`D:\Program Files\Huawei\DevEco Studio`），内置 OpenHarmony SDK 26.0.0（API 12+ 门槛远超）、`hvigorw`、`ohpm`，以及 4 个已配置的模拟器机型。
- 修了 `ops/harmony/setup-env.ps1` 的一个检测 bug：原脚本硬编码只探测 `C:\Program Files\Huawei\DevEco Studio`，装在非 C 盘就报 `[MISS]`；改成遍历所有盘符探测，并且认得 DevEco Studio 自带的 SDK/hvigorw/ohpm 路径（而不只是等它们出现在 PATH 上），同时把"没有独立 `sdkmgr`"从"缺失项"改成"DevEco 完整安装下的正常情况"。
- 用脚本的 `-InstallRustTargets -InstallOhrs` 装好了 `aarch64-unknown-linux-ohos`/`armv7-unknown-linux-ohos`/`x86_64-unknown-linux-ohos` 三个 Rust target 和 `ohrs`（`cargo install ohrs`，装到 `~/.cargo/bin`）。
- 把 `OHOS_SDK_HOME` 设为 `D:\Program Files\Huawei\DevEco Studio\sdk\default\openharmony`，并把 `tools\hvigor\bin`、`tools\ohpm\bin` 加入用户级 PATH（`setx`，需要新终端才生效）。
- **结论：本节 A/B 两节里"可脚本化 + DevEco Studio 已经带了的部分"全部就绪。真正还卡着阶段一往前走的只剩：(1) 华为账号实名认证状态需要你自己确认，(2) 用已认证账号在 DevEco Studio 里生成一次调试签名证书，(3) 实测启动一个模拟器确认能正常进桌面。这三步做完就可以进入 C 节——编译带 `open-harmony` 子命令的 `cargo-tauri`。**
- **同日补充**：你确认华为账号状态正常（实名认证已完成），并且已经用一个简单应用在 **Mate X7** 模拟器上运行成功——这同时验证了签名证书生效、模拟器能正常使用。**至此 A 节 6 条全部完成，阶段一的前置条件已经清零，下一步是 C 节：编译带 `open-harmony` 子命令的 `cargo-tauri`。**
- **同日补充 2**：C 节编译成功（见上），产物 `cargo-tauri.exe` 验证通过。随后开始 D 节，用官方脚手架生成 `ops/harmony/hello-world/` 最小项目，执行 `ohos init` 成功。执行 `ohos build --debug` 时依次遇到并修复了以下 5 个问题，最终**编译 + 打包全部成功，产出了 `entry-default-unsigned.hap`**：

  1. **`OHOS_HOME` 环境变量搞错了名字**：`cargo-mobile2`（`ohos build` 底层依赖）读的是 `OHOS_HOME`，不是本文档/`setup-env.ps1` 一直在用的 `OHOS_SDK_HOME`；而且它在 Windows 上找不到这个变量时会退回硬编码的 `C:\Program Files\Huawei\DevEco Studio\...`——这台机器装在 D 盘，直接触发"目录不存在"报错。修法：显式设置 `OHOS_HOME` 和 `DEV_ECO_STUDIO_INSTALL_PATH` 两个环境变量指向实际的 D 盘路径（`ohpm` 路径探测走的是后者）。
  2. **`wry`（`feat/open-harmony` 分支）的 Git 依赖 `openharmony-ability` 没有锁定 commit**：`wry`/`tao`/`tauri`/`tauri-runtime` 四处地方都用 `git = "...", features = ["webview"]` 这种不带 `rev` 的写法，会一直跟着 `openharmony-ability` 的 `main` 分支走。这个仓库在 2026-08-05 做了一次"pluginize native bridge capabilities"重构，把 `webview` feature 拆分成了独立的 `openharmony-ability-plugin-webview` crate，导致 `wry` 现在用官方分支直接构建必然报"`openharmony-ability` 没有 `webview` feature"而失败——**这是一个当前时间点真实存在、会挡住所有人的上游断裂，不是本项目特有的问题**。本地修法：把这四处 Git 依赖统一锁定到重构前的兼容 commit `c912c93d9a618f5a5b2e0c635bbe66604309c447`（2026-08-05，pluginize 提交的上一个提交）。这个锁定只改了本地 `ops/harmony/vendor/` 里的文件，不影响 myreader 仓库；上游迟早需要更新 `feat/open-harmony` 分支跟上 `openharmony-ability` 的新架构。
  3. **补丁版本号/`workspace = {}` 排查走了弯路**：一开始误以为是 `[patch.crates-io]` 版本号或 `wry` 自带的 `workspace = {}` 声明导致补丁"not used in the crate graph"，试了几种版本号/去掉声明都没用；用 `cargo update -p wry --precise` 才挖出上面第 2 条的真正原因（`cargo update` 的报错信息比 `cargo build`/`generate-lockfile` 的警告详细得多，下次遇到"patch not used"优先用这个排查）。
  4. **`capabilities/default.json` 忘了同步删除 `opener:default` 权限**：移除 `tauri-plugin-opener` 依赖后，脚手架生成的 `capabilities/default.json` 里还留着对应的权限声明，导致 `tauri-build` 报"Permission opener:default not found"。这是自己改漏的，跟鸿蒙适配无关，删掉那一行权限声明即可。
  5. **`#[tauri::mobile_entry_point]` 宏在鸿蒙上需要额外的直接依赖**：这个宏展开后引用 `napi_ohos`/`napi_derive_ohos`，但鸿蒙的 `ohos init` 脚手架不会自动把这两个 crate 加进生成项目的 `Cargo.toml`（对比 `ops/harmony/vendor/tauri/examples/api/src-tauri/Cargo.toml` 才发现官方自己的示例是手动加的）。修法：在消费方项目的 `Cargo.toml` 里加一段 `[target.'cfg(target_env = "ohos")'.dependencies]`，声明 `napi-ohos = "1.1"` 和 `napi-derive-ohos = "1.1"`。
  6. **（一次误判，记录下来避免下次白跑）** 打包阶段一度看起来"卡死"——`ohpm`/`hvigor` 相关的 `node.exe`/`java.exe` 进程跑了 40 多分钟、3 秒 CPU 采样增量是 0，怀疑是某个交互式确认卡住了。杀掉进程重跑后发现其实 `ohpm install` 只要几秒，真正的报错是 `hvigor` 内部会再拉起一次 `cargo tauri ohos dev-eco-studio-script ...`，而这次嵌套调用走的是系统 `PATH` 上的 `cargo`，找不到我们自己编译、只在本地某个 target/release 目录下的 `cargo-tauri.exe`。把这个目录也加进 `PATH` 后立刻几秒内跑完，说明之前的"卡死"大概率只是采样时机不巧撞上了下载/守护进程启动的短暂空闲，不是真的死锁。**结论：以后觉得"卡住了"，先看有没有明确的报错落地（哪怕要等几分钟），不要急着假设是交互阻塞。**

  **产出**：`ops/harmony/hello-world/src-tauri/gen/ohos/entry/build/default/outputs/default/entry-default-unsigned.hap`（约 10.9MB）。剩最后一步（D 节第 13 步）：在 DevEco Studio 里签名并装到 Mate X7 模拟器验证能启动。
