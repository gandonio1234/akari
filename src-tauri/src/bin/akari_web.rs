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
use anime_launcher_lib::proxy::start_local_proxy;
use anime_launcher_lib::updater::CURRENT_VERSION;
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, options, post};
use axum::{Json, Router};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tracing::{info, warn};
use tracing_subscriber::EnvFilter;

#[derive(Clone)]
struct WebState {
    catalog: Arc<CatalogService>,
    manga: Arc<MangaDexService>,
    cinema: Arc<CinemaService>,
    providers: Arc<ProviderRegistry>,
    http: Client,
    proxy_port: u16,
    dist_dir: PathBuf,
    public_origin: Option<String>,
}

fn cors_headers(mut resp: Response) -> Response {
    let h = resp.headers_mut();
    h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, HEAD, OPTIONS"),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Content-Type, Range, Origin, Accept"),
    );
    resp
}

async fn handle_cors() -> Response {
    cors_headers(StatusCode::NO_CONTENT.into_response())
}

async fn handle_health(State(st): State<WebState>) -> Response {
    cors_headers(
        Json(json!({
            "ok": true,
            "engine": "akari-web-rust",
            "version": CURRENT_VERSION,
            "proxyReady": st.proxy_port > 0,
            "providers": ["anilibria", "animevost", "animeon", "anitube", "yummyanime", "animelib", "alloha_anime", "collaps", "eneyida", "alloha", "mangadex", "mangalib"]
        }))
        .into_response(),
    )
}

fn derive_public_origin(st: &WebState, headers: &HeaderMap) -> String {
    if let Some(ref origin) = st.public_origin {
        return origin.clone();
    }
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("http");
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .unwrap_or("127.0.0.1:8080");
    format!("{proto}://{host}")
}

