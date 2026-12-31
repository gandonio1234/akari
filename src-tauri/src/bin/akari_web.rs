//! Standalone Rust HTTP server for Akari Web (`akari-web`).
//! Reuses 100% of `anime_launcher_lib` (all 6 anime providers, Collaps direct multi-audio HLS,
//! Eneyida/HDVBUA, Alloha, MangaDex/MangaLib, OpenSubtitles v3, frame search, AniSkip, media proxy)
//! and serves the compiled React + Rust WASM frontend on any VPS / Railway / Fly.io / PC.

use anime_launcher_lib::api::cinema::CinemaService;
use anime_launcher_lib::api::mangadex::MangaDexService;
use anime_launcher_lib::api::CatalogService;
use anime_launcher_lib::cache::SqliteCache;
use anime_launcher_lib::dns::AkariDnsResolver;
use anime_launcher_lib::models::{AnimeLookup, CatalogFilter, CinemaCatalogFilter};
use anime_launcher_lib::providers::ProviderRegistry;
use anime_launcher_lib::proxy::{ensure_public_remote_url, start_local_proxy, validate_public_http_url};
use anime_launcher_lib::updater::CURRENT_VERSION;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, options, post};
use axum::{Json, Router};
use futures_util::StreamExt;
use reqwest::{redirect, Client};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tracing::{info, warn};
use tracing_subscriber::EnvFilter;

const MAX_RPC_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_PLAYLIST_BYTES: usize = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_QUERY_LEN: usize = 256;

#[derive(Clone)]
struct WebState {
    catalog: Arc<CatalogService>,
    manga: Arc<MangaDexService>,
    cinema: Arc<CinemaService>,
    providers: Arc<ProviderRegistry>,
    /// Dedicated client for forwarding to the internal `127.0.0.1:{proxy_port}` proxy.
    /// No total request timeout (only connect/read) so long MP4/HLS streams never cut off at 18s.
    proxy_http: Client,
    proxy_port: u16,
    dist_dir: PathBuf,
    dist_canonical: Option<PathBuf>,
    public_origin: Option<String>,
    trust_proxy: bool,
    cors_origins: Vec<String>,
}

fn apply_security_headers(mut resp: Response, allow_frame: bool) -> Response {
    let h = resp.headers_mut();
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    if !allow_frame {
        h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    }
    resp
}

fn cors_headers(st: &WebState, req_headers: &HeaderMap, mut resp: Response, allow_frame: bool) -> Response {
    let h = resp.headers_mut();
    if st.cors_origins.is_empty() {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    } else if let Some(origin) = req_headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if st.cors_origins.iter().any(|allowed| allowed == origin) {
            if let Ok(hv) = HeaderValue::from_str(origin) {
                h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, hv);
                h.insert(header::VARY, HeaderValue::from_static("Origin"));
            }
        }
    }
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, HEAD, OPTIONS"),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Content-Type, Range, Origin, Accept"),
    );
    apply_security_headers(resp, allow_frame)
}

async fn handle_cors(State(st): State<WebState>, req_headers: HeaderMap) -> Response {
    cors_headers(&st, &req_headers, StatusCode::NO_CONTENT.into_response(), false)
}

async fn handle_health(State(st): State<WebState>, req_headers: HeaderMap) -> Response {
    cors_headers(
        &st,
        &req_headers,
        Json(json!({
            "ok": true,
            "engine": "akari-web-rust",
            "version": CURRENT_VERSION,
            "proxyReady": st.proxy_port > 0,
            "providers": ["anilibria", "animevost", "animeon", "anitube", "yummyanime", "animelib", "alloha_anime", "collaps", "eneyida", "alloha", "mangadex", "mangalib"]
        }))
        .into_response(),
        false,
    )
}

fn is_valid_host_header(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    if host.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    if host.contains('/') || host.contains('\\') || host.contains('@') || host.contains('?') || host.contains('#') {
        return false;
    }
    host.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']'))
}

fn derive_public_origin(
    configured_origin: Option<&str>,
    trust_proxy: bool,
    headers: &HeaderMap,
) -> String {
    if let Some(origin) = configured_origin {
        return origin.to_string();
    }
    let proto_raw = if trust_proxy {
        headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(',').next())
            .map(str::trim)
    } else {
        None
    };
    let proto = match proto_raw {
        Some(p) if p.eq_ignore_ascii_case("https") => "https",
        Some(p) if p.eq_ignore_ascii_case("http") => "http",
        _ => "http",
    };
    let host = (if trust_proxy {
        headers
            .get("x-forwarded-host")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(',').next())
            .map(str::trim)
            .filter(|h| is_valid_host_header(h))
    } else {
        None
    })
    .or_else(|| {
        headers
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|h| is_valid_host_header(h))
    })
    .unwrap_or("127.0.0.1:8080");
    format!("{proto}://{host}")
}

