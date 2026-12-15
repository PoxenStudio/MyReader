// Loopback HTTP server that makes audiobook tracks playable by a plain
// `<audio src=...>` element on every Tauri target.
//
// Why a local HTTP server instead of blob URLs / custom URI schemes:
//
// - The webview's native media loader cannot see plugin-http's cookie jar, so
//   pointing it at MyBooks directly 401s. This server replays the session
//   cookie (and NAS User-Agent) on the upstream request.
// - Fetching the whole file into a Blob (the old behaviour) means playback
//   cannot start until the last byte arrives, and a 1 GB m4b doubles memory
//   use. Here the webview keeps doing its own Range requests; this process
//   only relays bytes.
// - A custom URI scheme is not an option: Android WebView re-applies Range
//   offsets to intercepted responses (Chromium 40739128, see range_file.rs)
//   and iOS WKURLSchemeHandler does not serve media loads. A real HTTP server
//   is a normal origin for the media stack.
//
// Routes (all require the run-scoped token; only bind 127.0.0.1):
//
//   GET|HEAD /s/<token>/r/<bookId>/<filename>
//        → <upstream>/api/audio/<bookId>/<filename>, replaying Cookie and
//          Range/If-Range, streaming the upstream body back.
//   GET|HEAD /s/<token>/l?path=<percent-encoded absolute path>
//        → local file under the caller-provided Books root, Range supported.
//
// Security notes: the token only keeps unrelated local processes from poking
// the port (it is not a credential); the upstream base is fixed at start time
// so the port cannot be used as an SSRF pivot, and local reads are confined to
// the canonicalized Books directory. Cookies never appear in media URLs.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use serde::Serialize;
use tauri::State;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, RwLock};

const REQUEST_HEAD_LIMIT: usize = 64 * 1024;
const STREAM_CHUNK_SIZE: usize = 64 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_HEAD_TIMEOUT: Duration = Duration::from_secs(15);
/// Upstream time allowed to answer headers / produce the next body chunk.
const UPSTREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(30);
/// Time allowed for one write to the WebView connection. Generous because a
/// paused media element stops reading its socket until the user resumes.
const CLIENT_WRITE_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone)]
struct StreamConfig {
    client: reqwest::Client,
    upstream_base: String,
    cookie: String,
    user_agent: Option<String>,
    local_root: Option<PathBuf>,
}

struct ServerHandle {
    port: u16,
    token: String,
    config: Arc<RwLock<StreamConfig>>,
    shutdown: watch::Sender<bool>,
    /// Set by the accept loop if it exits on a fatal error. `start` rebuilds
    /// instead of silently returning the dead port/token.
    dead: Arc<AtomicBool>,
}

/// Tauri-managed state: at most one loopback server per app process.
pub struct StreamState {
    inner: tokio::sync::Mutex<Option<ServerHandle>>,
}

