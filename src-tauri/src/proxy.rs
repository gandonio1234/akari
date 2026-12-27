use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, RwLock as StdRwLock};
use std::time::{Duration, Instant};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio::net::TcpListener;
use tracing::warn;

fn master_store() -> &'static StdRwLock<HashMap<String, String>> {
    static STORE: OnceLock<StdRwLock<HashMap<String, String>>> = OnceLock::new();
    STORE.get_or_init(|| StdRwLock::new(HashMap::new()))
}

fn m3u8_cache() -> &'static StdRwLock<HashMap<String, (Instant, String)>> {
    static CACHE: OnceLock<StdRwLock<HashMap<String, (Instant, String)>>> = OnceLock::new();
    CACHE.get_or_init(|| StdRwLock::new(HashMap::new()))
}

#[derive(Deserialize)]
struct MasterQuery {
    id: String,
}

#[derive(Clone)]
struct ProxyState {
    http: Client,
    port: u16,
}

#[derive(Deserialize)]
struct StreamQuery {
    url: String,
    referer: Option<String>,
}

#[derive(Deserialize)]
struct LocalQuery {
    path: String,
}

/// Starts a localhost-only HTTP proxy for:
/// - `/stream` & `/stream.m3u8` (CORS-free HLS + direct MP4 with Range support)
/// - `/image` (MangaDex covers & HD manga pages with Referer)
/// - `/local` (local `.mp4`/`.mkv`/`.webm` with HTTP 206 Range seeking)
pub async fn start_local_proxy(
    _http: Client,
    dns_resolver: Arc<crate::dns::AkariDnsResolver>,
) -> Result<u16, std::io::Error> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    // Dedicated streaming HTTP client: built-in cached DoH IPv4 resolver + connect/read timeouts
    // only (NO total request timeout, so long MP4 streams and HLS segments never sever mid-download).
    let stream_http = Client::builder()
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .dns_resolver(dns_resolver)
        .connect_timeout(std::time::Duration::from_secs(4))
        .read_timeout(std::time::Duration::from_secs(35))
        .tcp_nodelay(true)
        .pool_idle_timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap_or(_http);
    let state = Arc::new(ProxyState {
        http: stream_http,
        port,
    });

    let app = Router::new()
        .route("/master.m3u8", get(handle_master_playlist).options(handle_cors_preflight))
        .route("/stream", get(handle_remote_stream).options(handle_cors_preflight))
        .route("/stream.m3u8", get(handle_remote_stream).options(handle_cors_preflight))
        .route("/image", get(handle_remote_image).options(handle_cors_preflight))
        .route("/local", get(handle_local_file).options(handle_cors_preflight))
        .with_state(state);

    tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, app).await {
            warn!("Local media proxy stopped: {err}");
        }
    });

    Ok(port)
}

async fn handle_cors_preflight() -> Response {
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range, Origin, Content-Type")
        .body(Body::empty())
        .unwrap_or_else(|_| StatusCode::NO_CONTENT.into_response())
}

pub fn build_stream_proxy_url(port: u16, remote_url: &str, referer: Option<&str>) -> String {
    let endpoint = if remote_url.contains(".m3u8") {
        "stream.m3u8"
    } else {
        "stream"
    };
    let mut url = format!(
        "http://127.0.0.1:{port}/{endpoint}?url={}",
        urlencoding::encode(remote_url)
    );
    if let Some(ref_val) = referer {
        if !ref_val.is_empty() {
            url.push_str("&referer=");
            url.push_str(&urlencoding::encode(ref_val));
        }
    }
    url
}

pub fn build_abr_master_proxy_url(
    port: u16,
    variants: &HashMap<String, String>,
    referer: Option<&str>,
) -> String {
    let manifest = render_abr_master_playlist(port, variants, referer);
    let mut hasher = Sha256::new();
    hasher.update(manifest.as_bytes());
    let digest = hasher.finalize();
    let id = format!(
        "{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7]
    );
    if let Ok(mut guard) = master_store().write() {
        if guard.len() > 64 {
            guard.clear();
        }
        guard.insert(id.clone(), manifest);
    }
    format!("http://127.0.0.1:{port}/master.m3u8?id={id}")
}

fn render_abr_master_playlist(
    port: u16,
    variants: &HashMap<String, String>,
    referer: Option<&str>,
) -> String {
    let specs: &[(&str, u32, &str)] = &[
        ("360p", 450_000, "640x360"),
        ("480p", 950_000, "854x480"),
        ("720p", 2_200_000, "1280x720"),
        ("1080p", 4_500_000, "1920x1080"),
    ];
    let mut out = String::from("#EXTM3U\n#EXT-X-VERSION:3\n");
    for &(label, bw, res) in specs {
        if let Some(url) = variants.get(label) {
            let proxied = build_stream_proxy_url(port, url, referer);
            out.push_str(&format!(
                "#EXT-X-STREAM-INF:BANDWIDTH={bw},RESOLUTION={res},NAME=\"{label}\"\n{proxied}\n"
            ));
        }
    }
    out
}