/// Replaces `local_prefix` only at a URL port boundary (next char is `/`, `?`, `#`, whitespace,
/// quote, or end of string) so `:808` never corrupts `:8080`.
fn rewrite_local_proxy_urls_str(input: &str, local_prefix: &str, public_origin: &str) -> String {
    if local_prefix.is_empty() || !input.contains(local_prefix) {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(idx) = rest.find(local_prefix) {
        out.push_str(&rest[..idx]);
        let after = &rest[idx + local_prefix.len()..];
        let boundary_ok = after
            .chars()
            .next()
            .map(|c| matches!(c, '/' | '?' | '#' | '"' | '\'' | ')' | ',' | ' ' | '\n' | '\r' | '\t'))
            .unwrap_or(true);
        if boundary_ok {
            out.push_str(public_origin);
        } else {
            out.push_str(local_prefix);
        }
        rest = after;
    }
    out.push_str(rest);
    out
}

fn rewrite_local_proxy_urls(val: &mut Value, local_prefix: &str, public_origin: &str) {
    match val {
        Value::String(s) => {
            if s.contains(local_prefix) {
                *s = rewrite_local_proxy_urls_str(s, local_prefix, public_origin);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                rewrite_local_proxy_urls(item, local_prefix, public_origin);
            }
        }
        Value::Object(map) => {
            for v in map.values_mut() {
                rewrite_local_proxy_urls(v, local_prefix, public_origin);
            }
        }
        _ => {}
    }
}

fn json_err(st: &WebState, req_headers: &HeaderMap, status: StatusCode, msg: impl Into<String>) -> Response {
    cors_headers(
        st,
        req_headers,
        (status, Json(json!({ "error": msg.into() }))).into_response(),
        false,
    )
}

fn get_str_limited(args: &Value, key: &str, max_len: usize) -> Result<String, &'static str> {
    let raw = args.get(key).and_then(|v| v.as_str()).unwrap_or("");
    if raw.len() > max_len {
        return Err("Input string too long");
    }
    Ok(raw.to_string())
}

fn get_bool(args: &Value, key: &str, def: bool) -> bool {
    args.get(key).and_then(|v| v.as_bool()).unwrap_or(def)
}

fn get_i64(args: &Value, key: &str) -> Option<i64> {
    args.get(key).and_then(|v| v.as_i64())
}

fn get_i32_strict(args: &Value, key: &str) -> Result<Option<i32>, &'static str> {
    let Some(val) = args.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let Some(n) = val.as_i64() else {
        return Err("Invalid integer argument");
    };
    i32::try_from(n).map(Some).map_err(|_| "Integer out of range")
}

fn parse_positive_episode(val: Option<&Value>) -> Result<f32, &'static str> {
    let Some(v) = val else {
        return Ok(1.0);
    };
    if v.is_null() {
        return Ok(1.0);
    }
    let Some(n) = v.as_f64() else {
        return Err("Invalid episode number");
    };
    if !n.is_finite() || n <= 0.0 || n > 50_000.0 {
        return Err("Episode number out of range");
    }
    Ok(n as f32)
}

fn parse_byte_array(val: &Value, max_len: usize) -> Result<Vec<u8>, &'static str> {
    let Some(arr) = val.as_array() else {
        return Err("Expected byte array");
    };
    if arr.len() > max_len {
        return Err("Image payload too large");
    }
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(n) = item.as_u64() else {
            return Err("Invalid byte value");
        };
        if n > 255 {
            return Err("Byte value out of range");
        }
        out.push(n as u8);
    }
    Ok(out)
}

fn public_upstream_error(cmd: &str, err: impl std::fmt::Display) -> String {
    warn!("RPC {cmd} failed: {err}");
    "Upstream service error".to_string()
}

fn is_valid_hex_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

