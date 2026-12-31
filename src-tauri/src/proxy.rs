use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::StreamExt;
use reqwest::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, RwLock as StdRwLock};
use std::time::{Duration, Instant};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio::net::TcpListener;
use tracing::warn;

const MAX_PLAYLIST_BYTES: usize = 2 * 1024 * 1024;
const MAX_SUBTITLE_BYTES: usize = 2 * 1024 * 1024;
const MAX_REDIRECT_HOPS: usize = 5;

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    // 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10 (CGNAT), 127.0.0.0/8, 169.254.0.0/16,
    // 172.16.0.0/12, 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16, 198.18.0.0/15,
    // 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/4 (multicast), 240.0.0.0/4 (reserved/broadcast)
    !(o[0] == 0
        || o[0] == 10
        || (o[0] == 100 && (64..=127).contains(&o[1]))
        || o[0] == 127
        || (o[0] == 169 && o[1] == 254)
        || (o[0] == 172 && (16..=31).contains(&o[1]))
        || (o[0] == 192 && o[1] == 0 && (o[2] == 0 || o[2] == 2))
        || (o[0] == 192 && o[1] == 168)
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        || (o[0] == 198 && o[1] == 51 && o[2] == 100)
        || (o[0] == 203 && o[1] == 0 && o[2] == 113)
        || o[0] >= 224)
}

fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_public_ipv4(mapped);
    }
    let seg = ip.segments();
    // :: / ::1, fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (deprecated site-local),
    // ff00::/8 (multicast), 2001:db8::/32 (documentation), 100::/64 (discard)
    !(ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_multicast()
        || (seg[0] & 0xfe00) == 0xfc00
        || (seg[0] & 0xffc0) == 0xfe80
        || (seg[0] & 0xffc0) == 0xfec0
        || (seg[0] == 0x2001 && seg[1] == 0x0db8)
        || (seg[0] == 0x0100 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0))
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_ipv4(v4),
        IpAddr::V6(v6) => is_public_ipv6(v6),
    }
}

fn is_blocked_host_literal(host_raw: &str) -> bool {
    let host = host_raw
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".home.arpa")
        || host == "metadata.google.internal"
    {
        return true;
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        return !is_public_ip(ip);
    }
    false
}

/// Validates that `raw` is a safe public `http://` or `https://` URL with no userinfo or local host.
pub fn validate_public_http_url(raw: &str) -> Result<reqwest::Url, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 {
        return Err("Invalid URL length");
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Control character in URL");
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "Malformed URL")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Unsupported URL scheme");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URL userinfo is not allowed");
    }
    let Some(host) = parsed.host_str() else {
        return Err("Missing URL host");
    };
    if is_blocked_host_literal(host) {
        return Err("Private or local host blocked");
    }
    Ok(parsed)
}

/// Validates URL syntax, host rules, and resolved IPs (if OS DNS returns records) to block SSRF.
pub async fn ensure_public_remote_url(raw: &str) -> Result<reqwest::Url, &'static str> {
    let parsed = validate_public_http_url(raw)?;
    let Some(host) = parsed.host_str() else {
        return Err("Missing URL host");
    };
    let clean_host = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = clean_host.parse::<IpAddr>() {
        return if is_public_ip(ip) {
            Ok(parsed)
        } else {
            Err("Private or local IP blocked")
        };
    }
    let port = parsed.port_or_known_default().unwrap_or(443);
    if let Ok(Ok(addrs)) = tokio::time::timeout(
        Duration::from_secs(2),
        tokio::net::lookup_host((clean_host, port)),
    )
    .await
    {
        for sa in addrs {
            if !is_public_ip(sa.ip()) {
                return Err("Resolved private or local IP blocked");
            }
        }
    }
    Ok(parsed)
}

fn sanitize_referer_header(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 || trimmed.chars().any(|c| c.is_control()) {
        return None;
    }
    let parsed = validate_public_http_url(trimmed).ok()?;
    Some(parsed.to_string())
}

async fn read_body_limited(resp: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>, &'static str> {
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err("Upstream response too large");
        }
    }
    let mut out = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|_| "Upstream read error")?;
        if out.len().saturating_add(bytes.len()) > max_bytes {
            return Err("Upstream response too large");
        }
        out.extend_from_slice(&bytes);
    }
    Ok(out)
}

