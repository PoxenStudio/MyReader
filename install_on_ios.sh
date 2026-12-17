#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
BUILD_DIR="$ROOT_DIR/app/src-tauri/gen/apple/build"
DEFAULT_IPA="$BUILD_DIR/arm64/MyReader.ipa"
IPA="${1:-$DEFAULT_IPA}"

if [[ ! -f "$IPA" ]]; then
  IPA="$(find "$BUILD_DIR" -type f -name '*.ipa' -print0 2>/dev/null | xargs -0 ls -t 2>/dev/null | head -n1 || true)"
fi

if [[ -z "${IPA:-}" || ! -f "$IPA" ]]; then
  echo "未找到 IPA 包，请先构建或传入 IPA 路径" >&2
  exit 1
fi

command -v xcrun >/dev/null 2>&1 || { echo "未找到 xcrun，请在 macOS 上运行" >&2; exit 1; }

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

DEVICES_JSON="$TMP_DIR/devices.json"
xcrun devicectl list devices --json-output "$DEVICES_JSON" >/dev/null

DEVICE_INFO="$(
  IOS_DEVICE="${IOS_DEVICE:-}" python3 - "$DEVICES_JSON" <<'PY'
import json
import os
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    devices = json.load(f).get("result", {}).get("devices", [])

wanted = os.environ.get("IOS_DEVICE", "").strip().lower()
candidates = []
for dev in devices:
    conn = dev.get("connectionProperties", {})
    props = dev.get("deviceProperties", {})
    hw = dev.get("hardwareProperties", {})
    if hw.get("platform") != "iOS" or hw.get("reality") != "physical":
        continue
    if conn.get("pairingState") != "paired" or props.get("bootState") != "booted":
        continue
    fields = [
        dev.get("identifier", ""),
        hw.get("udid", ""),
        hw.get("serialNumber", ""),
        props.get("name", ""),
    ]
    if wanted and wanted not in [x.lower() for x in fields]:
        continue
    if props.get("developerModeStatus") != "enabled":
        print(f"设备 {props.get('name')} 未开启开发者模式", file=sys.stderr)
        sys.exit(1)
    candidates.append(dev)

if not candidates:
    hint = "未找到已连接并信任的 iOS 设备" if not wanted else f"未找到匹配 IOS_DEVICE={wanted} 的 iOS 设备"
    print(hint, file=sys.stderr)
    sys.exit(1)

if len(candidates) > 1:
    print("检测到多台设备，请通过 IOS_DEVICE=<名称|UDID|Identifier> 指定：", file=sys.stderr)
    for dev in candidates:
        props = dev.get("deviceProperties", {})
        hw = dev.get("hardwareProperties", {})
        print(f"  {props.get('name')}  {dev.get('identifier')}  {hw.get('udid')}", file=sys.stderr)
    sys.exit(1)

dev = candidates[0]
print(f"{dev.get('identifier')}\t{dev.get('deviceProperties', {}).get('name', '')}")
PY
)"
DEVICE_ID="${DEVICE_INFO%%$'\t'*}"
DEVICE_NAME="${DEVICE_INFO#*$'\t'}"

unzip -q -o "$IPA" -d "$TMP_DIR/ipa"
APP_PATH="$(find "$TMP_DIR/ipa/Payload" -maxdepth 1 -type d -name '*.app' | head -n1)"
if [[ -z "$APP_PATH" ]]; then
  echo "IPA 中未找到 .app 目录: $IPA" >&2
  exit 1
fi

echo "正在安装 $(basename "$IPA") 到 ${DEVICE_NAME:-$DEVICE_ID} ..."
xcrun devicectl device install app --device "$DEVICE_ID" "$APP_PATH"
