// Applies the patches that `tauri android init` does not know about to the
// generated Android project (src-tauri/gen/android is gitignored, so every
// fresh init overwrites them).
//
// Why this exists:
// - tauri-plugin-native-bridge has foss/googleplay `store` product flavors;
//   without a resolution strategy Gradle cannot pick a variant.
// - `tauri android init` sets usesCleartextTraffic = "false" for release
//   (only debug overrides it). That blocks every plain-HTTP request: the
//   self-hosted MyDict/LAN servers used by this app, and the 127.0.0.1
//   audiobook streaming server added in this PR. The app only talks to
//   servers the user configured, so release keeps cleartext enabled.
//
// Run after `tauri android init`:
//   pnpm android:prepare
// Or use `pnpm android:init` / `pnpm android:build`, which do both steps.
//
// CI (release.yml / build-android-apik.yml) calls this instead of keeping its
// own copies of the sed patches, so the three build entry points cannot drift.

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function patchAndroidProject(androidDir: string): void {
  const gradleFilePath = path.join(androidDir, 'app', 'build.gradle.kts');
  let gradleContent = fs.readFileSync(gradleFilePath, 'utf8');

  if (!gradleContent.includes('missingDimensionStrategy')) {
    console.error(`Wiring foss/googleplay store dimension strategy into ${gradleFilePath}`);
    gradleContent = gradleContent.replace(
      /(defaultConfig \{\r?\n)/,
      '$1        missingDimensionStrategy("store", "foss", "googleplay")\n',
    );
  }

  if (gradleContent.includes('manifestPlaceholders["usesCleartextTraffic"] = "false"')) {
    console.error('Enabling cleartext traffic for release (LAN servers + audiobook loopback)');
    gradleContent = gradleContent.replace(
      'manifestPlaceholders["usesCleartextTraffic"] = "false"',
      'manifestPlaceholders["usesCleartextTraffic"] = "true"',
    );
  }

  fs.writeFileSync(gradleFilePath, gradleContent);
}

function main(): void {
  const repoRoot = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();
  const androidDir = path.join(repoRoot, 'app', 'src-tauri', 'gen', 'android');
  if (!fs.existsSync(androidDir)) {
    console.error(
      `${androidDir} not found — run \`pnpm tauri android init\` first (or use \`pnpm android:init\`).`,
    );
    process.exit(1);
  }
  patchAndroidProject(androidDir);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
