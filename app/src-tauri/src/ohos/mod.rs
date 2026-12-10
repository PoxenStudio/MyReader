pub mod db;
pub mod os_shim;
pub mod process;

// Register the ArkTS folder picker with the native-bridge plugin.
//
// Called from `EntryAbility.onCreate` on the ArkTS main thread. Registering it
// here (rather than pulling anything out of the ArkTS runtime natively) is what
// gives the native side the `Env` needed to wrap the callback into a threadsafe
// function; see the plugin's `ohos_picker` module.
#[napi_derive_ohos::napi]
pub fn init_ohos_picker<'a>(
    callback: napi_ohos::bindgen_prelude::Function<
        'a,
        (),
        napi_ohos::bindgen_prelude::Unknown<'static>,
    >,
) -> napi_ohos::Result<()> {
    tauri_plugin_native_bridge::ohos_picker::init(callback)
}

// Register the ArkTS multi-file picker with the native-bridge plugin. Same
// contract as `init_ohos_picker`; the callback receives the extension suffixes
// to filter on and resolves the picked files' absolute paths.
#[napi_derive_ohos::napi]
pub fn init_ohos_file_picker<'a>(
    callback: napi_ohos::bindgen_prelude::Function<
        'a,
        Vec<String>,
        napi_ohos::bindgen_prelude::Unknown<'static>,
    >,
) -> napi_ohos::Result<()> {
    tauri_plugin_native_bridge::ohos_picker::init_files(callback)
}

// OHOS doesn't route Rust's stderr to hilog, so a panic is otherwise silent.
pub fn install_panic_log() {
    std::panic::set_hook(Box::new(|info| {
        let msg = format!("{info}\n{}", std::backtrace::Backtrace::force_capture());
        let _ = std::fs::write("/data/storage/el2/base/files/panic.log", msg);
    }));
}

// OHOS builds use Tauri's desktop path resolver, which derives app data, config,
// cache and log dirs from $HOME / $XDG_*. On real devices $HOME is outside the
// app sandbox (creating dirs there fails with EPERM), so point them at el2.
pub fn setup_sandbox_env() {
    const BASE: &str = "/data/storage/el2/base";
    let files = format!("{BASE}/files");
    std::env::set_var("HOME", &files);
    std::env::set_var("XDG_DATA_HOME", format!("{files}/.local/share"));
    std::env::set_var("XDG_CONFIG_HOME", format!("{files}/.config"));
    std::env::set_var("XDG_CACHE_HOME", format!("{BASE}/cache"));
    std::env::set_var("TMPDIR", format!("{BASE}/temp"));
}