async fn handle_master_playlist(Query(q): Query<MasterQuery>) -> Response {
    let body = master_store()
        .read()
        .ok()
        .and_then(|g| g.get(&q.id).cloned());
    let Some(manifest) = body else {
        return cors_error(StatusCode::NOT_FOUND, "Master playlist expired");
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(manifest))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub fn build_image_proxy_url(port: u16, remote_url: &str, referer: Option<&str>) -> String {
    let mut url = format!(
        "http://127.0.0.1:{port}/image?url={}",
        urlencoding::encode(remote_url)
    );
    if let Some(ref_val) = referer {
        if !ref_val.is_empty() {
            url.push_str("&referer=");
            url.push_str(&urlencoding::encode(ref_val));
        }
    }
    url
}

pub fn build_local_proxy_url(port: u16, path: &str) -> String {
    format!(
        "http://127.0.0.1:{port}/local?path={}",
        urlencoding::encode(path)
    )
}

async fn handle_remote_image(
    State(state): State<Arc<ProxyState>>,
    Query(q): Query<StreamQuery>,
) -> Response {
    if !q.url.starts_with("https://") && !q.url.starts_with("http://") {
        return (StatusCode::BAD_REQUEST, "Invalid image URL").into_response();
    }
    let mut req = state.http.get(&q.url);
    if let Some(ref r) = q.referer {
        req = req.header(header::REFERER, r);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(_) => return StatusCode::BAD_GATEWAY.into_response(),
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();

    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, ct)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "public, max-age=86400")
        .body(Body::from_stream(resp.bytes_stream()))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn cors_error(status: StatusCode, msg: impl Into<String>) -> Response {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(msg.into()))
        .unwrap_or_else(|_| status.into_response())
}

async fn handle_remote_stream(
    State(state): State<Arc<ProxyState>>,
    req_headers: HeaderMap,
    Query(q): Query<StreamQuery>,
) -> Response {
    if !q.url.starts_with("https://") && !q.url.starts_with("http://") {
        return cors_error(StatusCode::BAD_REQUEST, "Invalid stream URL");
    }

    // Serve cached rewritten `.m3u8` playlists in <0.1ms so quality switches & skips never re-fetch manifests!
    let url_looks_m3u8 = q.url.contains(".m3u8");
    if url_looks_m3u8 {
        if let Ok(guard) = m3u8_cache().read() {
            if let Some((expires, cached_body)) = guard.get(&q.url) {
                if Instant::now() < *expires {
                    return Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
                        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                        .header(header::CACHE_CONTROL, "no-store")
                        .body(Body::from(cached_body.clone()))
                        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
                }
            }
        }
    }

    let retry_delays_ms = [150_u64, 400, 800, 1200];
    let mut last_err: Option<String> = None;
    let mut resp_opt: Option<reqwest::Response> = None;

    for attempt in 0..=retry_delays_ms.len() {
        let mut req = state.http.get(&q.url);
        if let Some(range) = req_headers.get(header::RANGE) {
            req = req.header(header::RANGE, range);
        }
        if let Some(ref ref_val) = q.referer {
            req = req.header(header::REFERER, ref_val);
        }

        match req.send().await {
            Ok(r) => {
                let code = r.status().as_u16();
                if matches!(code, 429 | 502 | 503 | 504) && attempt < retry_delays_ms.len() {
                    tokio::time::sleep(std::time::Duration::from_millis(retry_delays_ms[attempt]))
                        .await;
                    continue;
                }
                resp_opt = Some(r);
                break;
            }
            Err(err) => {
                last_err = Some(err.to_string());
                if attempt < retry_delays_ms.len() {
                    tokio::time::sleep(std::time::Duration::from_millis(retry_delays_ms[attempt]))
                        .await;
                    continue;
                }
            }
        }
    }

    let resp = match resp_opt {
        Some(r) => r,
        None => {
            return cors_error(
                StatusCode::BAD_GATEWAY,
                format!(
                    "Upstream stream error: {}",
                    last_err.unwrap_or_else(|| "timeout".into())
                ),
            );
        }
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    if status.is_client_error() || status.is_server_error() {
        return cors_error(status, format!("Upstream returned HTTP {}", status.as_u16()));
    }
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let is_m3u8 = q.url.contains(".m3u8")
        || content_type.contains("mpegurl")
        || content_type.contains("mpegURL");

    if is_m3u8 {
        let text = match resp.text().await {
            Ok(t) => t,
            Err(err) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    format!("Failed to read playlist: {err}"),
                )
                    .into_response();
            }
        };
        let rewritten = rewrite_m3u8(&text, &q.url, state.port, q.referer.as_deref());
        if let Ok(mut guard) = m3u8_cache().write() {
            if guard.len() > 128 {
                guard.clear();
            }
            guard.insert(
                q.url.clone(),
                (Instant::now() + Duration::from_secs(240), rewritten.clone()),
            );
        }
        let builder = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store");
        return builder
            .body(Body::from(rewritten))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Content-Length, Content-Range")
        .header(header::ACCEPT_RANGES, "bytes");

    for h in [
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::CACHE_CONTROL,
    ] {
        if let Some(v) = resp.headers().get(&h) {
            builder = builder.header(h, v);
        }
    }

    let body = Body::from_stream(resp.bytes_stream());
    builder
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn rewrite_m3u8(body: &str, base_url: &str, port: u16, referer: Option<&str>) -> String {
    let base_no_query = base_url.split('?').next().unwrap_or(base_url);
    let base_prefix = base_no_query
        .rsplit_once('/')
        .map(|(dir, _)| format!("{dir}/"))
        .unwrap_or_else(|| base_no_query.to_string());
    let origin = extract_origin(base_no_query);

    let mut out = String::with_capacity(body.len() + 512);
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            out.push('\n');
            continue;
        }
        if trimmed.starts_with('#') {
            if let Some(rewritten_tag) =
                rewrite_tag_uri(trimmed, &base_prefix, &origin, port, referer)
            {
                out.push_str(&rewritten_tag);
            } else {
                out.push_str(trimmed);
            }
            out.push('\n');
            continue;
        }

        let abs = resolve_url(trimmed, &base_prefix, &origin);
        out.push_str(&build_stream_proxy_url(port, &abs, referer));
        out.push('\n');
    }
    out
}

