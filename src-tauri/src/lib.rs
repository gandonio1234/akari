pub mod api;
pub mod cache;
pub mod discord_rpc;
pub mod dns;
pub mod models;
pub mod oauth;
pub mod offline;
pub mod player;
pub mod providers;
pub mod proxy;
pub mod updater;

use crate::api::cinema::CinemaService;
use crate::api::mangadex::MangaDexService;
use crate::api::CatalogService;
use crate::cache::SqliteCache;
use crate::discord_rpc::{
    DiscordPresenceInput, DiscordRpcConfig, DiscordRpcService, DiscordRpcStatus,
};
use crate::models::{
    AnimeDetail, AnimeLookup, CatalogFilter, CatalogResponse, CharacterSummary, CinemaAddonConfig,
    CinemaDetail, CinemaStreamOption, CustomSourceConfig, DownloadTask,
    EnqueueDownloadRequest, EpisodeProgress, ExternalImportResult, HomeShowcase, LocalMediaItem,
    MangaDetail, MangaProgress, MangaSummary, PlayEpisodeRequest, PlayerKind, PlayerLaunchResult,
    SearchSuggestion, StreamKind, StreamResult, TrackedEpisodeAlert, UserListItem, VoiceoverInfo,
    WatchProgress,
};
use crate::oauth::{
    start_google_browser_auth, DesktopGoogleAuthResult, DesktopOAuthState,
};
use crate::offline::OfflineManager;
use crate::player::{MpvCommand, PlayerManager};
use crate::providers::ProviderRegistry;
use crate::proxy::{build_local_proxy_url, start_local_proxy};
use crate::updater::{
    UpdateDownloadResult, UpdateInfo, UpdateProgress, UpdaterConfig, UpdaterService,
    CURRENT_VERSION,
};
use reqwest::Client;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Manager, State};
use tracing_subscriber::EnvFilter;

pub struct AppState {
    pub catalog: CatalogService,
    pub manga: MangaDexService,
    pub cinema: CinemaService,
    pub cache: Arc<SqliteCache>,
    pub providers: Arc<ProviderRegistry>,
    pub player: PlayerManager,
    pub offline: Arc<OfflineManager>,
    pub updater: Arc<UpdaterService>,
    pub discord: Arc<DiscordRpcService>,
    pub oauth: Arc<DesktopOAuthState>,
    pub data_dir: std::path::PathBuf,
    pub proxy_port: u16,
    pub minimize_to_tray: Arc<AtomicBool>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn embedded_app_icon_bytes(icon_id: &str) -> &'static [u8] {
    match icon_id {
        "kaneki" => include_bytes!("../icons/variants/icon-kaneki.png"),
        "gojo" => include_bytes!("../icons/variants/icon-gojo.png"),
        "emerald" => include_bytes!("../icons/variants/icon-emerald.png"),
        "sakura" => include_bytes!("../icons/variants/icon-sakura.png"),
        "obsidian" => include_bytes!("../icons/variants/icon-obsidian.png"),
        "frieren" => include_bytes!("../icons/variants/icon-frieren.png"),
        "sukuna" => include_bytes!("../icons/variants/icon-sukuna.png"),
        "jinwoo" => include_bytes!("../icons/variants/icon-jinwoo.png"),
        "makima" => include_bytes!("../icons/variants/icon-makima.png"),
        "luffy" => include_bytes!("../icons/variants/icon-luffy.png"),
        "zerotwo" => include_bytes!("../icons/variants/icon-zerotwo.png"),
        _ => include_bytes!("../icons/variants/icon-classic.png"),
    }
}

