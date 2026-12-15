# MyReader 有声书流式播放 — 可行性调查与实施方案

- 日期：2026-12-03（初稿）/ 2026-12-14（提交占位 PR）
- 状态：**草案**（可行性调查已完成，方案待评审；本 PR 为占位）
- 目标仓：`PoxenStudio/myreader`
- 基线：v0.11.0 线（`develop` @ `62acd9d`）
- 关联文档：`document/MyReader_Audiobook_Feature_Design.md`（有声书 v1 设计，§5.11/§6.1/§6.4）、PR #60（TTS 迷你播放器悬浮层）

> **实施状态（2026-12-14）**：P0（Next 代理透传 Range + HEAD 探测）、P1（Rust 回环流代理 remote/local 路由）、P3（本地读盘去 Blob）与 Tauri 字幕鉴权修复已在本 PR 提交。多轮对抗性 review 后的加固已落地：回环失败最终回退 blob、播放中途失败续播/兜底、加载代次防竞态、失败 toast + 暂停状态、倍速恢复、transport 并发竞态、加载/下载超时与 abort、登出同时停播放器、本地路由收窄到 `Books/audiobooks` 且只读音频扩展名、两代理 clamp 上游越界 206、accept 死循环自愈、iOS 加 `NSAllowsLocalNetworking`、NAS 兜底 Cookie 修正、恢复/终态失败不再把进度写成 0、被取代的 openBook 不再拆掉新会话、代理 Cookie 按 `Sec-Fetch-Site` 防跨站外带、回环失败后失效 transport 缓存以便重建、`Books/audiobooks` 为 junction 时不再禁用整条流、反向 206 range 回 416、`.aac` MIME 补全。
>
> **已知取舍（未在本 PR 处理）**：回环连接数未设上限；暂停超过 180s 时 Chromium 停止读 socket，客户端写超时会让该次响应提前结束，播放器走恢复路径重新 Range/重载。真机验证时应确认恢复行为可接受。
>
> **真机验证（2026-12-15，Android 0.10.3 arm64，官方签名包）**：回环流式播放已通过——打开、切轨、拖动均为单斜杠 `/api/audio/<id>/<file>` 的 **206 Range** 响应，应用日志无 `source failed`、无整文件 blob 回退，MediaSession 正常记录进度。真机暴露并修复了两个问题：①Rust 响应状态行缺 CRLF（Chromium `ERR_INVALID_HTTP_RESPONSE`）；②上游 URL 多一个空路径段（`/api/audio/8855//<file>` → 404）。
>
> **仍需真机验证**：iOS ATS/WKWebView 回环媒体加载、Android/iOS 后台/锁屏续播（iOS 缺 `UIBackgroundModes: audio`，本期按前台播放验收）；并留意暂停超过 180s 时客户端写超时的恢复行为（已知取舍）。

---

## 0. 结论（TL;DR）

**可行性：高。真正的缺口不在 MyBooks 服务端，而在 MyReader 客户端传输层 + Tauri 鉴权。**

| 端 | 现状实际行为 | 缺口 | 方案 | 预估 |
| --- | --- | --- | --- | --- |
| Web（自托管 / Cloudflare） | 经 Next 代理**顺序**拉流，能边下边播，但**不能 seek 到未缓冲区间**（代理丢了 Range 请求头和 Content-Length/Content-Range 响应头） | 代理改造 | 补 Range/HEAD 透传 | 0.5–1 人日 |
| Tauri 桌面 / Android / iOS | `<audio src>` 带不上 plugin-http 的 cookie，当前用 `tauriFetch` **整章抓成 Blob 再播**——起播等整章下载完，内存 = 文件大小 | 鉴权 + 流式传输 | Rust 回环 HTTP 流代理（127.0.0.1 随机端口 + 会话 token），统一代理 remote（带 Cookie/Range）与 local（读盘 Range） | 2–4 人日（含真机验证） |
| 本地已下载曲目 | `readFile` **整文件读进内存**再 `URL.createObjectURL`，1GB m4b 直接顶爆移动端堆 | 读盘方式 | 同上的 local 路由，Range 流式读盘 | 含在 Tauri 工作量内 |
| MyBooks 后端 | `/api/audio/...` 已支持 206 Range（可用） | 大文件/HEAD/边界健壮性 | 独立 PR 加固（不阻塞 MyReader） | 0.5–1 人日（另仓） |

**推荐实施顺序**：先做 Web 代理（低风险、纯 Web、立刻见效）→ Tauri 回环代理（先做 Android/iOS 媒体加载 spike 再全量）→ 本地读盘去内存化 → mybooks 后端加固。

