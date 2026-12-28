import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { patchAndroidProject } from '../../../scripts/prepare-android-project.ts';

const tempDirs: string[] = [];

function makeAndroidProject(identifier = 'com.poxenstudio.myreader'): {
  androidDir: string;
  gradlePath: string;
  mainActivityPath: string;
} {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'myreader-android-'));
  tempDirs.push(appDir);
  const androidDir = path.join(appDir, 'src-tauri', 'gen', 'android');

  const gradlePath = path.join(androidDir, 'app', 'build.gradle.kts');
  fs.mkdirSync(path.dirname(gradlePath), { recursive: true });
  fs.writeFileSync(
    gradlePath,
    [
      'android {',
      '    defaultConfig {',
      '        manifestPlaceholders["usesCleartextTraffic"] = "false"',
      '    }',
      '}',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(appDir, 'src-tauri', 'tauri.conf.json'),
    JSON.stringify({
      bundle: { fileAssociations: [{ ext: ['epub'], mimeType: 'application/epub+zip' }] },
    }),
  );
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(
    manifestPath,
    [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
      '    <application>',
      '        <activity android:name=".MainActivity" android:exported="true">',
      '        </activity>',
      '    </application>',
      '</manifest>',
      '',
    ].join('\n'),
  );

  const mainActivityPath = path.join(
    androidDir,
    'app',
    'src',
    'main',
    'java',
    ...identifier.split('.'),
    'MainActivity.kt',
  );
  fs.mkdirSync(path.dirname(mainActivityPath), { recursive: true });
  fs.writeFileSync(
    mainActivityPath,
    [
      `package ${identifier}`,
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
      '',
    ].join('\n'),
  );

  return { androidDir, gradlePath, mainActivityPath };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('patchAndroidProject', () => {
  it('patches gradle and installs the tracked MainActivity with the generated package', () => {
    const { androidDir, gradlePath, mainActivityPath } = makeAndroidProject('com.example.store');

    patchAndroidProject(androidDir);

    const gradle = fs.readFileSync(gradlePath, 'utf8');
    expect(gradle).toContain('missingDimensionStrategy("store", "foss", "googleplay")');
    expect(gradle).toContain('manifestPlaceholders["usesCleartextTraffic"] = "true"');

    const mainActivity = fs.readFileSync(mainActivityPath, 'utf8');
    expect(mainActivity).toContain('package com.example.store');
    expect(mainActivity).toContain('import com.mybooks.native_bridge.NativeBridgePlugin');
    expect(mainActivity).toContain(
      'NativeBridgePlugin.replaceDestroyed(this, recreated = savedInstanceState != null)',
    );
    expect(mainActivity).toContain('NativeBridgePlugin.onNasLoginResult(result)');
    expect(mainActivity).toContain('NativeBridgePlugin.onDirectoryPickerResult(result)');
    expect(mainActivity).toContain('NativeBridgePlugin.attachActivityResultLaunchers(');
    expect(mainActivity).not.toContain('{{PACKAGE}}');
  });

  it('is idempotent', () => {
    const { androidDir, gradlePath, mainActivityPath } = makeAndroidProject();

    patchAndroidProject(androidDir);
    const gradleFirst = fs.readFileSync(gradlePath, 'utf8');
    const mainActivityFirst = fs.readFileSync(mainActivityPath, 'utf8');

    patchAndroidProject(androidDir);

    expect(fs.readFileSync(gradlePath, 'utf8')).toBe(gradleFirst);
    expect(fs.readFileSync(mainActivityPath, 'utf8')).toBe(mainActivityFirst);
  });

  it('fails loudly when the generated MainActivity is missing', () => {
    const { androidDir, mainActivityPath } = makeAndroidProject();
    fs.rmSync(mainActivityPath);

    expect(() => patchAndroidProject(androidDir)).toThrow(
      /expected exactly one generated MainActivity\.kt/,
    );
  });

  it('fails loudly when multiple MainActivity files are generated', () => {
    const { androidDir } = makeAndroidProject();
    const second = path.join(
      androidDir,
      'app',
      'src',
      'main',
      'java',
      'com',
      'other',
      'MainActivity.kt',
    );
    fs.mkdirSync(path.dirname(second), { recursive: true });
    fs.writeFileSync(second, 'package com.other\n');

    expect(() => patchAndroidProject(androidDir)).toThrow(
      /expected exactly one generated MainActivity\.kt, found 2/,
    );
  });

  it('fails loudly when the generated MainActivity has no package declaration', () => {
    const { androidDir, mainActivityPath } = makeAndroidProject();
    fs.writeFileSync(mainActivityPath, 'class MainActivity : TauriActivity()\n');

    expect(() => patchAndroidProject(androidDir)).toThrow(/missing package declaration/);
  });

  it('fails loudly when the generated MainActivity template has extra setup', () => {
    const { androidDir, mainActivityPath } = makeAndroidProject();
    const generated = fs
      .readFileSync(mainActivityPath, 'utf8')
      .replace(
        'super.onCreate(savedInstanceState)',
        'super.onCreate(savedInstanceState)\n    setupSomething()',
      );
    fs.writeFileSync(mainActivityPath, generated);

    expect(() => patchAndroidProject(androidDir)).toThrow(/unexpected generated MainActivity\.kt/);
  });

  it('replaces an older custom MainActivity carrying the plugin hook', () => {
    const { androidDir, mainActivityPath } = makeAndroidProject();
    fs.writeFileSync(
      mainActivityPath,
      'package com.poxenstudio.myreader\n// NativeBridgePlugin.replaceDestroyed(this, false)\n',
    );

    patchAndroidProject(androidDir);

    expect(fs.readFileSync(mainActivityPath, 'utf8')).toContain(
      'NativeBridgePlugin.onDirectoryPickerResult(result)',
    );
  });
});
