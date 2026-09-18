import { invoke } from '@tauri-apps/api/core';
import { type as osType } from '@tauri-apps/plugin-os';
import { exit as pluginExit, relaunch as pluginRelaunch } from '@tauri-apps/plugin-process';

// `tauri-plugin-process` has no HarmonyOS support upstream, so it isn't
// registered for that target -- route through the custom commands in
// src-tauri/src/ohos/process.rs instead. See
// document/HarmonyOS_适配可行性评估.md.
const isOhos = () => (osType() as string) === 'ohos';

export const exit = async (code = 0): Promise<void> => {
  if (isOhos()) {
    await invoke('ohos_exit', { code });
    return;
  }
  await pluginExit(code);
};

export const relaunch = async (): Promise<void> => {
  if (isOhos()) {
    await invoke('ohos_relaunch');
    return;
  }
  await pluginRelaunch();
};