async fn handle_rpc(
    State(st): State<WebState>,
    AxumPath(cmd): AxumPath<String>,
    headers: HeaderMap,
    Json(args): Json<Value>,
) -> Response {
    let result: Result<Value, String> = match cmd.as_str() {
        "get_home_showcase" => st
            .catalog
            .get_home_showcase(
                get_bool(&args, "includeAdult", false),
                get_bool(&args, "offlineMode", false),
                get_bool(&args, "forceRefresh", false),
            )
            .await
            .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
            .map_err(|e| public_upstream_error("get_home_showcase", e)),
        "get_catalog" => {
            let filter: CatalogFilter = match args
                .get("filter")
                .cloned()
                .ok_or_else(|| "Missing filter".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|_| "Invalid filter".to_string()))
            {
                Ok(f) => f,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            st.catalog
                .get_catalog(&filter)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_catalog", e))
        }
        "search_suggestions" => {
            let q = match get_str_limited(&args, "query", MAX_QUERY_LEN) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            st.catalog
                .search_suggestions(
                    &q,
                    get_bool(&args, "includeAdult", false),
                    get_bool(&args, "offlineMode", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("search_suggestions", e))
        }
        "get_anime_detail" => {
            let Some(id) = get_i64(&args, "animeId").filter(|&n| n > 0) else {
                return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid animeId");
            };
            st.catalog
                .get_anime_detail(
                    id,
                    get_bool(&args, "includeAdult", false),
                    get_bool(&args, "offlineMode", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_anime_detail", e))
        }
        "get_season_characters" => {
            let Some(id) = get_i64(&args, "animeId").filter(|&n| n > 0) else {
                return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid animeId");
            };
            st.catalog
                .get_season_characters(id, get_bool(&args, "offlineMode", false))
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_season_characters", e))
        }
        "get_voiceovers" => {
            let lookup: AnimeLookup = match args
                .get("lookup")
                .cloned()
                .ok_or_else(|| "Missing lookup".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|_| "Invalid lookup".to_string()))
            {
                Ok(l) => l,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            st.providers
                .get_all_voiceovers_with_refresh(&lookup, get_bool(&args, "forceRefresh", false))
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_voiceovers", e))
        }
        "play_episode" => {
            let Some(req) = args.get("request") else {
                return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Missing request");
            };
            let lookup: AnimeLookup = match req
                .get("anime")
                .or_else(|| req.get("lookup"))
                .cloned()
                .ok_or_else(|| "Missing anime lookup".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|_| "Invalid anime lookup".to_string()))
            {
                Ok(l) => l,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let provider_id = match get_str_limited(req, "providerId", 64) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let voiceover_id = match get_str_limited(req, "voiceoverId", 256) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let episode = match parse_positive_episode(req.get("episode")) {
                Ok(ep) => ep,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let quality = match get_str_limited(req, "preferredQuality", 32) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let q_ref = if quality.is_empty() {
                None
            } else {
                Some(quality.as_str())
            };
            st.providers
                .get_stream_url(&provider_id, &lookup, &voiceover_id, episode, q_ref)
                .await
                .map(|stream| {
                    json!({
                        "mode": "webView",
                        "launched": true,
                        "ipcEndpoint": null,
                        "message": "ok",
                        "stream": stream,
                    })
                })
                .map_err(|e| public_upstream_error("play_episode", e))
        }
        "search_manga" => {
            let q_raw = match get_str_limited(&args, "query", MAX_QUERY_LEN) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let q_opt = if q_raw.trim().is_empty() {
                None
            } else {
                Some(q_raw.as_str())
            };
            let lang = match get_str_limited(&args, "lang", 16) {
                Ok(s) if !s.is_empty() => s,
                Ok(_) => "ru".to_string(),
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let page = match get_i32_strict(&args, "page") {
                Ok(Some(p)) if (1..=500).contains(&p) => p as u32,
                Ok(None) => 1,
                _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid page"),
            };
            st.manga
                .search_manga(
                    q_opt,
                    &lang,
                    get_bool(&args, "includeAdult", false),
                    page,
                    get_bool(&args, "offlineMode", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("search_manga", e))
        }
        "get_manga_detail" => {
            let manga_id = match get_str_limited(&args, "mangaId", 128) {
                Ok(s) if !s.is_empty() => s,
                _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid mangaId"),
            };
            let lang = match get_str_limited(&args, "lang", 16) {
                Ok(s) if !s.is_empty() => s,
                Ok(_) => "ru".to_string(),
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            st.manga
                .get_manga_detail(
                    &manga_id,
                    &lang,
                    get_bool(&args, "includeAdult", false),
                    get_bool(&args, "offlineMode", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_manga_detail", e))
        }
        "get_manga_chapter_pages" => {
            let chapter_id = match get_str_limited(&args, "chapterId", 128) {
                Ok(s) if !s.is_empty() => s,
                _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid chapterId"),
            };
            st.manga
                .get_chapter_pages(&chapter_id)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_manga_chapter_pages", e))
        }
        "get_cinema_catalog" => {
            let filter: CinemaCatalogFilter = match args
                .get("filter")
                .cloned()
                .ok_or_else(|| "Missing filter".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|_| "Invalid filter".to_string()))
            {
                Ok(f) => f,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            st.cinema
                .get_catalog_filtered(&filter)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_cinema_catalog", e))
        }
        "search_cinema_suggestions" => {
            let q = match get_str_limited(&args, "query", MAX_QUERY_LEN) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let kind = match get_str_limited(&args, "kind", 32) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let cat = match args.get("category") {
                Some(v) if !v.is_null() => match v.as_str() {
                    Some(s) if s.len() <= 64 => Some(s),
                    _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid category"),
                },
                _ => None,
            };
            st.cinema
                .search_suggestions(&q, &kind, cat, get_bool(&args, "offlineMode", false))
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("search_cinema_suggestions", e))
        }
        "get_cinema_detail" => {
            let kind = match get_str_limited(&args, "kind", 32) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let imdb_id = match get_str_limited(&args, "imdbId", 64) {
                Ok(s) if !s.is_empty() => s,
                _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid imdbId"),
            };
            st.cinema
                .get_detail(&kind, &imdb_id, get_bool(&args, "offlineMode", false))
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_cinema_detail", e))
        }
        "get_cinema_streams" => {
            let kind = match get_str_limited(&args, "kind", 32) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let imdb_id = match get_str_limited(&args, "imdbId", 64) {
                Ok(s) if !s.is_empty() => s,
                _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid imdbId"),
            };
            let season = match get_i32_strict(&args, "season") {
                Ok(v) if v.is_none_or(|n| (0..=500).contains(&n)) => v,
                _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid season"),
            };
            let episode = match get_i32_strict(&args, "episode") {
                Ok(v) if v.is_none_or(|n| (1..=5000).contains(&n)) => v,
                _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid episode"),
            };
            st.cinema
                .get_streams(&kind, &imdb_id, season, episode)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("get_cinema_streams", e))
        }
        "get_weekly_schedule" => st
            .catalog
            .get_weekly_schedule(
                get_bool(&args, "includeAdult", false),
                get_bool(&args, "offlineMode", false),
                get_bool(&args, "forceRefresh", false),
            )
            .await
            .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
            .map_err(|e| public_upstream_error("get_weekly_schedule", e)),
        "search_safe_gifs" => {
            let q = match get_str_limited(&args, "query", MAX_QUERY_LEN) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let cat = match args.get("category") {
                Some(v) if !v.is_null() => match v.as_str() {
                    Some(s) if s.len() <= 64 => Some(s),
                    _ => return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid category"),
                },
                _ => None,
            };
            st.catalog
                .search_safe_gifs(&q, cat)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("search_safe_gifs", e))
        }
        "get_aniskip_intervals" => {
            let Some(mal_id) = get_i64(&args, "malId").filter(|&n| n > 0) else {
                return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid malId");
            };
            let ep = match parse_positive_episode(args.get("episode")) {
                Ok(e) => e,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let (op, ed) = st.providers.fetch_aniskip_intervals(mal_id, ep).await;
            Ok(json!({ "opening": op, "ending": ed }))
        }
        "search_anime_by_frame" => {
            let bytes = match args.get("imageBytes") {
                Some(v) if !v.is_null() => match parse_byte_array(v, MAX_IMAGE_BYTES) {
                    Ok(b) => b,
                    Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
                },
                _ => Vec::new(),
            };
            let alt_bytes = match args.get("altCropBytes") {
                Some(v) if !v.is_null() => match parse_byte_array(v, MAX_IMAGE_BYTES) {
                    Ok(b) => Some(b),
                    Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
                },
                _ => None,
            };
            let mime = match get_str_limited(&args, "mimeType", 64) {
                Ok(s) if !s.is_empty() => s,
                Ok(_) => "image/jpeg".to_string(),
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let img_url = match args.get("imageUrl") {
                Some(v) if !v.is_null() => {
                    let Some(raw) = v.as_str() else {
                        return json_err(&st, &headers, StatusCode::BAD_REQUEST, "Invalid imageUrl");
                    };
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        None
                    } else {
                        match ensure_public_remote_url(trimmed).await {
                            Ok(u) => Some(u.to_string()),
                            Err(msg) => {
                                let code = if msg.contains("blocked") {
                                    StatusCode::FORBIDDEN
                                } else {
                                    StatusCode::BAD_REQUEST
                                };
                                return json_err(&st, &headers, code, msg);
                            }
                        }
                    }
                }
                _ => None,
            };
            st.catalog
                .search_anime_by_frame(
                    bytes,
                    &mime,
                    alt_bytes,
                    img_url,
                    get_bool(&args, "includeAdult", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("search_anime_by_frame", e))
        }
        "import_external_list" => {
            let source = match get_str_limited(&args, "source", 32) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            let username = match get_str_limited(&args, "username", 128) {
                Ok(s) => s,
                Err(e) => return json_err(&st, &headers, StatusCode::BAD_REQUEST, e),
            };
            st.catalog
                .import_external_list(&source, &username)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| public_upstream_error("import_external_list", e))
        }
        "get_app_version" => Ok(Value::String(CURRENT_VERSION.to_string())),
        _ => {
            return json_err(
                &st,
                &headers,
                StatusCode::NOT_FOUND,
                "Unsupported RPC command",
            )
        }
    };

    match result {
        Ok(mut val) => {
            let local_prefix = format!("http://127.0.0.1:{}", st.proxy_port);
            let public_origin =
                derive_public_origin(st.public_origin.as_deref(), st.trust_proxy, &headers);
            rewrite_local_proxy_urls(&mut val, &local_prefix, &public_origin);
            cors_headers(&st, &headers, Json(val).into_response(), false)
        }
        Err(e) => json_err(&st, &headers, StatusCode::BAD_GATEWAY, e),
    }
}

async fn read_response_bytes_limited(resp: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>, &'static str> {
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err("Playlist too large");
        }
    }
    let mut out = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|_| "Upstream read error")?;
        if out.len().saturating_add(bytes.len()) > max_bytes {
            return Err("Playlist too large");
        }
        out.extend_from_slice(&bytes);
    }
    Ok(out)
}

async fn build_validated_proxy_target(
    path: &str,
    params: &HashMap<String, String>,
    local_prefix: &str,
) -> Result<(String, bool), (StatusCode, &'static str)> {
    match path {
        "/master.m3u8" => {
            let Some(id) = params.get("id") else {
                return Err((StatusCode::BAD_REQUEST, "Missing playlist id"));
            };
            if !is_valid_hex_id(id) {
                return Err((StatusCode::BAD_REQUEST, "Invalid playlist id"));
            }
            Ok((format!("{local_prefix}/master.m3u8?id={id}"), false))
        }
        "/embed-frame" => {
            let Some(src) = params.get("src") else {
                return Err((StatusCode::BAD_REQUEST, "Missing embed src"));
            };
            let parsed = ensure_public_remote_url(src).await.map_err(|msg| {
                let code = if msg.contains("blocked") {
                    StatusCode::FORBIDDEN
                } else {
                    StatusCode::BAD_REQUEST
                };
                (code, msg)
            })?;
            Ok((
                format!(
                    "{local_prefix}/embed-frame?src={}",
                    urlencoding::encode(parsed.as_str())
                ),
                true,
            ))
        }
        "/stream" | "/stream.m3u8" | "/subtitle" | "/image" => {
            let Some(raw_url) = params.get("url") else {
                return Err((StatusCode::BAD_REQUEST, "Missing target url"));
            };
            let parsed = ensure_public_remote_url(raw_url).await.map_err(|msg| {
                let code = if msg.contains("blocked") {
                    StatusCode::FORBIDDEN
                } else {
                    StatusCode::BAD_REQUEST
                };
                (code, msg)
            })?;
            let mut target = format!(
                "{local_prefix}{path}?url={}",
                urlencoding::encode(parsed.as_str())
            );
            if let Some(referer) = params.get("referer") {
                if !referer.trim().is_empty() {
                    let ref_url = validate_public_http_url(referer).map_err(|_| {
                        (StatusCode::BAD_REQUEST, "Invalid referer URL")
                    })?;
                    target.push_str("&referer=");
                    target.push_str(&urlencoding::encode(ref_url.as_str()));
                }
            }
            Ok((target, false))
        }
        _ => Err((StatusCode::NOT_FOUND, "Proxy route not allowed")),
    }
}

/// Forwards strictly validated `/master.m3u8`, `/stream`, `/stream.m3u8`, `/subtitle`, `/image`,
/// `/embed-frame` requests to Akari's internal media proxy (`127.0.0.1:{proxy_port}`).
/// `/local` is never exposed on `akari-web` and private/loopback URLs are blocked.
async fn proxy_passthrough(
    State(st): State<WebState>,
    headers: HeaderMap,
    uri: Uri,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let local_prefix = format!("http://127.0.0.1:{}", st.proxy_port);
    let (target, is_embed) = match build_validated_proxy_target(uri.path(), &params, &local_prefix).await {
        Ok(v) => v,
        Err((status, msg)) => return json_err(&st, &headers, status, msg),
    };

    let mut req = st.proxy_http.get(&target);
    if let Some(rng) = headers.get(header::RANGE) {
        req = req.header(header::RANGE, rng);
    }
    let Ok(resp) = req.send().await else {
        return json_err(&st, &headers, StatusCode::BAD_GATEWAY, "Proxy upstream unavailable");
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let ct_low = ct.to_ascii_lowercase();

    if uri.path() == "/image"
        && status.is_success()
        && (ct_low.starts_with("text/html")
            || ct_low.starts_with("image/svg")
            || ct_low.starts_with("application/xhtml")
            || ct_low.starts_with("text/xml")
            || ct_low.starts_with("application/javascript"))
    {
        return json_err(&st, &headers, StatusCode::BAD_GATEWAY, "Disallowed image content type");
    }

    if ct_low.contains("mpegurl") || uri.path().ends_with(".m3u8") {
        let public_origin =
            derive_public_origin(st.public_origin.as_deref(), st.trust_proxy, &headers);
        let bytes = match read_response_bytes_limited(resp, MAX_PLAYLIST_BYTES).await {
            Ok(b) => b,
            Err(msg) => {
                let code = if msg.contains("large") {
                    StatusCode::PAYLOAD_TOO_LARGE
                } else {
                    StatusCode::BAD_GATEWAY
                };
                return json_err(&st, &headers, code, msg);
            }
        };
        let text = match String::from_utf8(bytes) {
            Ok(t) => t,
            Err(_) => return json_err(&st, &headers, StatusCode::BAD_GATEWAY, "Invalid playlist encoding"),
        };
        let rewritten = rewrite_local_proxy_urls_str(&text, &local_prefix, &public_origin);
        return cors_headers(
            &st,
            &headers,
            Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, ct)
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(rewritten))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
            false,
        );
    }

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, ct);
    if matches!(status, StatusCode::OK | StatusCode::PARTIAL_CONTENT) && !is_embed {
        builder = builder.header(header::ACCEPT_RANGES, "bytes");
    }
    for h in [
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::CACHE_CONTROL,
    ] {
        if let Some(v) = resp.headers().get(&h) {
            builder = builder.header(h, v);
        }
    }
    cors_headers(
        &st,
        &headers,
        builder
            .body(Body::from_stream(resp.bytes_stream()))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        is_embed,
    )
}

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "wasm" => "application/wasm",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn cache_control_for_path(req_path: &str, file_path: &Path) -> &'static str {
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "html" || req_path.ends_with("/sw.js") || req_path == "/sw.js" {
        "no-cache, max-age=0"
    } else if req_path.starts_with("/assets/") || req_path.starts_with("/app/assets/") {
        "public, max-age=31536000, immutable"
    } else if ext == "wasm" {
        "public, max-age=86400"
    } else {
        "public, max-age=3600"
    }
}