async fn fetch_with_safe_redirects(
    client: &Client,
    initial_url: &str,
    range: Option<&HeaderValue>,
    referer: Option<&str>,
    accept: Option<&str>,
    user_agent: Option<&str>,
) -> Result<(reqwest::Response, reqwest::Url), String> {
    let mut current = ensure_public_remote_url(initial_url)
        .await
        .map_err(|e| e.to_string())?;
    let safe_ref = referer.and_then(sanitize_referer_header);

    for hop in 0..=MAX_REDIRECT_HOPS {
        let mut req = client.get(current.clone());
        if let Some(r) = range {
            req = req.header(header::RANGE, r);
        }
        if let Some(a) = accept {
            req = req.header(header::ACCEPT, a);
        }
        if let Some(ua) = user_agent {
            req = req.header(header::USER_AGENT, ua);
        }
        if let Some(ref rv) = safe_ref {
            req = req.header(header::REFERER, rv);
            let origin = extract_origin(rv);
            if !origin.is_empty() {
                req = req.header(header::ORIGIN, origin);
            }
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        let code = resp.status().as_u16();
        if matches!(code, 301 | 302 | 303 | 307 | 308) {
            if hop >= MAX_REDIRECT_HOPS {
                return Err("Too many redirects".to_string());
            }
            let Some(loc) = resp.headers().get(header::LOCATION).and_then(|v| v.to_str().ok()) else {
                return Ok((resp, current));
            };
            let next = current
                .join(loc.trim())
                .map_err(|_| "Invalid redirect URL".to_string())?;
            current = ensure_public_remote_url(next.as_str())
                .await
                .map_err(|e| e.to_string())?;
            continue;
        }
        return Ok((resp, current));
    }
    Err("Too many redirects".to_string())
}

struct MasterStore {
    map: HashMap<String, String>,
    order: VecDeque<String>,
}

const MASTER_STORE_CAP: usize = 512;

fn master_store() -> &'static StdRwLock<MasterStore> {
    static STORE: OnceLock<StdRwLock<MasterStore>> = OnceLock::new();
    STORE.get_or_init(|| {
        StdRwLock::new(MasterStore {
            map: HashMap::new(),
            order: VecDeque::new(),
        })
    })
}

fn m3u8_cache() -> &'static StdRwLock<HashMap<(String, String), (Instant, String)>> {
    static CACHE: OnceLock<StdRwLock<HashMap<(String, String), (Instant, String)>>> = OnceLock::new();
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
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(4))
        .read_timeout(std::time::Duration::from_secs(35))
        .tcp_nodelay(true)
        .pool_idle_timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap_or_else(|_| _http);
    let state = Arc::new(ProxyState {
        http: stream_http,
        port,
    });

    let app = Router::new()
        .route("/master.m3u8", get(handle_master_playlist).options(handle_cors_preflight))
        .route("/embed-frame", get(handle_embed_frame).options(handle_cors_preflight))
        .route("/stream", get(handle_remote_stream).options(handle_cors_preflight))
        .route("/stream.m3u8", get(handle_remote_stream).options(handle_cors_preflight))
        .route("/subtitle", get(handle_remote_subtitle).options(handle_cors_preflight))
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

pub fn build_custom_master_proxy_url(port: u16, manifest: String) -> String {
    let mut hasher = Sha256::new();
    hasher.update(manifest.as_bytes());
    let digest = hasher.finalize();
    let id = format!(
        "{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7]
    );
    if let Ok(mut guard) = master_store().write() {
        if !guard.map.contains_key(&id) {
            while guard.map.len() >= MASTER_STORE_CAP {
                if let Some(old_id) = guard.order.pop_front() {
                    guard.map.remove(&old_id);
                } else {
                    break;
                }
            }
            guard.order.push_back(id.clone());
        }
        guard.map.insert(id.clone(), manifest);
    }
    format!("http://127.0.0.1:{port}/master.m3u8?id={id}")
}

pub fn build_abr_master_proxy_url(
    port: u16,
    variants: &HashMap<String, String>,
    referer: Option<&str>,
) -> String {
    let manifest = render_abr_master_playlist(port, variants, referer);
    build_custom_master_proxy_url(port, manifest)
}

pub fn build_embed_frame_url(port: u16, remote_url: &str) -> String {
    format!(
        "http://127.0.0.1:{port}/embed-frame?src={}",
        urlencoding::encode(remote_url)
    )
}

#[derive(Deserialize)]
struct EmbedFrameQuery {
    src: String,
}

