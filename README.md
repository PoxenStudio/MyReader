# MyReader: My Reader for MyBooks
[![GitHub License](https://img.shields.io/github/license/poxenstudio/myreader)](https://github.com/poxenstudio/myreader/blob/main/LICENSE)
![GitHub stars](https://img.shields.io/github/stars/PoxenStudio/myreader.svg?logo=github)
![GitHub commit activity](https://img.shields.io/github/commit-activity/w/PoxenStudio/myreader?logo=github)

<p align="center">
  <img src="document/logo.png" alt="logo" />
</p>

## Introduction
当前项目是基于[Readest](https://github.com/readest/readest)实现的个人书库[MyBooks](https://github.com/PoxenStudio/mybooks)阅读客户端，不是MyBooks的管理工具，只提供用户登录、个人账号管理及多种形式的搜索及查询功能、从MyBooks中下载并阅读的功能、将阅读数据同步到MyBooks等功能。

<p align="center">
  <img src="document/main_ui.jpg" alt="MyReader Desktop"></a>
</p>

Android UI

<p align="center">
  <img src="document/android_mainui.jpeg" alt="MyReader Mobile"></a>
</p>

文档[MyReader API](document/MyBooks_WebAPI.md)中为MyBooks的API定义。


主要变更包括：
1. 实现MyBooks账户的登录与注销功能。
2. 在UI首页增加MyBooks提供的不同方式的书籍分类，包括分类、标签、作者、出版社、语言、系列和评分等。
  通过UI左侧增加导航菜单实现分类导航，然后调用MyBooks的接口展示所使用的分类列表和书籍列表。
3. 增加对MyBooks书籍的下载及阅读支持。 书籍信息分为本地和云端两类, 但不需要做自动同步的操作。之前的多云端同步的功能需要禁用，只做为MyBooks中书籍下载和本地阅读的功能。
4. Library中的搜索区分当前书架为本地图书时即搜索本地图书，其它情况则为使用MyBooks的搜索接口进行搜索，并使用书架展示。
5. 支持将阅读数据同步到MyBooks。
6. 支持MathML及Latex公式显示。
7. 支持自建英汉词典、汉字词典等，以及百度百科词典。支持连接自己部署的MyDict服务提供的词典。

注意：连接MyBooks服务不需要配置WebDAV同步数据，而是使用自定义协议自动同步阅读数据。

## 词典与翻译

<p align="center">
  <img src="document/dict_manager.png" alt="MyBooks"></a>
</p>

其中MyBooks词典是我们基于我们自研的[MyDict](https://github.com/poxenstudio/mydict)服务搭建，内置英汉词典、汉语词典及古地名词典。

看原著时遇到字词可以查：
<p align="center">
  <img src="document/dict_mybooks.png" alt="MyBooks"></a>
</p>

也有百度百科可查:
<p align="center">
  <img src="document/dict_baidu_baike.png" alt="Baike"></a>
</p>

看英文时查词：
<p align="center">
  <img src="document/dict_english.png" alt="English Dictionary"></a>
</p>

也可以选中进行翻译:
<p align="center">
  <img src="document/translation.png" alt="Translation"></a>
</p>

觉得词典不满意，可以自己部署MyDict服务，在词典中添加即可:
<p align="center">
  <img src="document/dict_add.png" alt="Add dict"></a>
</p>


## 安装运行
在Release中下载对应平台的安装包进行安装。所有安装包都没有进行签名，macOS下需要下载后对下载的dmg执行如下命令:
```
sudo xattr -rd com.apple.quarantine MyReader-<xxxxxxxxxxx>.dmg
```

## 书库目录及日志目录

MyReader 会在应用私有数据目录下维护本地书库文件（`MyReader/Books`）和运行日志，不同系统下的具体路径如下（`<AppId>` 固定为 `com.poxenstudio.myreader`）：

| 系统 | 书库目录 | 日志目录 |
| --- | --- | --- |
| Windows | `%APPDATA%\<AppId>\MyReader\Books` | `%LOCALAPPDATA%\<AppId>\logs` |
| macOS | `~/Library/Application Support/<AppId>/MyReader/Books` | `~/Library/Logs/<AppId>` |
| Linux | `~/.local/share/<AppId>/MyReader/Books`（或 `$XDG_DATA_HOME/<AppId>/MyReader/Books`） | `~/.local/share/<AppId>/logs`（或 `$XDG_DATA_HOME/<AppId>/logs`） |
| Android | `/data/user/0/<AppId>/MyReader/Books` | `/data/user/0/<AppId>/logs`（私有，权威日志） |
| iOS | `<App 沙盒目录>/Library/Application Support/<AppId>/MyReader/Books` | `<App 沙盒目录>/Library/Application Support/<AppId>/logs` |

说明：
- Windows/macOS/Linux 桌面端可在设置中配置"自定义根目录"，配置后书库与日志目录会分别改为 `<自定义目录>/MyReader/Books` 与 `<自定义目录>/Log`。
- Android、iOS 下书库和日志都位于应用沙盒内的私有存储，属于应用私有数据，普通文件管理器 / Files App 无法直接访问；iOS 的沙盒目录路径会随应用重新安装变化，不是固定路径。
- Android 下，应用启动时会探测系统下载目录下的 `Download/MyReader/Logs` 是否可写：若已授予"所有文件访问权限"（设置中"锁屏封面"等功能会触发该授权请求），日志会在本次运行期间直接写入该目录，方便直接在"下载"应用或文件管理器中查看和取用，不再经过私有目录中转；未授权该权限时不受影响，日志仍正常写入私有目录。该判断只在启动时进行一次，运行期间更改权限需要重启应用才会生效。

## NAS远程登录
桌面版本的MyReader支持在应用里像是在浏览器一样直接进行NAS远程登录并使用MyBooks服务，目前支持飞牛和极空间NAS系统。

先在设置-集中开启NAS设备支持，输入远程登录地址。以后在登录时就可以在服务器地址后面看到一个新的ICON, 用于远程登录NAS以获取访问授权。
[![](document/video_screen.jpg)](https://player.bilibili.com/player.html?aid=117052924888982&bvid=BV1omub6KEKB&cid=40678719845&p=1)
## Development

请按照以下步骤克隆并构建项目。

### 1. 克隆仓库

```bash
git clone https://github.com/poxenstudio/myreader.git
cd myreader
```

### 2. 安装依赖

```bash
# 代码更新后可能需要重新运行此命令
git submodule update --init --recursive
# 如果submodule目录为空，可以增加参数重试: --force --checkout
pnpm install
# 将 vendor 库复制到 public 目录
pnpm --filter @poxenstudio/myreader setup-vendors
```

`app/public/vendor/` 是由上面命令生成的（不入库）。**每次 `git submodule update` 带来 foliate-js 更新后，都要重新运行一次 `setup-vendors`**，否则 public 里仍是旧版 pdfjs，构建会报类型错误：

```
./public/vendor/pdfjs/pdf.min.mjs
Type error: Declaration emit for this file requires using private name 'BaseException'.
```

`setup-pdfjs`、`setup-vendors` 等脚本定义在 `app/package.json` 中，在仓库根目录直接运行 `pnpm setup-pdfjs` 会报"不是内部或外部命令"。请使用 `--filter`，或先进入 `app` 目录：

```bash
pnpm --filter @poxenstudio/myreader setup-pdfjs
# 或
cd app && pnpm setup-pdfjs
```

GitHub Actions 与 Docker 构建每次都会在检出后重新运行 `setup-vendors`，不受影响。

### 3. 验证依赖安装

运行以下命令确认所有依赖已正确安装：

```bash
pnpm tauri info
```

此命令将显示已安装的 Tauri 依赖和平台配置信息。输出可能因操作系统和环境配置不同而有所差异，请查看针对您平台的输出以发现潜在问题。

对于 Windows 目标平台，必须安装 "Visual Studio 2022 生成工具"（或更高版本）及 "使用 C++ 的桌面开发" 工作负载。对于 Windows ARM64 目标平台，必须安装 "VS 2022 C++ ARM64 生成工具" 和 "C++ Clang Compiler for Windows" 组件。同时确保 `clang` 可在 PATH 中找到，例如通过将 `C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\Llvm\x64\bin` 添加到环境变量 `Path` 中。

### 4. 开发模式构建

```bash
# 启动 Tauri 应用开发
pnpm tauri dev
# 或启动 Web 应用开发
pnpm dev-web
# 使用 OpenNext 构建预览 Web 应用
pnpm preview
```

Android:

```bash
# 初始化 Android 环境（运行一次），需要提前安装Android开发环境，Windows上需要打开发者模式
rm app/src-tauri/gen/android
pnpm tauri android init
# app/src-tauri/gen/android 整个目录被 .gitignore 排除，不会被 git 追踪，
# 所以每次 init 都会重新生成一份不带下面这行补丁的 build.gradle.kts。
# tauri-plugin-native-bridge 声明了 foss/googleplay 两个 store 维度的 flavor，
# 缺这一行 Gradle 会因为无法在两者间选择而构建失败，每次 init 后都要重新执行：
sed -i '/defaultConfig {/a\        missingDimensionStrategy("store", "foss", "googleplay")' app/src-tauri/gen/android/app/build.gradle.kts
pnpm tauri icon ../data/icons/myreader-book.png

pnpm tauri android dev
# 或在真机上开发
pnpm tauri android dev --host <development pc ip>
```

```bash
# 构建APK
cd app
# 打包全架构包(universal)
pnpm tauri android build
# 只打包aarch64的包
pnpm tauri android build -t aarch64
# 打出签名的apk包
# 定义环境变量ANDROID_KEY_PASSWORD及ANDROID_KEY_FILE(jks文件路径)
pnpm build-android-signed -t aarch64
```

iOS:

```bash
# 设置 iOS 环境（运行一次）
pnpm tauri ios init
pnpm tauri icon ../data/icons/myreader-book.png

pnpm tauri ios dev
# 或在真机上开发
pnpm tauri ios dev --host
```

OpenHarmony / HarmonyOS（实验性，详见 `document/HarmonyOS_适配可行性评估.md`）:

官方 `tauri-cli` 不含 `ohos` 子命令，需要用仓库内 `packages/tauri`（已合并上游 `feat/open-harmony`）自行编译 CLI，因此下面的命令都用 `cargo-tauri` 而不是 `pnpm tauri`。

**环境准备（一次性）**

1. 安装 [DevEco Studio](https://developer.huawei.com/consumer/cn/deveco-studio/)（自带 SDK、`hvigorw`、`ohpm`、`hdc`、模拟器），并用华为账号登录。安装路径**不要含空格**：`ohrs` 拼接 `CFLAGS` 时不加引号，`Program Files` 这类路径会让 `ring` 等 C 依赖编译失败。已装在含空格的路径时，建立目录联接：`New-Item -ItemType Junction -Path D:\DevEcoStudio -Target "D:\Program Files\Huawei\DevEco Studio"`（PowerShell），下文以 `D:\DevEcoStudio` 为例。
2. 安装 Rust 目标、`ohrs`，并编译带 `ohos` 子命令的 CLI：

```bash
rustup target add aarch64-unknown-linux-ohos x86_64-unknown-linux-ohos
cargo install ohrs
cd packages/tauri && cargo build --release -p tauri-cli   # 产物: packages/tauri/target/release/cargo-tauri(.exe)
```

3. 设置环境变量。每个新的 PowerShell 窗口都要执行一次（`cargo-tauri` 不是全局安装的，不执行会提示“无法识别 cargo-tauri”）：

```powershell
. .\ops\harmony\env.ps1        # DevEco 装在别处时: -DevEco "E:\DevEcoStudio"
```

该脚本设置 `OHOS_HOME`、`DEV_ECO_STUDIO_INSTALL_PATH`、`JAVA_HOME`，并把 `hvigorw`/`ohpm`/`hdc`/`cargo-tauri` 所在目录加入 PATH（hvigor 构建中会回调 `cargo tauri ohos ...`，所以 `cargo-tauri` 必须在 PATH 中）。`ops/harmony/setup-env.ps1` 可检查工具链是否齐全。

4. 仓库根目录 `.cargo/config.toml` 已设置 `git-fetch-with-cli`。

**初始化与补丁（`gen/ohos` 被 .gitignore 排除，每次 init 后都要重做）**

```bash
cd app
cargo-tauri ohos init
cargo-tauri ohos build --debug -t x86_64   # 第一次构建，用来让 ohpm 下载 @ohos-rs/ability
cd ..
python ops/harmony/post-init.py             # 补丁：WebView 开启 DOM storage、返回键、应用图标
```

签名（一次性）：用 DevEco Studio 的 **File → Open** 打开 `app/src-tauri/gen/ohos`，在 **Project Structure → Signing Configs** 勾选 *Automatically generate signature*（或直接点 Run 让 IDE 修复）。调试签名档案与包名 `com.poxen.myreaderohos`（见 `app/src-tauri/tauri.ohos.conf.json`，仅鸿蒙使用）绑定，生成后会写入 `gen/ohos/build-profile.json5`，之后可全部走命令行。

**构建与安装**

```bash
cd app
# 模拟器是 x86_64，真机是 arm64（aarch64）
cargo-tauri ohos build --debug -t x86_64
cargo-tauri ohos build --debug -t aarch64
# 产物: app/src-tauri/gen/ohos/entry/build/default/outputs/default/entry-default-signed.hap
```

```bash
# 启动模拟器并安装运行（hdc 在 $OHOS_HOME/toolchains，模拟器在 DevEco Studio/tools/emulator）
Emulator.exe -start "Mate X7"
hdc list targets
hdc install entry-default-signed.hap
hdc shell "aa start -a EntryAbility -b com.poxen.myreaderohos"
```

注意事项：

- 必须在 `app/` 目录执行 `cargo-tauri`（在 `app/src-tauri` 下会误用插件目录里的 `package.json` 构建前端）。
- 需要修改 `Cargo.toml` 中 fork 的依赖后，先删除根目录 `Cargo.lock` 再构建。
- 模拟器锁屏时 `aa start` 会失败，先 `hdc shell "power-shell wakeup"` 并上滑解锁。
- 目前未实现的功能：文件选择/导入对话框、后台朗读、原生桥接（`native-bridge`）、应用内更新；这些调用会返回 “Unsupported platform”。
- 调试 WebView：`hdc fport tcp:9333 localabstract:webview_devtools_remote_<pid>` 后即可用 Chrome DevTools 协议连接。

在桌面系统上， `pnpm tauri dev` 会把应用数据放到仓库 `workspace` 目录下。
可以使用以下命令在开发模式下指定应用数据目录：
```bash
MYREADER_DEV_DATA_DIR=/tmp/myreader-dev pnpm tauri dev
MYREADER_DEV_DATA_DIR=tmp-dev pnpm tauri dev
```

### 5. 生产环境构建

```bash
pnpm tauri build
pnpm tauri android build
pnpm tauri ios build
# OpenHarmony 见上文（在 app/ 下执行 cargo-tauri ohos build）
# 生成未签名的 ipa（个人开发团队不支持 Associated Domains，签名会失败）
pnpm tauri ios build --no-sign
```

> **注意（本地 Xcode 26.5+）：** 链接时 `$(TOOLCHAIN_DIR)` 可能被解析为 Metal 工具链，找不到 Swift 兼容库，会报 `Undefined symbols: __swift_FORCE_LOAD_$_swiftCompatibility56` 或 `library 'swiftCompatibility56' not found`。在仓库根目录运行 `./patch_ios_swift_compat.sh` 即可自动修改（可重复运行）。脚本做的是：在 `app/src-tauri/gen/apple/project.yml` 的 `MyReader_iOS` → `settings.base` 中加入：
>
> ```yaml
> OTHER_LDFLAGS: $(inherited) -L$(DT_TOOLCHAIN_DIR)/usr/lib/swift/$(PLATFORM_NAME) -lswiftCompatibility56
> ```
>
> 并在 `MyReader.xcodeproj/project.pbxproj` 的 debug、release 两个 target 配置中同样加入 `OTHER_LDFLAGS = ("$(inherited)", "-L$(DT_TOOLCHAIN_DIR)/usr/lib/swift/$(PLATFORM_NAME)", "-lswiftCompatibility56");`（或在 Xcode 的 Build Settings → Other Linker Flags 中添加）。`gen` 目录不入库，每次 `pnpm tauri ios init` 后都要重新运行脚本；CI 不受影响。

### 6. 使用 Nix 设置开发环境

如果已安装 Nix，可以利用 flake 进入包含所有必要依赖的开发 shell：

```bash
nix develop ./ops  # 进入 Web 应用开发 shell
nix develop ./ops#ios # 进入 iOS 应用开发 shell
nix develop ./ops#android # 进入 Android 应用开发 shell
```