fn percent_decode_path(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            let decoded = ((hi << 4) | lo) as u8;
            if decoded == 0 {
                return None;
            }
            out.push(decoded);
            i += 3;
        } else {
            if bytes[i] == 0 {
                return None;
            }
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn is_forbidden_static_path(decoded: &str) -> bool {
    if decoded.contains('\\') || decoded.contains("..") {
        return true;
    }
    decoded
        .split('/')
        .filter(|seg| !seg.is_empty())
        .any(|seg| {
            let low = seg.to_ascii_lowercase();
            low == "admin.html" || low.starts_with('.')
        })
}

fn safe_join(root: &Path, decoded_path: &str) -> Option<PathBuf> {
    let trimmed = decoded_path.trim_start_matches('/');
    let rel = Path::new(trimmed);
    let mut clean = PathBuf::from(root);
    for comp in rel.components() {
        match comp {
            Component::Normal(p) => clean.push(p),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(clean)
}

async fn handle_static(State(st): State<WebState>, method: Method, uri: Uri) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return apply_security_headers(StatusCode::METHOD_NOT_ALLOWED.into_response(), false);
    }
    let raw_path = uri.path();
    let Some(decoded) = percent_decode_path(raw_path) else {
        return apply_security_headers(StatusCode::BAD_REQUEST.into_response(), false);
    };
    if is_forbidden_static_path(&decoded) {
        return apply_security_headers(StatusCode::NOT_FOUND.into_response(), false);
    }
    let mut candidate = if decoded == "/" || decoded.is_empty() {
        st.dist_dir.join("index.html")
    } else {
        match safe_join(&st.dist_dir, &decoded) {
            Some(p) => p,
            None => return apply_security_headers(StatusCode::FORBIDDEN.into_response(), false),
        }
    };
    if candidate.is_dir() {
        candidate.push("index.html");
    }
    if !candidate.exists() {
        // Return 404 for missing asset/file paths with extensions rather than serving index.html.
        let last_seg = decoded.rsplit('/').next().unwrap_or("");
        if last_seg.contains('.') {
            return apply_security_headers(StatusCode::NOT_FOUND.into_response(), false);
        }
        let fallback = st.dist_dir.join("index.html");
        if fallback.exists() {
            candidate = fallback;
        } else {
            return apply_security_headers((StatusCode::NOT_FOUND, "Not found").into_response(), false);
        }
    }
    if let Some(ref root_canon) = st.dist_canonical {
        let Ok(cand_canon) = candidate.canonicalize() else {
            return apply_security_headers(StatusCode::NOT_FOUND.into_response(), false);
        };
        if !cand_canon.starts_with(root_canon) {
            return apply_security_headers(StatusCode::FORBIDDEN.into_response(), false);
        }
        candidate = cand_canon;
    }
    match tokio::fs::read(&candidate).await {
        Ok(bytes) => {
            let body = if method == Method::HEAD {
                Body::empty()
            } else {
                Body::from(bytes)
            };
            apply_security_headers(
                Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, mime_for_path(&candidate))
                    .header(header::CACHE_CONTROL, cache_control_for_path(&decoded, &candidate))
                    .body(body)
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
                false,
            )
        }
        Err(_) => apply_security_headers(StatusCode::INTERNAL_SERVER_ERROR.into_response(), false),
    }
}

