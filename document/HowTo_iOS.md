# iOS 构建与真机安装说明

本文记录 MyReader 在 macOS 上生成 iOS 图标、构建 IPA 以及安装到真机（iPad/iPhone）的流程。命令默认在仓库根目录执行，涉及 `pnpm` 脚本时先进入 `app/` 目录。

## 1. 环境准备

- macOS + Xcode（当前使用 Xcode 26.5），并已登录 Apple 账号（Xcode → Settings → Accounts）
- xcodegen、CocoaPods：

```bash
brew install xcodegen cocoapods
```

- Rust iOS 编译目标：

```bash
rustup target add aarch64-apple-ios
```

- 真机安装工具（可选）：`brew install ideviceinstaller`。当前 Xcode 自带的 `xcrun devicectl` 也能完成安装，见第 5 节。

## 2. 初始化 iOS 工程

`app/src-tauri/gen/` 不入库，首次构建或重新生成工程时需要先初始化：

```bash
cd app
pnpm tauri ios init
```

如果本机 Xcode 为 26.5 及以上，初始化后执行一次 Swift 兼容补丁，否则链接阶段会报 `swiftCompatibility56` 相关错误：

```bash
cd ..
./patch_ios_swift_compat.sh
```

> `gen/` 目录不会提交到仓库，每次重新 `ios init` 后都要再跑一次补丁脚本。

## 3. 生成图标

图标源文件放在 `data/icons/`，由 `data/icons/icon-manifest.json` 统一描述：

```json
{
  "default": "logo.png",
  "bg_color": "#FFFFFF",
  "android_bg": "myreader-book-bg.png",
  "android_fg": "myreader-book-fg.png"
}
```

- `default`：主图标源图（方形 PNG 或 SVG）
- `bg_color`：iOS 图标的底色，同时会覆盖 `--ios-color`
- `android_bg` / `android_fg`：Android 自适应图标的前景与背景

在 `app/` 目录下执行：

```bash
pnpm tauri icon ../data/icons/icon-manifest.json
```

该命令会一次生成所有平台图标：

- iOS：写入 `src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset/`（全部尺寸的 `AppIcon-*.png` 和 `Contents.json`），需要先完成第 2 节的初始化
- 桌面端：`src-tauri/icons/` 下的 png/icns/ico
- Android：`src-tauri/icons/android/`

替换图标时只改 `data/icons/` 下的源图和 manifest，然后重新执行上面的命令即可，不要手工编辑 `AppIcon.appiconset`。

## 4. 构建 IPA

### 4.1 开发签名构建（用于真机安装）

```bash
cd app
pnpm tauri ios build --export-method debugging
```

构建流程会先执行 `pnpm build && pnpm upload-sourcemaps` 生成 `out/` 前端产物，再调用 Xcode 编译 Rust 静态库并归档，最终导出 IPA：

```
app/src-tauri/gen/apple/build/arm64/MyReader.ipa
```

说明：

- 签名使用 `src-tauri/tauri.conf.json` 中配置的开发团队（`MHNRDP49V2`，个人开发团队）和 Xcode 自动签名。
- 个人开发团队不支持 Associated Domains 能力，而 `gen/apple/MyReader_iOS/MyReader_iOS.entitlements` 中带有 `com.apple.developer.associated-domains`，直接构建会在签名阶段报错：

  ```
  Personal development teams do not support the Associated Domains capability
  ```

  本机调试时临时把该 entitlements 文件清空为空的 `<dict/>`，构建完成后再恢复原文件（不要提交这次临时改动）：

  ```bash
  cd app/src-tauri/gen/apple/MyReader_iOS
  cp MyReader_iOS.entitlements /tmp/MyReader_iOS.entitlements.bak
  cat > MyReader_iOS.entitlements <<'EOF'
  <?xml version="1.0" encoding="UTF-8"?>
  <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
  <plist version="1.0">
  <dict>
  </dict>
  </plist>
  EOF
  # 构建完成后恢复
  cp /tmp/MyReader_iOS.entitlements.bak MyReader_iOS.entitlements
  ```

- 免费个人团队的描述文件有效期为 7 天，过期后需要重新构建安装。

### 4.2 其他构建命令

```bash
# 构建并安装到已连接设备（使用 ideviceinstaller）
pnpm dev-ios

# 使用 .env.ios-appstore-dev.local 中的环境变量构建（该文件不在仓库中，需要自行准备）
pnpm build-ios

# App Store Connect 导出
pnpm build-ios-appstore

# 无签名 IPA（CI 使用，生成后由使用者自行签名）
pnpm tauri ios build --no-sign
```

## 5. 安装到真机

以下步骤以 iPad（iPad7,3，iOS 17.7.10）为例，iPhone 相同。

### 5.1 设备准备

1. 用数据线连接 Mac，解锁设备，在弹窗中选择“信任此电脑”。
2. 在设备上开启开发者模式：设置 → 隐私与安全性 → 开发者模式，开启后重启设备。
3. 确认设备已被识别：