**不建议**：HLS/DASH 转码、MSE 分片、自定义 URI scheme 代理、把播客 token URL 当主路径（`ENABLE_PODCAST_SERVICE` 默认关闭，且绕过 VIP 校验）。理由见 §4.2。

---

## 1. 需求与「流式」判定标准

用户诉求：有声书不要"下载完整章/整本才能听"，要**边下边播、可随时拖动进度**，大文件（TTS 产物常见为 WAV，单章可达数十至数百 MB；m4b 整书可达 1GB+）也能快速起播且内存可控。

本方案采用以下验收标准（后续测试按此判定）：

1. **首字节即播**：点击章节后 1–2 秒内开始出声（与文件总大小无关）。
2. **可 seek**：播放中拖到未缓冲区间能继续播（触发新的 HTTP Range 请求，而不是从头重拉）。
3. **切曲/续播不整文件下载**：切到下一章只请求该章；续播定位只请求目标位置附近的数据。
4. **内存与文件大小解耦**：播放 1GB m4b 时 WebView/JS 内存不随文件增长。
5. **失败可恢复**：401（会话过期）/断网/服务重启有明确错误事件，刷新会话后可原地续播。
6. **离线优先不退化**：已下载曲目仍优先本地播放，且不再整文件进内存。

非目标（本期不做）：服务端转码/多码率、跨设备进度同步、离线缓存策略变更、VIP/付费墙、iOS 原生播放器（AVPlayer）替换。

---

## 2. 服务端现状（MyBooks，只读调查）

### 2.1 曲目清单 `GET /api/audio/<book_id>`

`webserver/handlers/audio.py:277`（`AudioDetail.get`）返回：

```json
{
  "err": "ok",
  "audios": [
    { "filename": "0001_第一章", "url": "/api/audio/123/0001_第一章.wav", "size": 12345678 },
    { "filename": "第一章", "url": "/api/audio/123/book.m4b", "size": 900000000,
      "start_time": 0, "end_time": 1234.5, "subtitle": "/api/audio/123/book.srt" }
  ],
  "total_files": 2,
  "is_paid": true
}
```

要点：

- `url` 是**站内相对路径**，客户端需自行拼 host 或走代理。
- m4b 内嵌章节被展开成多个虚拟 track，共享**同一个物理文件 URL**，用 `start_time`/`end_time` 区分（`audio.py:242` `_extract_m4b_chapters`）。
- 字幕为同名 `.srt`/`.vtt`，走同一个文件接口（`audio.py:312-345`）。
- 支持格式：`.mp3/.m4a/.m4b/.wav/.wma/.opus`（`constants.py:27`）。

### 2.2 文件流 `GET /api/audio/<book_id>/<filename>`

`webserver/handlers/audio.py:827`（`AudioFile.get`）：

- 鉴权：`BookAccessService.guest_read_allowed()` 不通过时要求登录（`audio.py:835-838`）。正常登录用户靠 **session cookie**，没有 token/Bearer 方式。
- `Content-Type` 按扩展名映射（`audio.py:878-890`）。
- **已实现 Range**：设置 `Accept-Ranges: bytes`，解析 `Range: bytes=start-end`，返回 **206 + Content-Range + Content-Length**（`audio.py:892-931`）。
- 现状缺陷（对本方案不是阻塞，但大文件会踩）：
  1. 没有 `HEAD` 方法（Tornado 会 405）。部分媒体栈会先发 HEAD 探测。
  2. `end` 未 clamp 到 `file_size-1`（`audio.py:905-907`），越界时 `Content-Length` 与实际写出字节数不一致，客户端可能挂住。
  3. 416 分支没有 `Content-Range: bytes */<size>`（`audio.py:911-912`）。
  4. 8KB 同步写循环（`audio.py:917-931`）在 Tornado IOLoop 里阻塞；大文件 + 慢客户端会往 write buffer 堆积（Tornado 默认 `max_write_buffer_size` 100MB），有内存/事件循环风险，建议改 `await self.flush()` 或 `StaticFileHandler` 式异步流。

### 2.3 播客 token 通道 `GET /podcast/audio/<book_id>/<token>/<filename>`

`webserver/handlers/podcast.py:640`（`PodcastAudioFile`）：

- 用 `Reader.podcast_token` 做 URL 内 token 鉴权，**无需 cookie**，同样支持 Range（`podcast.py:679-731`）。
- 但：`ENABLE_PODCAST_SERVICE` **默认 False**（`webserver/settings.py:203`），且该接口**不校验 VIP 购买**（对比 `AudioFile` 的付费检查），token 长期有效。
- 结论：只能作为"用户显式启用播客服务时的可选加速路径"，不能作为主方案。