fn escape_html_attr(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

async fn handle_embed_frame(Query(q): Query<EmbedFrameQuery>) -> Response {
    let parsed = match ensure_public_remote_url(&q.src).await {
        Ok(u) => u,
        Err(msg) => {
            let status = if msg.contains("blocked") {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::BAD_REQUEST
            };
            return cors_error(status, msg);
        }
    };
    let escaped = escape_html_attr(parsed.as_str());
    // Serves a tiny local HTTP wrapper so desktop Linux WebKitGTK (`tauri://localhost`)
    // sends `Referer: http://127.0.0.1:<port>/` instead of `tauri://localhost/` (which Alloha 404s!).
    let html = format!(
        r#"<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,iframe{{margin:0;padding:0;width:100%;height:100%;border:0;background:#000;overflow:hidden}}</style></head><body><iframe src="{escaped}" allowfullscreen allow="autoplay; fullscreen; encrypted-media; picture-in-picture" referrerpolicy="origin"></iframe></body></html>"#
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(html))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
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
        ("1440p", 9_000_000, "2560x1440"),
        ("2160p", 16_000_000, "3840x2160"),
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
        .and_then(|g| g.map.get(&q.id).cloned());
    let Some(manifest) = body else {
        return cors_error(StatusCode::NOT_FOUND, "Master playlist expired");
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(manifest))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub fn build_subtitle_proxy_url(port: u16, remote_url: &str, referer: Option<&str>) -> String {
    let mut url = format!(
        "http://127.0.0.1:{port}/subtitle?url={}",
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

/// Converts SubRip (`.srt`) text to WebVTT (`.vtt`) so HTML5 `<track>` renders it everywhere.
pub fn srt_to_vtt(raw: &str) -> String {
    let cleaned = raw
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    if cleaned.trim_start().starts_with("WEBVTT") {
        return cleaned;
    }
    let mut out = String::with_capacity(cleaned.len() + 32);
    out.push_str("WEBVTT\n\n");
    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed.contains("-->") {
            let mut fixed = String::with_capacity(trimmed.len());
            let chars: Vec<char> = trimmed.chars().collect();
            for (i, &ch) in chars.iter().enumerate() {
                if ch == ','
                    && i > 0
                    && i + 3 < chars.len()
                    && chars[i - 1].is_ascii_digit()
                    && chars[i + 1].is_ascii_digit()
                {
                    fixed.push('.');
                } else {
                    fixed.push(ch);
                }
            }
            out.push_str(&fixed);
            out.push('\n');
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

async fn handle_remote_subtitle(
    State(state): State<Arc<ProxyState>>,
    Query(q): Query<StreamQuery>,
) -> Response {
    if let Err(msg) = ensure_public_remote_url(&q.url).await {
        let status = if msg.contains("blocked") {
            StatusCode::FORBIDDEN
        } else {
            StatusCode::BAD_REQUEST
        };
        return cors_error(status, msg);
    }
    let retry_delays_ms = [150_u64, 400];
    let mut resp_opt = None;
    for attempt in 0..=retry_delays_ms.len() {
        match fetch_with_safe_redirects(
            &state.http,
            &q.url,
            None,
            q.referer.as_deref(),
            Some("text/vtt, text/plain, */*;q=0.8"),
            None,
        )
        .await
        {
            Ok((r, _)) if r.status().is_success() => {
                resp_opt = Some(r);
                break;
            }
            Ok((r, _))
                if matches!(r.status().as_u16(), 429 | 502 | 503 | 504)
                    && attempt < retry_delays_ms.len() =>
            {
                tokio::time::sleep(Duration::from_millis(retry_delays_ms[attempt])).await;
            }
            Err(ref msg) if msg.contains("blocked") => {
                return cors_error(StatusCode::FORBIDDEN, msg.clone());
            }
            Err(_) if attempt < retry_delays_ms.len() => {
                tokio::time::sleep(Duration::from_millis(retry_delays_ms[attempt])).await;
            }
            _ => break,
        }
    }
    let Some(resp) = resp_opt else {
        return cors_error(StatusCode::BAD_GATEWAY, "Failed to load subtitle track");
    };
    let raw_bytes = match read_body_limited(resp, MAX_SUBTITLE_BYTES).await {
        Ok(b) => b,
        Err(msg) => {
            let status = if msg.contains("large") {
                StatusCode::PAYLOAD_TOO_LARGE
            } else {
                StatusCode::BAD_GATEWAY
            };
            return cors_error(status, msg);
        }
    };
    let text = match String::from_utf8(raw_bytes) {
        Ok(t) => t,
        Err(_) => return cors_error(StatusCode::BAD_GATEWAY, "Invalid subtitle encoding"),
    };
    let vtt = srt_to_vtt(&text);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/vtt; charset=utf-8")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        .body(Body::from(vtt))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn mangalib_fallback_image_urls(url: &str) -> Vec<String> {
    let mut urls = vec![url.to_string()];
    for (from, to) in [
        ("img2.imglib.info", "img3.cdnlibs.org"),
        ("img2.imglib.info", "img3.cdnrulib.link"),
        ("img3.cdnlibs.org", "img2.imglib.info"),
        ("img3.cdnrulib.link", "img3.cdnlibs.org"),
    ] {
        if url.contains(from) {
            urls.push(url.replace(from, to));
        }
    }
    urls
}

async fn handle_remote_image(
    State(state): State<Arc<ProxyState>>,
    Query(q): Query<StreamQuery>,
) -> Response {
    if let Err(msg) = ensure_public_remote_url(&q.url).await {
        let status = if msg.contains("blocked") {
            StatusCode::FORBIDDEN
        } else {
            StatusCode::BAD_REQUEST
        };
        return cors_error(status, msg);
    }
    let candidates = mangalib_fallback_image_urls(&q.url);
    let retry_delays_ms = [150_u64, 400];

    for candidate in &candidates {
        let is_mangadex = candidate.contains("mangadex.org") || candidate.contains("mangadex.network");
        let ua = if is_mangadex {
            // MangaDex WAF blocks generic Chrome UAs with an HTML challenge; honest app UA passes cleanly.
            Some("Akari/6.0.0 (+https://github.com/gandonio1234/akari)")
        } else {
            None
        };
        for attempt in 0..=retry_delays_ms.len() {
            match fetch_with_safe_redirects(
                &state.http,
                candidate,
                None,
                q.referer.as_deref(),
                Some("image/avif,image/webp,image/*,*/*;q=0.8"),
                ua,
            )
            .await
            {
                Ok((resp, _)) => {
                    let code = resp.status().as_u16();
                    let ct = resp
                        .headers()
                        .get(header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_lowercase();

                    if resp.status().is_success() {
                        // Guard against HTML/SVG/XML/JSON pages served with HTTP 200.
                        if ct.starts_with("text/html")
                            || ct.starts_with("application/json")
                            || ct.starts_with("image/svg")
                            || ct.starts_with("application/xhtml")
                            || ct.starts_with("text/xml")
                        {
                            if attempt < retry_delays_ms.len() && (ct.starts_with("text/html") || ct.starts_with("application/json")) {
                                tokio::time::sleep(Duration::from_millis(retry_delays_ms[attempt])).await;
                                continue;
                            }
                            break;
                        }
                        let final_ct = if ct.is_empty() {
                            "image/jpeg".to_string()
                        } else {
                            ct
                        };
                        return Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, final_ct)
                            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
                            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .header(header::CACHE_CONTROL, "public, max-age=86400")
                            .body(Body::from_stream(resp.bytes_stream()))
                            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
                    }

                    if matches!(code, 429 | 502 | 503 | 504) && attempt < retry_delays_ms.len() {
                        tokio::time::sleep(Duration::from_millis(retry_delays_ms[attempt])).await;
                        continue;
                    }
                    break;
                }
                Err(ref msg) if msg.contains("blocked") => {
                    return cors_error(StatusCode::FORBIDDEN, msg.clone());
                }
                Err(_) => {
                    if attempt < retry_delays_ms.len() {
                        tokio::time::sleep(Duration::from_millis(retry_delays_ms[attempt])).await;
                        continue;
                    }
                    break;
                }
            }
        }
    }

    Response::builder()
        .status(StatusCode::BAD_GATEWAY)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from("Image fetch failed"))
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

fn cors_error(status: StatusCode, msg: impl Into<String>) -> Response {
    Response::builder()
        .status(status)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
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
    if let Err(msg) = ensure_public_remote_url(&q.url).await {
        let status = if msg.contains("blocked") {
            StatusCode::FORBIDDEN
        } else {
            StatusCode::BAD_REQUEST
        };
        return cors_error(status, msg);
    }

    // Serve cached rewritten `.m3u8` playlists in <0.1ms so quality switches & skips never re-fetch manifests!
    let cache_key = (q.url.clone(), q.referer.clone().unwrap_or_default());
    let url_looks_m3u8 = q.url.contains(".m3u8");
    if url_looks_m3u8 {
        if let Ok(guard) = m3u8_cache().read() {
            if let Some((expires, cached_body)) = guard.get(&cache_key) {
                if Instant::now() < *expires {
                    return Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
                        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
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
    let mut resp_opt: Option<(reqwest::Response, reqwest::Url)> = None;

    for attempt in 0..=retry_delays_ms.len() {
        match fetch_with_safe_redirects(
            &state.http,
            &q.url,
            req_headers.get(header::RANGE),
            q.referer.as_deref(),
            None,
            None,
        )
        .await
        {
            Ok((r, final_url)) => {
                let code = r.status().as_u16();
                if matches!(code, 429 | 502 | 503 | 504) && attempt < retry_delays_ms.len() {
                    tokio::time::sleep(std::time::Duration::from_millis(retry_delays_ms[attempt]))
                        .await;
                    continue;
                }
                resp_opt = Some((r, final_url));
                break;
            }
            Err(err) if err.contains("blocked") => {
                return cors_error(StatusCode::FORBIDDEN, err);
            }
            Err(err) => {
                last_err = Some(err);
                if attempt < retry_delays_ms.len() {
                    tokio::time::sleep(std::time::Duration::from_millis(retry_delays_ms[attempt]))
                        .await;
                    continue;
                }
            }
        }
    }

    let (resp, final_url) = match resp_opt {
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
        || final_url.path().contains(".m3u8")
        || content_type.contains("mpegurl")
        || content_type.contains("mpegURL");

    if is_m3u8 {
        let raw_bytes = match read_body_limited(resp, MAX_PLAYLIST_BYTES).await {
            Ok(b) => b,
            Err(msg) => {
                let st_code = if msg.contains("large") {
                    StatusCode::PAYLOAD_TOO_LARGE
                } else {
                    StatusCode::BAD_GATEWAY
                };
                return cors_error(st_code, msg);
            }
        };
        let text = match String::from_utf8(raw_bytes) {
            Ok(t) => t,
            Err(_) => return cors_error(StatusCode::BAD_GATEWAY, "Invalid playlist encoding"),
        };
        let rewritten = rewrite_m3u8(&text, final_url.as_str(), state.port, q.referer.as_deref());
        if let Ok(mut guard) = m3u8_cache().write() {
            if guard.len() > 128 {
                guard.clear();
            }
            guard.insert(
                cache_key,
                (Instant::now() + Duration::from_secs(240), rewritten.clone()),
            );
        }
        let builder = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store");
        return builder
            .body(Body::from(rewritten))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let url_no_query = q.url.split('?').next().unwrap_or(&q.url).to_lowercase();
    let final_content_type = if url_no_query.ends_with(".vtt") || url_no_query.ends_with(".webvtt") {
        "text/vtt; charset=utf-8".to_string()
    } else {
        content_type
    };
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, final_content_type)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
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

    if ext == "srt" {
        let Ok(raw_srt) = tokio::fs::read_to_string(&path).await else {
            return cors_error(StatusCode::NOT_FOUND, "Local subtitle not found");
        };
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/vtt; charset=utf-8")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(srt_to_vtt(&raw_srt)))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let mime = match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "ts" => "video/mp2t",
        "mov" => "video/quicktime",
        "vtt" | "webvtt" => "text/vtt; charset=utf-8",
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

    #[test]
    fn converts_srt_to_webvtt() {
        let srt = "\u{feff}1\r\n00:00:01,250 --> 00:00:04,500\r\nПривет, мир!\r\n";
        let vtt = srt_to_vtt(srt);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.250 --> 00:00:04.500"));
        assert!(vtt.contains("Привет, мир!"));
    }

    #[test]
    fn blocks_ssrf_urls_and_allows_public_cdns() {
        assert!(validate_public_http_url("http://127.0.0.1:8080/local?path=/etc/passwd").is_err());
        assert!(validate_public_http_url("http://127.1/").is_err());
        assert!(validate_public_http_url("http://2130706433/").is_err());
        assert!(validate_public_http_url("http://0x7f000001/").is_err());
        assert!(validate_public_http_url("http://0.0.0.0/").is_err());
        assert!(validate_public_http_url("http://[::1]/").is_err());
        assert!(validate_public_http_url("http://[::ffff:127.0.0.1]/").is_err());
        assert!(validate_public_http_url("http://169.254.169.254/latest/meta-data/").is_err());
        assert!(validate_public_http_url("http://10.0.0.1/").is_err());
        assert!(validate_public_http_url("http://192.168.1.1/").is_err());
        assert!(validate_public_http_url("http://172.16.0.1/").is_err());
        assert!(validate_public_http_url("http://100.64.0.1/").is_err());
        assert!(validate_public_http_url("http://localhost:8080/").is_err());
        assert!(validate_public_http_url("http://metadata.google.internal/").is_err());
        assert!(validate_public_http_url("http://user:pass@cdn.example.com/a.m3u8").is_err());
        assert!(validate_public_http_url("file:///etc/passwd").is_err());
        assert!(validate_public_http_url("https://cache.libria.fun/videos/media/ts/1.m3u8").is_ok());
        assert!(validate_public_http_url("https://api.embess.ws/embed/movie/1").is_ok());
    }
}
