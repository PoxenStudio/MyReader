// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Upload files from disk to a remote server over HTTP.
//!
//! Download files from a remote HTTP server to disk.

use futures_util::TryStreamExt;
use serde::{ser::Serializer, Serialize};
use tauri::{command, ipc::Channel, AppHandle};
use tauri_plugin_fs::FsExt;
use tokio::{
    fs::File,
    io::{AsyncWriteExt, BufWriter},
};
use tokio_util::codec::{BytesCodec, FramedRead};

use read_progress_stream::ReadProgressStream;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const DEBUG_DOWNLOAD_TIMING: bool = true;

type Result<T> = std::result::Result<T, Error>;

// The TransferStats struct tracks both transfer speed and cumulative transfer progress.
pub struct TransferStats {
    accumulated_chunk_len: usize, // Total length of chunks transferred in the current period
    accumulated_time: u128,       // Total time taken for the transfers in the current period
    pub transfer_speed: u64,      // Calculated transfer speed in bytes per second
    pub total_transferred: u64,   // Cumulative total of all transferred data
    start_time: Instant,          // Time when the current period started
    granularity: u32, // Time period (in milliseconds) over which the transfer speed is calculated
}

impl TransferStats {
    // Initializes a new TransferStats instance with the specified granularity.
    pub fn start(granularity: u32) -> Self {
        Self {
            accumulated_chunk_len: 0,
            accumulated_time: 0,
            transfer_speed: 0,
            total_transferred: 0,
            start_time: Instant::now(),
            granularity,
        }
    }
    // Records the transfer of a data chunk and updates both transfer speed and total progress.
    pub fn record_chunk_transfer(&mut self, chunk_len: usize) {
        let now = Instant::now();
        let it_took = now.duration_since(self.start_time).as_millis();
        self.accumulated_chunk_len += chunk_len;
        self.total_transferred += chunk_len as u64;
        self.accumulated_time += it_took;

        // Calculate transfer speed if accumulated time exceeds granularity.
        if self.accumulated_time >= self.granularity as u128 {
            self.transfer_speed =
                (self.accumulated_chunk_len as u128 / self.accumulated_time * 1024) as u64;
            self.accumulated_chunk_len = 0;
            self.accumulated_time = 0;
        }

        // Reset the start time for the next period.
        self.start_time = now;
    }
}

// Provides a default implementation for TransferStats with a granularity of 500 milliseconds.
impl Default for TransferStats {
    fn default() -> Self {
        Self::start(500) // Default granularity is 500 ms
    }
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Request(#[from] reqwest::Error),
    #[error("{0}")]
    ContentLength(String),
    #[error("request failed with status code {0}: {1}")]
    HttpErrorCode(u16, String),
    #[error("permission denied: path not in filesystem scope: {0}")]
    Forbidden(String),
    #[error("unexpected response: {0}")]
    UnexpectedResponse(String),
}

/// Reject paths the webview must not be allowed to target: relative paths and
/// any `..` parent-directory traversal. `fs_scope().is_allowed` is a glob match,
/// so a `..` segment could otherwise escape an allowed prefix.
fn has_disallowed_components(file_path: &str) -> bool {
    let path = std::path::Path::new(file_path);
    !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
}

/// The app's own storage always carries either the `Readest` data folder or the
/// app's bundle identifier in its path — the Android sandbox
/// (`/data/user/0/<identifier>/…`, including the cache dir) and the desktop
/// identifier dirs (`…/<identifier>/…`). Those paths aren't in the global
/// `fs_scope()` (their capability patterns are command-scoped), so `is_allowed`
/// returns false for the app's own files. Accept these segments as a fallback,
/// the way `dir_scanner::read_dir` does. `..` is already rejected, so foreign
/// targets (e.g. `~/.ssh/id_rsa`) stay blocked.
fn is_within_app_storage(file_path: &str, app_identifier: &str) -> bool {
    file_path.contains("Readest") || file_path.contains(app_identifier)
}

/// Validate a webview-supplied `file_path` before any `File::create`/`File::open`.
/// Without this, `download_file`/`upload_file` would write/read arbitrary local
/// paths (e.g. `~/.ssh/id_rsa`, autostart entries) from any JS running in the
/// privileged Tauri origin — see GHSA-55vr-pvq5-6fmg. We require an absolute,
/// traversal-free path that is either granted by the fs scope (persisted dialog
/// grants for custom/external roots) or lives inside the app's own storage.
fn ensure_path_allowed(app: &AppHandle, file_path: &str) -> Result<()> {
    if has_disallowed_components(file_path) {
        return Err(Error::Forbidden(file_path.to_string()));
    }
    if app.fs_scope().is_allowed(std::path::Path::new(file_path))
        || is_within_app_storage(file_path, &app.config().identifier)
    {
        return Ok(());
    }
    Err(Error::Forbidden(file_path.to_string()))
}

impl Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(self.to_string().as_ref())
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressPayload {
    progress: u64,
    total: u64,
    transfer_speed: u64,
}

/// Rejects an HTML response. Downloads here are ebook/dictionary files
/// (pdf/epub/txt/azw3/mobi/...), never HTML, so an HTML body after redirects
/// have been followed is an error page (typically a login/home page served
/// when the session cookie was missing or dropped) that must not be written
/// to disk as if it were the book.
fn ensure_not_html(response: &reqwest::Response) -> Result<()> {
    let is_html = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| {
            let v = v.to_ascii_lowercase();
            v.starts_with("text/html") || v.starts_with("application/xhtml")
        })
        .unwrap_or(false);
    if is_html {
        return Err(Error::UnexpectedResponse(format!(
            "expected a file but got an HTML page (final url: {})",
            response.url()
        )));
    }
    Ok(())
}