### 2.4 反向代理层

NAS 部署走 nginx 反代；nginx 默认透传 `Range` 并支持 206/416，不是阻塞点。**真正的阻塞点是 MyReader 自己 Next 层的代理**（§3.2）。

对照参考：MyBooks 自带网页播放器 `app/src/pages/audio/_id.vue:254-261` 就是同源 `<audio preload="metadata">` 直连 `/api/audio/...`，服务端 Range 原生生效——说明服务端能力已被真机使用验证，MyReader Web 只差"代理透传"这一层。

---

## 3. 客户端现状（MyReader）

### 3.1 数据层

`app/src/services/audiobook/audiobookService.ts`

- `AudioTrack`/`AudioBookDetail` 类型（`audiobookService.ts:17`、`:28`）。
- `getAudioBookDetail()`（`:55`）→ `GET /audio/<id>`。
- `resolveAudioTrackUrl(url)`（`:81`）：
  - **Tauri**：直接拼 `mybooks_host`，得到 `http://host/api/audio/...`。**该 URL 本身不带认证**（注释明确说明 webview 原生请求看不到 plugin-http 的 cookie jar）。
  - **Web**：改写为 `/api/mybooks/proxy/<path>?host=...`（同源、自动带 cookie）。
- `fetchRemoteAudioBlobUrl(url)`（`:99`）：Tauri 下用 `@tauri-apps/plugin-http` 的 `fetch` 拉**完整文件**，`response.blob()` → `URL.createObjectURL`。

### 3.2 播放链路（问题核心）

`app/src/services/audiobook/audiobookSessionManager.ts:333`（`#loadTrack`）：

```
const resolved = await this.#resolvePlaybackUrl?.(...) ||
                 await resolveLocalPlaybackUrl(appService, bookId, track);   // 本地优先
const remoteUrl = resolveAudioTrackUrl(track.url);
const src = resolved ||
  (isTauriAppPlatform() ? await fetchRemoteAudioBlobUrl(remoteUrl) : remoteUrl);
audio.src = src;
await loadedmetadata; audio.currentTime = targetTime; // 本地/远程都等元数据
```

- **Tauri**：`fetchRemoteAudioBlobUrl` 必须等整个文件下载完（`await response.blob()`）才设置 `src`。当前章越大起播越慢；WAV/m4b 尤其严重。
- **Web**：`remoteUrl` 是 Next 代理。代理实现 `app/src/app/api/mybooks/proxy/[...path]/route.ts`：
  - 请求头只转发 `Cookie`（`:22-24`），**丢弃 `Range`/`If-Range`**。
  - 响应头只回传 `content-type`、`x-tts-word-boundaries`、`set-cookie`（`:40-66`），**丢弃 `Content-Length`/`Content-Range`/`Accept-Ranges`**。
  - 结果：浏览器视角是"长度未知的 200 流"，可以顺序播，但**无法 seek**；换个位置播放通常只能从头重来。代码注释也自认了这个限制（`audiobookService.ts:73-79`）。
- **本地缓存**：`resolveLocalPlaybackUrl`（`audiobookDownloader.ts:129`）把整个文件 `readFile` 成 `ArrayBuffer` 再建 Blob（`:137-138`）——内存翻倍、大文件必炸（设计文档里已留了"streaming file:// URL 是 follow-up"的注释）。

### 3.3 附带发现（顺带修）

- **Tauri 字幕很可能 401/被 CORS 拦**：`#loadSubtitle` 用 `resolveAudioTrackUrl(url)` 后走裸 `fetch(url)`（`audiobookSessionManager.ts:404`，默认实现 `:137-141`）。Tauri 下这是 webview 原生请求，既没有 plugin-http 的 cookie，也没有 MyBooks 的 CORS 头。流式方案应把字幕也接到同一传输层。
- Tauri CSP 的 `media-src` 已允许 `http://*:*`（`app/src-tauri/tauri.conf.json:21`），回环 HTTP 媒体不需要再改 CSP。
- 仓内已有**回环 HTTP 服务器先例**：`app/src-tauri/src/clip_url.rs:13-30`（`127.0.0.1` 随机端口 + token，桌面端），以及 vendored `tauri-plugin-localhost` README 明确标注 Android/iOS 均支持——说明"应用内起 localhost 服务"这条路在移动端是可行的。
- `range_file.rs:1-19` 记录了 Android WebView 对 `shouldInterceptRequest` 返回 206 时**重复应用 Range 偏移**的已知 bug（Chromium 40739128）——这是**不选自定义 URI scheme 代理**、改选真实回环 HTTP 的直接理由（真实 HTTP 服务器不经过拦截层，WebView 自己就是标准客户端）。

