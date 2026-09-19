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