impl Default for StreamState {
    fn default() -> Self {
        Self {
            inner: tokio::sync::Mutex::new(None),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamServerInfo {
    pub port: u16,
    pub token: String,
}

/// Start the loopback server (or update auth of the running one) and return
/// the port/token the webview needs to build media URLs.
#[tauri::command]
pub async fn audiobook_stream_start(
    state: State<'_, StreamState>,
    upstream_base: String,
    cookie: String,
    user_agent: Option<String>,
    local_root: Option<String>,
) -> Result<StreamServerInfo, String> {
    let upstream_base = upstream_base.trim_end_matches('/').to_string();
    let parsed = reqwest::Url::parse(&upstream_base)
        .map_err(|err| format!("invalid upstream base: {err}"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("upstream base must be http(s)".to_string());
    }
    if parsed.host_str().is_none() {
        return Err("upstream base has no host".to_string());
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("upstream base must not contain credentials/query/fragment".to_string());
    }

    let local_root = match local_root.filter(|value| !value.trim().is_empty()) {
        Some(value) => {
            let path = PathBuf::from(value);
            // Do not trust the webview to point the local route at an
            // arbitrary directory: the JS side always passes Books/audiobooks,
            // so anything else is either a bug or an attempt to widen the
            // file-serving scope. Check the caller-supplied name BEFORE
            // resolving: when Books/audiobooks is a junction/symlink,
            // canonicalize() yields the target's name and would reject a
            // perfectly legitimate cache path — failing the whole transport,
            // remote streaming included.
            if !is_audiobooks_root(&path) {
                return Err("local root must be the audiobooks directory".to_string());
            }
            // The Books directory may not exist yet (no audiobook downloaded
            // so far). Keep the raw path; serve_local canonicalizes lazily so
            // a directory created later starts working without restarting.
            Some(std::fs::canonicalize(&path).unwrap_or(path))
        }
        None => None,
    };

    let mut guard = state.inner.lock().await;
    if let Some(handle) = guard.as_ref() {
        if !handle.dead.load(Ordering::Relaxed) {
            let mut config = handle.config.write().await;
            config.upstream_base = upstream_base;
            config.cookie = cookie;
            config.user_agent = user_agent;
            config.local_root = local_root;
            return Ok(StreamServerInfo {
                port: handle.port,
                token: handle.token.clone(),
            });
        }
        // The accept loop died on a fatal error; drop the zombie handle and
        // rebuild with a fresh listener/token below.
        *guard = None;
    }

    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .build()
        .map_err(|err| format!("failed to build HTTP client: {err}"))?;

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|err| format!("failed to bind loopback port: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("failed to read loopback port: {err}"))?
        .port();

    let token = random_token();
    let config = Arc::new(RwLock::new(StreamConfig {
        client,
        upstream_base,
        cookie,
        user_agent,
        local_root,
    }));
    let (shutdown, mut shutdown_rx) = watch::channel(false);

    let loop_config = config.clone();
    let loop_token = token.clone();
    let dead = Arc::new(AtomicBool::new(false));
    let loop_dead = dead.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => break,
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, _)) => {
                            let config = loop_config.clone();
                            let token = loop_token.clone();
                            tauri::async_runtime::spawn(async move {
                                handle_connection(stream, token, config).await;
                            });
                        }
                        Err(err) => {
                            // A transient accept error (RST before accept,
                            // fd exhaustion under load) must not permanently
                            // kill the server while the state still advertises
                            // its port/token.
                            let transient = matches!(
                                err.kind(),
                                std::io::ErrorKind::Interrupted
                                    | std::io::ErrorKind::WouldBlock
                                    | std::io::ErrorKind::ConnectionAborted
                                    | std::io::ErrorKind::ConnectionReset
                                    | std::io::ErrorKind::TimedOut
                            ) || matches!(
                                err.raw_os_error(),
                                // ENFILE/EMFILE (Unix) and WSAEMFILE/WSAENOBUFS/
                                // WSAECONNRESET (Windows).
                                Some(23) | Some(24) | Some(10024) | Some(10054) | Some(10055)
                            );
                            if transient {
                                log::warn!("[audiobook-stream] transient accept error: {err}");
                                tokio::time::sleep(Duration::from_millis(100)).await;
                                continue;
                            }
                            log::error!("[audiobook-stream] accept failed fatally: {err}");
                            loop_dead.store(true, Ordering::Relaxed);
                            break;
                        }
                    }
                }
            }
        }
    });

    *guard = Some(ServerHandle {
        port,
        token: token.clone(),
        config,
        shutdown,
        dead,
    });
    Ok(StreamServerInfo { port, token })
}

/// Refresh the cookie/User-Agent after a MyBooks session refresh.
#[tauri::command]
pub async fn audiobook_stream_update_auth(
    state: State<'_, StreamState>,
    cookie: String,
    user_agent: Option<String>,
) -> Result<(), String> {
    let guard = state.inner.lock().await;
    let Some(handle) = guard.as_ref() else {
        return Ok(());
    };
    let mut config = handle.config.write().await;
    config.cookie = cookie;
    config.user_agent = user_agent;
    Ok(())
}

/// Stop the loopback server. Playback URLs become invalid afterwards; the JS
/// side only calls this when leaving the audiobook feature entirely.
#[tauri::command]
pub async fn audiobook_stream_stop(state: State<'_, StreamState>) -> Result<(), String> {
    let mut guard = state.inner.lock().await;
    if let Some(handle) = guard.take() {
        let _ = handle.shutdown.send(true);
    }
    Ok(())
}

fn random_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