---

## 4. 可行性分析与方案取舍

### 4.1 平台矩阵

| 平台 | `<audio>` 能播什么 | 带 Cookie 的 HTTP | Range/seek | 结论 |
| --- | --- | --- | --- | --- |
| Web（Chrome/Edge/Firefox/Safari） | 同源代理 URL | 代理自动带 | 代理补头后完整支持 | **方案 A：改代理** |
| Tauri Windows/macOS/Linux | http(s) 直连 / 回环 | 回环服务器代发 | 回环服务器支持 | **方案 B：回环代理** |
| Tauri Android | http(s) 直连 / 回环（需验证 cleartext 策略） | 同上 | 同上 | 方案 B（真机 spike） |
| Tauri iOS | http(s) 直连 / 回环（IP 字面量 ATS 策略需验证） | 同上 | 同上 | 方案 B（真机 spike） |
| 本地已下载 | 回环 local 路由 | 不需要 | 读盘 Range | 方案 B 的复用 |

### 4.2 被否决的备选（及原因）

1. **Tauri 直接 `<audio src="http://host/api/audio/...">`**
   没有 cookie → 401。除非用播客 token（默认关闭）或把 session 拼进 URL（泄露、易过期）。否决为主路径。
2. **自定义 URI scheme 代理（如 `mybooksaudio://`）**
   Android WebView 的 Range 双偏移 bug（`range_file.rs` 已记录）；iOS `WKURLSchemeHandler` 历来不接管 `<audio>/<video>` 媒体加载。跨平台不可靠。否决。
3. **MSE（MediaSource）+ fetch 分片**
   Tauri 桌面/Android（Chromium）可行，但 iOS WKWebView 对音频 MSE 支持差，且要自己实现分片/缓冲/seek 映射，复杂度远超收益。否决。
4. **服务端 HLS 转码**
   要 ffmpeg、转码缓存、磁盘与 CPU，且现有 TTS 产物已是整段音频；对"内网 NAS + 个人库"场景属于过度设计。否决。
5. **播客 token URL 作为主路径**
   `ENABLE_PODCAST_SERVICE` 默认 False；token 长期有效、会出现在 URL/日志；且绕过 VIP 付费校验（对启用 VIP 的实例是越权）。只保留为可选 fallback（§5.6）。
6. **原生播放器（AVPlayer/ExoPlayer）替换 `<audio>`**
   能彻底解决 iOS 锁屏/ATS/流式，但需要改 native-tts 插件或新插件、双端原生代码与另一套同步/进度协议；v1 已定 `<audio>` 方案（设计文档 §6.1 用户裁决），本期不推翻。作为 iOS 回环 spike 失败时的 Plan B。

---

## 5. 方案设计

### 5.1 总体架构

```
Web:
  <audio src=/api/mybooks/proxy/audio/123/ch1.wav?host=...>
        │  (同源, cookie 自动)
        ▼
  Next route handler ── Range/If-Range/HEAD 透传 ──► MyBooks /api/audio/123/ch1.wav (206)

Tauri:
  <audio src=http://127.0.0.1:<port>/s/<token>/r/123/ch1.wav>
        │  (回环 HTTP, 无 cookie 需求)
        ▼
  Rust audiobook_stream（reqwest 代发 Range + Cookie）──► MyBooks /api/audio/123/ch1.wav (206)

  本地已下载:
  <audio src=http://127.0.0.1:<port>/s/<token>/l?path=<abs>>
        ▼
  Rust 读盘 + Range 分块（不经过 JS/Blob）
```

统一原则：**`<audio>` 永远指向一个"普通 HTTP URL"，由最靠近它的那一层（Next 代理或 Rust 回环代理）去解决鉴权和 Range。** JS 不再整文件搬运字节。

### 5.2 Web：Next 代理补 Range（P0）

文件：`app/src/app/api/mybooks/proxy/[...path]/route.ts`

1. 请求侧：
   ```ts
   const range = request.headers.get('range');
   if (range) forwardHeaders.Range = range;
   const ifRange = request.headers.get('if-range');
   if (ifRange) forwardHeaders['If-Range'] = ifRange;
   ```
