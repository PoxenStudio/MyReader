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
// - tauri-build's generated file-association intent filters only match the
//   exact mimeType from tauri.conf.json, because the `<data pathPattern>`
//   it also emits is ignored by Android unless the filter declares a scheme
//   and host (IntentFilter.matchData only checks paths inside the
//   `mDataSchemes != null` branch). File managers that pass a generic type
//   (application/octet-stream, a wildcard MIME type, application/zip, ...)
//   or no type at all never list MyReader in "Open with". Extra
//   extension-based filters are injected into MainActivity here.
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

// Idempotency markers for the open-with intent-filter block we inject into
// the generated AndroidManifest.xml (MainActivity).
const OPEN_WITH_BLOCK_START = '<!-- mybooks-open-with-filters. AUTO-GENERATED. DO NOT REMOVE. -->';
const OPEN_WITH_BLOCK_END = '<!-- /mybooks-open-with-filters -->';

// Extensions are read from tauri.conf.json instead of duplicated here, so the
// Android fallback filters can never drift from the associations tauri-build
// turns into MIME filters.
function readAssociatedExtensions(appDir: string): string[] {
  const confPath = path.join(appDir, 'src-tauri', 'tauri.conf.json');
  let conf: { bundle?: { fileAssociations?: { ext?: string[] }[] } };
  try {
    conf = JSON.parse(fs.readFileSync(confPath, 'utf8'));
  } catch (err) {
    throw new Error(`cannot read file associations from ${confPath}: ${(err as Error).message}`);
  }
  const extensions = new Set<string>();
  for (const association of conf.bundle?.fileAssociations ?? []) {
    for (const rawExt of association.ext ?? []) {
      const ext = rawExt.trim().toLowerCase().replace(/^\./, '');
      if (ext) extensions.add(ext);
    }
  }
  if (extensions.size === 0) {
    throw new Error(
      `${confPath}: bundle.fileAssociations declares no extensions for Android open-with`,
    );
  }
  return [...extensions];
}

function buildOpenWithFilters(extensions: string[], indent: string): string {
  // aapt2 unescapes `\\.` to `\.` in the compiled manifest, and
  // PatternMatcher's PATTERN_SIMPLE_GLOB reads that as a literal dot.
  const pathPatternData = extensions.map((ext) => `<data android:pathPattern=".*\\\\.${ext}" />`);

  const filter = (extraData: string[], withPathPatterns = true): string[] => [
    '<intent-filter>',
    '    <action android:name="android.intent.action.VIEW" />',
    '    <category android:name="android.intent.category.DEFAULT" />',
    '    <category android:name="android.intent.category.BROWSABLE" />',
    '    <data android:scheme="content" />',
    '    <data android:scheme="file" />',
    '    <data android:host="*" />',
    ...extraData.map((line) => `    ${line}`),
    ...(withPathPatterns ? pathPatternData.map((line) => `    ${line}`) : []),
    '</intent-filter>',
  ];

  const lines = [
    OPEN_WITH_BLOCK_START,
    '<!-- Android ignores a <data pathPattern> unless its filter also declares',
    '     a scheme + host, so the tauri-build filters (mimeType only) match just',
    '     their exact MIME type. This filter matches any MIME type by extension',
    '     (file managers sending application/octet-stream / wildcard / zip). -->',
    ...filter(['<data android:mimeType="*/*" />']),
    '<!-- Same fallback for ACTION_VIEW intents with no MIME type at all: a',
    '     filter that declares a mimeType never matches a typeless intent. -->',
    ...filter([]),
    '<!-- Some file managers label ebook formats application/octet-stream and',
    '     hand out opaque content:// URIs (MediaStore / Downloads) with no file',
    '     extension in the path, where pathPattern cannot help. Same trade-off as',
    '     KOReader: match the generic type directly. -->',
    ...filter(['<data android:mimeType="application/octet-stream" />'], false),
    OPEN_WITH_BLOCK_END,
  ];
  return lines.map((line) => indent + line).join('\n');
}

function patchAndroidManifest(androidDir: string, extensions: string[]): void {
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  let manifest: string;
  try {
    manifest = fs.readFileSync(manifestPath, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${manifestPath}: ${(err as Error).message}`);
  }

  const startIdx = manifest.indexOf(OPEN_WITH_BLOCK_START);
  if (startIdx !== -1) {
    const endIdx = manifest.indexOf(OPEN_WITH_BLOCK_END, startIdx);
    if (endIdx === -1) {
      throw new Error(`${manifestPath}: "${OPEN_WITH_BLOCK_START}" without closing marker`);
    }
    const lineStart = manifest.lastIndexOf('\n', startIdx) + 1;
    const indent = manifest.slice(lineStart, startIdx);
    const block = buildOpenWithFilters(extensions, indent);
    manifest =
      manifest.slice(0, lineStart) + block + manifest.slice(endIdx + OPEN_WITH_BLOCK_END.length);
  } else {
    const activityMatch = /<activity\b[^>]*android:name="(?:[^"]*\.)?MainActivity"[^>]*>/.exec(
      manifest,
    );
    if (!activityMatch) {
      throw new Error(
        `${manifestPath}: cannot find the MainActivity <activity> element — tauri android init template changed`,
      );
    }
    const activityLineStart = manifest.lastIndexOf('\n', activityMatch.index) + 1;
    const activityIndent = manifest.slice(activityLineStart, activityMatch.index);
    const closeIdx = manifest.indexOf('</activity>', activityMatch.index + activityMatch[0].length);
    if (closeIdx === -1) {
      throw new Error(
        `${manifestPath}: cannot find </activity> for MainActivity — tauri android init template changed`,
      );
    }
    const closeLineStart = manifest.lastIndexOf('\n', closeIdx) + 1;
    const block = buildOpenWithFilters(extensions, `${activityIndent}    `);
    manifest = manifest.slice(0, closeLineStart) + block + '\n' + manifest.slice(closeLineStart);
  }

  // Fail loudly if the block did not land intact; shipping an APK without it
  // would silently regress "Open with" for file managers that send a generic
  // or missing MIME type.
  for (const ext of extensions) {
    if (!manifest.includes(`android:pathPattern=".*\\\\.${ext}"`)) {
      throw new Error(`${manifestPath}: missing open-with pathPattern for .${ext} after patch`);
    }
  }

  try {
    fs.writeFileSync(manifestPath, manifest);
  } catch (err) {
    throw new Error(`cannot write ${manifestPath}: ${(err as Error).message}`);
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

  const appDir = path.resolve(androidDir, '..', '..', '..');
  patchAndroidManifest(androidDir, readAssociatedExtensions(appDir));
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