fn sanitize_custom_icon_slug(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn normalize_icon_id(icon_id: &str) -> String {
    let trimmed = icon_id.trim().to_lowercase();
    if let Some(rest) = trimmed.strip_prefix("custom:") {
        if let Some(slug) = sanitize_custom_icon_slug(rest) {
            return format!("custom:{slug}");
        }
        return "classic".to_string();
    }
    match trimmed.as_str() {
        "kaneki" => "kaneki",
        "gojo" => "gojo",
        "emerald" => "emerald",
        "sakura" => "sakura",
        "obsidian" => "obsidian",
        "frieren" => "frieren",
        "sukuna" => "sukuna",
        "jinwoo" => "jinwoo",
        "makima" => "makima",
        "luffy" => "luffy",
        "zerotwo" => "zerotwo",
        _ => "classic",
    }
    .to_string()
}

fn validate_custom_png_bytes(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 32 {
        return Err("Файл иконки слишком маленький или повреждён.".into());
    }
    if bytes.len() > 2 * 1024 * 1024 {
        return Err("Файл иконки слишком большой (максимум 2 МБ).".into());
    }
    if !bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Err("Иконка должна быть в формате PNG.".into());
    }
    Ok(())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn load_desktop_icon_bytes(data_dir: &std::path::Path, icon_id: &str) -> Vec<u8> {
    if let Some(slug) = icon_id.strip_prefix("custom:") {
        if let Some(clean) = sanitize_custom_icon_slug(slug) {
            let path = data_dir.join("custom_icons").join(format!("{clean}.png"));
            if let Ok(bytes) = std::fs::read(&path) {
                if validate_custom_png_bytes(&bytes).is_ok() {
                    return bytes;
                }
            }
        }
    }
    embedded_app_icon_bytes(icon_id).to_vec()
}

#[tauri::command]
async fn get_home_showcase(
    state: State<'_, AppState>,
    include_adult: bool,
    offline_mode: bool,
    force_refresh: Option<bool>,
) -> Result<HomeShowcase, String> {
    state
        .catalog
        .get_home_showcase(include_adult, offline_mode, force_refresh.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_catalog(
    state: State<'_, AppState>,
    filter: CatalogFilter,
) -> Result<CatalogResponse, String> {
    state
        .catalog
        .get_catalog(&filter)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn search_suggestions(
    state: State<'_, AppState>,
    query: String,
    include_adult: bool,
    offline_mode: bool,
) -> Result<Vec<SearchSuggestion>, String> {
    state
        .catalog
        .search_suggestions(&query, include_adult, offline_mode)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_anime_detail(
    state: State<'_, AppState>,
    anime_id: i64,
    include_adult: bool,
    offline_mode: bool,
) -> Result<AnimeDetail, String> {
    state
        .catalog
        .get_anime_detail(anime_id, include_adult, offline_mode)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_season_characters(
    state: State<'_, AppState>,
    anime_id: i64,
    offline_mode: bool,
) -> Result<Vec<CharacterSummary>, String> {
    state
        .catalog
        .get_season_characters(anime_id, offline_mode)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_voiceovers(
    state: State<'_, AppState>,
    lookup: AnimeLookup,
    force_refresh: Option<bool>,
) -> Result<Vec<VoiceoverInfo>, String> {
    let key = SqliteCache::make_key("voiceovers_v7", &lookup.anilist_id).ok();
    if !force_refresh.unwrap_or(false) {
        if let Some(ref k) = key {
            if let Ok(Some(cached)) = state.cache.get::<Vec<VoiceoverInfo>>(k) {
                if !cached.is_empty() {
                    return Ok(cached);
                }
            }
        }
    }

    let force = force_refresh.unwrap_or(false);
    let list = state
        .providers
        .get_all_voiceovers_with_refresh(&lookup, force)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(ref k) = key {
        let _ = state.cache.set(k, &list, 30 * 60);
    }
    Ok(list)
}

#[tauri::command]
async fn play_episode(
    state: State<'_, AppState>,
    request: PlayEpisodeRequest,
) -> Result<PlayerLaunchResult, String> {
    if let Some(local_path) = state.offline.find_local_episode(
        request.anime.anilist_id,
        request.episode,
        &request.provider_id,
        &request.voiceover_id,
    ) {
        let path_str = local_path.to_string_lossy().into_owned();
        let proxy_url = build_local_proxy_url(state.proxy_port, &path_str);
        let mime = if path_str.to_lowercase().ends_with(".m3u8") {
            "application/vnd.apple.mpegurl"
        } else {
            "video/mp4"
        };
        let local_stream = StreamResult {
            url: path_str,
            proxy_url: Some(proxy_url),
            quality: "Локально".into(),
            mime_type: mime.into(),
            headers: HashMap::new(),
            episode: request.episode,
            title: format!(
                "{} — Серия {} (Офлайн)",
                request
                    .anime
                    .title_russian
                    .as_deref()
                    .unwrap_or(&request.anime.title_romaji),
                request.episode
            ),
            provider_id: "local".into(),
            voiceover_name: "Локальный файл".into(),
            stream_kind: StreamKind::DirectVideo,
            opening: None,
            ending: None,
            is_local: true,
            quality_urls: HashMap::new(),
            subtitles: Vec::new(),
            sandbox_strict: false,
        };
        return state
            .player
            .launch(request.player, local_stream)
            .await
            .map_err(|e| e.to_string());
    }

    let mut stream = state
        .providers
        .get_stream_url(
            &request.provider_id,
            &request.anime,
            &request.voiceover_id,
            request.episode,
            request.preferred_quality.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())?;

    // Automatically attach exact Opening & Ending skip timestamps from AniSkip API
    // for ANY direct video stream (AniLibria, AnimeVost, AniTube UA, custom sources)!
    if stream.stream_kind == StreamKind::DirectVideo
        && (stream.opening.is_none() || stream.ending.is_none())
    {
        if let Some(mal_id) = request.anime.mal_id {
            let (op, ed) = state
                .providers
                .fetch_aniskip_intervals(mal_id, request.episode)
                .await;
            if stream.opening.is_none() {
                stream.opening = op;
            }
            if stream.ending.is_none() {
                stream.ending = ed;
            }
        }
    }

    state
        .player
        .launch(request.player, stream)
        .await
        .map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AniSkipResultPayload {
    opening: Option<models::SkipInterval>,
    ending: Option<models::SkipInterval>,
}

#[tauri::command]
async fn get_aniskip_intervals(
    state: State<'_, AppState>,
    mal_id: i64,
    episode: f32,
) -> Result<AniSkipResultPayload, String> {
    let (opening, ending) = state
        .providers
        .fetch_aniskip_intervals(mal_id, episode)
        .await;
    Ok(AniSkipResultPayload { opening, ending })
}

#[tauri::command]
async fn play_local_file(
    state: State<'_, AppState>,
    path: String,
    title: String,
    player: PlayerKind,
) -> Result<PlayerLaunchResult, String> {
    let proxy_url = build_local_proxy_url(state.proxy_port, &path);
    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .unwrap_or_default();
    let mime = match ext.as_str() {
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "m3u8" => "application/vnd.apple.mpegurl",
        _ => "video/mp4",
    };

    let stream = StreamResult {
        url: path,
        proxy_url: Some(proxy_url),
        quality: "Локально".into(),
        mime_type: mime.into(),
        headers: HashMap::new(),
        episode: 1.0,
        title,
        provider_id: "local".into(),
        voiceover_name: "Локальный файл".into(),
        stream_kind: StreamKind::DirectVideo,
        opening: None,
        ending: None,
        is_local: true,
        quality_urls: HashMap::new(),
        subtitles: Vec::new(),
        sandbox_strict: false,
    };

    state
        .player
        .launch(player, stream)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn mpv_ipc_control(
    state: State<'_, AppState>,
    command: MpvCommand,
) -> Result<String, String> {
    state
        .player
        .send_ipc_command(command)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_watch_progress(
    state: State<'_, AppState>,
    progress: WatchProgress,
) -> Result<(), String> {
    state
        .cache
        .save_watch_progress(&progress)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_watch_progress(state: State<'_, AppState>) -> Result<Vec<WatchProgress>, String> {
    state
        .cache
        .list_watch_progress(24)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_anime_episodes_progress(
    state: State<'_, AppState>,
    anilist_id: i64,
) -> Result<Vec<EpisodeProgress>, String> {
    state
        .cache
        .list_anime_episodes_progress(anilist_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn remove_watch_progress(
    state: State<'_, AppState>,
    anilist_id: i64,
) -> Result<(), String> {
    state
        .cache
        .remove_watch_progress(anilist_id)
        .map_err(|e| e.to_string())
}

// ================= MANGA COMMANDS =================

#[tauri::command]
async fn search_manga(
    state: State<'_, AppState>,
    query: Option<String>,
    lang: String,
    include_adult: bool,
    page: u32,
    offline_mode: bool,
) -> Result<Vec<MangaSummary>, String> {
    state
        .manga
        .search_manga(query.as_deref(), &lang, include_adult, page.max(1), offline_mode)
        .await
}

#[tauri::command]
async fn get_manga_detail(
    state: State<'_, AppState>,
    manga_id: String,
    lang: String,
    include_adult: bool,
    offline_mode: bool,
) -> Result<MangaDetail, String> {
    state
        .manga
        .get_manga_detail(&manga_id, &lang, include_adult, offline_mode)
        .await
}

#[tauri::command]
async fn get_manga_chapter_pages(
    state: State<'_, AppState>,
    chapter_id: String,
) -> Result<Vec<String>, String> {
    state.manga.get_chapter_pages(&chapter_id).await
}

#[tauri::command]
async fn save_manga_progress(
    state: State<'_, AppState>,
    mut progress: MangaProgress,
) -> Result<(), String> {
    // Never persist ephemeral `127.0.0.1:<port>/image?url=...` proxy URLs to SQLite!
    progress.cover_url = progress
        .cover_url
        .map(|u| crate::api::mangadex::unwrap_local_image_proxy(&u));
    state
        .cache
        .save_manga_progress(&progress)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_manga_progress(state: State<'_, AppState>) -> Result<Vec<MangaProgress>, String> {
    let mut list = state
        .cache
        .list_manga_progress(20)
        .map_err(|e| e.to_string())?;
    for item in &mut list {
        item.cover_url = item
            .cover_url
            .take()
            .map(|u| crate::api::mangadex::proxy_manga_cover_url(state.proxy_port, &u));
    }
    Ok(list)
}

// ================= MOVIES & SERIES COMMANDS =================

#[tauri::command]
async fn get_cinema_catalog(
    state: State<'_, AppState>,
    filter: crate::models::CinemaCatalogFilter,
) -> Result<crate::models::CinemaCatalogResponse, String> {
    state.cinema.get_catalog_filtered(&filter).await
}

#[tauri::command]
async fn search_cinema_suggestions(
    state: State<'_, AppState>,
    query: String,
    kind: String,
    category: Option<String>,
    offline_mode: bool,
) -> Result<Vec<crate::models::CinemaSuggestion>, String> {
    state
        .cinema
        .search_suggestions(&query, &kind, category.as_deref(), offline_mode)
        .await
}

#[tauri::command]
fn get_render_env_lite_hint() -> bool {
    let dmabuf_off = std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let comp_off = std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    dmabuf_off || comp_off
}

#[tauri::command]
async fn get_cinema_detail(
    state: State<'_, AppState>,
    kind: String,
    imdb_id: String,
    offline_mode: bool,
) -> Result<CinemaDetail, String> {
    state.cinema.get_detail(&kind, &imdb_id, offline_mode).await
}

#[tauri::command]
async fn get_cinema_streams(
    state: State<'_, AppState>,
    kind: String,
    imdb_id: String,
    season: Option<i32>,
    episode: Option<i32>,
) -> Result<Vec<CinemaStreamOption>, String> {
    state
        .cinema
        .get_streams(&kind, &imdb_id, season, episode)
        .await
}

#[tauri::command]
async fn get_cinema_addons(
    state: State<'_, AppState>,
) -> Result<Vec<CinemaAddonConfig>, String> {
    Ok(state.cinema.list_addons().await)
}

#[tauri::command]
async fn save_cinema_addons(
    state: State<'_, AppState>,
    addons: Vec<CinemaAddonConfig>,
) -> Result<usize, String> {
    state.cinema.save_addons(addons).await
}

// ================= OFFLINE / DOWNLOADS / SOURCES =================

#[tauri::command]
async fn enqueue_download(
    state: State<'_, AppState>,
    request: EnqueueDownloadRequest,
) -> Result<DownloadTask, String> {
    state.offline.enqueue(request)
}

#[tauri::command]
async fn list_downloads(state: State<'_, AppState>) -> Result<Vec<DownloadTask>, String> {
    state.offline.list_downloads()
}

#[tauri::command]
async fn delete_download(
    state: State<'_, AppState>,
    id: i64,
    delete_file: bool,
) -> Result<(), String> {
    state.offline.delete_download(id, delete_file)
}

#[tauri::command]
async fn scan_local_library(
    state: State<'_, AppState>,
    extra_dir: Option<String>,
) -> Result<Vec<LocalMediaItem>, String> {
    Ok(state.offline.scan_local_library(extra_dir.as_deref()))
}

#[tauri::command]
async fn get_download_dir(state: State<'_, AppState>) -> Result<String, String> {
    Ok(state.offline.download_dir().to_string_lossy().into_owned())
}

#[tauri::command]
async fn get_custom_sources(state: State<'_, AppState>) -> Result<Vec<CustomSourceConfig>, String> {
    Ok(state.providers.list_custom_configs().await)
}

#[tauri::command]
async fn save_custom_sources(
    state: State<'_, AppState>,
    sources: Vec<CustomSourceConfig>,
) -> Result<usize, String> {
    state
        .providers
        .save_custom_configs(sources)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn clear_cache(state: State<'_, AppState>) -> Result<u64, String> {
    state.cache.clear_all().map_err(|e| e.to_string())
}

// ================= UPDATER & BACKUP COMMANDS =================

#[tauri::command]
async fn get_app_version() -> Result<String, String> {
    Ok(CURRENT_VERSION.to_string())
}

#[tauri::command]
async fn get_updater_config(state: State<'_, AppState>) -> Result<UpdaterConfig, String> {
    Ok(state.updater.get_config())
}

#[tauri::command]
async fn save_updater_config(
    state: State<'_, AppState>,
    config: UpdaterConfig,
) -> Result<UpdaterConfig, String> {
    state.updater.save_config(config)
}

#[tauri::command]
async fn check_for_update(state: State<'_, AppState>) -> Result<UpdateInfo, String> {
    state.updater.check_for_update().await
}

#[tauri::command]
async fn download_and_install_update(
    state: State<'_, AppState>,
    asset_url: String,
    asset_name: String,
    expected_size: u64,
) -> Result<UpdateDownloadResult, String> {
    state
        .updater
        .download_and_install(&asset_url, &asset_name, expected_size)
        .await
}

#[tauri::command]
async fn get_update_progress(state: State<'_, AppState>) -> Result<UpdateProgress, String> {
    Ok(state.updater.get_progress())
}

fn is_trusted_app_origin(url: &tauri::Url) -> bool {
    if url.scheme() == "tauri" {
        return true;
    }
    if matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost") {
        return true;
    }
    #[cfg(debug_assertions)]
    if matches!(url.scheme(), "http" | "https")
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1"))
        && url.port() == Some(1420)
    {
        return true;
    }
    false
}

#[tauri::command]
async fn restart_app(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let exe = std::env::current_exe()
            .map_err(|e| format!("Не удалось определить путь к приложению: {e}"))?;
        let exe_path = {
            #[cfg(target_os = "linux")]
            {
                let raw = exe.to_string_lossy();
                if let Some(stripped) = raw.strip_suffix(" (deleted)") {
                    std::path::PathBuf::from(stripped)
                } else {
                    exe
                }
            }
            #[cfg(not(target_os = "linux"))]
            {
                exe
            }
        };
        std::process::Command::new(&exe_path)
            .spawn()
            .map_err(|e| format!("Не удалось перезапустить приложение: {e}"))?;
        app.exit(0);
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = app;
    }
    Ok(())
}

#[tauri::command]
fn toggle_window_fullscreen(window: tauri::WebviewWindow) -> Result<bool, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let current = window.is_fullscreen().map_err(|e| e.to_string())?;
        let next = !current;
        window.set_fullscreen(next).map_err(|e| e.to_string())?;
        return Ok(next);
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = window;
        Ok(false)
    }
}

#[tauri::command]
async fn export_user_backup(
    state: State<'_, AppState>,
    extra_json: Option<String>,
) -> Result<String, String> {
    let mut payload = state
        .cache
        .export_user_backup()
        .map_err(|e| e.to_string())?;
    if let Some(extra_s) = extra_json {
        if let Ok(extra_v) = serde_json::from_str::<serde_json::Value>(&extra_s) {
            payload["frontendState"] = extra_v;
        }
    }
    let pretty = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&state.data_dir)
        .map_err(|e| format!("Не удалось создать папку данных для резервной копии: {e}"))?;
    let backup_file = state.data_dir.join("akari_backup.json");
    std::fs::write(&backup_file, &pretty)
        .map_err(|e| format!("Не удалось сохранить резервную копию: {e}"))?;
    Ok(pretty)
}

#[tauri::command]
async fn import_user_backup(
    state: State<'_, AppState>,
    json_content: String,
) -> Result<usize, String> {
    let payload: serde_json::Value =
        serde_json::from_str(&json_content).map_err(|e| format!("Некорректный JSON-файл резервной копии: {e}"))?;
    state
        .cache
        .import_user_backup(&payload)
        .map_err(|e| e.to_string())
}

// ================= BOOKMARKS / LISTS / ONGOING TRACKER =================

#[tauri::command]
async fn get_user_lists(
    state: State<'_, AppState>,
    status: Option<String>,
) -> Result<Vec<UserListItem>, String> {
    state
        .cache
        .list_user_lists(status.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn upsert_user_list(
    state: State<'_, AppState>,
    item: UserListItem,
) -> Result<(), String> {
    state
        .cache
        .upsert_user_list_item(&item)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn remove_user_list(
    state: State<'_, AppState>,
    anilist_id: i64,
) -> Result<(), String> {
    state
        .cache
        .remove_user_list_item(anilist_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn mark_tracked_episode_seen(
    state: State<'_, AppState>,
    anilist_id: i64,
    episode: i32,
) -> Result<(), String> {
    state
        .cache
        .mark_tracked_episode_seen(anilist_id, episode)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn import_external_list(
    state: State<'_, AppState>,
    source: String,
    username: String,
) -> Result<ExternalImportResult, String> {
    state.catalog.import_external_list(&source, &username).await
}

#[tauri::command]
async fn check_tracked_updates(
    state: State<'_, AppState>,
) -> Result<Vec<TrackedEpisodeAlert>, String> {
    state.catalog.check_tracked_updates().await
}

// ================= DISCORD RICH PRESENCE STUDIO =================

#[tauri::command]
async fn get_discord_rpc_config(state: State<'_, AppState>) -> Result<DiscordRpcConfig, String> {
    Ok(state.discord.get_config())
}

#[tauri::command]
async fn save_discord_rpc_config(
    state: State<'_, AppState>,
    config: DiscordRpcConfig,
) -> Result<DiscordRpcConfig, String> {
    let discord = Arc::clone(&state.discord);
    tauri::async_runtime::spawn_blocking(move || discord.save_config(config))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_discord_rpc_status(state: State<'_, AppState>) -> Result<DiscordRpcStatus, String> {
    Ok(state.discord.get_status())
}

#[tauri::command]
async fn set_discord_presence(
    state: State<'_, AppState>,
    input: DiscordPresenceInput,
) -> Result<DiscordRpcStatus, String> {
    let discord = Arc::clone(&state.discord);
    tauri::async_runtime::spawn_blocking(move || discord.set_presence(input))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn apply_discord_custom_now(state: State<'_, AppState>) -> Result<DiscordRpcStatus, String> {
    let discord = Arc::clone(&state.discord);
    tauri::async_runtime::spawn_blocking(move || discord.apply_custom_now())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn clear_discord_presence(state: State<'_, AppState>) -> Result<DiscordRpcStatus, String> {
    let discord = Arc::clone(&state.discord);
    tauri::async_runtime::spawn_blocking(move || discord.clear_presence())
        .await
        .map_err(|e| e.to_string())
}

// ================= DESKTOP SYSTEM-BROWSER GOOGLE OAUTH =================

#[tauri::command]
async fn start_google_browser_sign_in(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    mode: Option<String>,
) -> Result<DesktopGoogleAuthResult, String> {
    let oauth = Arc::clone(&state.oauth);
    let m = mode.unwrap_or_else(|| "login".into());
    let res = start_google_browser_auth(&m, &oauth).await;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if res.is_ok() {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = window;
    }
    res
}

#[tauri::command]
fn cancel_google_browser_sign_in(state: State<'_, AppState>) {
    state.oauth.cancel_active();
}

// ================= CUSTOM APP ICON SWITCHER =================

#[tauri::command]
fn get_app_icon(state: State<'_, AppState>) -> Result<String, String> {
    let p = state.data_dir.join("app_icon.txt");
    let raw = std::fs::read_to_string(p).unwrap_or_else(|_| "classic".into());
    Ok(normalize_icon_id(&raw))
}

fn write_file_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| format!("Ошибка записи файла: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Ошибка сохранения файла: {e}")
    })
}

#[tauri::command]
fn set_app_icon(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    icon_id: String,
) -> Result<String, String> {
    let norm = normalize_icon_id(&icon_id);
    std::fs::create_dir_all(&state.data_dir)
        .map_err(|e| format!("Не удалось создать папку настроек: {e}"))?;
    write_file_atomic(&state.data_dir.join("app_icon.txt"), norm.as_bytes())
        .map_err(|e| format!("Не удалось сохранить выбранную иконку: {e}"))?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let bytes = load_desktop_icon_bytes(&state.data_dir, &norm);
        if let Ok(img) = tauri::image::Image::from_bytes(&bytes) {
            let _ = window.set_icon(img.clone());
            if let Some(tray) = window.app_handle().tray_by_id("akari-tray") {
                let _ = tray.set_icon(Some(img));
            }
        }
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = window;
    }
    Ok(norm)
}

#[tauri::command]
async fn get_weekly_schedule(
    state: State<'_, AppState>,
    include_adult: bool,
    offline_mode: bool,
    force_refresh: Option<bool>,
) -> Result<Vec<crate::models::AiringScheduleEntry>, String> {
    state
        .catalog
        .get_weekly_schedule(include_adult, offline_mode, force_refresh.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn search_anime_by_frame(
    state: State<'_, AppState>,
    image_bytes: Vec<u8>,
    mime_type: String,
    alt_crop_bytes: Option<Vec<u8>>,
    image_url: Option<String>,
    include_adult: bool,
) -> Result<Vec<crate::models::FrameSearchMatch>, String> {
    state
        .catalog
        .search_anime_by_frame(image_bytes, &mime_type, alt_crop_bytes, image_url, include_adult)
        .await
}

#[tauri::command]
async fn search_safe_gifs(
    state: State<'_, AppState>,
    query: String,
    category: Option<String>,
) -> Result<Vec<crate::models::SafeGifItem>, String> {
    state
        .catalog
        .search_safe_gifs(&query, category.as_deref())
        .await
}

#[tauri::command]
fn get_minimize_to_tray(state: State<'_, AppState>) -> bool {
    state.minimize_to_tray.load(Ordering::Acquire)
}

#[tauri::command]
fn set_minimize_to_tray(state: State<'_, AppState>, enabled: bool) -> Result<bool, String> {
    state.minimize_to_tray.store(enabled, Ordering::Release);
    std::fs::create_dir_all(&state.data_dir)
        .map_err(|e| format!("Не удалось создать папку настроек: {e}"))?;
    std::fs::write(
        state.data_dir.join("tray_mode.txt"),
        if enabled { "1" } else { "0" },
    )
    .map_err(|e| format!("Не удалось сохранить настройку трея: {e}"))?;
    Ok(enabled)
}

#[tauri::command]
fn set_custom_app_icon(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    custom_id: String,
    png_bytes: Vec<u8>,
) -> Result<String, String> {
    validate_custom_png_bytes(&png_bytes)?;
    let slug = sanitize_custom_icon_slug(&custom_id)
        .ok_or_else(|| "Некорректный идентификатор пользовательской иконки.".to_string())?;
    let icons_dir = state.data_dir.join("custom_icons");
    std::fs::create_dir_all(&icons_dir)
        .map_err(|e| format!("Не удалось создать папку custom_icons: {e}"))?;
    let file_path = icons_dir.join(format!("{slug}.png"));
    write_file_atomic(&file_path, &png_bytes)
        .map_err(|e| format!("Не удалось сохранить пользовательскую иконку: {e}"))?;
    let full_id = format!("custom:{slug}");
    write_file_atomic(&state.data_dir.join("app_icon.txt"), full_id.as_bytes())
        .map_err(|e| format!("Не удалось сохранить активную иконку: {e}"))?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if let Ok(img) = tauri::image::Image::from_bytes(&png_bytes) {
            let _ = window.set_icon(img.clone());
            if let Some(tray) = window.app_handle().tray_by_id("akari-tray") {
                let _ = tray.set_icon(Some(img));
            }
        }
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = window;
    }
    Ok(full_id)
}

#[tauri::command]
fn delete_custom_app_icon(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    custom_id: String,
) -> Result<String, String> {
    let slug = sanitize_custom_icon_slug(custom_id.strip_prefix("custom:").unwrap_or(&custom_id))
        .ok_or_else(|| "Некорректный идентификатор иконки.".to_string())?;
    let file_path = state.data_dir.join("custom_icons").join(format!("{slug}.png"));
    let _ = std::fs::remove_file(file_path);

    let active_path = state.data_dir.join("app_icon.txt");
    let current = std::fs::read_to_string(&active_path)
        .map(|s| normalize_icon_id(&s))
        .unwrap_or_else(|_| "classic".into());
    if current == format!("custom:{slug}") {
        let _ = write_file_atomic(&active_path, b"classic");
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            let bytes = embedded_app_icon_bytes("classic");
            if let Ok(img) = tauri::image::Image::from_bytes(bytes) {
                let _ = window.set_icon(img.clone());
                if let Some(tray) = window.app_handle().tray_by_id("akari-tray") {
                    let _ = tray.set_icon(Some(img));
                }
            }
        }
        #[cfg(any(target_os = "android", target_os = "ios"))]
        {
            let _ = window;
        }
        return Ok("classic".to_string());
    }
    Ok(current)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::from_default_env())
        .try_init();

    let trusted_mic_origin = Arc::new(AtomicBool::new(false));
    let trusted_mic_origin_nav = Arc::clone(&trusted_mic_origin);
    let trusted_mic_origin_perm = Arc::clone(&trusted_mic_origin);

    tauri::Builder::default()
        .on_page_load(move |webview, payload| {
            // Track the top-level document origin without blocking main-thread IPC
            // (calling webview.url() inside on_permission_request can deadlock).
            if webview.label() == "main" {
                let ok = is_trusted_app_origin(payload.url());
                trusted_mic_origin_nav.store(ok, Ordering::Release);
            }
        })
        .on_permission_request(move |webview, kind| match kind {
            // Microphone is allowed only for the main webview on the trusted Akari app origin.
            // VoicePanel also displays a consent modal before calling getUserMedia.
            tauri::webview::PermissionKind::Microphone => {
                if webview.label() == "main" && trusted_mic_origin_perm.load(Ordering::Acquire) {
                    tauri::webview::PermissionResponse::Allow
                } else {
                    tauri::webview::PermissionResponse::Deny
                }
            }
            _ => tauri::webview::PermissionResponse::Default,
        })
        .setup(|app| {
            crate::updater::cleanup_old_windows_binary();

            let cache_dir = app
                .path()
                .app_cache_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("akari-cache"));
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("akari-data"));
            let download_dir = app
                .path()
                .video_dir()
                .unwrap_or_else(|_| data_dir.clone())
                .join("Akari");

            // Store SQLite user database (watch history, episode resume, manga progress, downloads)
            // in PERMANENT `data_dir` so Android cache cleanup & app updates never wipe progress!
            let permanent_db = data_dir.join("akari_db.sqlite");
            let legacy_cache_db = cache_dir.join("anime_cache.db");
            let cache = Arc::new(
                SqliteCache::open(&permanent_db).expect("failed to initialize SQLite database"),
            );
            let _ = cache.migrate_user_data_from(&legacy_cache_db);
            let _ = cache.purge_old(30 * 24 * 60 * 60);

            let dns_resolver = crate::dns::AkariDnsResolver::new();
            let http = Client::builder()
                .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
                .dns_resolver(Arc::clone(&dns_resolver))
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(16))
                .tcp_nodelay(true)
                .tcp_keepalive(Some(Duration::from_secs(30)))
                .pool_max_idle_per_host(6)
                .pool_idle_timeout(Duration::from_secs(60))
                .build()
                .expect("failed to build HTTP client");

            let proxy_port = tauri::async_runtime::block_on(start_local_proxy(http.clone(), dns_resolver))
                .expect("failed to start local media proxy");

            let updater = Arc::new(UpdaterService::new(http.clone(), &data_dir, &cache_dir));
            let discord = Arc::new(DiscordRpcService::new(&data_dir));
            let oauth = Arc::new(DesktopOAuthState::default());
            let catalog = CatalogService::new(http.clone(), Arc::clone(&cache));
            let manga = MangaDexService::new(http.clone(), Arc::clone(&cache), proxy_port);
            let cinema = CinemaService::new(
                http.clone(),
                Arc::clone(&cache),
                proxy_port,
                data_dir.join("cinema_addons.json"),
            );
            let providers = Arc::new(ProviderRegistry::new(
                http.clone(),
                data_dir.join("sources.json"),
            ));
            let player = PlayerManager::new(proxy_port);
            let offline = OfflineManager::new(
                Arc::clone(&cache),
                Arc::clone(&providers),
                http,
                download_dir,
                proxy_port,
            );

            // Restore user's chosen custom window/taskbar icon & build native desktop system tray
            let minimize_to_tray_val = std::fs::read_to_string(data_dir.join("tray_mode.txt"))
                .map(|s| s.trim() != "0")
                .unwrap_or(true);
            let minimize_to_tray = Arc::new(AtomicBool::new(minimize_to_tray_val));

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let active_icon_id = std::fs::read_to_string(data_dir.join("app_icon.txt"))
                    .map(|s| normalize_icon_id(&s))
                    .unwrap_or_else(|_| "classic".into());
                let icon_bytes = load_desktop_icon_bytes(&data_dir, &active_icon_id);
                let tray_img = tauri::image::Image::from_bytes(&icon_bytes).ok();

                if active_icon_id != "classic" {
                    if let (Some(win), Some(img)) = (app.get_webview_window("main"), tray_img.clone()) {
                        let _ = win.set_icon(img);
                    }
                }

                use tauri::menu::{Menu, MenuItem};
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
                if let (Ok(show_item), Ok(hide_item), Ok(quit_item)) = (
                    MenuItem::with_id(app, "tray_show", "Открыть Akari", true, None::<&str>),
                    MenuItem::with_id(app, "tray_hide", "Свернуть в фон", true, None::<&str>),
                    MenuItem::with_id(app, "tray_quit", "Выйти из Akari", true, None::<&str>),
                ) {
                    if let Ok(menu) = Menu::with_items(app, &[&show_item, &hide_item, &quit_item]) {
                        let mut builder = TrayIconBuilder::with_id("akari-tray")
                            .menu(&menu)
                            .tooltip("Akari — Аниме, манга и кино")
                            .show_menu_on_left_click(false)
                            .on_menu_event(|app_handle, event| match event.id.as_ref() {
                                "tray_show" => {
                                    if let Some(win) = app_handle.get_webview_window("main") {
                                        let _ = win.unminimize();
                                        let _ = win.show();
                                        let _ = win.set_focus();
                                    }
                                }
                                "tray_hide" => {
                                    if let Some(win) = app_handle.get_webview_window("main") {
                                        let _ = win.hide();
                                    }
                                }
                                "tray_quit" => {
                                    if let Some(st) = app_handle.try_state::<AppState>() {
                                        let _ = st.discord.clear_presence();
                                    }
                                    app_handle.exit(0);
                                }
                                _ => {}
                            })
                            .on_tray_icon_event(|tray, event| {
                                if let TrayIconEvent::Click {
                                    button: MouseButton::Left,
                                    button_state: MouseButtonState::Up,
                                    ..
                                } = event
                                {
                                    let app_handle = tray.app_handle();
                                    if let Some(win) = app_handle.get_webview_window("main") {
                                        let _ = win.unminimize();
                                        let _ = win.show();
                                        let _ = win.set_focus();
                                    }
                                }
                            });
                        if let Some(img) = tray_img {
                            builder = builder.icon(img);
                        }
                        let _ = builder.build(app);
                    }
                }
            }

            app.manage(AppState {
                catalog,
                manga,
                cinema,
                cache,
                providers,
                player,
                offline,
                updater,
                discord,
                oauth,
                data_dir,
                proxy_port,
                minimize_to_tray,
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    if let Some(st) = window.app_handle().try_state::<AppState>() {
                        if st.minimize_to_tray.load(Ordering::Acquire) {
                            api.prevent_close();
                            let _ = window.hide();
                        } else {
                            let _ = st.discord.clear_presence();
                        }
                    }
                }
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            {
                let _ = (window, event);
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_home_showcase,
            get_weekly_schedule,
            search_anime_by_frame,
            search_safe_gifs,
            get_minimize_to_tray,
            set_minimize_to_tray,
            get_render_env_lite_hint,
            search_cinema_suggestions,
            get_catalog,
            search_suggestions,
            get_anime_detail,
            get_season_characters,
            get_voiceovers,
            play_episode,
            play_local_file,
            mpv_ipc_control,
            save_watch_progress,
            get_watch_progress,
            get_anime_episodes_progress,
            remove_watch_progress,
            search_manga,
            get_manga_detail,
            get_manga_chapter_pages,
            save_manga_progress,
            get_manga_progress,
            get_cinema_catalog,
            get_cinema_detail,
            get_cinema_streams,
            get_cinema_addons,
            save_cinema_addons,
            enqueue_download,
            list_downloads,
            delete_download,
            scan_local_library,
            get_download_dir,
            get_custom_sources,
            save_custom_sources,
            clear_cache,
            get_app_version,
            get_updater_config,
            save_updater_config,
            check_for_update,
            download_and_install_update,
            get_update_progress,
            restart_app,
            toggle_window_fullscreen,
            export_user_backup,
            import_user_backup,
            get_user_lists,
            upsert_user_list,
            remove_user_list,
            mark_tracked_episode_seen,
            import_external_list,
            check_tracked_updates,
            get_discord_rpc_config,
            save_discord_rpc_config,
            get_discord_rpc_status,
            set_discord_presence,
            apply_discord_custom_now,
            clear_discord_presence,
            get_app_icon,
            set_app_icon,
            set_custom_app_icon,
            delete_custom_app_icon,
            start_google_browser_sign_in,
            cancel_google_browser_sign_in,
            get_aniskip_intervals,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Akari");
}

#[cfg(test)]
mod icon_tests {
    use super::*;

    #[test]
    fn normalizes_builtin_and_custom_icon_ids_safely() {
        assert_eq!(normalize_icon_id("frieren"), "frieren");
        assert_eq!(normalize_icon_id("SUKUNA"), "sukuna");
        assert_eq!(normalize_icon_id("custom:My_Icon-01"), "custom:my_icon-01");
        assert_eq!(normalize_icon_id("custom:../../etc/passwd"), "custom:etcpasswd");
        assert_eq!(normalize_icon_id("custom:!!!"), "classic");
        assert_eq!(normalize_icon_id("unknown"), "classic");
    }

    #[test]
    fn validates_png_magic_and_bounds() {
        assert!(validate_custom_png_bytes(b"not a png").is_err());
        let mut fake_png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        fake_png.extend_from_slice(&[0u8; 64]);
        assert!(validate_custom_png_bytes(&fake_png).is_ok());
    }
}