2. 响应侧：把 `content-type / content-length / content-range / accept-ranges / etag / last-modified` 原样回传（有 `content-encoding` 时不要回传 `content-length`，避免 fetch 自动解压后长度不符；音频一般不会压缩）。
3. 增加 `export async function HEAD()`：不要直接对上游发 HEAD（后端没实现），而是用 `Range: bytes=0-0` 发一次 GET，把 `Content-Range: bytes 0-0/<total>` 换算成 `Content-Length: <total>` 以 200 返回、丢弃 body，避免为了探测把整个文件拉下来。
4. 不改鉴权：继续转发 `Cookie`；同源代理下浏览器自动带会话 cookie。
5. 注意：Next/Cloudflare 都应保持流式 `upstream.body` 直通（现状已经是），不要 `await upstream.arrayBuffer()`。
6. 可参考仓内已有的 Range 实现：`app/src/app/api/mybooks/local-file/route.ts`（嵌入式 Web 部署的本地书籍文件服务，已支持单 range、suffix range、206/416/`Content-Range`）。音频代理可以复用它里面的 `parseRange` 思路，不需要从零写。

验收：DevTools 里首次请求 200/`Accept-Ranges: bytes`，拖动后出现 `206` + `Content-Range`；Safari 也能 seek。

> 这一项不涉及任何原生代码，可以单独先合入、单独灰度。

### 5.3 Tauri：Rust 回环流代理（P1，核心）

#### 5.3.1 Rust 模块 `app/src-tauri/src/audiobook_stream.rs`

新增 Tauri command（全局单例，随 App 生命周期）：

```rust
#[tauri::command]
async fn audiobook_stream_start(
    app: AppHandle,
    upstream_base: String,   // e.g. https://mybooks.example.com
    cookie: String,          // buildMyBooksCookieHeaders(url, { alwaysSession: true })
    user_agent: Option<String>, // NAS 模式需要 NAS_CHROME_USER_AGENT
    local_root: Option<String>, // fs.getPrefix('Books') → 允许读盘的范围
) -> Result<StreamServerInfo, String>; // { port, token }

#[tauri::command]
async fn audiobook_stream_update_auth(cookie: String, user_agent: Option<String>);

#[tauri::command]
async fn audiobook_stream_stop();
```

实现要点（复用 `clip_url.rs` 的 `TcpListener::bind("127.0.0.1:0")` + 随机 token 模式）：

- **路由**（只接受 `GET`/`HEAD`，其余 405）：
  - `/s/{token}/r/{book_id}/{filename}` → `{upstream_base}/api/audio/{book_id}/{filename}`
  - `/s/{token}/l?path=<percent-encoded abs path>` → 本地文件（校验 path 在 `local_root` 之下、无 `..`/NUL、是普通文件）
- **鉴权**：`token` 用 `rand` 生成 128-bit hex；不匹配一律 403。token 只在本次 App 运行期有效，JS 不把它持久化。
- **remote 代理**：
  - 读取客户端 `Range` 头，原样发给上游；同时加 `Cookie`、NAS 模式下的 `User-Agent`。
  - 透传上游状态码（200/206/416）与头：`content-type`、`content-length`、`content-range`、`accept-ranges`、`etag`、`last-modified`。
  - 用 `reqwest` 的 `bytes_stream()` + `tokio::io::copy` 直接写回 TCP（不要整段 `bytes().await`），支持客户端中途断开时 drop 上游 body。
  - `HEAD`：对上游发 `Range: bytes=0-0`，从 `Content-Range` 取总长，回 200 + `Content-Length: <total>` + `Accept-Ranges`，不写 body（Tornado 原接口无 HEAD）。
- **local 路由**：
  - 解析 `Range`，`tokio::fs::File::seek` + 64KB 分块 `write_all`；无 Range 时 `Content-Length = 文件大小`。
- **安全**：
  - 只 bind `127.0.0.1`；响应加 `Cache-Control: no-store`；不记录完整 URL/cookie 日志。
  - local 路径做 canonicalize 后必须以 `local_root` 开头；拒绝符号链接逃逸（可选，与 asset scope 同级）。
  - 代理目标固定为启动时传入的 `upstream_base`，不接受请求里的任意 host（避免把回环端口变成 SSRF 跳板）。
- **生命周期**：首次播放时懒启动；`audiobook_stream_update_auth` 在会话刷新后更新内存里的 cookie；App 退出随 runtime 结束。

依赖：现有 `tokio`、`reqwest`（`stream` feature 已开）、`rand` 已足够；HTTP 解析建议按 `clip_url.rs` 手写最小 HTTP/1.1（仅 GET/HEAD、固定 `Content-Length`、`Connection: close`），或引入 `hyper`/`axum`（二选一，见 §10 决策点）。

