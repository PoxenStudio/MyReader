#[cfg(target_os = "macos")]
#[macro_use]
extern crate cocoa;

#[cfg(target_os = "macos")]
#[macro_use]
extern crate objc;

#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "android")]
mod android;

#[cfg(target_env = "ohos")]
mod ohos;

use tauri::utils::config::BackgroundThrottlingPolicy;
#[cfg(target_os = "macos")]
use tauri::TitleBarStyle;

use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

#[cfg(desktop)]
use tauri::{Listener, Url};
mod clip_url;
mod dir_scanner;
mod epub_parser;
#[cfg(target_os = "macos")]
mod macos;
mod mobi_parser;
mod nightly_update;
mod parser_common;
mod range_file;
mod sentry_config;
#[cfg(any(target_os = "android", test))]
mod shared_log_dir;
#[cfg(desktop)]
mod spawn_fresh_browser;
mod transfer_file;
#[cfg(desktop)]
mod window_state;
#[cfg(target_os = "windows")]
use tauri::webview::ScrollBarStyle;
use tauri::{command, Emitter, WebviewUrl, WebviewWindowBuilder, Window};
#[cfg(target_os = "android")]
use tauri_plugin_native_bridge::register_select_directory_callback;
#[cfg(target_os = "android")]
use tauri_plugin_native_bridge::{NativeBridgeExt, OpenExternalUrlRequest};
use tauri_plugin_oauth::start;
#[cfg(not(any(target_os = "android", target_env = "ohos")))]
use tauri_plugin_opener::OpenerExt;
use transfer_file::{cancel_upload, download_file, upload_file, upload_multipart};

#[cfg(any(desktop, target_os = "ios", target_env = "ohos"))]
fn allow_file_in_scopes(app: &AppHandle, files: Vec<PathBuf>) {
    let fs_scope = app.fs_scope();
    let asset_protocol_scope = app.asset_protocol_scope();
    for file in &files {
        if let Err(e) = fs_scope.allow_file(file) {
            log::error!("Failed to allow file in fs_scope: {e}");
        } else {
            log::debug!("Allowed file in fs_scope: {file:?}");
        }
        if let Err(e) = asset_protocol_scope.allow_file(file) {
            log::error!("Failed to allow file in asset_protocol_scope: {e}");
        } else {
            log::debug!("Allowed file in asset_protocol_scope: {file:?}");
        }
    }
}

fn allow_dir_in_scopes(app: &AppHandle, dir: &PathBuf) {
    let fs_scope = app.fs_scope();
    let asset_protocol_scope = app.asset_protocol_scope();
    if let Err(e) = fs_scope.allow_directory(dir, true) {
        log::error!("Failed to allow directory in fs_scope: {e}");
    } else {
        log::info!("Allowed directory in fs_scope: {dir:?}");
    }
    if let Err(e) = asset_protocol_scope.allow_directory(dir, true) {
        log::error!("Failed to allow directory in asset_protocol_scope: {e}");
    } else {
        log::info!("Allowed directory in asset_protocol_scope: {dir:?}");
    }
}