struct Request {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

fn parse_request_head(head: &str) -> Option<Request> {
    let mut lines = head.split("\r\n");
    let mut request_line = lines.next()?.split_whitespace();
    let method = request_line.next()?.to_ascii_uppercase();
    let target = request_line.next()?.to_string();
    let version = request_line.next()?;
    if !version.starts_with("HTTP/1.") {
        return None;
    }

    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        let (name, value) = line.split_once(':')?;
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
    }
    Some(Request {
        method,
        target,
        headers,
    })
}

async fn read_request_head(stream: &mut TcpStream) -> std::io::Result<Option<String>> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];
    loop {
        if buffer.len() > REQUEST_HEAD_LIMIT {
            return Ok(None);
        }
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            return Ok(None);
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(end) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buffer[..end + 4]).into_owned();
            return Ok(Some(head));
        }
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    token: String,
    config: Arc<RwLock<StreamConfig>>,
) {
    let _ = stream.set_nodelay(true);

    let head = match tokio::time::timeout(REQUEST_HEAD_TIMEOUT, read_request_head(&mut stream)).await
    {
        Ok(Ok(Some(head))) => head,
        _ => return,
    };
    let request = match parse_request_head(&head) {
        Some(request) => request,
        None => {
            let _ = write_empty_response(&mut stream, 400).await;
            return;
        }
    };

    if request.method != "GET" && request.method != "HEAD" {
        let _ = write_empty_response(&mut stream, 405).await;
        return;
    }

    let route = match parse_route(&request.target, &token) {
        Ok(route) => route,
        Err(status) => {
            let _ = write_empty_response(&mut stream, status).await;
            return;
        }
    };

    let config = config.read().await.clone();
    match route {
        Route::Remote {
            book_id,
            filename,
        } => proxy_remote(&mut stream, &config, &request, &book_id, &filename).await,
        Route::Local { path } => serve_local(&mut stream, &config, &request, &path).await,
    }
}

#[derive(Debug)]
enum Route {
    Remote { book_id: String, filename: String },
    Local { path: PathBuf },
}
fn parse_route(target: &str, expected_token: &str) -> Result<Route, u16> {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    if segments.first() != Some(&"s") {
        return Err(404);
    }
    let Some(token) = segments.get(1) else {
        return Err(404);
    };
    if !token_matches(token, expected_token) {
        return Err(403);
    }
    match segments.get(2).copied() {
        Some("r") => {
            let Some(book_id) = segments.get(3) else {
                return Err(404);
            };
            if book_id.is_empty() || !book_id.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err(400);
            }
            let raw_filename = segments[4..].join("/");
            if raw_filename.is_empty() {
                return Err(404);
            }
            let filename = percent_decode(&raw_filename).ok_or(400u16)?;
            if filename == "."
                || filename == ".."
                || filename
                    .chars()
                    .any(|ch| matches!(ch, '/' | '\\' | '\0' | '\r' | '\n'))
            {
                return Err(400);
            }
            Ok(Route::Remote {
                book_id: (*book_id).to_string(),
                filename,
            })
        }
        Some("l") => {
            let raw_path = query
                .split('&')
                .find_map(|pair| pair.strip_prefix("path="))
                .ok_or(400u16)?;
            let decoded = percent_decode(raw_path).ok_or(400u16)?;
            if decoded.is_empty() || decoded.contains('\0') {
                return Err(400);
            }
            Ok(Route::Local {
                path: PathBuf::from(decoded),
            })
        }
        _ => Err(404),
    }
}

fn token_matches(candidate: &str, expected: &str) -> bool {
    let candidate = candidate.as_bytes();
    let expected = expected.as_bytes();
    if candidate.len() != expected.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in candidate.iter().zip(expected) {
        diff |= left ^ right;
    }
    diff == 0
}

fn percent_decode(value: &str) -> Option<String> {
    percent_encoding::percent_decode_str(value)
        .decode_utf8()
        .ok()
        .map(|decoded| decoded.into_owned())
}

fn build_upstream_url(base: &str, book_id: &str, filename: &str) -> Option<reqwest::Url> {
    // No trailing slash before push(): `path_segments_mut().push()` appends a
    // segment without first dropping the empty trailing one, so a
    // `.../api/audio/8855/` base produced `/api/audio/8855//<file>` — MyBooks
    // 404s that, the loopback load fails, and playback falls back to a
    // whole-file blob download.
    let mut url = reqwest::Url::parse(&format!("{base}/api/audio/{book_id}")).ok()?;
    url.path_segments_mut().ok()?.push(filename);
    Some(url)
}