#[command]
#[allow(clippy::too_many_arguments)] // Tauri command surface mirrors the JS caller's options.
pub async fn download_file(
    app: AppHandle,
    url: &str,
    file_path: &str,
    headers: HashMap<String, String>,
    body: Option<String>,
    single_threaded: Option<bool>,
    skip_ssl_verification: Option<bool>,
    on_progress: Channel<ProgressPayload>,
) -> Result<HashMap<String, String>> {
    use futures::stream::{self, StreamExt};
    use std::cmp::min;
    use tokio::io::AsyncSeekExt;

    ensure_path_allowed(&app, file_path)?;
    let download_started = Instant::now();

    const PART_SIZE: u64 = 1024 * 1024;

    let client = reqwest::ClientBuilder::new()
        .danger_accept_invalid_certs(skip_ssl_verification.unwrap_or(false))
        .danger_accept_invalid_hostnames(skip_ssl_verification.unwrap_or(false))
        .build()?;
    let force_single = single_threaded.unwrap_or(false);

    async fn single_threaded_download(
        download_started: Instant,
        client: &reqwest::Client,
        url: &str,
        file_path: &str,
        headers: &HashMap<String, String>,
        body: &Option<String>,
        on_progress: Channel<ProgressPayload>,
    ) -> Result<HashMap<String, String>> {
        let mut request = if let Some(body) = body {
            client.post(url).body(body.clone())
        } else {
            client.get(url)
        };

        for (key, value) in headers {
            request = request.header(key, value);
        }

        let response = request.send().await?;
        if !response.status().is_success() {
            return Err(Error::HttpErrorCode(
                response.status().as_u16(),
                response.text().await.unwrap_or_default(),
            ));
        }
        ensure_not_html(&response)?;

        let mut resp_headers = HashMap::new();
        for (key, value) in response.headers().iter() {
            if let Ok(val_str) = value.to_str() {
                resp_headers.insert(key.to_string(), val_str.to_string());
            }
        }

        let total = response.content_length().unwrap_or(0);
        let mut file = BufWriter::new(File::create(file_path).await?);
        let mut stream = response.bytes_stream();

        let mut stats = TransferStats::default();
        while let Some(chunk) = stream.try_next().await? {
            file.write_all(&chunk).await?;
            stats.record_chunk_transfer(chunk.len());
            let _ = on_progress.send(ProgressPayload {
                progress: stats.total_transferred,
                total,
                transfer_speed: stats.transfer_speed,
            });
        }
        file.flush().await?;
        if DEBUG_DOWNLOAD_TIMING {
            log::info!(
                "[download][single][{}B][{:.2}ms]",
                stats.total_transferred,
                download_started.elapsed().as_secs_f64() * 1000.0
            );
        }

        Ok(resp_headers)
    }

    if force_single {
        return single_threaded_download(download_started, &client, url, file_path, &headers, &body, on_progress)
            .await;
    }

    // Check if server supports range requests
    let mut range_req = client.get(url).header("Range", "bytes=0-0");
    for (key, value) in headers.iter() {
        range_req = range_req.header(key, value);
    }
    let range_resp = range_req.send().await?;
    if range_resp.status().is_success() {
        ensure_not_html(&range_resp)?;
    }
    let accept_ranges = range_resp
        .headers()
        .get("accept-ranges")
        .map(|v| v.to_str().unwrap_or(""))
        .unwrap_or("")
        .eq_ignore_ascii_case("bytes");
    let total = range_resp
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split('/').nth(1))
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);

    let mut resp_headers = HashMap::new();
    for (key, value) in range_resp.headers().iter() {
        if let Ok(val_str) = value.to_str() {
            resp_headers.insert(key.to_string(), val_str.to_string());
        }
    }

    if !accept_ranges || total == 0 {
        return single_threaded_download(download_started, &client, url, file_path, &headers, &body, on_progress)
            .await;
    }

    // Multi-part download with range access
    let part_count = total.div_ceil(PART_SIZE);
    let file = File::create(file_path).await?;
    file.set_len(total).await?;

    let file = Arc::new(tokio::sync::Mutex::new(file));
    let progress = Arc::new(tokio::sync::Mutex::new(TransferStats::default()));
    let failure: Arc<tokio::sync::Mutex<Option<String>>> = Arc::new(tokio::sync::Mutex::new(None));

    stream::iter(0..part_count)
        .for_each_concurrent(8, |i| {
            let client = client.clone();
            let file = Arc::clone(&file);
            let progress = Arc::clone(&progress);
            let failure = Arc::clone(&failure);
            let headers = headers.clone();
            let url = url.to_string();
            let on_progress = on_progress.clone();

            async move {
                let part_started = Instant::now();
                let start = i * PART_SIZE;
                let end = min(start + PART_SIZE - 1, total - 1);
                let range_header = format!("bytes={start}-{end}");

                // A silently-dropped part would leave a zero-filled hole in the
                // pre-allocated file (a corrupt book that still "downloads"), so
                // retry and surface the failure instead.
                let expected_len = end - start + 1;
                let mut last_err = String::new();
                let mut fetched = None;
                for _ in 0..3 {
                    let mut req = client.get(&url).header("Range", range_header.as_str());
                    for (key, value) in headers.iter() {
                        req = req.header(key, value);
                    }
                    match req.send().await {
                        // A range covering the whole file may get a plain 200.
                        Ok(resp)
                            if resp.status() == reqwest::StatusCode::PARTIAL_CONTENT
                                || (resp.status() == reqwest::StatusCode::OK
                                    && expected_len == total) =>
                        {
                            match resp.bytes().await {
                                Ok(b) if b.len() as u64 == expected_len => {
                                    fetched = Some(b);
                                    break;
                                }
                                Ok(b) => last_err = format!("short part: {} bytes", b.len()),
                                Err(e) => last_err = e.to_string(),
                            }
                        }
                        Ok(resp) => last_err = format!("status {}", resp.status()),
                        Err(e) => last_err = e.to_string(),
                    }
                }
                let Some(bytes) = fetched else {
                    failure
                        .lock()
                        .await
                        .get_or_insert(format!("part {i} failed: {last_err}"));
                    return;
                };

                {
                    let mut f = file.lock().await;
                    f.seek(std::io::SeekFrom::Start(start)).await.unwrap();
                    f.write_all(&bytes).await.unwrap();
                }

                if DEBUG_DOWNLOAD_TIMING {
                    log::info!(
                        "[part][{}/{}][{}][{:.2}ms]",
                        i + 1,
                        part_count,
                        range_header,
                        part_started.elapsed().as_secs_f64() * 1000.0
                    );
                }

                {
                    let mut stat = progress.lock().await;
                    stat.record_chunk_transfer(bytes.len());
                    let _ = on_progress.send(ProgressPayload {
                        progress: stat.total_transferred,
                        total,
                        transfer_speed: stat.transfer_speed,
                    });
                }
            }
        })
        .await;

    if let Some(msg) = failure.lock().await.take() {
        drop(file);
        let _ = tokio::fs::remove_file(file_path).await;
        return Err(Error::UnexpectedResponse(msg));
    }

    if DEBUG_DOWNLOAD_TIMING {
        log::info!(
            "[download][{part_count} parts][{total}B][{:.2}ms]",
            download_started.elapsed().as_secs_f64() * 1000.0
        );
    }

    Ok(resp_headers)
}