/// Frontend-callable shim around [`allow_file_in_scopes`] /
/// [`allow_dir_in_scopes`]. Used after dialog-based file/folder pickers
/// because the Tauri `dialog` plugin only auto-grants `fs_scope`, not
/// `asset_protocol_scope` — and our importer relies on the asset
/// protocol (`RemoteFile`) to read user-selected files. Without this,
/// importing a book from e.g. `~/Downloads/...` fails with
/// "asset protocol not configured to allow the path".
///
/// Granted scopes are persisted across app restarts thanks to
/// `tauri_plugin_persisted_scope`, so re-picking the same file isn't
/// required after the first allow call.
///
/// Security:
///
///   - On desktop, this command refuses to extend `asset_protocol_scope`
///     for any path that is not already allowed in `fs_scope`. The
///     `fs_scope` there is populated only by the Tauri `dialog` plugin
///     (when the user picks through the OS picker) or by
///     `tauri_plugin_persisted_scope` (which restores prior dialog
///     grants on startup). That gate constrains the command to
///     user-selected paths only — otherwise any frontend code
///     (including a future XSS via book content, OPDS HTML, dictionary
///     lookups, or a compromised dependency) could invoke it with an
///     arbitrary path like `/` or `~/.ssh` and gain persistent read
///     access to the entire user home directory via the asset
///     protocol.
///
///   - On iOS and HarmonyOS, the `fs_scope` gate is intentionally skipped:
///     their directory/file pickers (`UIDocumentPickerViewController` /
///     ArkTS `DocumentViewPicker`) do not flow through Tauri's dialog
///     plugin, and the only persistent record of user-authorised paths
///     lives outside `fs_scope` (iOS: the security-scoped bookmark store
///     in `FolderBookmarkStore`; HarmonyOS: the system's own URI grant).
///     The OS sandbox itself is the access-control boundary: the process
///     can only read paths the picker granted. Widening Tauri's
///     `fs_scope`/`asset_protocol_scope` to those same paths cannot
///     escalate access beyond what the OS already grants — it just lets
///     the fs / dir-scanner layers route reads through the path the
///     WebView gave them. The frontend layer also keeps the list of
///     folder roots in `settings.externalLibraryFolders` and re-issues
///     this call on every launch, so the in-memory scope set stays in
///     sync with the user's persisted intent.
#[command]
fn allow_paths_in_scopes(_app: AppHandle, _paths: Vec<String>, _is_directory: bool) {
    #[cfg(desktop)]
    {
        let fs_scope = _app.fs_scope();
        for raw in _paths {
            if raw.is_empty() {
                continue;
            }
            let path = PathBuf::from(&raw);
            if !fs_scope.is_allowed(&path) {
                log::warn!("allow_paths_in_scopes refused (path not in fs_scope): {path:?}");
                continue;
            }
            if _is_directory {
                allow_dir_in_scopes(&_app, &path);
            } else {
                allow_file_in_scopes(&_app, vec![path]);
            }
        }
    }
    // Both iOS and HarmonyOS pick folders through their own native picker
    // (`UIDocumentPickerViewController` / ArkTS `DocumentViewPicker`), which
    // hands us a path that lives outside any of our static fs_scope globs
    // (File Provider Storage, iCloud Drive, third-party providers on iOS;
    // `/storage/Users/currentUser/...` on HarmonyOS). Without widening the
    // in-process scopes here, both `dir_scanner::read_dir` and the fs plugin's
    // `readDir` reject the path even though the OS already granted us access
    // via the picked folder. See the security comment above.
    #[cfg(any(target_os = "ios", target_env = "ohos"))]
    {
        for raw in _paths {
            if raw.is_empty() {
                continue;
            }
            let path = PathBuf::from(&raw);
            if _is_directory {
                allow_dir_in_scopes(&_app, &path);
            } else {
                allow_file_in_scopes(&_app, vec![path]);
            }
        }
    }
    #[cfg(target_os = "android")]
    {
        // Android picker already routes through register_select_directory_callback
        // for directories; files go through SAF / content-URIs and don't use
        // asset_protocol_scope. Nothing to do here.
    }
}

#[cfg(desktop)]
fn get_files_from_argv(argv: Vec<String>) -> Vec<PathBuf> {
    let mut files = Vec::new();
    // NOTICE: `args` may include URL protocol (`your-app-protocol://`)
    // or arguments (`--`) if your app supports them.
    // files may also be passed as `file://path/to/file`
    for (_, maybe_file) in argv.iter().enumerate().skip(1) {
        // skip flags like -f or --flag
        if maybe_file.starts_with("-") {
            continue;
        }
        // handle `file://` path urls and skip other urls
        if let Ok(url) = Url::parse(maybe_file) {
            if let Ok(path) = url.to_file_path() {
                files.push(path);
            } else {
                files.push(PathBuf::from(maybe_file))
            }
        } else {
            files.push(PathBuf::from(maybe_file))
        }
    }
    files
}

#[cfg(desktop)]
fn set_window_open_with_files(app: &AppHandle, files: Vec<PathBuf>) {
    let files = files
        .into_iter()
        .map(|f| {
            let file = f
                .to_string_lossy()
                .replace("\\", "\\\\")
                .replace("\"", "\\\"");
            format!("\"{file}\"",)
        })
        .collect::<Vec<_>>()
        .join(",");
    let window = app.get_webview_window("main").unwrap();
    let script = format!("window.OPEN_WITH_FILES = [{files}];");
    if let Err(e) = window.eval(&script) {
        eprintln!("Failed to set open files variable: {e}");
    }
}

#[command]
async fn start_server(window: Window) -> Result<u16, String> {
    start(move |url| {
        // Because of the unprotected localhost port, you must verify the URL here.
        // Preferebly send back only the token, or nothing at all if you can handle everything else in Rust.
        let _ = window.emit("redirect_uri", url);
    })
    .map_err(|err| err.to_string())
}