async fn proxy_remote(
    stream: &mut TcpStream,
    config: &StreamConfig,
    request: &Request,
    book_id: &str,
    filename: &str,
) {
    let Some(url) = build_upstream_url(&config.upstream_base, book_id, filename) else {
        let _ = write_empty_response(stream, 400).await;
        return;
    };

    let probe = request.method == "HEAD";
    let mut builder = config
        .client
        .get(url)
        .header("Accept", "*/*")
        // We do not decode compressed bodies; ask upstream for raw bytes so
        // Content-Length/Content-Range stay meaningful.
        .header("Accept-Encoding", "identity");
    match request.header("range") {
        Some(range) => builder = builder.header("Range", range),
        None if probe => builder = builder.header("Range", "bytes=0-0"),
        None => {}
    }
    if let Some(if_range) = request.header("if-range") {
        builder = builder.header("If-Range", if_range);
    }
    if !config.cookie.is_empty() {
        builder = builder.header("Cookie", config.cookie.as_str());
    }
    if let Some(user_agent) = &config.user_agent {
        builder = builder.header("User-Agent", user_agent.as_str());
    }

    let upstream = match tokio::time::timeout(UPSTREAM_IDLE_TIMEOUT, builder.send()).await {
        Ok(Ok(response)) => response,
        Ok(Err(err)) => {
            // without_url(): reqwest's Display includes the full request URL;
            // keep tokens/paths out of logs.
            log::warn!(
                "[audiobook-stream] upstream request failed: {}",
                err.without_url()
            );
            let _ = write_empty_response(stream, 502).await;
            return;
        }
        Err(_) => {
            log::warn!("[audiobook-stream] upstream response headers timed out");
            let _ = write_empty_response(stream, 504).await;
            return;
        }
    };

    let status = upstream.status().as_u16();
    if probe {
        if status >= 400 {
            let _ = write_empty_response(stream, status).await;
            return;
        }
        let headers = upstream.headers();
        let range_total = content_range_total(header_value(headers, "content-range"));
        let total = range_total.clone().or_else(|| {
            if status == 200 {
                header_value(headers, "content-length").map(str::to_string)
            } else {
                None
            }
        });
        let mut response_headers: Vec<(&'static str, String)> =
            vec![("Cache-Control", "no-store".to_string())];
        if range_total.is_some()
            || header_value(headers, "accept-ranges")
                .is_some_and(|value| value.eq_ignore_ascii_case("bytes"))
        {
            response_headers.push(("Accept-Ranges", "bytes".to_string()));
        }
        push_header(&mut response_headers, headers, "content-type");
        if let Some(total) = total {
            if total.bytes().all(|byte| byte.is_ascii_digit()) {
                response_headers.push(("Content-Length", total));
            }
        }
        push_header(&mut response_headers, headers, "etag");
        push_header(&mut response_headers, headers, "last-modified");
        let _ = write_response_head(stream, 200, &response_headers, None).await;
        return;
    }

    let headers = upstream.headers();
    let mut response_headers: Vec<(&'static str, String)> =
        vec![("Cache-Control", "no-store".to_string())];
    if status == 206
        || header_value(headers, "accept-ranges")
            .is_some_and(|value| value.eq_ignore_ascii_case("bytes"))
    {
        response_headers.push(("Accept-Ranges", "bytes".to_string()));
    }
    for name in ["content-type", "etag", "last-modified"] {
        push_header(&mut response_headers, headers, name);
    }
    // MyBooks does not clamp an explicit `end` to EOF, so its 206 can
    // advertise more bytes than it sends. Clamp here; the body ends at EOF
    // anyway, so the corrected length matches the bytes actually relayed.
    let clamped_range = if status == 206 {
        header_value(headers, "content-range").and_then(parse_content_range)
    } else {
        None
    };
    if let Some((start, end, total)) = clamped_range {
        if start >= total || end < start {
            // Malformed upstream 206: start past EOF, or a reversed range
            // (MyBooks echoes a hand-crafted `bytes=100-50` verbatim). Do not
            // relay an invalid `first-byte-pos > last-byte-pos` Content-Range
            // or a negative/absurd length; answer as a correct server would.
            let _ = write_response_head(
                stream,
                416,
                &[("Content-Range", format!("bytes */{total}"))],
                Some(0),
            )
            .await;
            return;
        }
        let end = end.min(total.saturating_sub(1));
        let length = end - start + 1;
        response_headers.push(("Content-Range", format!("bytes {start}-{end}/{total}")));
        response_headers.push(("Content-Length", length.to_string()));
    } else {
        push_header(&mut response_headers, headers, "content-range");
        // Only a syntactically valid length is safe to relay; without one the
        // body is delimited by closing the connection.
        if let Some(length) = header_value(headers, "content-length")
            .filter(|value| value.bytes().all(|byte| byte.is_ascii_digit()))
        {
            response_headers.push(("Content-Length", length.to_string()));
        }
    }

    if write_response_head(stream, status, &response_headers, None)
        .await
        .is_err()
    {
        return;
    }

    let mut body = upstream.bytes_stream();
    loop {
        let next = match tokio::time::timeout(UPSTREAM_IDLE_TIMEOUT, body.next()).await {
            Ok(next) => next,
            Err(_) => {
                log::warn!("[audiobook-stream] upstream body stalled");
                break;
            }
        };
        let Some(chunk) = next else { break };
        match chunk {
            Ok(bytes) => {
                let written =
                    tokio::time::timeout(CLIENT_WRITE_TIMEOUT, stream.write_all(&bytes)).await;
                if !matches!(written, Ok(Ok(()))) {
                    break;
                }
            }
            Err(err) => {
                log::warn!(
                    "[audiobook-stream] upstream body failed: {}",
                    err.without_url()
                );
                break;
            }
        }
    }
    let _ = stream.shutdown().await;
}

async fn serve_local(
    stream: &mut TcpStream,
    config: &StreamConfig,
    request: &Request,
    requested: &Path,
) {
    let Some(root) = &config.local_root else {
        let _ = write_empty_response(stream, 404).await;
        return;
    };
    let root = match tokio::fs::canonicalize(root).await {
        Ok(root) => root,
        Err(_) => {
            let _ = write_empty_response(stream, 404).await;
            return;
        }
    };
    let path = match tokio::fs::canonicalize(requested).await {
        Ok(path) => path,
        Err(_) => {
            let _ = write_empty_response(stream, 404).await;
            return;
        }
    };
    if !path.starts_with(&root) {
        let _ = write_empty_response(stream, 403).await;
        return;
    }
    // The local route exists only for audiobook files; refusing other
    // extensions keeps a leaked token from reading library books/covers.
    if !is_allowed_audio_path(&path) {
        let _ = write_empty_response(stream, 403).await;
        return;
    }

    // Open before writing any response headers: a file removed between the
    // metadata check and the read must yield a real error, not a 200/206
    // whose Content-Length is larger than the bytes we can send.
    let mut file = match tokio::fs::File::open(&path).await {
        Ok(file) => file,
        Err(err) => {
            let status = match err.kind() {
                std::io::ErrorKind::NotFound => 404,
                std::io::ErrorKind::PermissionDenied => 403,
                _ => 500,
            };
            let _ = write_empty_response(stream, status).await;
            return;
        }
    };
    let metadata = match file.metadata().await {
        Ok(metadata) if metadata.is_file() => metadata,
        _ => {
            let _ = write_empty_response(stream, 404).await;
            return;
        }
    };
    let size = metadata.len();
    let content_type = audio_content_type(&path);

    let range = match request.header("range") {
        Some(value) => parse_range(value, size),
        None => RangeRequest::Ignore,
    };
    let (start, end, status) = match range {
        RangeRequest::Satisfiable(start, end) => (start, end, 206),
        RangeRequest::Ignore => (0, size.saturating_sub(1), 200),
        RangeRequest::Unsatisfiable => {
            let _ = write_response_head(
                stream,
                416,
                &[("Content-Range", format!("bytes */{size}"))],
                Some(0),
            )
            .await;
            return;
        }
    };
    let length = if size == 0 { 0 } else { end - start + 1 };
    if status == 206 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        let _ = write_empty_response(stream, 500).await;
        return;
    }

    let mut response_headers: Vec<(&'static str, String)> = vec![
        ("Content-Type", content_type.to_string()),
        ("Content-Length", length.to_string()),
        ("Accept-Ranges", "bytes".to_string()),
        ("Cache-Control", "no-store".to_string()),
    ];
    if status == 206 {
        response_headers.push(("Content-Range", format!("bytes {start}-{end}/{size}")));
    }
    if write_response_head(stream, status, &response_headers, None)
        .await
        .is_err()
    {
        return;
    }
    if request.method == "HEAD" || length == 0 {
        return;
    }

    let mut remaining = length;
    let mut buffer = vec![0u8; STREAM_CHUNK_SIZE];
    while remaining > 0 {
        let want = remaining.min(buffer.len() as u64) as usize;
        match file.read(&mut buffer[..want]).await {
            Ok(0) => break,
            Ok(read) => {
                let written =
                    tokio::time::timeout(CLIENT_WRITE_TIMEOUT, stream.write_all(&buffer[..read]))
                        .await;
                if !matches!(written, Ok(Ok(()))) {
                    break;
                }
                remaining -= read as u64;
            }
            Err(_) => break,
        }
    }
    let _ = stream.shutdown().await;
}

#[derive(Debug, PartialEq, Eq)]
enum RangeRequest {
    /// No Range header, or a malformed/multi-range value we choose to ignore:
    /// the response is the full 200 body (RFC 9110 §14.2 allows ignoring it).
    Ignore,
    /// Inclusive byte range that exists in the file.
    Satisfiable(u64, u64),
    /// Well-formed range that cannot be served (start past EOF, empty file).
    Unsatisfiable,
}

fn is_allowed_audio_path(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .is_some_and(|extension| {
            matches!(
                extension.as_str(),
                "mp3" | "m4a" | "m4b" | "mp4" | "wav" | "wma" | "opus" | "ogg" | "flac" | "aac"
            )
        })
}

fn is_audiobooks_root(root: &Path) -> bool {
    root.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("audiobooks"))
}

