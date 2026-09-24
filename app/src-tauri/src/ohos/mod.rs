pub mod db;
pub mod os_shim;
pub mod process;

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