#### 5.3.2 JS 封装 `app/src/services/audiobook/audiobookStream.ts`

```ts
export interface AudiobookStreamTransport {
  remoteUrl(bookId: number, filename: string): string;
  localUrl(absPath: string): string;
}

export async function ensureAudiobookStreamTransport(
  appService: AppService,
): Promise<AudiobookStreamTransport | null>; // Tauri 才返回；Web 返回 null

export async function refreshAudiobookStreamAuth(): Promise<void>;
```

- `ensure...`：
  - 非 Tauri → `null`（调用方走现有代理 URL）。
  - 取 `localStorage.mybooks_host`；用 `buildMyBooksCookieHeaders(<upstream>/api/audio/..., { alwaysSession: true })` 生成 Cookie（NAS 模式同时带 UA）。
  - `resolveFilePath('audiobooks', 'Books')` 作为 `local_root`（只暴露有声书缓存子树，而不是整个 Books 根）。
  - `invoke('audiobook_stream_start', ...)`，缓存 `{port, token}`；失败返回 `null`（自动降级，不阻塞播放）。host / Cookie / localRoot 变化会重新 invoke，登出/换号调用 `stopAudiobookStream()`。
- `remoteUrl`：`http://127.0.0.1:${port}/s/${token}/r/${bookId}/${encodeURIComponent(filename)}`
- `localUrl`：`.../l?path=${encodeURIComponent(absPath)}`

> cookie 只在 `invoke` 参数里出现，**不进媒体 URL**；token 不是凭据，只防本机其他进程乱连。

#### 5.3.3 SessionManager 接入

`audiobookSessionManager.ts` 的 `#loadTrack` 改为：

```ts
const localPath = await getLocalTrackPath(appService, bookId, track); // 替代 resolveLocalPlaybackUrl 的整读
const transport = isTauriAppPlatform() ? await ensureAudiobookStreamTransport(appService) : null;

let src: string;
if (localPath && transport) src = transport.localUrl(localPath);
else if (transport) src = transport.remoteUrl(bookId, physicalFilename(track));
else src = resolveAudioTrackUrl(track.url);      // Web 代理
// transport 启动失败时保留旧路径兜底：fetchRemoteAudioBlobUrl(...)
```

- 保留 `#resolvePlaybackUrl` 测试注入钩子与"本地优先"语义。
- `sameFile` 判断仍按 `track.url`（m4b 虚拟分轨共享物理文件，切章只 seek，不重载 src）——流式下天然成立。
- **错误恢复**：监听 `audio` 的 `error`/`stalled`：
  - 若 transport 存在而当前 src 是回环 URL 且首次失败：调 `refreshMyBooksSession()`（已有 `mybooks/sessionRefresh.ts:88`）→ `audiobook_stream_update_auth` → `audio.load()` 并恢复到 `currentTime` 前的位置；只重试一次，仍失败才向上抛错（UI 提示）。
  - 401 由回环代理原样透传，Web 由代理透传；不要吞掉。
- **缓冲 UI（可选）**：`waiting`/`canplay`/`progress` 事件可映射成播放器 sheet 的 loading 态与已缓冲进度条；本期可不做，但事件建议先接出来。

#### 5.3.4 字幕修复

`#loadSubtitle` 不要再用裸 `fetch(resolveAudioTrackUrl(url))`：

- Web：保持同源代理 URL（已带 cookie）。
- Tauri：走 `fetchMyBooks`/`tauriFetch`（已有 cookie 通道），或让回环代理加一条 `/s/{token}/sub/{bookId}/{filename}` 路由。
- 字幕是纯文本，用 `tauriFetch` 最简单，无需进回环服务器。

#### 5.3.5 平台配置与风险点

| 平台 | 需要验证/配置 | 失败时 |
| --- | --- | --- |
| Windows/macOS/Linux | 无（CSP 已允许 `http://*:*`） | 回退 blob |
| Android | WebView 对 `http://127.0.0.1` 的明文策略（Android 9+ 默认禁 cleartext，localhost 是否豁免需真机确认） | manifest/network-security-config 放行 `127.0.0.1`；仍不行则回退 blob |
| iOS | ATS 对 IP 字面量的策略（一般 IP 直连不在 ATS 管辖内，但需真机确认）；WKWebView 从 `tauri://` 源加载回环媒体的混合内容判定 | Info.plist 加 `NSAllowsLocalNetworking`（App Store 可接受）；仍不行则回退 blob / 评估 AVPlayer |

### 5.4 大文件与 m4b

