# HarmonyOS 环境搭建（预研阶段）

这里只提供**工具链环境搭建**脚本，不包含应用构建脚本——是否、以及如何真正构建鸿蒙安装包，取决于
[`document/HarmonyOS_适配可行性评估.md`](../../document/HarmonyOS_适配可行性评估.md) 中阶段一验证的结果。

## 快速开始

```powershell
# 只检测，不改动系统
./ops/harmony/setup-env.ps1

# 检测并自动补齐可脚本化的部分（Rust target、ohrs）
./ops/harmony/setup-env.ps1 -InstallRustTargets -InstallOhrs
```

脚本会打印每一项的检测结果（`[OK]`/`[MISS]`），对无法自动化的部分给出下一步指引。

## 无法脚本化、需要人工完成的步骤

1. **注册华为开发者账号**：https://developer.huawei.com ，Command Line Tools 的下载强制要求登录，
   企业级签名分发还需要实名/企业认证，这一步无法自动化。
2. **下载 Command Line Tools for HarmonyOS**（或直接装 DevEco Studio，二选一）：
   - 登录后在开发者官网下载页获取，解压后目录下的 `bin` 即包含 `hvigorw`/`ohpm`/`sdkmgr`。
   - 把该 `bin` 目录加入 `PATH`，并设置环境变量 `OHOS_SDK_HOME` 指向解压目录（或 SDK 子目录）。
3. **用 `sdkmgr` 安装 SDK 组件**（API 12+），例如：
   ```powershell
   sdkmgr install --sdk-path <SDK目录> --api-version 12
   ```
   具体参数以官方命令行构建指南为准：
   https://developer.huawei.com/consumer/en/doc/harmonyos-guides/ide-command-line-building-app
4. **签名证书 / Profile**：真机安装或 AppGallery 分发都需要证书，走 AppGallery Connect 申请，或用
   DevEco Studio 的 "Automatically generate signature" 功能生成调试证书。这一步同样需要已登录的开发者账号。

## 脚本覆盖的可自动化部分

- Node.js / pnpm 版本检测（项目本身已依赖）
- JDK >= 17 检测（hvigor 依赖）
- `rustup target add aarch64-unknown-linux-ohos` / `armv7-unknown-linux-ohos` / `x86_64-unknown-linux-ohos`
  （Rust 官方 Tier 2 目标，有预编译 std，可直接安装）
- `cargo install ohrs`（交叉编译辅助工具）
- 检测 `OHOS_SDK_HOME`/`DEVECO_SDK_HOME` 等环境变量及常见安装路径
- 检测 `hvigorw`/`ohpm`/`sdkmgr` 是否已在 `PATH` 上

## 本地参考仓库（`vendor/`）

`ops/harmony/vendor/`（已加入根 `.gitignore`，不会被提交）存放需要参考/后续 fork 的上游仓库的本地只读副本：

```
ops/harmony/vendor/
├── tauri/                 # tauri-apps/tauri, feat/open-harmony 分支
├── wry/                   # tauri-apps/wry, feat/open-harmony 分支
├── tao/                   # tauri-apps/tao, feat/open-harmony 分支
├── cargo-mobile2/         # tauri-apps/cargo-mobile2, feat/ohos 分支（tauri-cli 的 open-harmony 子命令依赖它）
├── plugins-workspace/     # tauri-apps/plugins-workspace, feat/open-harmony 分支（目前是空分支）
└── openharmony-ability/   # harmony-contrib/openharmony-ability，Rust↔ArkTS NAPI 桥接
```

**这些仓库本阶段只在本地开发/阅读，不回到 myreader 项目仓库**：不建 GitHub 正式 fork、不改 `packages/tauri`/`packages/tauri-plugins` 这两个 submodule 的指向、不提交进 myreader 的 git 历史（已在 `.gitignore` 排除）。是否要正式接入是阶段二的决定，详见 [`document/HarmonyOS_阶段一任务清单.md`](../../document/HarmonyOS_阶段一任务清单.md)。要更新到最新提交：

```powershell
cd ops/harmony/vendor/tauri
git fetch origin feat/open-harmony --depth 1
git reset --hard origin/feat/open-harmony
```

具体每个仓库的验证结论见 [`document/HarmonyOS_适配可行性评估.md`](../../document/HarmonyOS_适配可行性评估.md) 第四节。

## 下一步

完成上面的人工步骤后，重新运行 `setup-env.ps1` 确认全部 `[OK]`，再按
[`document/HarmonyOS_阶段一任务清单.md`](../../document/HarmonyOS_阶段一任务清单.md) 的详细任务列表，
用官方 `feat/open-harmony` 分支跑一个不依赖本项目代码的 hello-world 验证。本项目代码层面的适配
（自研插件移植等）留到阶段一验证通过之后再规划。
