use tauri::command;

#[command]
pub(crate) fn ohos_exit(code: i32) {
    std::process::exit(code);
}

// No OHOS API for restarting an ability from within the app was found (see
// document/HarmonyOS_适配可行性评估.md's `process` entry) -- this just exits,
// same as `exit(0)`, and the user has to reopen the app manually.
#[command]
pub(crate) fn ohos_relaunch() {
    std::process::exit(0);
}