#[tokio::main]
async fn main() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .try_init();

    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(8080);
    let data_dir = std::env::var("AKARI_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./akari-web-data"));
    let _ = std::fs::create_dir_all(&data_dir);

    let dist_dir = std::env::var("AKARI_WEB_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            let p1 = PathBuf::from("./dist");
            if p1.exists() {
                p1
            } else {
                PathBuf::from("./admin-web")
            }
        });
    let dist_canonical = dist_dir.canonicalize().ok();
    let public_origin = std::env::var("AKARI_PUBLIC_ORIGIN")
        .ok()
        .map(|s| s.trim_end_matches('/').to_string())
        .filter(|s| validate_public_http_url(s).is_ok() || s.starts_with("http://127.0.0.1") || s.starts_with("http://localhost"));
    let trust_proxy = std::env::var("AKARI_TRUST_PROXY")
        .ok()
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    let cors_origins: Vec<String> = std::env::var("AKARI_CORS_ORIGINS")
        .ok()
        .map(|s| {
            s.split(',')
                .map(|x| x.trim().trim_end_matches('/').to_string())
                .filter(|x| x.starts_with("http://") || x.starts_with("https://"))
                .collect()
        })
        .unwrap_or_default();

    let dns = AkariDnsResolver::new();
    let api_http = Client::builder()
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .dns_resolver(dns.clone())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(18))
        .build()
        .expect("Failed to build API HTTP client");

    let proxy_http = Client::builder()
        .redirect(redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(40))
        .tcp_nodelay(true)
        .pool_idle_timeout(Duration::from_secs(60))
        .build()
        .expect("Failed to build proxy HTTP client");

    let proxy_port = start_local_proxy(api_http.clone(), dns)
        .await
        .expect("Failed to start internal media proxy");
    let cache = Arc::new(
        SqliteCache::open(&data_dir.join("akari_web_cache.db")).expect("Failed to open SQLite cache"),
    );

    let catalog = Arc::new(CatalogService::new(api_http.clone(), cache.clone()));
    let manga = Arc::new(MangaDexService::new(api_http.clone(), cache.clone(), proxy_port));
    let cinema = Arc::new(CinemaService::new(
        api_http.clone(),
        cache,
        proxy_port,
        data_dir.join("addons.json"),
    ));
    let providers = Arc::new(ProviderRegistry::new(
        api_http,
        data_dir.join("sources.json"),
    ));

    let state = WebState {
        catalog,
        manga,
        cinema,
        providers,
        proxy_http,
        proxy_port,
        dist_dir: dist_dir.clone(),
        dist_canonical,
        public_origin,
        trust_proxy,
        cors_origins,
    };

    let app = Router::new()
        .route("/api/health", get(handle_health).options(handle_cors))
        .route("/api/rpc/{cmd}", post(handle_rpc).options(handle_cors))
        .route("/master.m3u8", get(proxy_passthrough).options(handle_cors))
        .route("/stream", get(proxy_passthrough).options(handle_cors))
        .route("/stream.m3u8", get(proxy_passthrough).options(handle_cors))
        .route("/subtitle", get(proxy_passthrough).options(handle_cors))
        .route("/image", get(proxy_passthrough).options(handle_cors))
        .route("/embed-frame", get(proxy_passthrough).options(handle_cors))
        .route("/api/rpc", options(handle_cors))
        .fallback(handle_static)
        .layer(DefaultBodyLimit::max(MAX_RPC_BODY_BYTES))
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    info!(
        "Akari Web (Rust) listening on http://{addr} (proxy :{proxy_port}, static={}, trust_proxy={trust_proxy})",
        dist_dir.display()
    );
    let listener = TcpListener::bind(addr).await.expect("Failed to bind port");
    if let Err(err) = axum::serve(listener, app).await {
        warn!("akari-web stopped: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_local_proxy_urls_on_port_boundary() {
        let input = "http://127.0.0.1:808/stream.m3u8?url=x http://127.0.0.1:8080/other";
        let out = rewrite_local_proxy_urls_str(input, "http://127.0.0.1:808", "https://akari.example");
        assert_eq!(out, "https://akari.example/stream.m3u8?url=x http://127.0.0.1:8080/other");
    }

    #[test]
    fn derives_public_origin_safely() {
        let mut h = HeaderMap::new();
        h.insert("x-forwarded-proto", HeaderValue::from_static("javascript"));
        h.insert("x-forwarded-host", HeaderValue::from_static("evil.tld/foo"));
        h.insert(header::HOST, HeaderValue::from_static("akari.example:8080"));
        assert_eq!(derive_public_origin(None, false, &h), "http://akari.example:8080");
        assert_eq!(derive_public_origin(None, true, &h), "http://akari.example:8080");

        h.insert("x-forwarded-proto", HeaderValue::from_static("https, http"));
        h.insert("x-forwarded-host", HeaderValue::from_static("akari.up.railway.app"));
        assert_eq!(derive_public_origin(None, false, &h), "http://akari.example:8080");
        assert_eq!(derive_public_origin(None, true, &h), "https://akari.up.railway.app");
        assert_eq!(
            derive_public_origin(Some("https://fixed.example"), true, &h),
            "https://fixed.example"
        );
    }

    #[test]
    fn blocks_admin_dotfiles_and_encoded_traversal() {
        let p1 = percent_decode_path("/%61dmin.html").unwrap();
        assert!(is_forbidden_static_path(&p1));
        let p2 = percent_decode_path("/admin.html/").unwrap();
        assert!(is_forbidden_static_path(&p2));
        let p3 = percent_decode_path("/%2egit/config").unwrap();
        assert!(is_forbidden_static_path(&p3));
        let p4 = percent_decode_path("/..%2fetc/passwd").unwrap();
        assert!(is_forbidden_static_path(&p4));
        assert!(percent_decode_path("/foo%00bar").is_none());
        let ok = percent_decode_path("/assets/app.js").unwrap();
        assert!(!is_forbidden_static_path(&ok));
        assert!(safe_join(Path::new("/srv/dist"), &ok).is_some());
        assert!(safe_join(Path::new("/srv/dist"), "/../secret").is_none());
    }

    #[test]
    fn validates_hex_id_and_rpc_numbers() {
        assert!(is_valid_hex_id("0123456789abcdef"));
        assert!(!is_valid_hex_id("0123456789abcde"));
        assert!(!is_valid_hex_id("0123456789ABCDEF"));
        assert!(!is_valid_hex_id("0123456789abcde&"));
        assert!(parse_positive_episode(Some(&json!(-1))).is_err());
        assert!(parse_positive_episode(Some(&json!(0))).is_err());
        assert!(parse_positive_episode(Some(&json!(1.5))).is_ok());
        assert!(get_i32_strict(&json!({"n": 9999999999999_i64}), "n").is_err());
        assert_eq!(get_i32_strict(&json!({"n": 42}), "n").unwrap(), Some(42));
        assert!(parse_byte_array(&json!([0, 255]), 10).is_ok());
        assert!(parse_byte_array(&json!([256]), 10).is_err());
    }
}