```bash
xcrun devicectl list devices
xcrun xcdevice list | grep -i ipad
```

`devicectl` 输出中的 `Identifier` 用于 `devicectl` 命令，`xcrun devicectl device info details --device <Identifier>` 可查看 `udid`（40 位十六进制，用于 `xcodebuild`、`ideviceinstaller` 和描述文件）。

### 5.2 与 CoreDevice 配对

Xcode 26 安装真机应用需要先完成 CoreDevice 配对。`xcrun devicectl list devices` 若显示未配对（`unpaired`），执行：

```bash
xcrun devicectl manage pair --device <UDID>
```

命令会等待设备确认，此时解锁 iPad 并在“信任此电脑”弹窗点“信任”、输入锁屏密码。完成后重新查看设备列表，状态应变为 `available (paired)`。

### 5.3 将设备加入描述文件

首次在新设备上安装时，Xcode 自动签名生成的描述文件里还没有这台设备的 UDID，直接安装会失败。用指定设备作为 destination 构建一次，触发 Xcode 注册设备并重新生成描述文件：

```bash
cd app/src-tauri/gen/apple
xcodebuild -project MyReader.xcodeproj -scheme MyReader_iOS -configuration release \
  -destination 'platform=iOS,id=<UDID>' -allowProvisioningUpdates build
```

> 这条命令的 `Build Rust Code` 脚本阶段依赖 `tauri` CLI 的本地 RPC，单独执行 `xcodebuild` 时会在该阶段报错退出，但此时设备注册和描述文件更新已经完成。确认方法：查看 `~/Library/Developer/Xcode/UserData/Provisioning Profiles/` 下最新生成的 `.mobileprovision`，其 `ProvisionedDevices` 应包含该设备 UDID：

```bash
for f in ~/Library/Developer/Xcode/UserData/Provisioning\ Profiles/*.mobileprovision; do
  security cms -D -i "$f" 2>/dev/null | plutil -p - | grep -A5 ProvisionedDevices
done
```

确认描述文件包含设备后，回到 `app/` 重新执行 4.1 节的 `pnpm tauri ios build --export-method debugging`，新导出的 IPA 就会带上该设备。

### 5.4 安装 IPA

设备已连接并信任后，在仓库根目录执行脚本即可安装最新的 IPA（默认使用 `app/src-tauri/gen/apple/build/arm64/MyReader.ipa`，不存在时取 `build/` 下最新的 `.ipa`）：

```bash
./install_on_ios.sh
./install_on_ios.sh path/to/MyReader.ipa
IOS_DEVICE=<设备名称|UDID|Identifier> ./install_on_ios.sh
```

脚本内部完成设备查找、解压 IPA 和调用 `devicectl` 安装。也可以手动执行以下命令，先解压 IPA 得到 `.app`，再用 `devicectl` 安装（`--device` 使用 `devicectl list devices` 中的 `Identifier`）：

```bash
rm -rf /tmp/ipa-check && mkdir -p /tmp/ipa-check
unzip -q app/src-tauri/gen/apple/build/arm64/MyReader.ipa -d /tmp/ipa-check
xcrun devicectl device install app --device <Identifier> /tmp/ipa-check/Payload/MyReader.app
```

成功时输出：

```
App installed:
• bundleID: com.poxenstudio.myreader
```

也可以用 `ideviceinstaller` 直接安装 IPA（部分环境升级 libimobiledevice 后会出现 `No device found with udid`，此时改用上面的 `devicectl`）：

```bash
ideviceinstaller -u <UDID> install app/src-tauri/gen/apple/build/arm64/MyReader.ipa
```

### 5.5 首次启动

开发签名的应用首次打开会被系统拦截，提示未受信任的开发者。在 iPad 上进入 **设置 → 通用 → VPN 与设备管理**，找到 `Apple Development: <你的 Apple ID>` 并点击“信任”，之后即可正常打开 MyReader。

## 6. 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 签名报错 `Personal development teams ... do not support the Associated Domains capability` | 见 4.1 节，临时清空 `MyReader_iOS.entitlements` 后再构建，构建后恢复 |
| 安装报错 `ApplicationVerificationFailed` 或描述文件不匹配 | 描述文件中没有当前设备 UDID，按 5.3 节注册设备后重新构建 |
| `devicectl` 提示 `The device must be paired before it can be connected` | 按 5.2 节完成 CoreDevice 配对，确认 iPad 已解锁并点了“信任” |
| 链接报 `swiftCompatibility56` 未定义 | 执行 `./patch_ios_swift_compat.sh` 后重新构建 |
| 应用打开时被系统拒绝（`profile has not been explicitly trusted`） | 按 5.5 节在设备设置中信任开发者证书 |
| 应用使用 7 天后无法打开 | 免费个人团队签名描述文件过期，重新执行 4.1 节构建并安装 |