fn parse_range(value: &str, size: u64) -> RangeRequest {
    let Some(spec) = value.trim().strip_prefix("bytes=") else {
        return RangeRequest::Ignore;
    };
    if spec.contains(',') {
        // Multi-range is legal but never used by media elements; a full 200
        // is a valid response and simpler than multipart/byteranges.
        return RangeRequest::Ignore;
    }
    let Some((start_str, end_str)) = spec.split_once('-') else {
        return RangeRequest::Ignore;
    };
    if start_str.is_empty() {
        let Ok(suffix) = end_str.parse::<u64>() else {
            return RangeRequest::Ignore;
        };
        if suffix == 0 || size == 0 {
            return RangeRequest::Unsatisfiable;
        }
        return RangeRequest::Satisfiable(size.saturating_sub(suffix), size - 1);
    }
    let Ok(start) = start_str.parse::<u64>() else {
        return RangeRequest::Ignore;
    };
    if size == 0 || start >= size {
        return RangeRequest::Unsatisfiable;
    }
    let end = if end_str.is_empty() {
        size - 1
    } else {
        match end_str.parse::<u64>() {
            Ok(end) => end.min(size - 1),
            Err(_) => return RangeRequest::Ignore,
        }
    };
    if end < start {
        return RangeRequest::Ignore;
    }
    RangeRequest::Satisfiable(start, end)
}