#[tauri::command]
fn get_environment_variable(name: &str) -> String {
    std::env::var(String::from(name)).unwrap_or(String::from(""))
}

#[tauri::command]
fn get_executable_dir() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|p| p.to_path_buf()))
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

// dev 构建在 macOS/Windows 上把应用数据放到仓库 workspace，release 返回空串；
// 可用 MYREADER_DEV_DATA_DIR 覆盖（绝对路径或相对仓库根目录）。
#[command]
fn get_dev_data_dir(app: AppHandle) -> String {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        if !tauri::is_dev() {
            return String::new();
        }

        let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..");
        let dir = std::env::var("MYREADER_DEV_DATA_DIR")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .map(|path| {
                if path.is_absolute() {
                    path
                } else {
                    repo_root.join(path)
                }
            })
            .unwrap_or_else(|| repo_root.join("workspace"));

        if let Err(e) = std::fs::create_dir_all(&dir) {
            log::error!("Failed to create dev data dir {dir:?}: {e}");
            return String::new();
        }
        // 前端按绝对路径访问，需去掉 `..` 以免影响 scope 匹配
        let dir = dir.canonicalize().unwrap_or(dir);

        // 绝对路径不受默认 scope 覆盖，需同时放宽 fs 与 asset 协议
        allow_dir_in_scopes(&app, &dir);
        log::info!("Using dev data dir: {dir:?}");
        dir.to_string_lossy().into_owned()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        String::new()
    }
}

// Pure decision for whether the in-app updater should be hidden. Kept
// dependency-free so it can be unit tested for every platform combination.
//
// - `env_disable`: MYBOOKS_DISABLE_UPDATER is set (explicit opt-out).
// - Linux only: Tauri's updater can self-update AppImage bundles *only*, so
//   deb/rpm/pacman (`!is_appimage`) and Flatpak installs are updated by the
//   system package manager and must not show the in-app updater.
#[cfg(desktop)]
fn compute_updater_disabled(
    env_disable: bool,
    is_linux: bool,
    is_flatpak: bool,
    is_appimage: bool,
) -> bool {
    env_disable || (is_linux && (is_flatpak || !is_appimage))
}

#[cfg(desktop)]
fn updater_disabled() -> bool {
    let env_disable = std::env::var("MYBOOKS_DISABLE_UPDATER").is_ok();
    #[cfg(target_os = "linux")]
    {
        let is_flatpak =
            std::env::var("FLATPAK_ID").is_ok() || std::path::Path::new("/.flatpak-info").exists();
        let is_appimage = std::env::var("APPIMAGE").is_ok()
            || std::env::current_exe()
                .map(|path| path.to_string_lossy().contains("/tmp/.mount_"))
                .unwrap_or(false);
        compute_updater_disabled(env_disable, true, is_flatpak, is_appimage)
    }
    #[cfg(not(target_os = "linux"))]
    {
        compute_updater_disabled(env_disable, false, false, false)
    }
}

// Authoritative source of truth for the frontend `hasUpdater` capability.
// Read via IPC in `NativeAppService.init()` so the decision does not depend on
// the injected init-script global, which is not reliably visible to page
// scripts on every Linux/WebKitGTK setup (see issue #4874).
#[cfg(desktop)]
#[tauri::command]
fn is_updater_disabled() -> bool {
    updater_disabled()
}

// Record the WebView engine/version (parsed from the app's User-Agent) so Sentry
// events can be correlated with WebView version. Called once from
// `NativeAppService.init()`; no-op when Sentry is disabled.
#[tauri::command]
fn set_webview_info(user_agent: String) {
    if let Some((engine, version)) = sentry_config::parse_webview_info(&user_agent) {
        sentry_config::set_webview_info(engine, version);
    }
}

#[derive(Clone, serde::Serialize)]
#[allow(dead_code)]
struct SingleInstancePayload {
    args: Vec<String>,
    cwd: String,
}