- 服务端 Range 是字节级，m4b 的章节切换只是 `audio.currentTime = start_time`（同一 src），会自然触发该偏移附近的 Range 请求。
- 回环代理不设 `MAX_RANGE_LEN` 之类的上限（与 `rangefile` 不同：那是给 `RemoteFile` 分块读的），但单次响应仍需流式写，不能把整段 range 读进内存。
- WAV 的 seek 依赖文件头 + 字节偏移；浏览器对 WAV 的 Range seek 支持良好（Chrome/Safari 均验证过；仍列入测试矩阵）。

### 5.5 本地缓存播放去内存化

- `resolveLocalPlaybackUrl` 从"readFile → Blob"改为"返回绝对路径"，由回环 `/l` 路由读盘。
- Web 端（OPFS/IndexedDB）没有回环服务器，保留现有 Blob 路径（Web 端大文件离线播放不在本期重点）；嵌入式同容器部署可参照 `local-file` 路由思路另做，不在本期范围。
- 顺带收益：Blob URL 不再需要手动 revoke（现状 `#loadTrack` 切歌后旧 blob 从不 `revokeObjectURL`，是已知的小泄漏，见调查记录）。

### 5.6 可选 fallback：播客 token 直连

若某平台回环 spike 失败，且用户实例启用了 `ENABLE_PODCAST_SERVICE`：

- 从 `mybooksService` 的 user info 取 `podcast_token`，拼 `https://host/podcast/audio/<bookId>/<token>/<filename>` 直接给 `<audio>`（HTTPS 主机下 ATS/CORS 均无障碍，Range 已支持）。
- 明确限制：token 长期有效、进 URL 日志、绕过 VIP；只在用户设置里显式开启"兼容模式"时使用，并优先 HTTPS。

---

## 6. MyBooks 后端加固（独立 PR，建议同期）

以下不阻塞 MyReader（常规章节 WAV/MP3 均能工作），但大 m4b/慢网/移动端会踩：

1. `AudioFile`/`PodcastAudioFile` 增加 `HEAD`。
2. `end` clamp 到 `file_size-1`；416 返回 `Content-Range: bytes */<size>`。
3. 大文件写出改异步/分块 flush（`await self.flush()`），避免 Tornado write buffer 堆积与事件循环阻塞。
4. 可选：`ETag`/`Last-Modified` + `If-Range`，让 seek/续播少一次全量探测。
5. 安全一致性：`PodcastAudioFile` 是否应补 VIP 校验，需要单独裁决（若启用 VIP，当前 token 通道可免费听全部章节）。

---

## 7. 测试计划

### 7.1 单元/集成（vitest）

- `proxy route`：构造带 `Range` 的 `Request`，断言转发头、206 状态、`Content-Range`/`Content-Length`/`Accept-Ranges` 回传；`HEAD` 无 body。
- `audiobookSessionManager`：
  - Tauri 分支 → 选择回环 remote URL；transport 不可用 → 回退 blob；本地文件存在 → 回环 local URL。
  - 401/error → `refreshMyBooksSession` 被调、`update_auth` 被调、只重试一次。
  - m4b 虚拟分轨仍只 seek 不换 src。
- `audiobookStream.ts`：URL 编码（中文/空格/`#`/`%`）、token 不落 localStorage、`local_root` 校验。
- Rust：Range 解析（开闭区间/越界/无 Range）、token 校验、路径逃逸拒绝、HEAD。

### 7.2 手工矩阵（发布前必做）

| 场景 | Web | Win | macOS | Linux | Android | iOS |
| --- | --- | --- | --- | --- | --- | --- |
| 首播起播时间（大 WAV） | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 拖动到未缓冲区间 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| m4b 切章（同文件 seek） | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 中文/空格文件名 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 会话过期后恢复 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 断网/服务重启 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 已下载曲目离线播放 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 1GB m4b 内存占用 | - | ✓ | ✓ | ✓ | ✓ | ✓ |
| TTS 互斥/锁屏媒体会话不回归 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

### 7.3 度量

- Time-to-first-audio（冷启动、弱网限速 1Mbps）。
- 播放 1GB m4b 时 JS heap + WebView 内存峰值（目标：与文件大小无关，< 100MB 增量）。
- Seek 延迟（本地/NAS/公网）。

---

## 8. 先做的验证 spike（0.5–1 天，决定 Tauri 方案是否成立）

**Spike A（最关键）**：在 `src-tauri` 加一个最小调试命令，起 `127.0.0.1` HTTP 服务，返回一个 10MB 测试音频（最好就是 MyBooks 上一个真实章节）的 Range 响应；在 Android APK 与 iOS 真机上用 `<audio>` 播放并拖动进度。验证：

