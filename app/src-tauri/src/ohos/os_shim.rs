// `tauri-plugin-os` has no HarmonyOS support upstream (its `feat/open-harmony`
// branch is empty), so it isn't registered for this target at all. This is a
// tiny stand-in: it injects the same `window.__TAURI_OS_PLUGIN_INTERNALS__`
// global the real plugin's JS reads from, so `@tauri-apps/plugin-os`'s
// `type()`/`arch()` keep working unchanged on the frontend.
pub fn init<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let arch = std::env::consts::ARCH;
    let script = format!(
        "window.__TAURI_OS_PLUGIN_INTERNALS__ = {{ \
      eol: '\\n', os_type: 'ohos', platform: 'ohos', family: 'unix', \
      version: 'unknown', arch: '{arch}', exe_extension: '' \
    }};"
    );
    tauri::plugin::Builder::new("ohos-os-shim")
        .js_init_script(script)
        .build()
}