// reqwest's NoProxy parser (used by tauri-plugin-http) accepts CIDR ranges, so
// listing the private-network ranges here covers any LAN IP (e.g. a self-hosted
// server at 192.168.x.x) instead of an enumerated list of addresses.
const NO_PROXY_VALUE: &str = "127.0.0.1,localhost,::1,0.0.0.0,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,169.254.0.0/16,fc00::/7,fe80::/10";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_env = "ohos")]
    ohos::install_panic_log();
    #[cfg(target_env = "ohos")]
    ohos::setup_sandbox_env();

    // reqwest (used by tauri-plugin-http) applies macOS system proxy settings via
    // Proxy::system() by default. Browsers automatically bypass proxy for local
    // addresses, but reqwest does not. Without this, tauriFetch to self-hosted
    // servers on localhost or LAN returns 502 when a system proxy is configured.
    // Setting NO_PROXY before any reqwest client is built makes Proxy::system()
    // exclude these addresses. Only set if the user hasn't already configured it.
    for var in &["NO_PROXY", "no_proxy"] {
        if std::env::var(var).is_err() {
            // SAFETY: called before any threads are spawned or reqwest clients built.
            unsafe { std::env::set_var(var, NO_PROXY_VALUE) };
        }
    }

    // Initialize Sentry as early as possible so panics during startup are
    // captured. `None` DSN (unset SENTRY_DSN) => disabled, so local and fork
    // builds don't report. This client covers Rust panics and the events the
    // WebView forwards; native crashes belong to the sentry-android /
    // sentry-cocoa SDKs on mobile and go unreported on desktop, where the
    // out-of-process minidump handler is deliberately off (see the
    // `minidump_feature_is_enabled_on_no_target` test). The guard must outlive
    // the app, so it is held until `run()` returns (after the blocking
    // `.run(...)` call).
    let sentry_guard = sentry_config::sentry_dsn().map(|dsn| {
        sentry::init((
            dsn,
            sentry::ClientOptions {
                release: Some(sentry_config::sentry_release().into()),
                environment: Some(sentry_config::sentry_environment().into()),
                traces_sample_rate: 0.0,
                send_default_pii: false,
                // On Android the context integration reads `uname()` and reports
                // the OS as "Linux"; relabel it "Android" (and recover the Android
                // version from the kernel string) so events group correctly.
                before_send: Some(std::sync::Arc::new(|mut event| {
                    // Drop known-benign browser noise (e.g. View Transition
                    // skipped/aborted, ResizeObserver loop) before it is reported.
                    if event.exception.values.iter().any(|ex| {
                        ex.value
                            .as_deref()
                            .is_some_and(sentry_config::is_ignored_browser_error)
                    }) {
                        return None;
                    }
                    // Drop the contained MOBI cover panic: the `mobi` crate panics
                    // on a corrupt cover record, which extract_cover catch_unwinds
                    // (the import still succeeds), but the panic hook reports it
                    // anyway. Match our own frame so unrelated slice panics stay.
                    if event.exception.values.iter().any(|ex| {
                        ex.stacktrace.iter().any(|st| {
                            st.frames.iter().any(|f| {
                                f.function
                                    .as_deref()
                                    .is_some_and(sentry_config::is_mobi_cover_panic_frame)
                            })
                        })
                    }) {
                        return None;
                    }
                    if let Some(sentry::protocol::Context::Os(os)) = event.contexts.get_mut("os") {
                        if let Some(name) = sentry_config::corrected_os_name(
                            std::env::consts::OS,
                            os.name.as_deref(),
                        ) {
                            os.name = Some(name.to_owned());
                            if let Some(version) = os
                                .version
                                .as_deref()
                                .and_then(sentry_config::android_version_from_uname)
                            {
                                os.version = Some(version);
                            }
                        }
                    }
                    // Tag the WebView engine/version (reported by the app at
                    // startup) so crashes can be correlated with it.
                    if let Some((engine, version)) = sentry_config::webview_info() {
                        event
                            .tags
                            .insert("webview.engine".to_string(), engine.clone());
                        event
                            .tags
                            .insert("webview.version".to_string(), version.clone());
                    }
                    Some(event)
                })),
                ..Default::default()
            },
        ))
    });

    // On Android, prefer `Download/MyReader/myreader.log` so users can find
    // the log without digging through the private sandbox. No permission
    // prompt is involved: Android 11+ lets an app write its own files under
    // `Download/`, and "All files access" (if already granted for the custom
    // library folder feature) covers the rest. The probe opens the exact log
    // file, so anything the log plugin can't open (e.g. a file left by a
    // previous install, which fails with `EACCES`) falls back to a second file
    // name in the same folder (`myreader-2.log`) — and only if that fails too
    // to the private per-app log dir — instead of aborting startup or silently
    // losing logs where the user can't find them. Decided once per launch.
    #[cfg(target_os = "android")]
    let log_target = match shared_log_dir::writable_shared_log_dir() {
        Some((path, file_name)) => {
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
                path,
                file_name: Some(file_name),
            })
        }
        None => {
            tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: None })
        }
    };
    #[cfg(not(target_os = "android"))]
    let log_target =
        tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir { file_name: None });

    let builder = tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .level_for("tracing", log::LevelFilter::Warn)
                .level_for("tantivy", log::LevelFilter::Warn)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                    log_target,
                ])
                .build(),
        )
        .plugin(tauri_plugin_websocket::init())
        .plugin(tauri_plugin_oauth::init())
        .invoke_handler(tauri::generate_handler![
            start_server,
            download_file,
            upload_file,
            upload_multipart,
            cancel_upload,
            get_environment_variable,
            get_executable_dir,
            get_dev_data_dir,
            set_webview_info,
            #[cfg(desktop)]
            is_updater_disabled,
            allow_paths_in_scopes,
            dir_scanner::read_dir,
            epub_parser::parse_epub_metadata,
            epub_parser::extract_epub_cover_full,
            epub_parser::parse_epub_full,
            mobi_parser::parse_mobi_metadata,
            mobi_parser::extract_mobi_cover_full,
            #[cfg(target_os = "macos")]
            macos::safari_auth::auth_with_safari,
            #[cfg(target_os = "macos")]
            macos::apple_auth::start_apple_sign_in,
            #[cfg(target_os = "macos")]
            macos::traffic_light::set_traffic_lights,
            #[cfg(target_os = "macos")]
            macos::system_dictionary::show_lookup_popover,
            clip_url::clip_url,
            #[cfg(desktop)]
            spawn_fresh_browser::spawn_fresh_browser,
            nightly_update::verify_update_signature,
            #[cfg(target_env = "ohos")]
            ohos::db::ohos_db_open,
            #[cfg(target_env = "ohos")]
            ohos::db::ohos_db_execute,
            #[cfg(target_env = "ohos")]
            ohos::db::ohos_db_select,
            #[cfg(target_env = "ohos")]
            ohos::db::ohos_db_batch,
            #[cfg(target_env = "ohos")]
            ohos::db::ohos_db_close,
            #[cfg(target_env = "ohos")]
            ohos::process::ohos_exit,
            #[cfg(target_env = "ohos")]
            ohos::process::ohos_relaunch,
            #[cfg(desktop)]
            nightly_update::install_nightly_update,
        ])
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_http::init());

    // shell/opener/dialog/sharekit/clipboard-manager/device-info have no
    // HarmonyOS support upstream (dialog/clipboard-manager need a real
    // mobile-plugin bridge; the others are simply unneeded for a first OHOS
    // version -- see document/HarmonyOS_适配可行性评估.md).
    #[cfg(not(target_env = "ohos"))]
    let builder = builder
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_sharekit::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_device_info::init());

    #[cfg(not(target_env = "ohos"))]
    let builder = builder.plugin(tauri_plugin_os::init());
    #[cfg(target_env = "ohos")]
    let builder = builder
        .plugin(ohos::os_shim::init())
        .manage(ohos::db::DbInstances::default());

    #[cfg(not(target_env = "ohos"))]
    let builder = builder.plugin(tauri_plugin_process::init());

    #[cfg(all(not(target_os = "android"), not(target_env = "ohos")))]
    let builder = builder.plugin(tauri_plugin_turso::init());

    let builder = builder
        .plugin(tauri_plugin_native_bridge::init())
        // Serves local file byte-ranges to `RemoteFile` via `?path=&start=&end=`
        // (range-in-URL, not a `Range` header) so Android's WebView doesn't
        // re-apply the offset. Scope-gated by `asset_protocol_scope`.
        .register_asynchronous_uri_scheme_protocol(range_file::SCHEME, range_file::handle);

    #[cfg(not(target_env = "ohos"))]
    let builder = builder
        .plugin(tauri_plugin_native_tts::init())
        .plugin(tauri_plugin_webview_upgrade::init());

    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_single_instance::Builder::new()
            .callback(move |app, argv, cwd| {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_focus();
                }
                let files = get_files_from_argv(argv.clone());
                if !files.is_empty() {
                    allow_file_in_scopes(app, files.clone());
                }
                app.emit("single-instance", SingleInstancePayload { args: argv, cwd })
                    .unwrap();
            })
            .dbus_id("com.poxenstudio.mybooks".to_owned())
            .build(),
    );

    #[cfg(not(target_env = "ohos"))]
    let builder = builder.plugin(tauri_plugin_deep_link::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    // Strip invalid geometry from the saved window state before the
    // window-state plugin loads it, so a bad `.window-state.json` (e.g. the
    // Windows minimized `-32000` sentinel) can't crash WebView2 on launch.
    // See https://github.com/readest/readest/issues/4398.
    #[cfg(desktop)]
    let builder = builder.plugin(window_state::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_window_state::Builder::default().build());

    #[cfg(target_os = "macos")]
    let builder = builder.plugin(macos::traffic_light::init());

    #[cfg(target_os = "macos")]
    let builder = builder.plugin(macos::safari_auth::init());

    #[cfg(target_os = "ios")]
    let builder = builder.plugin(tauri_plugin_sign_in_with_apple::init());

    #[cfg(any(target_os = "ios", target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_haptics::init());

    #[cfg(any(target_os = "ios", target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_biometric::init());

    #[cfg(feature = "webdriver")]
    let builder = builder.plugin(tauri_plugin_webdriver::init());

    // The plugin's ACL permission schema doesn't get picked up for the OHOS
    // target for unknown reasons -- skip crash reporting there for now (see
    // document/HarmonyOS_适配可行性评估.md).
    #[cfg(not(target_env = "ohos"))]
    let builder = match sentry_guard.as_ref() {
        Some(client) => builder.plugin(tauri_plugin_sentry::init(client)),
        None => builder,
    };

    builder
        .setup(|#[allow(unused_variables)] app| {
            // When running with the webdriver feature (E2E/integration tests),
            // grant all default permissions to remote URLs (http://127.0.0.1:*)
            // so that Vitest browser-mode tests can call plugin commands.
            #[cfg(feature = "webdriver")]
            {
                use tauri::Manager;
                app.add_capability(include_str!("../capabilities-extra/webdriver.json"))?;
            }
            #[cfg(desktop)]
            {
                let files = get_files_from_argv(std::env::args().collect());
                if !files.is_empty() {
                    let app_handle = app.handle().clone();
                    allow_file_in_scopes(&app_handle, files.clone());
                    app.listen("window-ready", move |_| {
                        println!("Window is ready, proceeding to handle files.");
                        set_window_open_with_files(&app_handle, files.clone());
                    });
                }
            }

            #[cfg(desktop)]
            {
                allow_dir_in_scopes(app.handle(), &PathBuf::from(get_executable_dir()));
            }

            #[cfg(target_os = "android")]
            register_select_directory_callback(app.handle(), move |app, path| {
                allow_dir_in_scopes(app, path);
            });

            #[cfg(any(target_os = "windows", all(target_os = "linux", not(target_env = "ohos"))))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
            }

            #[cfg(desktop)]
            {
                app.handle().plugin(tauri_plugin_cli::init())?;
            }

            // Check for e-ink device on Android before building the window
            #[cfg(target_os = "android")]
            let is_eink = android::is_eink_device();
            #[cfg(not(target_os = "android"))]
            let is_eink = false;

            #[cfg(desktop)]
            let cli_access = true;
            #[cfg(not(desktop))]
            let cli_access = false;

            #[cfg(target_os = "linux")]
            let is_appimage = std::env::var("APPIMAGE").is_ok()
                || std::env::current_exe()
                    .map(|path| path.to_string_lossy().contains("/tmp/.mount_"))
                    .unwrap_or(false);
            #[cfg(not(target_os = "linux"))]
            let is_appimage = false;

            // The in-app updater is hidden for installs it can't actually update
            // (Linux deb/rpm/pacman and Flatpak) and when READEST_DISABLE_UPDATER
            // is set. This mirrors the `is_updater_disabled` command that
            // `NativeAppService.init()` reads authoritatively; the injected global
            // below is only a best-effort fast path.
            #[cfg(desktop)]
            let updater_disabled = updater_disabled();
            #[cfg(not(desktop))]
            let updater_disabled = false;

            let init_script = format!(
                r#"
                    if ({is_eink}) window.__MYBOOKS_IS_EINK = true;
                    if ({cli_access}) window.__MYBOOKS_CLI_ACCESS = true;
                    if ({is_appimage}) window.__MYBOOKS_IS_APPIMAGE = true;
                    if ({updater_disabled}) window.__MYBOOKS_UPDATER_DISABLED = true;
                    window.addEventListener('DOMContentLoaded', function() {{
                        document.documentElement.classList.add('edge-to-edge');
                        const isTauriLocal = window.location.protocol === 'tauri:' ||
                                            window.location.protocol === 'about:' ||
                                            window.location.hostname === 'tauri.localhost';
                        const needsSafeArea = !isTauriLocal;
                        if (needsSafeArea && !document.getElementById('safe-area-style')) {{
                            const style = document.createElement('style');
                            style.id = 'safe-area-style';
                            style.textContent = `
                                body {{
                                    padding-top: env(safe-area-inset-top) !important;
                                    padding-bottom: env(safe-area-inset-bottom) !important;
                                    padding-left: env(safe-area-inset-left) !important;
                                    padding-right: env(safe-area-inset-right) !important;
                                }}
                            `;
                            document.head.appendChild(style);
                        }}
                    }});
                "#,
                is_eink = is_eink,
                cli_access = cli_access,
                is_appimage = is_appimage,
                updater_disabled = updater_disabled
            );

            let app_handle = app.handle().clone();
            let win_builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .background_throttling(BackgroundThrottlingPolicy::Disabled)
                .background_color(if is_eink {
                    tauri::window::Color(255, 255, 255, 255)
                } else {
                    tauri::window::Color(50, 49, 48, 255)
                })
                .initialization_script(&init_script)
                .on_navigation(move |url| {
                    if url.scheme() == "alipays" || url.scheme() == "alipay" {
                        let url_str = url.as_str().to_string();
                        #[cfg(target_os = "android")]
                        {
                            let handle = app_handle.clone();
                            tauri::async_runtime::spawn(async move {
                                match handle
                                    .native_bridge()
                                    .open_external_url(OpenExternalUrlRequest { url: url_str })
                                {
                                    Ok(result) => println!("Result: {:?}", result),
                                    Err(e) => eprintln!("Error: {:?}", e),
                                }
                            });
                        }
                        #[cfg(not(any(target_os = "android", target_env = "ohos")))]
                        {
                            let _ = app_handle.opener().open_url(url_str, None::<&str>);
                        }
                        return false;
                    }
                    true
                });

            #[cfg(target_os = "macos")]
            let win_builder = win_builder.inner_size(1280.0, 800.0).resizable(true);
            #[cfg(all(not(target_os = "macos"), desktop))]
            let win_builder = win_builder.inner_size(800.0, 600.0).resizable(true);

            #[cfg(target_os = "macos")]
            let win_builder = win_builder
                .decorations(true)
                .title_bar_style(TitleBarStyle::Overlay)
                .title("");

            #[cfg(all(not(target_os = "macos"), desktop))]
            let win_builder = {
                let mut builder = win_builder
                    .decorations(false)
                    .visible(false)
                    .shadow(true)
                    .title("MyReader");

                #[cfg(target_os = "windows")]
                {
                    builder = builder
                        .transparent(false)
                        .scroll_bar_style(ScrollBarStyle::FluentOverlay);
                }
                #[cfg(target_os = "linux")]
                {
                    // Keep the window opaque on Linux. A transparent WebKitGTK
                    // window (previously used to draw rounded corners, #1982)
                    // composites as fully transparent whenever its web process is
                    // too busy to repaint damaged regions (e.g. during a library
                    // backup), so the app "turns invisible" on any interaction
                    // (#3682). An opaque window instead retains its last painted
                    // frame, at the cost of square corners.
                    builder = builder.transparent(false);
                }

                builder
            };

            #[cfg(not(target_os = "macos"))]
            {
                win_builder.build().unwrap();
            }
            // let win = win_builder.build().unwrap();
            // win.open_devtools();

            #[cfg(target_os = "macos")]
            {
                let window = win_builder.build().unwrap();
                // On macOS, closing a window (via Cmd+W or the red traffic light) should
                // not quit the app — only Cmd+Q should. Hide the window instead so the
                // app keeps running in the dock, and restore it when the user reopens
                // the app from the dock.
                let window_for_close = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        // macOS 26 (Tahoe) regressed `NSWindow` ordering: `orderOut:`
                        // (what `hide()` maps to) can leave a focused black phantom
                        // window on screen instead of hiding it (#4875). Minimize
                        // instead on Tahoe — a different AppKit path that still keeps
                        // the app in the dock and preserves the open book. The Reopen
                        // handler below already unminimizes on dock reopen.
                        if macos::os_version::is_macos_tahoe_or_later() {
                            let _ = window_for_close.minimize();
                        } else {
                            let _ = window_for_close.hide();
                        }
                    }
                });
            }

            #[cfg(target_os = "macos")]
            macos::menu::setup_macos_menu(app.handle())?;

            app.handle().emit("window-ready", ()).unwrap();

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(
            #[allow(unused_variables)]
            |app_handle, event| {
                #[cfg(target_os = "macos")]
                match event {
                    tauri::RunEvent::Opened { urls } => {
                        let files = urls
                            .into_iter()
                            .filter_map(|url| url.to_file_path().ok())
                            .collect::<Vec<_>>();

                        let app_handler_clone = app_handle.clone();
                        allow_file_in_scopes(app_handle, files.clone());
                        app_handle.listen("window-ready", move |_| {
                            println!("Window is ready, proceeding to handle files.");
                            set_window_open_with_files(&app_handler_clone, files.clone());
                        });
                    }
                    // When the user reopens the app from the dock after closing all
                    // windows, re-show the main window instead of leaving the dock
                    // icon inert.
                    tauri::RunEvent::Reopen {
                        has_visible_windows: false,
                        ..
                    } => {
                        if let Some(window) = app_handle.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                            let _ = window.unminimize();
                        }
                    }
                    _ => {}
                }
            },
        );
}