1. 能否加载回环 URL（cleartext/ATS/混合内容）。
2. 浏览器是否发送 Range；返回 206 后能否 seek。
3. 锁屏/媒体会话是否正常（不应比现在更差）。
4. 连续 seek 10 次是否稳定（连接复用/关闭策略）。

**Spike B**：Web 端在 Chrome + Safari（含 iOS Safari）验证代理补头后的 206 seek。

**Spike C**：MyBooks 大文件（>500MB）经回环代理播放时，服务端内存与响应是否稳定（决定后端加固优先级）。

若 Spike A 在 iOS 失败 → 回退方案：iOS 走播客 token HTTPS 直连（若启用）或评估 AVPlayer（Plan B，需另立方案）。

---

## 9. 分阶段实施与排期

| 阶段 | 内容 | 交付 | 预估 |
| --- | --- | --- | --- |
| P0 | Web 代理补 Range/HEAD + 单测 | 独立 PR，可先合 | 0.5–1 人日 |
| P1 | Spike A/B/C | 验证结论/风险清单 | 0.5–1 人日 |
| P2 | Rust 回环代理 + JS 封装 + SessionManager 接入 + 字幕修复 | Tauri PR（含降级开关） | 2–4 人日 |
| P3 | 本地读盘去 Blob + 内存回归 | 跟随 P2 PR | 0.5–1 人日 |
| P4 | 文档/开关/手工矩阵回归 | 发布前验收 | 0.5 人日 |
| P5（另仓） | MyBooks 后端加固 | mybooks PR | 0.5–1 人日 |

合计：MyReader 侧约 **4–7 人日**（含真机验证），后端另计。

**降级**：回环启动失败、本地/远端回环 URL 加载失败、会话刷新后仍失败时，自动回退现有 blob 下载路径，并在本次播放会话内停止重试回环，保证不劣化当前可用性。未新增用户可见开关。

---

## 10. 待拍板的决策点

1. **Tauri 原生改动是否接受**（新增 `audiobook_stream.rs` + 三个 command）？若只做 Web，则 Tauri 端维持"整章下载后播放"。
2. **回环服务器实现方式**：手写最小 HTTP/1.1（零新依赖，沿用 `clip_url.rs` 风格）还是引入 `hyper`/`axum`（更稳、编译体积增加）？建议先手写最小实现，Spike 不稳再换。
3. **播客 token 兼容模式**是否保留为 iOS 兜底（涉及 VIP 越权与 token 泄露，需要产品/安全确认）。
4. **MyBooks 后端加固**是否同期开 PR（HEAD/416/clamp/flush）。
5. 是否需要"边播边缓存到本地"（把流过的字节落盘，播放结束即离线可听）——本期不做，但架构上回环代理是最适合加这个能力的位置。

---

## 附：关键代码位置索引

| 位置 | 说明 |
| --- | --- |
| `app/src/services/audiobook/audiobookService.ts:81` | `resolveAudioTrackUrl`（Tauri 直连 / Web 代理） |
| `app/src/services/audiobook/audiobookService.ts:99` | `fetchRemoteAudioBlobUrl`（Tauri 全量 Blob） |
| `app/src/services/audiobook/audiobookSessionManager.ts:333` | `#loadTrack` 播放源选择 |
| `app/src/services/audiobook/audiobookDownloader.ts:129` | 本地整文件读内存 |
| `app/src/app/api/mybooks/proxy/[...path]/route.ts:22` | 代理请求/响应头过滤（丢 Range） |
| `app/src/app/api/mybooks/local-file/route.ts:1` | 仓内已有 Range 本地文件路由（实现参考） |
| `app/src-tauri/src/range_file.rs:1` | Android WebView Range 双偏移 bug 记录 |
| `app/src-tauri/src/clip_url.rs:13` | 回环 HTTP 服务器先例 |
| `app/src-tauri/src/transfer_file.rs:511` | Rust 下载器显式传 Cookie + Range 多分片 |
| `app/src-tauri/tauri.conf.json:21` | `media-src` 已允许 `http://*:*` |
| `mybooks源码/mybooks-latest/webserver/handlers/audio.py:827` | `AudioFile`（206 Range） |
| `mybooks源码/mybooks-latest/webserver/handlers/podcast.py:640` | `PodcastAudioFile`（token + Range） |
| `mybooks源码/mybooks-latest/webserver/settings.py:203` | `ENABLE_PODCAST_SERVICE` 默认 False |