fn rewrite_local_proxy_urls(val: &mut Value, local_prefix: &str, public_origin: &str) {
    match val {
        Value::String(s) => {
            if s.contains(local_prefix) {
                *s = s.replace(local_prefix, public_origin);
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

fn json_err(status: StatusCode, msg: impl Into<String>) -> Response {
    cors_headers((status, Json(json!({ "error": msg.into() }))).into_response())
}

fn get_str(args: &Value, key: &str) -> String {
    args.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn get_bool(args: &Value, key: &str, def: bool) -> bool {
    args.get(key).and_then(|v| v.as_bool()).unwrap_or(def)
}

fn get_i64(args: &Value, key: &str) -> Option<i64> {
    args.get(key).and_then(|v| v.as_i64())
}

fn get_i32(args: &Value, key: &str) -> Option<i32> {
    args.get(key).and_then(|v| v.as_i64()).map(|n| n as i32)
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
            .map_err(|e| e.to_string()),
        "get_catalog" => {
            let filter: CatalogFilter = match args
                .get("filter")
                .cloned()
                .ok_or_else(|| "Missing filter".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
            {
                Ok(f) => f,
                Err(e) => return json_err(StatusCode::BAD_REQUEST, e),
            };
            st.catalog
                .get_catalog(&filter)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| e.to_string())
        }
        "search_suggestions" => st
            .catalog
            .search_suggestions(
                &get_str(&args, "query"),
                get_bool(&args, "includeAdult", false),
                get_bool(&args, "offlineMode", false),
            )
            .await
            .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
            .map_err(|e| e.to_string()),
        "get_anime_detail" => {
            let Some(id) = get_i64(&args, "animeId") else {
                return json_err(StatusCode::BAD_REQUEST, "Missing animeId");
            };
            st.catalog
                .get_anime_detail(
                    id,
                    get_bool(&args, "includeAdult", false),
                    get_bool(&args, "offlineMode", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| e.to_string())
        }
        "get_season_characters" => {
            let Some(id) = get_i64(&args, "animeId") else {
                return json_err(StatusCode::BAD_REQUEST, "Missing animeId");
            };
            st.catalog
                .get_season_characters(id, get_bool(&args, "offlineMode", false))
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| e.to_string())
        }
        "get_voiceovers" => {
            let lookup: AnimeLookup = match args
                .get("lookup")
                .cloned()
                .ok_or_else(|| "Missing lookup".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
            {
                Ok(l) => l,
                Err(e) => return json_err(StatusCode::BAD_REQUEST, e),
            };
            st.providers
                .get_all_voiceovers_with_refresh(&lookup, get_bool(&args, "forceRefresh", false))
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
                .map_err(|e| e.to_string())
        }
        "play_episode" => {
            let Some(req) = args.get("request") else {
                return json_err(StatusCode::BAD_REQUEST, "Missing request");
            };
            let lookup: AnimeLookup = match req
                .get("anime")
                .or_else(|| req.get("lookup"))
                .cloned()
                .ok_or_else(|| "Missing anime lookup".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
            {
                Ok(l) => l,
                Err(e) => return json_err(StatusCode::BAD_REQUEST, e),
            };
            let provider_id = get_str(req, "providerId");
            let voiceover_id = get_str(req, "voiceoverId");
            let episode = req
                .get("episode")
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0) as f32;
            let quality = get_str(req, "preferredQuality");
            let q_ref = if quality.is_empty() {
                None
            } else {
                Some(quality.as_str())
            };
            st.providers
                .get_stream_url(&provider_id, &lookup, &voiceover_id, episode, q_ref)
                .await
                .map(|stream| {
                    serde_json::to_value(json!({
                        "mode": "webView",
                        "launched": true,
                        "ipcEndpoint": null,
                        "message": "ok",
                        "stream": stream,
                    }))
                    .unwrap_or(Value::Null)
                })
                .map_err(|e| e.to_string())
        }
        "search_manga" => {
            let q_opt = args
                .get("query")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty());
            let lang = args.get("lang").and_then(|v| v.as_str()).unwrap_or("ru");
            let include_adult = get_bool(&args, "includeAdult", false);
            let page = get_i32(&args, "page").unwrap_or(1).max(1) as u32;
            let offline = get_bool(&args, "offlineMode", false);
            st.manga
                .search_manga(q_opt, lang, include_adult, page, offline)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
        }
        "get_manga_detail" => {
            let lang = args.get("lang").and_then(|v| v.as_str()).unwrap_or("ru");
            st.manga
                .get_manga_detail(
                    &get_str(&args, "mangaId"),
                    lang,
                    get_bool(&args, "includeAdult", false),
                    get_bool(&args, "offlineMode", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
        }
        "get_manga_chapter_pages" => st
            .manga
            .get_chapter_pages(&get_str(&args, "chapterId"))
            .await
            .map(|d| serde_json::to_value(d).unwrap_or(Value::Null)),
        "get_cinema_catalog" => {
            let filter: CinemaCatalogFilter = match args
                .get("filter")
                .cloned()
                .ok_or_else(|| "Missing filter".to_string())
                .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
            {
                Ok(f) => f,
                Err(e) => return json_err(StatusCode::BAD_REQUEST, e),
            };
            st.cinema
                .get_catalog_filtered(&filter)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
        }
        "search_cinema_suggestions" => {
            let cat = args.get("category").and_then(|v| v.as_str());
            st.cinema
                .search_suggestions(
                    &get_str(&args, "query"),
                    &get_str(&args, "kind"),
                    cat,
                    get_bool(&args, "offlineMode", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
        }
        "get_cinema_detail" => st
            .cinema
            .get_detail(
                &get_str(&args, "kind"),
                &get_str(&args, "imdbId"),
                get_bool(&args, "offlineMode", false),
            )
            .await
            .map(|d| serde_json::to_value(d).unwrap_or(Value::Null)),
        "get_cinema_streams" => st
            .cinema
            .get_streams(
                &get_str(&args, "kind"),
                &get_str(&args, "imdbId"),
                get_i32(&args, "season"),
                get_i32(&args, "episode"),
            )
            .await
            .map(|d| serde_json::to_value(d).unwrap_or(Value::Null)),
        "get_weekly_schedule" => st
            .catalog
            .get_weekly_schedule(
                get_bool(&args, "includeAdult", false),
                get_bool(&args, "offlineMode", false),
                get_bool(&args, "forceRefresh", false),
            )
            .await
            .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
            .map_err(|e| e.to_string()),
        "search_safe_gifs" => {
            let cat = args.get("category").and_then(|v| v.as_str());
            st.catalog
                .search_safe_gifs(&get_str(&args, "query"), cat)
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
        }
        "get_aniskip_intervals" => {
            let mal_id = get_i64(&args, "malId").unwrap_or(0);
            let ep = args.get("episode").and_then(|v| v.as_f64()).unwrap_or(1.0) as f32;
            let (op, ed) = st.providers.fetch_aniskip_intervals(mal_id, ep).await;
            Ok(json!({ "opening": op, "ending": ed }))
        }
        "search_anime_by_frame" => {
            let bytes: Vec<u8> = args
                .get("imageBytes")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_u64().map(|n| n as u8))
                        .collect()
                })
                .unwrap_or_default();
            let alt_bytes: Option<Vec<u8>> = args
                .get("altCropBytes")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_u64().map(|n| n as u8))
                        .collect()
                });
            let mime = args
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or("image/jpeg");
            let img_url = args
                .get("imageUrl")
                .and_then(|v| v.as_str())
                .map(String::from);
            st.catalog
                .search_anime_by_frame(
                    bytes,
                    mime,
                    alt_bytes,
                    img_url,
                    get_bool(&args, "includeAdult", false),
                )
                .await
                .map(|d| serde_json::to_value(d).unwrap_or(Value::Null))
        }
        "import_external_list" => st
            .catalog
            .import_external_list(&get_str(&args, "source"), &get_str(&args, "username"))
            .await
            .map(|d| serde_json::to_value(d).unwrap_or(Value::Null)),
        "get_app_version" => Ok(Value::String(CURRENT_VERSION.to_string())),
        _ => return json_err(StatusCode::NOT_FOUND, format!("Unsupported RPC command: {cmd}")),
    };

    match result {
        Ok(mut val) => {
            let local_prefix = format!("http://127.0.0.1:{}", st.proxy_port);
            let public_origin = derive_public_origin(&st, &headers);
            rewrite_local_proxy_urls(&mut val, &local_prefix, &public_origin);
            cors_headers(Json(val).into_response())
        }
        Err(e) => json_err(StatusCode::BAD_GATEWAY, e),
    }
}

/// Forwards `/master.m3u8`, `/stream`, `/stream.m3u8`, `/subtitle`, `/image`, `/embed-frame`
/// to Akari's internal media proxy (`127.0.0.1:{proxy_port}`) and rewrites localhost references
/// in text playlists so remote web browsers stream seamlessly over the public server origin.
async fn proxy_passthrough(
    State(st): State<WebState>,
    headers: HeaderMap,
    uri: Uri,
) -> Response {
    let pq = uri
        .path_and_query()
        .map(|x| x.as_str())
        .unwrap_or(uri.path());
    let local_prefix = format!("http://127.0.0.1:{}", st.proxy_port);
    let target = format!("{local_prefix}{pq}");
    let mut req = st.http.get(&target);
    if let Some(rng) = headers.get(header::RANGE) {
        req = req.header(header::RANGE, rng);
    }
    let Ok(resp) = req.send().await else {
        return json_err(StatusCode::BAD_GATEWAY, "Proxy upstream unavailable");
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    if ct.contains("mpegurl") || uri.path().ends_with(".m3u8") {
        let public_origin = derive_public_origin(&st, &headers);
        let text = resp.text().await.unwrap_or_default();
        let rewritten = text.replace(&local_prefix, &public_origin);
        return cors_headers(
            Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, ct)
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(rewritten))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        );
    }

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, ct)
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
    cors_headers(
        builder
            .body(Body::from_stream(resp.bytes_stream()))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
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
        "json" | "webmanifest" => "application/json; charset=utf-8",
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

fn safe_join(root: &Path, req_path: &str) -> Option<PathBuf> {
    let trimmed = req_path.trim_start_matches('/');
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

async fn handle_static(State(st): State<WebState>, uri: Uri) -> Response {
    let path = uri.path();
    let lower = path.to_ascii_lowercase();
    if lower == "/admin.html" || lower.ends_with("/admin.html") || lower.contains("/.git") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut candidate = if path == "/" || path.is_empty() {
        st.dist_dir.join("index.html")
    } else {
        match safe_join(&st.dist_dir, path) {
            Some(p) => p,
            None => return StatusCode::FORBIDDEN.into_response(),
        }
    };
    if candidate.is_dir() {
        candidate.push("index.html");
    }
    if !candidate.exists() {
        let fallback = st.dist_dir.join("index.html");
        if fallback.exists() {
            candidate = fallback;
        } else {
            return (StatusCode::NOT_FOUND, "Not found").into_response();
        }
    }
    match tokio::fs::read(&candidate).await {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime_for_path(&candidate))
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
#[allow(dead_code)]
struct UnusedQ(HashMap<String, String>);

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
    let public_origin = std::env::var("AKARI_PUBLIC_ORIGIN")
        .ok()
        .map(|s| s.trim_end_matches('/').to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));

    let dns = AkariDnsResolver::new();
    let http = Client::builder()
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .dns_resolver(dns.clone())
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(18))
        .build()
        .expect("Failed to build HTTP client");

    let proxy_port = start_local_proxy(http.clone(), dns)
        .await
        .expect("Failed to start internal media proxy");
    let cache = Arc::new(
        SqliteCache::open(&data_dir.join("akari_web_cache.db")).expect("Failed to open SQLite cache"),
    );

    let catalog = Arc::new(CatalogService::new(http.clone(), cache.clone()));
    let manga = Arc::new(MangaDexService::new(http.clone(), cache.clone(), proxy_port));
    let cinema = Arc::new(CinemaService::new(
        http.clone(),
        cache,
        proxy_port,
        data_dir.join("addons.json"),
    ));
    let providers = Arc::new(ProviderRegistry::new(
        http.clone(),
        data_dir.join("sources.json"),
    ));

    let state = WebState {
        catalog,
        manga,
        cinema,
        providers,
        http,
        proxy_port,
        dist_dir: dist_dir.clone(),
        public_origin,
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
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    info!(
        "Akari Web (Rust) listening on http://{addr} (proxy :{proxy_port}, static={})",
        dist_dir.display()
    );
    let listener = TcpListener::bind(addr).await.expect("Failed to bind port");
    if let Err(err) = axum::serve(listener, app).await {
        warn!("akari-web stopped: {err}");
    }
}

#[allow(dead_code)]
fn _keep_query_used(_: Query<UnusedQ>) {}