#[cfg(test)]
mod no_proxy_tests {
    use super::NO_PROXY_VALUE;
    use std::net::IpAddr;

    fn cidr_contains(entry: &str, ip: IpAddr) -> bool {
        let (base, bits) = match entry.split_once('/') {
            Some((b, bits)) => (b, bits.parse::<u32>().unwrap()),
            None => (entry, if ip.is_ipv4() { 32 } else { 128 }),
        };
        let base: IpAddr = match base.parse() {
            Ok(base) => base,
            Err(_) => return false,
        };
        match (base, ip) {
            (IpAddr::V4(b), IpAddr::V4(i)) => {
                let mask = if bits == 0 {
                    0
                } else {
                    u32::MAX << (32 - bits)
                };
                (u32::from(b) & mask) == (u32::from(i) & mask)
            }
            (IpAddr::V6(b), IpAddr::V6(i)) => {
                let mask: u128 = if bits == 0 {
                    0
                } else {
                    u128::MAX << (128 - bits)
                };
                (u128::from(b) & mask) == (u128::from(i) & mask)
            }
            _ => false,
        }
    }

    fn is_covered(addr: &str) -> bool {
        let ip: IpAddr = match addr.parse() {
            Ok(ip) => ip,
            Err(_) => return false,
        };
        NO_PROXY_VALUE
            .split(',')
            .any(|entry| cidr_contains(entry, ip))
    }