fn content_range_total(value: Option<&str>) -> Option<String> {
    let value = value?.trim();
    let (_, total) = value.rsplit_once('/')?;
    if total.bytes().all(|byte| byte.is_ascii_digit()) {
        Some(total.to_string())
    } else {
        None
    }
}

/// `bytes <start>-<end>/<total>` → `(start, end, total)`.
fn parse_content_range(value: &str) -> Option<(u64, u64, u64)> {
    let spec = value.trim().strip_prefix("bytes")?.trim();
    let (range, total) = spec.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    Some((
        start.trim().parse().ok()?,
        end.trim().parse().ok()?,
        total.trim().parse().ok()?,
    ))
}

fn header_value<'a>(
    headers: &'a reqwest::header::HeaderMap,
    name: &str,
) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

fn push_header(
    target: &mut Vec<(&'static str, String)>,
    headers: &reqwest::header::HeaderMap,
    name: &'static str,
) {
    if let Some(value) = header_value(headers, name) {
        target.push((header_display_name(name), value.to_string()));
    }
}

fn header_display_name(name: &'static str) -> &'static str {
    match name {
        "content-type" => "Content-Type",
        "content-length" => "Content-Length",
        "content-range" => "Content-Range",
        "etag" => "ETag",
        "last-modified" => "Last-Modified",
        _ => name,
    }
}

fn audio_content_type(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase);
    match extension.as_deref() {
        Some("mp3") => "audio/mpeg",
        Some("m4a") | Some("m4b") | Some("mp4") => "audio/mp4",
        Some("wav") => "audio/wav",
        Some("wma") => "audio/x-ms-wma",
        Some("opus") => "audio/opus",
        Some("ogg") => "audio/ogg",
        Some("flac") => "audio/flac",
        Some("aac") => "audio/aac",
        _ => "application/octet-stream",
    }
}

fn reason_phrase(status: u16) -> &'static str {
    match status {
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        _ => "",
    }
}

