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

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STORE_MARKER = 'missingDimensionStrategy("store"';
const CLEARTEXT_FALSE = 'manifestPlaceholders["usesCleartextTraffic"] = "false"';
const CLEARTEXT_TRUE = 'manifestPlaceholders["usesCleartextTraffic"] = "true"';

export function patchAndroidProject(androidDir: string): void {
  const gradleFilePath = path.join(androidDir, 'app', 'build.gradle.kts');
  let gradleContent: string;
  try {
    gradleContent = fs.readFileSync(gradleFilePath, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${gradleFilePath}: ${(err as Error).message}`);
  }

  if (!gradleContent.includes(STORE_MARKER)) {
    console.error(`Wiring foss/googleplay store dimension strategy into ${gradleFilePath}`);
    gradleContent = gradleContent.replace(
      /(defaultConfig \{\r?\n)/,
      `$1        ${STORE_MARKER}, "foss", "googleplay")\n`,
    );
  }

  if (gradleContent.includes(CLEARTEXT_FALSE)) {
    console.error('Enabling cleartext traffic for release (LAN servers + audiobook loopback)');
    gradleContent = gradleContent.replace(CLEARTEXT_FALSE, CLEARTEXT_TRUE);
  }

  // Fail loudly if the generated template changes shape. A silent no-op here
  // would ship a release APK that cannot reach LAN dictionaries or the
  // loopback audiobook server, which is exactly the regression this script
  // exists to prevent.
  if (!gradleContent.includes(STORE_MARKER)) {
    throw new Error(
      `${gradleFilePath}: failed to inject ${STORE_MARKER}...) — tauri android init template changed`,
    );
  }
  if (!gradleContent.includes(CLEARTEXT_TRUE)) {
    throw new Error(
      `${gradleFilePath}: usesCleartextTraffic is not "true" — tauri android init template changed`,
    );
  }

  try {
    fs.writeFileSync(gradleFilePath, gradleContent);
  } catch (err) {
    throw new Error(`cannot write ${gradleFilePath}: ${(err as Error).message}`);
  }
}

function main(): void {
  // Derive the app root from this script instead of shelling out to git, so
  // source tarballs and non-git checkouts work too.
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const androidDir = path.join(appDir, 'src-tauri', 'gen', 'android');
  if (!fs.existsSync(androidDir)) {
    console.error(
      `${androidDir} not found — run \`pnpm android:init\` first (or \`pnpm tauri android init && pnpm android:prepare\`).`,
    );
    process.exitCode = 1;
    return;
  }
  try {
    patchAndroidProject(androidDir);
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
