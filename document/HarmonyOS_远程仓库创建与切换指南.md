# HarmonyOS 适配 · 远程仓库创建与切换指南

阶段二（见 [`HarmonyOS_适配可行性评估.md`](./HarmonyOS_适配可行性评估.md) 「阶段二实施记录」）已经在本地验证过：`readest/tauri` 可以和官方 `tauri-apps/tauri` 的 `feat/open-harmony` 分支干净合并，合并结果也编译、打包验证通过。但目前这些改动**只存在于本地 git 历史里**，没有推送到任何远程仓库，myreader 的 submodule 指针也没有切换。本文档记录接下来要建哪些远程仓库、以及切换 submodule 指向的具体步骤，供你有空时按顺序执行。

## 一、需要新建的远程仓库

| 仓库 | Fork 自 | 用途 | 是否必须 |
|---|---|---|---|
| `poxenstudio/tauri` | `readest/tauri`（推荐）或 `tauri-apps/tauri` | 存放本地 `packages/tauri` 里的 `ohos-merge-eval` 分支（readest 补丁 + 官方鸿蒙支持 + `openharmony-ability` commit 锁定） | 必须 |
| `poxenstudio/wry` | `tauri-apps/wry` | 存放本地 `ops/harmony/vendor/wry` 里打了 `openharmony-ability` 锁定补丁的版本 | 必须 |
| `poxenstudio/tao` | `tauri-apps/tao` | 同上，存放 `ops/harmony/vendor/tao` 的锁定补丁版本 | 必须 |
| `poxenstudio/tauri-plugins-workspace` | `readest/tauri-plugins-workspace`（`packages/tauri-plugins`） | 存放 `packages/tauri-plugins` 里的 `ohos-fs-support` 分支（给 `tauri-plugin-fs` 加了鸿蒙支持，见可行性评估文档「阶段三实施记录」） | **现在就需要**（阶段三已经用到了，之前写"阶段三再说"已经过时） |

为什么必须建这三个（而不是继续用本地路径）：`packages/tauri` 当前的 `[patch.crates-io]` 里 `wry`/`tao` 写的是本地路径 `ops/harmony/vendor/wry`/`vendor/tao`，这两个目录本身在 `.gitignore` 里被排除、不受版本控制——只要换一台机器、或者这两个目录被清理，构建就会失效。改成指向真实 fork 的 git commit 之后才是可以长期依赖、可以分享给其他人的状态。

## 二、创建 fork 并推送本地分支

以下命令假设你已经用 `gh` CLI 登录，或者你也可以直接在 GitHub 网页上点 "Fork" 按钮，效果一样。

### 1. `poxenstudio/tauri`

```powershell
# 网页 Fork readest/tauri 到 poxenstudio 账号下，或用 gh：
gh repo fork readest/tauri --org poxenstudio --clone=false

cd packages/tauri
git remote add poxenstudio ssh://git@192.168.31.102:8222/POXEN/tauri.git
git push poxenstudio ohos-merge-eval:ohos-merge-eval
```

### 2. `poxenstudio/wry`

```powershell
gh repo fork tauri-apps/wry --org poxenstudio --clone=false

cd ops/harmony/vendor/wry
git remote add poxenstudio ssh://git@192.168.31.102:8222/POXEN/wry.git
git push poxenstudio HEAD:feat/open-harmony-ohos-ability-pin
```

### 3. `poxenstudio/tao`

```powershell
gh repo fork tauri-apps/tao --org poxenstudio --clone=false

cd ops/harmony/vendor/tao
git remote add poxenstudio ssh://git@192.168.31.102:8222/POXEN/tao.git
git push poxenstudio HEAD:feat/open-harmony-ohos-ability-pin
```

### 4. `poxenstudio/tauri-plugins-workspace`（阶段三新增，给 `fs` 加了鸿蒙支持）

```powershell
gh repo fork readest/tauri-plugins-workspace --org poxenstudio --clone=false

cd packages/tauri-plugins
git remote add poxenstudio ssh://git@192.168.31.102:8222/POXEN/tauri-plugins-workspace.git
git push poxenstudio ohos-fs-support:ohos-fs-support
```

推送完成后，记下四个仓库里实际的 commit hash（`git rev-parse HEAD`），下一步要用。

## 三、把 `packages/tauri` 的补丁从本地路径改成指向 fork

编辑 `packages/tauri/Cargo.toml`，把：

```toml
wry = { path = "../../ops/harmony/vendor/wry" }
tao = { path = "../../ops/harmony/vendor/tao" }
```

改成：

```toml
wry = { git = "ssh://git@192.168.31.102:8222/POXEN/wry.git", rev = "<第二步推送后的 wry commit hash>" }
tao = { git = "ssh://git@192.168.31.102:8222/POXEN/tao.git", rev = "<第二步推送后的 tao commit hash>" }
```

改完在 `packages/tauri` 目录下跑一遍 `cargo update -p wry -p tao`，确认能正常解析，然后提交这个改动到 `ohos-merge-eval` 分支并再推一次：

```powershell
cd packages/tauri
git add Cargo.toml
git commit -m "point wry/tao patches at poxenstudio forks instead of local paths"
git push poxenstudio ohos-merge-eval:ohos-merge-eval
```

