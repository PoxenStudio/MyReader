#!/usr/bin/env bash
# Xcode 26.5+: link swiftCompatibility56 from the default toolchain.
# Re-run after every `pnpm tauri ios init` (gen/ is not tracked).
set -euo pipefail

APPLE_DIR="$(cd "$(dirname "$0")" && pwd)/app/src-tauri/gen/apple"
YML="$APPLE_DIR/project.yml"
PBX="$(ls -d "$APPLE_DIR"/*.xcodeproj | head -n1)/project.pbxproj"

[[ -f "$YML" && -f "$PBX" ]] || { echo "iOS project not found, run: pnpm tauri ios init" >&2; exit 1; }

if grep -q 'swiftCompatibility56' "$YML"; then
  echo "project.yml: already patched"
else
  # Insert before ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES with the same indent.
  perl -pi -e 's/^(\s+)(ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES:)/$1OTHER_LDFLAGS: \$(inherited) -L\$(DT_TOOLCHAIN_DIR)\/usr\/lib\/swift\/\$(PLATFORM_NAME) -lswiftCompatibility56\n$1$2/' "$YML"
  echo "project.yml: patched"
fi

if grep -q 'swiftCompatibility56' "$PBX"; then
  echo "project.pbxproj: already patched"
else
  # App target configs are the ones carrying LIBRARY_SEARCH_PATHS[arch=arm64].
  perl -0pi -e 's/(\t+)("LIBRARY_SEARCH_PATHS\[arch=arm64\]")/$1OTHER_LDFLAGS = (\n$1\t"\$(inherited)",\n$1\t"-L\$(DT_TOOLCHAIN_DIR)\/usr\/lib\/swift\/\$(PLATFORM_NAME)",\n$1\t"-lswiftCompatibility56",\n$1);\n$1$2/g' "$PBX"
  echo "project.pbxproj: patched ($(grep -c 'swiftCompatibility56' "$PBX") configs)"
fi