async fn write_empty_response(stream: &mut TcpStream, status: u16) -> std::io::Result<()> {
    write_response_head(stream, status, &[], Some(0)).await
}

async fn write_response_head(
    stream: &mut TcpStream,
    status: u16,
    headers: &[(&str, String)],
    content_length: Option<u64>,
) -> std::io::Result<()> {
    let head = build_response_head(status, headers, content_length);
    stream.write_all(head.as_bytes()).await?;
    stream.flush().await
}

/// Serialize an HTTP/1.1 response head. The CRLF after the status line is
/// mandatory: without it the first header is glued onto the status line
/// (`HTTP/1.1 404 Not FoundContent-Length: 0`), which lenient clients like
/// curl tolerate but Chromium rejects outright with
/// ERR_INVALID_HTTP_RESPONSE — every <audio> load then fails instantly.
fn build_response_head(
    status: u16,
    headers: &[(&str, String)],
    content_length: Option<u64>,
) -> String {
    let mut head = String::with_capacity(256);
    head.push_str("HTTP/1.1 ");
    head.push_str(&status.to_string());
    the_reason(&mut head, status);
    head.push_str("\r\n");
    for (name, value) in headers {
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    if let Some(length) = content_length {
        head.push_str("Content-Length: ");
        head.push_str(&length.to_string());
        head.push_str("\r\n");
    }
    head.push_str("Connection: close\r\n\r\n");
    head
}

fn the_reason(head: &mut String, status: u16) {
    // The status line always carries SP before the (possibly empty) reason.
    head.push(' ');
    head.push_str(reason_phrase(status));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_closed_open_and_suffix_ranges() {
        assert_eq!(
            parse_range("bytes=0-99", 1000),
            RangeRequest::Satisfiable(0, 99)
        );
        assert_eq!(
            parse_range("bytes=100-", 1000),
            RangeRequest::Satisfiable(100, 999)
        );
        assert_eq!(
            parse_range("bytes=-100", 1000),
            RangeRequest::Satisfiable(900, 999)
        );
        assert_eq!(
            parse_range("bytes=0-9999", 1000),
            RangeRequest::Satisfiable(0, 999)
        );
        assert_eq!(
            parse_range("bytes=-5000", 1000),
            RangeRequest::Satisfiable(0, 999)
        );
    }

    #[test]
    fn distinguishes_ignored_and_unsatisfiable_ranges() {
        // Unservable but well-formed: 416 with `bytes */size`.
        assert_eq!(parse_range("bytes=1000-", 1000), RangeRequest::Unsatisfiable);
        assert_eq!(parse_range("bytes=-0", 1000), RangeRequest::Unsatisfiable);
        assert_eq!(parse_range("bytes=0-1", 0), RangeRequest::Unsatisfiable);
        assert_eq!(parse_range("bytes=0-", 0), RangeRequest::Unsatisfiable);
        // Malformed / multi-range: ignored, answer with the full 200 body.
        assert_eq!(parse_range("bytes=10-5", 1000), RangeRequest::Ignore);
        assert_eq!(parse_range("bytes=0-10,20-30", 1000), RangeRequest::Ignore);
        assert_eq!(parse_range("items=0-1", 1000), RangeRequest::Ignore);
        assert_eq!(parse_range("bytes=abc-", 1000), RangeRequest::Ignore);
    }

    #[test]
    fn only_audio_extensions_are_served_locally() {
        assert!(is_allowed_audio_path(Path::new("a/b/ch1.MP3")));
        assert!(is_allowed_audio_path(Path::new("a/b/book.m4b")));
        assert!(!is_allowed_audio_path(Path::new("a/b/secret.epub")));
        assert!(!is_allowed_audio_path(Path::new("a/b/no-extension")));
    }

    #[test]
    fn local_root_must_be_the_audiobooks_directory() {
        assert!(is_audiobooks_root(Path::new("C:/App/Books/audiobooks")));
        assert!(is_audiobooks_root(Path::new("C:/App/Books/AudioBooks")));
        assert!(!is_audiobooks_root(Path::new("C:/App/Books")));
        assert!(!is_audiobooks_root(Path::new("C:/Music")));
    }

    #[test]
    fn parses_request_line_and_headers() {
        let request = parse_request_head(
            "GET /s/abc/r/12/ch%201.wav HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=0-1\r\n\r\n",
        )
        .expect("request");
        assert_eq!(request.method, "GET");
        assert_eq!(request.target, "/s/abc/r/12/ch%201.wav");
        assert_eq!(request.header("range"), Some("bytes=0-1"));
    }

    #[test]
    fn routes_remote_and_local_targets() {
        match parse_route("/s/abc/r/12/ch%201.wav", "abc").expect("remote") {
            Route::Remote {
                book_id,
                filename,
            } => {
                assert_eq!(book_id, "12");
                assert_eq!(filename, "ch 1.wav");
            }
            Route::Local { .. } => panic!("expected remote route"),
        }
        match parse_route("/s/abc/l?path=%2Ftmp%2Fa%20b.mp3", "abc").expect("local") {
            Route::Local { path } => assert_eq!(path, PathBuf::from("/tmp/a b.mp3")),
            Route::Remote { .. } => panic!("expected local route"),
        }
    }

    #[test]
    fn rejects_bad_tokens_and_paths() {
        assert_eq!(parse_route("/s/nope/r/1/a.wav", "abc").unwrap_err(), 403);
        assert_eq!(parse_route("/s/abc/r/1/..%2Fsecret.wav", "abc").unwrap_err(), 400);
        assert_eq!(parse_route("/s/abc/r/x/a.wav", "abc").unwrap_err(), 400);
        assert_eq!(parse_route("/s/abc/l", "abc").unwrap_err(), 400);
    }

    #[test]
    fn extracts_total_from_content_range() {
        assert_eq!(
            content_range_total(Some("bytes 0-0/12345")),
            Some("12345".to_string())
        );
        assert_eq!(content_range_total(Some("bytes 0-0/*")), None);
        assert_eq!(content_range_total(None), None);
    }

    #[test]
    fn parses_content_range_for_clamping() {
        assert_eq!(
            parse_content_range("bytes 100-999/500"),
            Some((100, 999, 500))
        );
        assert_eq!(parse_content_range("bytes 0-0/1"), Some((0, 0, 1)));
        assert_eq!(parse_content_range("bytes */500"), None);
        assert_eq!(parse_content_range("bytes 0-1/*"), None);
    }

    #[test]
    fn builds_upstream_url_without_a_double_slash() {
        let url =
            build_upstream_url("https://mybooks.example.com", "8855", "0001 制作说明.wav")
                .expect("upstream url");
        assert!(!url.path().contains("//"), "double slash in {}", url.path());
        assert!(url.path().starts_with("/api/audio/8855/"));
        assert!(url.path().ends_with(".wav"));
        assert_eq!(url.path().matches('/').count(), 4);
    }

    #[test]
    fn response_head_terminates_the_status_line() {
        // The status line must end with CRLF; otherwise Chromium parses the
        // first header as part of the reason phrase and rejects the response.
        assert_eq!(
            build_response_head(404, &[], Some(0)),
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        assert_eq!(
            build_response_head(
                206,
                &[
                    ("Accept-Ranges", "bytes".to_string()),
                    ("Content-Range", "bytes 0-99/1000".to_string()),
                ],
                Some(100),
            ),
            concat!(
                "HTTP/1.1 206 Partial Content\r\n",
                "Accept-Ranges: bytes\r\n",
                "Content-Range: bytes 0-99/1000\r\n",
                "Content-Length: 100\r\n",
                "Connection: close\r\n\r\n",
            )
        );
    }
}