fn rewrite_tag_uri(
    tag: &str,
    base_prefix: &str,
    origin: &str,
    port: u16,
    referer: Option<&str>,
) -> Option<String> {
    let idx = tag.find("URI=\"")?;
    let start = idx + 5;
    let rest = &tag[start..];
    let end_rel = rest.find('"')?;
    let raw_uri = &rest[..end_rel];
    let abs = resolve_url(raw_uri, base_prefix, origin);
    let proxied = build_stream_proxy_url(port, &abs, referer);
    Some(format!(
        "{}URI=\"{}\"{}",
        &tag[..idx],
        proxied,
        &rest[end_rel + 1..]
    ))
}

fn resolve_url(target: &str, base_prefix: &str, origin: &str) -> String {
    if target.starts_with("http://") || target.starts_with("https://") {
        target.to_string()
    } else if target.starts_with("//") {
        format!("https:{target}")
    } else if target.starts_with('/') {
        format!("{origin}{target}")
    } else {
        let clean = target.strip_prefix("./").unwrap_or(target);
        format!("{base_prefix}{clean}")
    }
}

fn extract_origin(url: &str) -> String {
    if let Some(scheme_end) = url.find("://") {
        let after_scheme = &url[scheme_end + 3..];
        let host_end = after_scheme.find('/').unwrap_or(after_scheme.len());
        return url[..scheme_end + 3 + host_end].to_string();
    }
    String::new()
}