## 四、把 myreader 的 submodule 指向新仓库

`packages/tauri` 这个 submodule 目前在 `.gitmodules` 里指向 `readest/tauri.git`。因为 `ohos-merge-eval` 分支现在推的是 `poxenstudio/tauri`，需要把 submodule 的 URL 也改过去：

```powershell
git config -f .gitmodules submodule.packages/tauri.url ssh://git@192.168.31.102:8222/POXEN/tauri.git
git submodule sync packages/tauri

cd packages/tauri
git fetch poxenstudio ohos-merge-eval
git checkout poxenstudio/ohos-merge-eval
cd ../..

git add .gitmodules packages/tauri
git commit -m "packages/tauri: switch to poxenstudio fork with HarmonyOS support merged in"
```

`packages/tauri-plugins` 同理，改成指向 `poxenstudio/tauri-plugins-workspace`：

```powershell
git config -f .gitmodules submodule.packages/tauri-plugins.url ssh://git@192.168.31.102:8222/POXEN/tauri-plugins-workspace.git
git submodule sync packages/tauri-plugins

cd packages/tauri-plugins
git fetch poxenstudio ohos-fs-support
git checkout poxenstudio/ohos-fs-support
cd ..

git add .gitmodules packages/tauri-plugins
git commit -m "packages/tauri-plugins: switch to poxenstudio fork with OHOS fs support"
```

**这一步之前务必确认**：`app/src-tauri` 现有的 Android/iOS/桌面构建在切换后仍然正常——`ohos-merge-eval` 分支比 readest 当前 pin 的 commit新了不少（合并进了 tauri-apps `dev` 分支 2026-07-11 到之后的一堆改动），理论上兼容，但没有实际跑过 myreader 自己的构建验证过，建议切换后在本地把 Android/iOS/桌面各打一次包确认没有回归，再推送到 `dev/harmony` 分支。`packages/tauri-plugins` 那边的改动只加了一个新文件（`ohos.rs`），风险低很多。

## 五、验证清单

- [x] `poxenstudio/tauri`、`poxenstudio/wry`、`poxenstudio/tao` 三个仓库已创建，分支已推送（`tauri`: `ohos-merge-eval`；`wry`/`tao`: `feat/open-harmony-ohos-ability-pin`）
- [x] `packages/tauri/Cargo.toml` 的 `wry`/`tao` patch 改成指向 `poxenstudio` fork 的 git rev，不再是本地路径
- [x] `.gitmodules` 里 `packages/tauri` 的 URL 改成 `poxenstudio/tauri.git`（自建 Gitea 服务器地址）
- [x] 重新跑一遍 `ops/harmony/hello-world` 的 `ohos build`，确认切换到远程 fork 后依然能产出 `.hap`（不再依赖 `ops/harmony/vendor/`）——已验证，`BUILD SUCCESSFUL`
- [x] 桌面端 `cargo check` + 完整 debug 构建（含链接）已验证通过
- [ ] Android / iOS 各打一次包，确认切换 `packages/tauri` 指向后没有引入回归——**还没做**，需要各自的完整工具链（iOS 需要 macOS + Xcode，本机没有）
- [x] 确认没有把 `myreader-release-key.jks` 之类的敏感文件带进任何一次提交
- [ ] `poxenstudio/tauri-plugins-workspace` 仓库已创建，`ohos-fs-support` 分支已推送——**还没做**，`packages/tauri-plugins` 目前只在本地新分支上，没推送到任何远程
- [ ] `.gitmodules` 里 `packages/tauri-plugins` 的 URL 改成 `poxenstudio/tauri-plugins-workspace.git`——**还没做**

### 遇到的一个坑：本地未提交的修复不会被 `git push HEAD` 带上去

推 `wry`/`tao` 到 `poxenstudio` fork 时第一次踩了个坑：`openharmony-ability` 的 commit 锁定补丁虽然已经写进了 `ops/harmony/vendor/wry`、`vendor/tao` 的 `Cargo.toml` 文件，但**只是工作区改动，没有 `git commit`**——`git push poxenstudio HEAD:...` 推的是上一个已提交的 commit，不包含这个修复，导致 `packages/tauri` 指向 fork 后又重新触发了同一个 `openharmony-ability` 断裂问题（`wry` 依赖 `webview` feature，但被 pin 的默认分支已经在重构里删掉了这个 feature）。教训：**改完 `ops/harmony/vendor/` 里的文件后，推到远程 fork 之前一定要先 `git status` 确认改动已经提交**，这两个目录容易被当成"临时草稿"而忘记提交。

### 遇到的另一个坑：cargo 内置 git 客户端连不上自建 Gitea

`cargo update`/`cargo build` 在解析 `wry`/`tao` 的 git 依赖时报 `Unable to exchange encryption keys`——cargo 内置的 libgit2/libssh2 不支持这台 Gitea 服务器用的 SSH 密钥交换算法，但系统自带的 `git`/`ssh` 命令能正常连接（`git push` 已经用它成功过）。解决方法是在项目根目录加了 `.cargo/config.toml`：

```toml
[net]
git-fetch-with-cli = true
```

这会让 cargo 拉取 git 依赖时改用系统的 `git` 命令而不是内置库，是官方文档推荐的标准解法，不是本项目特有的 hack。