    #[test]
    fn covers_private_lan_addresses() {
        for addr in [
            "192.168.31.102",
            "10.1.2.3",
            "172.20.1.1",
            "169.254.5.5",
            "127.0.0.1",
            "::1",
            "fe80::1",
            "fc00:1234::1",
        ] {
            assert!(is_covered(addr), "{addr} should bypass the proxy");
        }
    }

    #[test]
    fn does_not_cover_public_addresses() {
        for addr in ["8.8.8.8", "2606:4700:4700::1111"] {
            assert!(!is_covered(addr), "{addr} should not bypass the proxy");
        }
    }
}

#[cfg(all(test, desktop))]
mod tests {
    use super::compute_updater_disabled;

    #[test]
    fn env_opt_out_disables_on_any_desktop() {
        // MYBOOKS_DISABLE_UPDATER is an explicit opt-out on every desktop OS.
        assert!(compute_updater_disabled(true, false, false, false));
        assert!(compute_updater_disabled(true, true, false, true));
    }

    #[test]
    fn linux_system_package_install_is_disabled() {
        // deb/rpm/pacman installs are not AppImage and not Flatpak. Tauri's
        // Linux updater can't self-update them, so the in-app updater is hidden.
        assert!(compute_updater_disabled(false, true, false, false));
    }

    #[test]
    fn linux_flatpak_is_disabled() {
        assert!(compute_updater_disabled(false, true, true, false));
    }

    #[test]
    fn linux_appimage_keeps_updater() {
        // AppImage is the one Linux bundle Tauri can self-update.
        assert!(!compute_updater_disabled(false, true, false, true));
    }

    #[test]
    fn non_linux_desktop_keeps_updater_without_opt_out() {
        // macOS / Windows: the flatpak/appimage clause must not apply, so the
        // updater stays enabled unless the env opt-out is set.
        assert!(!compute_updater_disabled(false, false, false, false));
    }
}