#[command]
pub async fn upload_file(
    app: AppHandle,
    url: &str,
    file_path: &str,
    method: &str,
    headers: HashMap<String, String>,
    on_progress: Channel<ProgressPayload>,
) -> Result<String> {
    ensure_path_allowed(&app, file_path)?;

    let file = File::open(file_path).await?;
    let file_len = file.metadata().await.unwrap().len();

    let client = reqwest::Client::new();
    let mut request = match method.to_uppercase().as_str() {
        "POST" => client.post(url),
        "PUT" => client.put(url),
        _ => return Err(Error::ContentLength("Invalid HTTP method".into())),
    };

    request = request
        .header(reqwest::header::CONTENT_LENGTH, file_len)
        .body(file_to_body(on_progress.clone(), file, file_len));

    for (key, value) in headers {
        request = request.header(&key, value);
    }

    let response = request.send().await?;
    if response.status().is_success() {
        response.text().await.map_err(Into::into)
    } else {
        Err(Error::HttpErrorCode(
            response.status().as_u16(),
            response.text().await.unwrap_or_default(),
        ))
    }
}

/// Opens a file for upload. Android `content://` URIs (what the file picker hands
/// back) can't go through `File::open`; the fs plugin resolves them to a file
/// descriptor via the ContentResolver, so the bytes still never enter the webview.
/// Access to such a URI is enforced by Android itself, so no path scope check applies.
async fn open_upload_file(app: &AppHandle, file_path: &str) -> Result<File> {
    if file_path.starts_with("content://") {
        let url = tauri::Url::parse(file_path)
            .map_err(|e| Error::UnexpectedResponse(format!("invalid content uri: {e}")))?;
        let opts = tauri_plugin_fs::OpenOptions::new().read(true).clone();
        let file = app.fs().open(tauri_plugin_fs::FilePath::Url(url), opts)?;
        return Ok(File::from_std(file));
    }
    ensure_path_allowed(app, file_path)?;
    Ok(File::open(file_path).await?)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadPart {
    field: String,
    file_path: String,
    file_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadResponse {
    status: u16,
    body: String,
    /// Raw `Set-Cookie` values, so JS can merge a rotated session back into its cookie store.
    set_cookies: Vec<String>,
}

/// Upload-cancellation registry: `upload_id` -> flag checked between body
/// chunks. `cancel_upload` flips the flag and drops the entry; the multipart
/// body stream then ends early at the next chunk, which breaks the length
/// promise of `Part::stream_with_length` and fails the request.
fn upload_cancels() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static CANCELS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    CANCELS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Signals an in-flight `upload_multipart` to stop. Returns false when no
/// upload with that id is running (already finished, or cancelled before it
/// had a chance to register).
#[command]
pub fn cancel_upload(upload_id: String) -> bool {
    if let Some(flag) = upload_cancels().lock().unwrap().remove(&upload_id) {
        flag.store(true, Ordering::Relaxed);
        return true;
    }
    false
}

/// Multipart upload streamed from disk. File bytes never cross the JS<->Rust
/// boundary, and the request carries only the caller-supplied headers (the
/// `Cookie` header must be passed explicitly: reqwest here has no cookie jar).
/// `upload_id` names the upload in the cancellation registry (see
/// `cancel_upload`); callers pass a fresh unique id per invocation.
#[command]
pub async fn upload_multipart(
    app: AppHandle,
    upload_id: &str,
    url: &str,
    fields: Vec<(String, String)>,
    files: Vec<UploadPart>,
    headers: HashMap<String, String>,
    on_progress: Channel<ProgressPayload>,
) -> Result<UploadResponse> {
    let mut opened = Vec::with_capacity(files.len());
    let mut total = 0u64;
    for part in &files {
        let file = open_upload_file(&app, &part.file_path).await?;
        let len = file.metadata().await?.len();
        total += len;
        opened.push((file, len));
    }

    let cancelled = Arc::new(AtomicBool::new(false));
    upload_cancels()
        .lock()
        .unwrap()
        .insert(upload_id.to_string(), Arc::clone(&cancelled));

    let stats = Arc::new(std::sync::Mutex::new(TransferStats::default()));
    let mut form = reqwest::multipart::Form::new();
    for (name, value) in fields {
        form = form.text(name, value);
    }
    for (part, (file, len)) in files.into_iter().zip(opened) {
        let stream = FramedRead::new(file, BytesCodec::new())
            .map_ok(|r| r.freeze())
            .try_take_while({
                let cancelled = Arc::clone(&cancelled);
                move |_| std::future::ready(Ok(!cancelled.load(Ordering::Relaxed)))
            });
        let stats = Arc::clone(&stats);
        let channel = on_progress.clone();
        let body = reqwest::Body::wrap_stream(ReadProgressStream::new(
            stream,
            Box::new(move |chunk, _| {
                let mut s = stats.lock().unwrap();
                s.record_chunk_transfer(chunk as usize);
                let _ = channel.send(ProgressPayload {
                    progress: s.total_transferred,
                    total,
                    transfer_speed: s.transfer_speed,
                });
            }),
        ));
        form = form.part(
            part.field,
            reqwest::multipart::Part::stream_with_length(body, len).file_name(part.file_name),
        );
    }

    // A connect timeout keeps a dead server from pinning the upload slot
    // forever; the body itself is only bounded by the cancellation registry.
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .build()?;
    let mut request = client.post(url).multipart(form);
    for (key, value) in headers {
        request = request.header(&key, value);
    }

    let response = request.send().await;
    upload_cancels().lock().unwrap().remove(upload_id);
    let response = response?;
    let status = response.status().as_u16();
    let set_cookies = response
        .headers()
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok().map(String::from))
        .collect();
    let body = response.text().await?;
    Ok(UploadResponse { status, body, set_cookies })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_upload_only_signals_registered_id() {
        let flag = Arc::new(AtomicBool::new(false));
        upload_cancels()
            .lock()
            .unwrap()
            .insert("test-upload".to_string(), Arc::clone(&flag));
        assert!(cancel_upload("test-upload".to_string()));
        assert!(flag.load(Ordering::Relaxed));
        // Already removed by the first cancel: not signalled again.
        assert!(!cancel_upload("test-upload".to_string()));
        assert!(!cancel_upload("unknown-upload".to_string()));
    }
}

fn file_to_body(channel: Channel<ProgressPayload>, file: File, file_len: u64) -> reqwest::Body {
    let stream = FramedRead::new(file, BytesCodec::new()).map_ok(|r| r.freeze());

    let mut stats = TransferStats::default();
    reqwest::Body::wrap_stream(ReadProgressStream::new(
        stream,
        Box::new(move |progress_chunk, _progress_total| {
            stats.record_chunk_transfer(progress_chunk as usize);
            let _ = channel.send(ProgressPayload {
                progress: stats.total_transferred,
                total: file_len,
                transfer_speed: stats.transfer_speed,
            });
        }),
    ))
}

#[cfg(test)]
mod tests_paths {
    use super::{has_disallowed_components, is_within_app_storage};

    #[test]
    fn app_storage_fallback_accepts_app_paths() {
        let id = "com.bilingify.readest";
        // Covers, dictionaries, books, gloss packs — under the `Readest` data dir.
        assert!(is_within_app_storage(
            "/data/user/0/com.bilingify.readest/Readest/Books/abc/cover.png",
            id
        ));
        assert!(is_within_app_storage(
            "/data/user/0/com.bilingify.readest/Readest/Dictionaries/x/d.mdx",
            id
        ));
        // Cache-dir downloads (e.g. OPDS) carry no `Readest` segment but are still
        // inside the app sandbox, matched via the bundle identifier.
        assert!(is_within_app_storage(
            "/data/user/0/com.bilingify.readest/cache/opds-book.epub",
            id
        ));
        // Foreign targets carry neither segment and stay blocked.
        assert!(!is_within_app_storage("/home/user/.ssh/id_rsa", id));
        assert!(!is_within_app_storage("/etc/passwd", id));
    }

    #[test]
    fn rejects_relative_and_traversal_paths() {
        // Relative paths can't be reasoned about against an absolute scope.
        assert!(has_disallowed_components("relative/file.epub"));
        assert!(has_disallowed_components("file.epub"));
        // `..` traversal, whether the path is relative or absolute.
        assert!(has_disallowed_components("foo/../bar"));
        assert!(has_disallowed_components(
            "/home/user/Readest/../../.ssh/id_rsa"
        ));
    }

    #[cfg(unix)]
    #[test]
    fn accepts_plain_absolute_paths() {
        assert!(!has_disallowed_components(
            "/Users/x/Library/Caches/app/book.epub"
        ));
        assert!(!has_disallowed_components("/Users/x/Readest/Books/h.epub"));
    }

    #[cfg(windows)]
    #[test]
    fn accepts_plain_absolute_paths_windows() {
        assert!(!has_disallowed_components(
            "C:\\Users\\x\\AppData\\Roaming\\Readest\\Books\\h.epub"
        ));
    }
}