async fn handle_local_file(
    State(state): State<Arc<ProxyState>>,
    req_headers: HeaderMap,
    Query(q): Query<LocalQuery>,
) -> Response {
    let path = PathBuf::from(&q.path);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .unwrap_or_default();

    // Serve offline native-Rust HLS playlists by rewriting relative `.ts` segment names
    // into `/local?path=<abs>` URLs so `hls.js` plays downloaded episodes 100% offline!
    if ext == "m3u8" {
        let Ok(raw_manifest) = tokio::fs::read_to_string(&path).await else {
            return cors_error(StatusCode::NOT_FOUND, "Local playlist not found");
        };
        let parent = path.parent().unwrap_or_else(|| std::path::Path::new("."));
        let mut out = String::with_capacity(raw_manifest.len() + 512);
        for line in raw_manifest.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with('#') {
                out.push_str(line);
                out.push('\n');
                continue;
            }
            let seg_path = if std::path::Path::new(t).is_absolute() {
                PathBuf::from(t)
            } else {
                parent.join(t)
            };
            out.push_str(&build_local_proxy_url(
                state.port,
                &seg_path.to_string_lossy(),
            ));
            out.push('\n');
        }
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(out))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let mime = match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "ts" => "video/mp2t",
        "mov" => "video/quicktime",
        _ => return cors_error(StatusCode::FORBIDDEN, "Unsupported file extension"),
    };

    let mut file = match File::open(&path).await {
        Ok(f) => f,
        Err(_) => return cors_error(StatusCode::NOT_FOUND, "Local media file not found"),
    };

    let total_size = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => return cors_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to stat file"),
    };
    if total_size == 0 {
        return cors_error(StatusCode::NOT_FOUND, "Local media file is empty");
    }

    let Some((start, end, is_partial)) =
        parse_range_header(req_headers.get(header::RANGE), total_size)
    else {
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{total_size}"))
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response());
    };

    if file.seek(SeekFrom::Start(start)).await.is_err() {
        return cors_error(StatusCode::RANGE_NOT_SATISFIABLE, "Seek failed");
    }

    let length = end.saturating_sub(start).saturating_add(1);
    let status = if is_partial {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Length, Content-Range, Accept-Ranges",
        )
        .header(header::CONTENT_LENGTH, length.to_string());

    if is_partial {
        builder = builder.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{total_size}"),
        );
    }

    // Stream exact requested byte range in 256 KiB chunks so 200 MB+ local MP4 files
    // never truncate and seeking to moov atoms at EOF works instantly on all WebViews.
    let stream = futures_util::stream::unfold((file, length), |(mut f, remaining)| async move {
        if remaining == 0 {
            return None;
        }
        let to_read = remaining.min(256 * 1024) as usize;
        let mut buf = vec![0_u8; to_read];
        match f.read(&mut buf).await {
            Ok(0) => None,
            Ok(n) => {
                buf.truncate(n);
                Some((
                    Ok::<axum::body::Bytes, std::io::Error>(axum::body::Bytes::from(buf)),
                    (f, remaining - n as u64),
                ))
            }
            Err(e) => Some((Err(e), (f, 0))),
        }
    });

    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn parse_range_header(range: Option<&HeaderValue>, total: u64) -> Option<(u64, u64, bool)> {
    if total == 0 {
        return None;
    }
    let Some(raw) = range.and_then(|v| v.to_str().ok()) else {
        return Some((0, total - 1, false));
    };
    let Some(spec) = raw.trim().strip_prefix("bytes=") else {
        return Some((0, total - 1, false));
    };
    let first_range = spec.split(',').next().unwrap_or("").trim();
    let (start_str, end_str) = first_range.split_once('-')?;

    if start_str.is_empty() {
        // Suffix range: e.g. `bytes=-65536` (reads moov atom at end of MP4!)
        let suffix = end_str.trim().parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1, true));
    }

    let start = start_str.trim().parse::<u64>().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_str.trim().is_empty() {
        total - 1
    } else {
        end_str.trim().parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end, true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_full_open_closed_and_suffix_byte_ranges() {
        let total = 194_390_296_u64;
        assert_eq!(parse_range_header(None, total), Some((0, total - 1, false)));

        let open = HeaderValue::from_static("bytes=0-");
        assert_eq!(
            parse_range_header(Some(&open), total),
            Some((0, total - 1, true))
        );

        let mid = HeaderValue::from_static("bytes=1000-4999");
        assert_eq!(
            parse_range_header(Some(&mid), total),
            Some((1000, 4999, true))
        );

        let suffix = HeaderValue::from_static("bytes=-65536");
        assert_eq!(
            parse_range_header(Some(&suffix), total),
            Some((total - 65536, total - 1, true))
        );

        let oob = HeaderValue::from_static("bytes=999999999-");
        assert_eq!(parse_range_header(Some(&oob), total), None);
    }

    #[test]
    fn renders_ordered_multivariant_abr_master_playlist() {
        let mut variants = HashMap::new();
        variants.insert("720p".into(), "https://cdn.example/720.m3u8".into());
        variants.insert("360p".into(), "https://cdn.example/360.m3u8".into());
        variants.insert("480p".into(), "https://cdn.example/480.m3u8".into());
        let m3u8 = render_abr_master_playlist(12345, &variants, Some("https://kodikplayer.com/"));
        assert!(m3u8.starts_with("#EXTM3U\n"));
        let p360 = m3u8.find("NAME=\"360p\"").unwrap();
        let p480 = m3u8.find("NAME=\"480p\"").unwrap();
        let p720 = m3u8.find("NAME=\"720p\"").unwrap();
        assert!(p360 < p480 && p480 < p720);
        assert!(m3u8.contains("http://127.0.0.1:12345/stream.m3u8?url="));
    }
}
