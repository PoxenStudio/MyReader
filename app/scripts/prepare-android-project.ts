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
// - Tauri creates each plugin once per process while Android can recreate the
//   activity in the same process (e.g. a system font size change). Replace the
//   generated MainActivity.kt with our tracked template so the native bridge
//   plugin is rebound to the new activity instead of staying on the destroyed
//   one.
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
const MAIN_ACTIVITY_TEMPLATE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'templates',
  'android',
  'MainActivity.kt',
);
const MAIN_ACTIVITY_PACKAGE_PLACEHOLDER = '{{PACKAGE}}';

function findMainActivity(androidDir: string): string {
  const javaDir = path.join(androidDir, 'app', 'src', 'main', 'java');
  const found: string[] = [];

  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      throw new Error(`cannot read ${dir}: ${(err as Error).message}`);
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name === 'MainActivity.kt') {
        found.push(fullPath);
      }
    }
  };

  walk(javaDir);

  if (found.length !== 1) {
    throw new Error(
      `${javaDir}: expected exactly one generated MainActivity.kt, found ${found.length} — tauri android init template changed`,
    );
  }
  return found[0]!;
}

function patchMainActivity(androidDir: string): void {
  const mainActivityPath = findMainActivity(androidDir);
  let generated: string;
  try {
    generated = fs.readFileSync(mainActivityPath, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${mainActivityPath}: ${(err as Error).message}`);
  }

  const packageMatch = generated.match(/^package\s+([^\s]+)\s*$/m);
  if (!packageMatch?.[1]) {
    throw new Error(
      `${mainActivityPath}: missing package declaration — tauri android init template changed`,
    );
  }

  let template: string;
  try {
    template = fs.readFileSync(MAIN_ACTIVITY_TEMPLATE_PATH, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${MAIN_ACTIVITY_TEMPLATE_PATH}: ${(err as Error).message}`);
  }
  if (!template.includes(MAIN_ACTIVITY_PACKAGE_PLACEHOLDER)) {
    throw new Error(
      `${MAIN_ACTIVITY_TEMPLATE_PATH}: missing ${MAIN_ACTIVITY_PACKAGE_PLACEHOLDER} placeholder`,
    );
  }

  const content = template.replace(MAIN_ACTIVITY_PACKAGE_PLACEHOLDER, packageMatch[1]);
  if (content === generated) {
    return;
  }
  if (!generated.includes('NativeBridgePlugin.replaceDestroyed')) {
    const expectedVanilla = [
      `package ${packageMatch[1]}`,
      '',
      'import android.os.Bundle',
      'import androidx.activity.enableEdgeToEdge',
      '',
      'class MainActivity : TauriActivity() {',
      '  override fun onCreate(savedInstanceState: Bundle?) {',
      '    enableEdgeToEdge()',
      '    super.onCreate(savedInstanceState)',
      '  }',
      '}',
    ].join('\n');
    if (generated.replace(/\r\n/g, '\n').trimEnd() !== expectedVanilla) {
      throw new Error(
        `${mainActivityPath}: unexpected generated MainActivity.kt — tauri android init template changed; update ${MAIN_ACTIVITY_TEMPLATE_PATH} to preserve its setup`,
      );
    }
  }
  console.error(`Installing tracked MainActivity template into ${mainActivityPath}`);
  const tempPath = `${mainActivityPath}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tempPath, content);
    fs.renameSync(tempPath, mainActivityPath);
  } catch (err) {
    fs.rmSync(tempPath, { force: true });
    throw new Error(`cannot write ${mainActivityPath}: ${(err as Error).message}`);
  }
}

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

  patchMainActivity(androidDir);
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
