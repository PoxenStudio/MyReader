import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { patchAndroidProject } from '../../../scripts/prepare-android-project';

const GRADLE_FIXTURE = `android {
    compileSdk = 36
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
    }
}
`;

const MANIFEST_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:icon="@mipmap/ic_launcher">
        <activity
            android:configChanges="orientation|keyboardHidden"
            android:launchMode="singleTask"
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
        <activity
            android:name=".OtherActivity"
            android:exported="false" />
    </application>
</manifest>
`;

const TAURI_CONF_FIXTURE = JSON.stringify({
  bundle: {
    fileAssociations: [
      { ext: ['epub'], mimeType: 'application/epub+zip' },
      { ext: ['mobi', 'azw3'], mimeType: 'application/x-mobipocket-ebook' },
    ],
  },
});

describe('prepare-android-project open-with filters', () => {
  let appDir: string;
  let androidDir: string;
  let manifestPath: string;

  beforeEach(() => {
    appDir = mkdtempSync(path.join(tmpdir(), 'myreader-android-prepare-'));
    androidDir = path.join(appDir, 'src-tauri', 'gen', 'android');
    manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    writeFileSync(path.join(appDir, 'src-tauri', 'tauri.conf.json'), TAURI_CONF_FIXTURE);
    writeFileSync(path.join(androidDir, 'app', 'build.gradle.kts'), GRADLE_FIXTURE);
    writeFileSync(manifestPath, MANIFEST_FIXTURE);
    const mainActivityPath = path.join(
      androidDir,
      'app',
      'src',
      'main',
      'java',
      'com',
      'poxenstudio',
      'myreader',
      'MainActivity.kt',
    );
    mkdirSync(path.dirname(mainActivityPath), { recursive: true });
    writeFileSync(
      mainActivityPath,
      `package com.poxenstudio.myreader

import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }
}
`,
    );
  });

  afterEach(() => {
    rmSync(appDir, { recursive: true, force: true });
  });

  it('injects extension fallback filters into MainActivity only', () => {
    patchAndroidProject(androidDir);
    const manifest = readFileSync(manifestPath, 'utf8');

    // Extension fallbacks cover generic / missing MIME types, where the
    // tauri-build pathPatterns are inert because they declare no scheme/host.
    expect(manifest).toContain(
      '<data android:scheme="content" />\n' +
        '                <data android:scheme="file" />\n' +
        '                <data android:host="*" />\n' +
        '                <data android:mimeType="*/*" />\n' +
        '                <data android:pathPattern=".*\\\\.epub" />\n' +
        '                <data android:pathPattern=".*\\\\.mobi" />\n' +
        '                <data android:pathPattern=".*\\\\.azw3" />',
    );
    expect(manifest).toContain('<data android:mimeType="application/octet-stream" />');
    expect(manifest).toContain('<!-- /mybooks-open-with-filters -->');
    expect(manifest.match(/<intent-filter>/g)).toHaveLength(1 + 3);

    const otherActivity = manifest.slice(manifest.indexOf('android:name=".OtherActivity"'));
    expect(otherActivity).not.toContain('mybooks-open-with-filters');
    expect(otherActivity).not.toContain('pathPattern');
  });

  it('replaces its own block instead of appending it again', () => {
    patchAndroidProject(androidDir);
    const first = readFileSync(manifestPath, 'utf8');
    patchAndroidProject(androidDir);
    const second = readFileSync(manifestPath, 'utf8');
    expect(second).toBe(first);
    expect(second.match(/mybooks-open-with-filters\. AUTO-GENERATED/g)).toHaveLength(1);
  });
});
