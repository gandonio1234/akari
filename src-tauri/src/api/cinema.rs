use crate::cache::{SqliteCache, DEFAULT_TTL_SECS};
use crate::models::{
    CinemaAddonConfig, CinemaAddonsFile, CinemaCatalogFilter, CinemaCatalogResponse,
    CinemaDetail, CinemaEpisode, CinemaStreamOption, CinemaSuggestion, CinemaSummary, StreamKind,
    SubtitleTrack,
};
use crate::providers::extract_playerjs_subtitles;
use crate::proxy::{
    build_custom_master_proxy_url, build_embed_frame_url, build_stream_proxy_url,
    build_subtitle_proxy_url,
};
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

/// Direct Cinemeta catalogs mirror (skips 307 redirect hop for fast 50-item paginated browsing!)
const CINEMETA_CATALOGS: &str = "https://cinemeta-catalogs.strem.io/top";
/// Open Stremio Cinemeta metadata & search endpoint (IMDb IDs, HD posters, backdrops, episodes).
const CINEMETA_BASE: &str = "https://v3-cinemeta.strem.io";
/// IMDb Suggest v3 — zero-key instant autocomplete & Cyrillic/Latin search.
const IMDB_SUGGEST_BASE: &str = "https://v3.sg.media-imdb.com/suggestion/x";
/// TVMaze API — tens of thousands of series (240/page) + episode/thumbnail backfill.
const TVMAZE_BASE: &str = "https://api.tvmaze.com";
/// Alloha open API — Russian & Ukrainian catalog search + 12–18+ RU/UA voiceovers per title
/// (LostFilm, Кубик в Кубе, HDrezka Studio, Дубляж Red Head Sound, Украинский, Гоблин, TVShows, etc.).
const ALLOHA_API: &str = "https://api.apbugall.org";
const ALLOHA_TOKEN: &str = "04941a9a3ca3ac16e2b4327347bbc1";
/// Eneyida.tv -> hdvbua.pro — direct 1080p HLS `.m3u8` Ukrainian & Russian dubs natively inside CinemaPlayer!
const ENEYIDA_ORIGIN: &str = "https://eneyida.tv";
/// Collaps (embess.ws / namy.ws) — direct ad-free multi-audio HLS (`master.m3u8`) with 2–17+ RU/UA/Original
/// studio tracks + built-in WebVTT subtitles for movies, series, and cartoons!
const COLLAPS_API: &str = "https://api.embess.ws";
const COLLAPS_MIRROR: &str = "https://api.namy.ws";
const COLLAPS_REFERER: &str = "https://api.embess.ws/";
/// Zero-key Stremio OpenSubtitles v3 — direct RU / UK / EN subtitle tracks for movies, series & cartoons!
const OPENSUBTITLES_V3_BASE: &str = "https://opensubtitles-v3.strem.io/subtitles";
const ALLOHA_DETAIL_TTL: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TitleHint {
    orig_name: String,
    ru_name: Option<String>,
    year: Option<String>,
}

pub struct CinemaService {
    http: Client,
    cache: Arc<SqliteCache>,
    proxy_port: u16,
    addons_path: PathBuf,
    addons: RwLock<Vec<CinemaAddonConfig>>,
    /// Cache `imdb_id` -> `TitleHint` (backed by SQLite so Eneyida HLS works across restarts!)
    title_hints: RwLock<HashMap<String, TitleHint>>,
    /// Short in-memory cache (10 min) so `get_detail` and `get_streams` don't double-fetch Alloha.
    alloha_detail_cache: RwLock<HashMap<String, (Instant, Option<AllohaItemDetail>)>>,
}

impl CinemaService {
    pub fn new(
        http: Client,
        cache: Arc<SqliteCache>,
        proxy_port: u16,
        addons_path: PathBuf,
    ) -> Self {
        let loaded = Self::read_addons(&addons_path).unwrap_or_default();
        Self {
            http,
            cache,
            proxy_port,
            addons_path,
            addons: RwLock::new(loaded),
            title_hints: RwLock::new(HashMap::new()),
            alloha_detail_cache: RwLock::new(HashMap::new()),
        }
    }

    async fn fetch_alloha_detail_cached(&self, imdb_id: &str) -> Option<AllohaItemDetail> {
        {
            let guard = self.alloha_detail_cache.read().await;
            if let Some((ts, cached)) = guard.get(imdb_id) {
                if ts.elapsed() < ALLOHA_DETAIL_TTL {
                    return cached.clone();
                }
            }
        }
        let url = format!("{ALLOHA_API}/?token={ALLOHA_TOKEN}&imdb={imdb_id}");
        let fetched = match self
            .http
            .get(&url)
            .timeout(Duration::from_secs(7))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r
                .json::<AllohaDetailResp>()
                .await
                .ok()
                .and_then(|p| p.data),
            _ => None,
        };
        {
            let mut guard = self.alloha_detail_cache.write().await;
            if guard.len() > 128 {
                guard.retain(|_, (ts, _)| ts.elapsed() < ALLOHA_DETAIL_TTL);
            }
            guard.insert(imdb_id.to_string(), (Instant::now(), fetched.clone()));
        }
        fetched
    }

    fn read_addons(path: &Path) -> Result<Vec<CinemaAddonConfig>, String> {
        if !path.exists() {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let empty = CinemaAddonsFile { addons: Vec::new() };
            let _ = std::fs::write(
                path,
                serde_json::to_string_pretty(&empty).unwrap_or_else(|_| "{\"addons\":[]}".into()),
            );
            return Ok(Vec::new());
        }
        let raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
        let parsed: CinemaAddonsFile = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        Ok(parsed.addons)
    }

    pub async fn list_addons(&self) -> Vec<CinemaAddonConfig> {
        self.addons.read().await.clone()
    }

    pub async fn save_addons(&self, list: Vec<CinemaAddonConfig>) -> Result<usize, String> {
        for item in &list {
            let u = item.manifest_or_base_url.trim();
            if !u.starts_with("https://") && !u.starts_with("http://") {
                return Err(format!("Некорректный URL аддона '{}'", item.name));
            }
        }
        let file = CinemaAddonsFile {
            addons: list.clone(),
        };
        let pretty = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
        if let Some(parent) = self.addons_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        std::fs::write(&self.addons_path, pretty).map_err(|e| e.to_string())?;
        let active = list.iter().filter(|a| a.enabled).count();
        *self.addons.write().await = list;
        Ok(active)
    }

    async fn save_title_hint(&self, imdb_id: &str, hint: TitleHint) {
        self.title_hints
            .write()
            .await
            .insert(imdb_id.to_string(), hint.clone());
        if let Ok(k) = SqliteCache::make_key("cinema_hint_v1", &imdb_id) {
            let _ = self.cache.set(&k, &hint, 7 * 86_400);
        }
    }

    async fn load_title_hint(&self, imdb_id: &str) -> Option<TitleHint> {
        if let Some(h) = self.title_hints.read().await.get(imdb_id).cloned() {
            return Some(h);
        }
        if let Ok(k) = SqliteCache::make_key("cinema_hint_v1", &imdb_id) {
            if let Ok(Some(h)) = self.cache.get_stale::<TitleHint>(&k) {
                self.title_hints
                    .write()
                    .await
                    .insert(imdb_id.to_string(), h.clone());
                return Some(h);
            }
        }
        None
    }

    /// Instant zero-key autocomplete for Movies, Series & Cartoons (IMDb Suggest v3 + Alloha RU/UA).
    /// Handles Cyrillic ("во все тяжкие", "дюна", "шрек", "рик и морти") AND Latin queries.
    pub async fn search_suggestions(
        &self,
        query: &str,
        kind: &str,
        category: Option<&str>,
        offline_mode: bool,
    ) -> Result<Vec<CinemaSuggestion>, String> {
        let q = query.trim();
        if q.chars().count() < 2 {
            return Ok(Vec::new());
        }
        let norm_kind = normalize_kind(kind);
        let is_cartoons = category == Some("cartoons");
        let q_low = q.to_lowercase();
        let cache_key = SqliteCache::make_key(
            "cinema_suggest_v2",
            &(norm_kind, is_cartoons, &q_low),
        )
        .ok();
        if let Some(ref k) = cache_key {
            if offline_mode {
                return Ok(self
                    .cache
                    .get_stale::<Vec<CinemaSuggestion>>(k)
                    .ok()
                    .flatten()
                    .unwrap_or_default());
            }
            if let Ok(Some(hit)) = self.cache.get::<Vec<CinemaSuggestion>>(k) {
                return Ok(hit);
            }
        }

        let alloha_type = if is_cartoons { "all" } else { norm_kind };
        let (alloha_res, imdb_res) = tokio::join!(
            self.fetch_alloha_catalog(alloha_type, q, None, "views", 1, is_cartoons),
            self.fetch_imdb_suggestions(q, norm_kind),
        );

        let mut seen = HashSet::new();
        let mut out = Vec::new();

        if let Ok((ru_items, _)) = alloha_res {
            for item in ru_items.into_iter().take(6) {
                if norm_kind != "all" && item.kind != norm_kind {
                    continue;
                }
                if seen.insert(item.id.clone()) {
                    out.push(CinemaSuggestion {
                        id: item.id,
                        kind: item.kind,
                        name: item.name,
                        year: item.release_info,
                        poster: item.poster,
                        subtitle: item.original_name,
                    });
                }
            }
        }

        if let Ok(imdb_items) = imdb_res {
            for item in imdb_items {
                if norm_kind != "all" && item.kind != norm_kind {
                    continue;
                }
                if seen.insert(item.id.clone()) {
                    out.push(CinemaSuggestion {
                        id: item.id,
                        kind: item.kind,
                        name: item.name,
                        year: item.release_info,
                        poster: item.poster,
                        subtitle: item.original_name,
                    });
                }
                if out.len() >= 10 {
                    break;
                }
            }
        }

        out.truncate(10);
        if !out.is_empty() {
            if let Some(ref k) = cache_key {
                let _ = self.cache.set(k, &out, 6 * 3600);
            }
        }
        Ok(out)
    }

    /// Full paginated Movies & Series catalog (100,000+ titles across Cinemeta v3, Alloha RU/UA,
    /// IMDb Suggest v3, and TVMaze) with Genre, Year, Sort (`popular|rating|year|views`), and search.
    pub async fn get_catalog_filtered(
        &self,
        filter: &CinemaCatalogFilter,
    ) -> Result<CinemaCatalogResponse, String> {
        let norm_kind = normalize_kind(&filter.kind);
        let is_cartoons = filter.category.as_deref() == Some("cartoons");
        let q = filter.search.as_deref().unwrap_or("").trim();
        let g = filter.genre.as_deref().unwrap_or("").trim();
        let year = filter.year.filter(|&y| (1920..=2030).contains(&y));
        let sort = match filter.sort.as_str() {
            "rating" | "imdbRating" => "rating",
            "year" => "year",
            "views" => "views",
            _ => "popular",
        };
        let page = filter.page.max(1);
        let q_low = q.to_lowercase();

        let cache_key = SqliteCache::make_key(
            "cinema_cat_v5",
            &(norm_kind, is_cartoons, &q_low, g, year, sort, page),
        )
        .ok();

        if let Some(ref k) = cache_key {
            if filter.offline_mode {
                let items = self
                    .cache
                    .get_stale::<CinemaCatalogResponse>(k)
                    .ok()
                    .flatten();
                return Ok(items.unwrap_or(CinemaCatalogResponse {
                    items: Vec::new(),
                    current_page: page,
                    has_next_page: false,
                    sources: Vec::new(),
                    from_cache: true,
                }));
            }
            if let Ok(Some(mut hit)) = self.cache.get::<CinemaCatalogResponse>(k) {
                hit.from_cache = true;
                return Ok(hit);
            }
        }

        let mut by_id: HashMap<String, CinemaSummary> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        let mut sources: Vec<String> = Vec::new();
        let mut has_next_page = false;

        let mut push_merge = |item: CinemaSummary, prefer_incoming_name: bool| {
            let id = item.id.clone();
            if let Some(existing) = by_id.get_mut(&id) {
                if prefer_incoming_name
                    && !item.name.is_empty()
                    && has_cyrillic(&item.name)
                    && !has_cyrillic(&existing.name)
                {
                    if existing.original_name.is_none() {
                        existing.original_name = Some(existing.name.clone());
                    }
                    existing.name = item.name;
                } else if existing.original_name.is_none() {
                    existing.original_name = item.original_name.or_else(|| {
                        if item.name != existing.name {
                            Some(item.name)
                        } else {
                            None
                        }
                    });
                }
                if existing.poster.is_none() {
                    existing.poster = item.poster;
                }
                if existing.background.is_none() {
                    existing.background = item.background;
                }
                if existing.imdb_rating.is_none() {
                    existing.imdb_rating = item.imdb_rating;
                }
                if existing.kp_rating.is_none() {
                    existing.kp_rating = item.kp_rating;
                }
                if existing.release_info.is_none() {
                    existing.release_info = item.release_info;
                }
                if existing.genres.is_empty() && !item.genres.is_empty() {
                    existing.genres = item.genres;
                }
                if existing
                    .description
                    .as_deref()
                    .map(|s| s.trim().is_empty())
                    .unwrap_or(true)
                    && item.description.is_some()
                {
                    existing.description = item.description;
                }
                if existing.last_season.is_none() {
                    existing.last_season = item.last_season;
                }
                if existing.country.is_none() {
                    existing.country = item.country;
                }
            } else {
                order.push(id.clone());
                by_id.insert(id, item);
            }
        };

        if !q.is_empty() {
            // === SEARCH MODE ===
            let alloha_type = if is_cartoons { "all" } else { norm_kind };
            let (alloha_res, imdb_res, cm_movie_res, cm_series_res, tvmaze_res) = tokio::join!(
                self.fetch_alloha_catalog(alloha_type, q, year, sort, page, is_cartoons),
                async {
                    if page == 1 {
                        self.fetch_imdb_suggestions(q, norm_kind).await
                    } else {
                        Ok(Vec::new())
                    }
                },
                async {
                    if page == 1 && (norm_kind == "all" || norm_kind == "movie") {
                        self.fetch_cinemeta_search("movie", q).await
                    } else {
                        Ok(Vec::new())
                    }
                },
                async {
                    if page == 1 && (norm_kind == "all" || norm_kind == "series") {
                        self.fetch_cinemeta_search("series", q).await
                    } else {
                        Ok(Vec::new())
                    }
                },
                async {
                    if page == 1 && (norm_kind == "all" || norm_kind == "series") {
                        self.fetch_tvmaze_search(q, is_cartoons).await
                    } else {
                        Ok(Vec::new())
                    }
                },
            );

            if let Ok((ru_items, next_p)) = alloha_res {
                if !ru_items.is_empty() {
                    sources.push("Alloha RU".into());
                }
                if next_p {
                    has_next_page = true;
                }
                for item in ru_items {
                    if norm_kind != "all" && item.kind != norm_kind {
                        continue;
                    }
                    if let Some(y) = year {
                        let y_match = item
                            .release_info
                            .as_deref()
                            .and_then(|s| s.get(..4))
                            .and_then(|s| s.parse::<i32>().ok())
                            == Some(y);
                        if !y_match {
                            continue;
                        }
                    }
                    push_merge(item, true);
                }
            }
            if let Ok(imdb_items) = imdb_res {
                if !imdb_items.is_empty() {
                    sources.push("IMDb".into());
                }
                for item in imdb_items {
                    if norm_kind != "all" && item.kind != norm_kind {
                        continue;
                    }
                    push_merge(item, false);
                }
            }
            if let Ok(cm_m) = cm_movie_res {
                if !cm_m.is_empty() {
                    sources.push("Cinemeta".into());
                }
                for item in cm_m {
                    push_merge(item, false);
                }
            }
            if let Ok(cm_s) = cm_series_res {
                if !cm_s.is_empty() && !sources.iter().any(|s| s == "Cinemeta") {
                    sources.push("Cinemeta".into());
                }
                for item in cm_s {
                    push_merge(item, false);
                }
            }
            if let Ok(tv_items) = tvmaze_res {
                if !tv_items.is_empty() {
                    sources.push("TVMaze".into());
                }
                for item in tv_items {
                    push_merge(item, false);
                }
            }
        } else {
            // === BROWSE MODE (100,000+ titles via Cinemeta pagination + Alloha RU + TVMaze!) ===
            let cm_skip = (page - 1) * 50;
            let cm_genre = if is_cartoons { "Animation" } else { g };
            let extra_cartoon_subgenre = if is_cartoons && !g.is_empty() && !g.eq_ignore_ascii_case("Animation") {
                Some(g.to_lowercase())
            } else {
                None
            };
            // Alloha's API ignores `list=mult` (returns mixed movies/series), so skip Alloha in cartoons browse mode.
            let allow_alloha_browse = !is_cartoons && (g.is_empty());

            let (cm_m_res, cm_s_res, alloha_m_res, alloha_s_res, tvmaze_res) = tokio::join!(
                async {
                    if norm_kind == "all" || norm_kind == "movie" {
                        self.fetch_cinemeta_browse("movie", cm_genre, year, sort, cm_skip)
                            .await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
                async {
                    if norm_kind == "all" || norm_kind == "series" {
                        self.fetch_cinemeta_browse("series", cm_genre, year, sort, cm_skip)
                            .await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
                async {
                    if allow_alloha_browse && (norm_kind == "all" || norm_kind == "movie") {
                        self.fetch_alloha_catalog("movie", "", year, sort, page, false)
                            .await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
                async {
                    if allow_alloha_browse && (norm_kind == "all" || norm_kind == "series") {
                        self.fetch_alloha_catalog("series", "", year, sort, page, false)
                            .await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
                async {
                    // Enrich series & cartoons browsing with TVMaze (240 shows/page, tens of thousands!)
                    if g.is_empty() && year.is_none() && sort == "popular" && (norm_kind == "series" || is_cartoons)
                    {
                        self.fetch_tvmaze_browse(page, is_cartoons).await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
            );

            let filter_subgenre = |items: Vec<CinemaSummary>| -> Vec<CinemaSummary> {
                let Some(ref sg) = extra_cartoon_subgenre else {
                    return items;
                };
                items
                    .into_iter()
                    .filter(|it| it.genres.iter().any(|x| x.to_lowercase().contains(sg)))
                    .collect()
            };
            let filter_kind = |items: Vec<CinemaSummary>| -> Vec<CinemaSummary> {
                if norm_kind == "all" {
                    items
                } else {
                    items.into_iter().filter(|it| it.kind == norm_kind).collect()
                }
            };

            let (cm_m_raw, cm_m_more) = cm_m_res.unwrap_or_default();
            let (cm_s_raw, cm_s_more) = cm_s_res.unwrap_or_default();
            let (al_m_raw, al_m_more) = alloha_m_res.unwrap_or_default();
            let (al_s_raw, al_s_more) = alloha_s_res.unwrap_or_default();
            let (tv_s, tv_more) = tvmaze_res.unwrap_or_default();

            let cm_m = filter_subgenre(cm_m_raw);
            let cm_s = filter_subgenre(cm_s_raw);
            let al_m = filter_subgenre(filter_kind(al_m_raw));
            let al_s = filter_subgenre(filter_kind(al_s_raw));

            if !cm_m.is_empty() || !cm_s.is_empty() {
                sources.push("Cinemeta".into());
            }
            if !al_m.is_empty() || !al_s.is_empty() {
                sources.push("Alloha RU".into());
            }
            if !tv_s.is_empty() {
                sources.push("TVMaze".into());
            }
            has_next_page = cm_m_more || cm_s_more || al_m_more || al_s_more || tv_more;

            if sort == "views" {
                // Prioritize popular Russian-watched titles first
                for item in interleave_vecs(al_m, al_s) {
                    push_merge(item, true);
                }
                for item in interleave_vecs(cm_m, cm_s) {
                    push_merge(item, false);
                }
            } else {
                // Cinemeta gives crystal-clean HD posters + accurate global IMDb sorting;
                // Alloha enriches Russian titles, Kinopoisk ratings, and adds extra RU hits!
                for item in interleave_vecs(cm_m, cm_s) {
                    push_merge(item, false);
                }
                for item in interleave_vecs(al_m, al_s) {
                    push_merge(item, true);
                }
            }
            for item in tv_s {
                push_merge(item, false);
            }
        }

        let items: Vec<CinemaSummary> = order
            .into_iter()
            .filter_map(|id| by_id.remove(&id))
            .collect();

        // Filter out strictly-empty response errors on valid searches (bug fix!)
        let resp = CinemaCatalogResponse {
            items,
            current_page: page,
            has_next_page,
            sources,
            from_cache: false,
        };

        if let Some(ref k) = cache_key {
            let ttl = if q.is_empty() {
                DEFAULT_TTL_SECS
            } else {
                30 * 60
            };
            if !resp.items.is_empty() {
                let _ = self.cache.set(k, &resp, ttl);
            }
        }
        Ok(resp)
    }

    /// Backwards-compatible wrapper for legacy callers.
    #[allow(dead_code)]
    pub async fn get_catalog(
        &self,
        kind: &str,
        search: Option<&str>,
        genre: Option<&str>,
        offline_mode: bool,
    ) -> Result<Vec<CinemaSummary>, String> {
        let resp = self
            .get_catalog_filtered(&CinemaCatalogFilter {
                kind: kind.into(),
                category: None,
                search: search.map(String::from),
                genre: genre.map(String::from),
                year: None,
                sort: "popular".into(),
                page: 1,
                per_page: 50,
                offline_mode,
            })
            .await?;
        Ok(resp.items)
    }

    async fn fetch_alloha_catalog(
        &self,
        media_type: &str,
        q: &str,
        year: Option<i32>,
        sort: &str,
        page: i32,
        cartoons_only: bool,
    ) -> Result<(Vec<CinemaSummary>, bool), String> {
        let order_param = match sort {
            "year" => "year",
            "views" => "views",
            _ => "rating_imdb",
        };
        let url = if !q.is_empty() {
            // Alloha ignores `list=mult`; search across full `list&name=` and filter locally for cartoons.
            let mut u = format!(
                "{ALLOHA_API}/?token={ALLOHA_TOKEN}&list&name={}&page={page}",
                urlencoding::encode(q)
            );
            if let Some(y) = year {
                u.push_str(&format!("&year={y}"));
            }
            u
        } else {
            let list_param = match media_type {
                "movie" => "movie",
                _ => "serial",
            };
            let mut u = format!(
                "{ALLOHA_API}/?token={ALLOHA_TOKEN}&list={list_param}&order={order_param}&page={page}"
            );
            if let Some(y) = year {
                u.push_str(&format!("&year={y}"));
            }
            u
        };

        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(7))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Alloha HTTP {}", resp.status().as_u16()));
        }

        let parsed: AllohaListResp = resp.json().await.map_err(|e| e.to_string())?;
        let has_next = parsed.next_page.is_some();
        let mut out = Vec::new();
        for item in parsed.data {
            let Some(imdb) = item.id_imdb.filter(|s| s.starts_with("tt")) else {
                continue;
            };
            let cat_low = item.category.as_deref().unwrap_or("").to_lowercase();
            let item_kind = if cat_low.contains("сериал") || item.last_season.unwrap_or(0) > 0 {
                "series"
            } else if cat_low.contains("фильм") || cat_low.contains("мульт") {
                "movie"
            } else if media_type == "movie" {
                "movie"
            } else {
                "series"
            };
            // Skip pure anime duplicates in browse mode if not searching
            if q.is_empty() && !cartoons_only && cat_low.contains("аниме") {
                continue;
            }
            if cartoons_only && !cat_low.contains("мульт") {
                let g_low = item.genre.as_deref().unwrap_or("").to_lowercase();
                if !g_low.contains("мульт") && !g_low.contains("анимац") && !g_low.contains("animation") {
                    continue;
                }
            }
            let poster = item
                .poster
                .filter(|p| p.starts_with("http"))
                .unwrap_or_else(|| format!("https://images.metahub.space/poster/medium/{imdb}/img"));

            let imdb_rating = item.rating_imdb.filter(|&r| r > 0.0).map(|r| format!("{r:.1}"));
            let kp_rating = item.rating_kp.filter(|&r| r > 0.0).map(|r| format!("{r:.1}"));

            out.push(CinemaSummary {
                id: imdb,
                kind: item_kind.into(),
                name: item.name,
                poster: Some(poster),
                background: None,
                imdb_rating,
                release_info: item.year.map(|y| y.to_string()),
                genres: item
                    .genre
                    .map(|g| {
                        g.split(',')
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .take(4)
                            .collect()
                    })
                    .unwrap_or_default(),
                description: item.description,
                original_name: item.original_name,
                kp_rating,
                last_season: item.last_season,
                country: item.country,
                source: Some("Alloha".into()),
            });
        }
        Ok((out, has_next))
    }

    async fn fetch_cinemeta_json(&self, url: &str) -> Result<CmCatalogResp, String> {
        // 12s timeout + 1 quick retry for occasional Cloudflare edge hiccup on deep skips
        for attempt in 0..2 {
            let res = self
                .http
                .get(url)
                .timeout(Duration::from_secs(12))
                .send()
                .await;
            match res {
                Ok(resp) if resp.status().is_success() => {
                    return resp.json::<CmCatalogResp>().await.map_err(|e| e.to_string());
                }
                Ok(resp) if attempt == 1 => {
                    return Err(format!("Cinemeta HTTP {}", resp.status().as_u16()));
                }
                Err(e) if attempt == 1 => {
                    return Err(format!("Каталог фильмов/сериалов недоступен: {e}"));
                }
                _ => {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
            }
        }
        Err("Cinemeta unavailable".into())
    }

    async fn fetch_cinemeta_search(
        &self,
        media_type: &str,
        q: &str,
    ) -> Result<Vec<CinemaSummary>, String> {
        let url = format!(
            "{CINEMETA_BASE}/catalog/{media_type}/top/search={}.json",
            urlencoding::encode(q)
        );
        let parsed = self.fetch_cinemeta_json(&url).await?;
        Ok(parsed
            .metas
            .into_iter()
            .filter(|m| m.poster.is_some() && m.id.starts_with("tt"))
            .map(|m| map_cm_summary(m, media_type))
            .collect())
    }

    async fn fetch_cinemeta_browse(
        &self,
        media_type: &str,
        genre: &str,
        year: Option<i32>,
        sort: &str,
        skip: i32,
    ) -> Result<(Vec<CinemaSummary>, bool), String> {
        // Cinemeta supports `year` catalog with `genre={YYYY}` + `skip`,
        // OR `top`/`imdbRating` with `genre={GenreName}` + `skip`.
        // When BOTH genre AND year are chosen, query `year` catalog and filter locally up to 3 pages.
        if let Some(y) = year {
            if !genre.is_empty() {
                let target_g = genre.to_lowercase();
                let mut collected = Vec::new();
                let mut cur_skip = skip;
                let mut more = false;
                for _ in 0..3 {
                    let extra = if cur_skip > 0 {
                        format!("genre={y}&skip={cur_skip}")
                    } else {
                        format!("genre={y}")
                    };
                    let url = format!("{CINEMETA_CATALOGS}/catalog/{media_type}/year/{extra}.json");
                    let Ok(parsed) = self.fetch_cinemeta_json(&url).await else {
                        break;
                    };
                    let raw_len = parsed.metas.len();
                    for m in parsed.metas {
                        if m.poster.is_none() || !m.id.starts_with("tt") {
                            continue;
                        }
                        let matches_genre = m
                            .genres
                            .as_ref()
                            .map(|gs| gs.iter().any(|x| x.to_lowercase() == target_g))
                            .unwrap_or(false);
                        if matches_genre {
                            collected.push(map_cm_summary(m, media_type));
                        }
                    }
                    more = raw_len >= 40;
                    if !more || collected.len() >= 24 {
                        break;
                    }
                    cur_skip += 50;
                }
                return Ok((collected, more));
            }
            let extra = if skip > 0 {
                format!("genre={y}&skip={skip}")
            } else {
                format!("genre={y}")
            };
            let url = format!("{CINEMETA_CATALOGS}/catalog/{media_type}/year/{extra}.json");
            let parsed = self.fetch_cinemeta_json(&url).await?;
            let raw_len = parsed.metas.len();
            let items: Vec<CinemaSummary> = parsed
                .metas
                .into_iter()
                .filter(|m| m.poster.is_some() && m.id.starts_with("tt"))
                .map(|m| map_cm_summary(m, media_type))
                .collect();
            return Ok((items, raw_len >= 40));
        }

        let catalog_id = if sort == "rating" {
            "imdbRating"
        } else {
            "top"
        };
        let mut parts = Vec::new();
        if !genre.is_empty() {
            parts.push(format!("genre={}", urlencoding::encode(genre)));
        }
        if skip > 0 {
            parts.push(format!("skip={skip}"));
        }
        let url = if parts.is_empty() {
            format!("{CINEMETA_CATALOGS}/catalog/{media_type}/{catalog_id}.json")
        } else {
            format!(
                "{CINEMETA_CATALOGS}/catalog/{media_type}/{catalog_id}/{}.json",
                parts.join("&")
            )
        };
        let parsed = self.fetch_cinemeta_json(&url).await?;
        let raw_len = parsed.metas.len();
        let all_items: Vec<CinemaSummary> = parsed
            .metas
            .into_iter()
            .filter(|m| m.poster.is_some() && m.id.starts_with("tt"))
            .map(|m| map_cm_summary(m, media_type))
            .collect();
        // Cinemeta Animation catalog mixes unrated unreleased titles; prefer released/rated ones when plenty exist.
        let items = if genre.eq_ignore_ascii_case("Animation") && sort != "year" {
            let cur_yr = current_year_utc();
            let filtered: Vec<CinemaSummary> = all_items
                .iter()
                .filter(|it| {
                    let has_rating = it.imdb_rating.as_deref().is_some_and(|r| !r.is_empty());
                    let rel_yr = it
                        .release_info
                        .as_deref()
                        .and_then(|s| s.get(..4))
                        .and_then(|s| s.parse::<i32>().ok());
                    has_rating || rel_yr.is_some_and(|y| y <= cur_yr)
                })
                .cloned()
                .collect();
            if filtered.len() >= 10 {
                filtered
            } else {
                all_items
            }
        } else {
            all_items
        };
        Ok((items, raw_len >= 40))
    }

    async fn fetch_imdb_suggestions(
        &self,
        q: &str,
        norm_kind: &str,
    ) -> Result<Vec<CinemaSummary>, String> {
        let url = format!("{IMDB_SUGGEST_BASE}/{}.json", urlencoding::encode(q));
        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Ok(Vec::new());
        }
        let parsed: ImdbSuggestResp = resp.json().await.map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for item in parsed.d {
            if !item.id.starts_with("tt") {
                continue;
            }
            let qid = item.qid.as_deref().or(item.q.as_deref()).unwrap_or("").to_lowercase();
            if qid.contains("game") || qid.contains("podcast") {
                continue;
            }
            let kind = if qid.contains("series") || qid.contains("mini") || qid.contains("tv") && !qid.contains("movie") {
                "series"
            } else {
                "movie"
            };
            if norm_kind != "all" && kind != norm_kind {
                continue;
            }
            let poster = item
                .i
                .map(|img| img.image_url)
                .filter(|u| u.starts_with("http"))
                .unwrap_or_else(|| format!("https://images.metahub.space/poster/medium/{}/img", item.id));
            out.push(CinemaSummary {
                id: item.id,
                kind: kind.into(),
                name: item.l,
                poster: Some(poster),
                background: None,
                imdb_rating: None,
                release_info: item.y.map(|y| y.to_string()),
                genres: Vec::new(),
                description: item.s,
                original_name: None,
                kp_rating: None,
                last_season: None,
                country: None,
                source: Some("IMDb".into()),
            });
        }
        Ok(out)
    }

    async fn fetch_tvmaze_search(
        &self,
        q: &str,
        cartoons_only: bool,
    ) -> Result<Vec<CinemaSummary>, String> {
        let url = format!("{TVMAZE_BASE}/search/shows?q={}", urlencoding::encode(q));
        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Ok(Vec::new());
        }
        let parsed: Vec<TvMazeSearchHit> = resp.json().await.map_err(|e| e.to_string())?;
        Ok(parsed
            .into_iter()
            .filter(|h| !cartoons_only || is_tvmaze_animation(&h.show))
            .filter_map(|h| map_tvmaze_show(h.show))
            .collect())
    }

    async fn fetch_tvmaze_browse(
        &self,
        page: i32,
        cartoons_only: bool,
    ) -> Result<(Vec<CinemaSummary>, bool), String> {
        // TVMaze returns up to 240 shows/page across hundreds of pages (~70K+ series!)
        let tv_page = ((page - 1) / 4).max(0);
        let slice_idx = ((page - 1) % 4) as usize;
        let url = format!("{TVMAZE_BASE}/shows?page={tv_page}");
        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(9))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Ok((Vec::new(), false));
        }
        let parsed: Vec<TvMazeShow> = resp.json().await.map_err(|e| e.to_string())?;
        let has_more = !parsed.is_empty();
        let mut mapped: Vec<CinemaSummary> = parsed
            .into_iter()
            .filter(|s| !cartoons_only || is_tvmaze_animation(s))
            .filter_map(map_tvmaze_show)
            .filter(|s| s.poster.is_some())
            .collect();
        mapped.sort_by(|a, b| {
            let ra = a.imdb_rating.as_deref().and_then(|x| x.parse::<f32>().ok()).unwrap_or(0.0);
            let rb = b.imdb_rating.as_deref().and_then(|x| x.parse::<f32>().ok()).unwrap_or(0.0);
            rb.total_cmp(&ra)
        });
        let chunk = mapped
            .into_iter()
            .skip(slice_idx * 24)
            .take(24)
            .collect();
        Ok((chunk, has_more))
    }

    async fn fetch_tvmaze_episodes(&self, imdb_id: &str) -> Vec<CinemaEpisode> {
        let lookup_url = format!("{TVMAZE_BASE}/lookup/shows?imdb={imdb_id}");
        let Ok(resp) = self
            .http
            .get(&lookup_url)
            .timeout(Duration::from_secs(5))
            .send()
            .await
        else {
            return Vec::new();
        };
        if !resp.status().is_success() {
            return Vec::new();
        }
        let Ok(show) = resp.json::<TvMazeShow>().await else {
            return Vec::new();
        };
        let eps_url = format!("{TVMAZE_BASE}/shows/{}/episodes", show.id);
        let Ok(ep_resp) = self
            .http
            .get(&eps_url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
        else {
            return Vec::new();
        };
        if !ep_resp.status().is_success() {
            return Vec::new();
        }
        let Ok(eps) = ep_resp.json::<Vec<TvMazeEpisode>>().await else {
            return Vec::new();
        };
        eps.into_iter()
            .filter_map(|e| {
                let s = e.season?;
                let n = e.number?;
                if s <= 0 || n <= 0 {
                    return None;
                }
                Some(CinemaEpisode {
                    id: format!("{imdb_id}:{s}:{n}"),
                    season: s,
                    episode: n,
                    title: e.name.unwrap_or_else(|| format!("Серия {n}")),
                    overview: e.summary.map(|st| strip_html_tags(&st)),
                    thumbnail: e.image.and_then(|im| im.medium.or(im.original)),
                    released: e.airdate,
                })
            })
            .collect()
    }

    pub async fn get_detail(
        &self,
        kind: &str,
        imdb_id: &str,
        offline_mode: bool,
    ) -> Result<CinemaDetail, String> {
        let media_type = if kind == "movie" { "movie" } else { "series" };
        let cache_key = SqliteCache::make_key("cinema_meta_v3", &(media_type, imdb_id)).ok();
        if let Some(ref k) = cache_key {
            if offline_mode {
                return self
                    .cache
                    .get_stale::<CinemaDetail>(k)
                    .ok()
                    .flatten()
                    .ok_or_else(|| "Страница недоступна в офлайн-кэше".into());
            }
            if let Ok(Some(hit)) = self.cache.get::<CinemaDetail>(k) {
                let eng = hit
                    .summary
                    .original_name
                    .clone()
                    .unwrap_or_else(|| extract_english_name(&hit.summary.name));
                let ru = if has_cyrillic(&hit.summary.name) {
                    Some(strip_paren_suffix(&hit.summary.name))
                } else {
                    None
                };
                self.save_title_hint(
                    imdb_id,
                    TitleHint {
                        orig_name: eng,
                        ru_name: ru,
                        year: hit.summary.release_info.clone(),
                    },
                )
                .await;
                return Ok(hit);
            }
        }

        let cm_url = format!("{CINEMETA_BASE}/meta/{media_type}/{imdb_id}.json");

        let (cm_res, alloha_data) = tokio::join!(
            self.http.get(&cm_url).timeout(Duration::from_secs(9)).send(),
            self.fetch_alloha_detail_cached(imdb_id),
        );

        let cm_meta: Option<CmMetaItem> = match cm_res {
            Ok(r) if r.status().is_success() => {
                r.json::<CmMetaResp>().await.ok().map(|p| p.meta)
            }
            _ => None,
        };

        let mut detail = if let Some(m) = cm_meta {
            let mut season_set = BTreeSet::new();
            let mut episodes: Vec<CinemaEpisode> = m
                .videos
                .unwrap_or_default()
                .into_iter()
                .filter_map(|v| {
                    let s = v.season?;
                    let ep = v.episode.or(v.number)?;
                    if s <= 0 || ep <= 0 {
                        return None;
                    }
                    season_set.insert(s);
                    Some(CinemaEpisode {
                        id: v.id,
                        season: s,
                        episode: ep,
                        title: v.name.or(v.title).unwrap_or_else(|| format!("Серия {ep}")),
                        overview: v.overview.or(v.description),
                        thumbnail: v.thumbnail,
                        released: v.released.or(v.first_aired),
                    })
                })
                .collect();

            episodes.sort_by_key(|e| (e.season, e.episode));
            let trailer_youtube_id = m
                .trailers
                .and_then(|ts| ts.into_iter().next())
                .map(|t| t.source);

            let orig_name = m.name.clone();
            let ru_name = alloha_data
                .as_ref()
                .map(|a| a.name.clone())
                .filter(|n| !n.trim().is_empty());
            let display_name = match ru_name {
                Some(ref ru) if ru.to_lowercase() != orig_name.to_lowercase() => {
                    format!("{ru} ({orig_name})")
                }
                _ => orig_name.clone(),
            };

            self.save_title_hint(
                imdb_id,
                TitleHint {
                    orig_name: orig_name.clone(),
                    ru_name: ru_name.clone(),
                    year: m.release_info.clone().or(m.year.clone()),
                },
            )
            .await;

            let cast = m
                .cast
                .filter(|c| !c.is_empty())
                .or_else(|| {
                    alloha_data
                        .as_ref()
                        .and_then(|a| a.actors.as_deref())
                        .map(split_csv)
                })
                .unwrap_or_default();
            let director = m
                .director
                .filter(|d| !d.is_empty())
                .or_else(|| {
                    alloha_data
                        .as_ref()
                        .and_then(|a| a.directors.as_deref())
                        .map(split_csv)
                })
                .unwrap_or_default();

            CinemaDetail {
                summary: CinemaSummary {
                    id: m.id,
                    kind: media_type.into(),
                    name: display_name,
                    poster: m.poster,
                    background: m.background,
                    imdb_rating: m.imdb_rating.filter(|s| !s.is_empty()),
                    release_info: m.release_info.or(m.year),
                    genres: m.genres.unwrap_or_default(),
                    description: alloha_data
                        .as_ref()
                        .and_then(|a| a.description.clone())
                        .filter(|d| !d.trim().is_empty())
                        .or(m.description),
                    original_name: Some(orig_name),
                    kp_rating: alloha_data
                        .as_ref()
                        .and_then(|a| a.rating_kp)
                        .filter(|&r| r > 0.0)
                        .map(|r| format!("{r:.1}")),
                    last_season: alloha_data.as_ref().and_then(|a| a.last_season),
                    country: alloha_data.as_ref().and_then(|a| a.country.clone()),
                    source: Some("Cinemeta".into()),
                },
                runtime: m.runtime.or_else(|| alloha_data.as_ref().and_then(|a| a.time.clone())),
                cast,
                director,
                trailer_youtube_id,
                trailer_iframe_url: alloha_data
                    .as_ref()
                    .and_then(|a| a.iframe_trailer.clone())
                    .filter(|u| u.starts_with("http")),
                country: alloha_data.as_ref().and_then(|a| a.country.clone()),
                age_rating: alloha_data.as_ref().and_then(|a| {
                    a.rating_mpaa
                        .clone()
                        .or_else(|| a.age_restrictions.map(|n| format!("{n}+")))
                }),
                seasons: season_set.into_iter().collect(),
                episodes,
            }
        } else if let Some(ref a) = alloha_data {
            let orig = a.original_name.clone().unwrap_or_else(|| a.name.clone());
            self.save_title_hint(
                imdb_id,
                TitleHint {
                    orig_name: orig.clone(),
                    ru_name: Some(a.name.clone()),
                    year: a.year.map(|y| y.to_string()),
                },
            )
            .await;
            CinemaDetail {
                summary: CinemaSummary {
                    id: imdb_id.to_string(),
                    kind: media_type.into(),
                    name: a.name.clone(),
                    poster: a.poster.clone().or_else(|| {
                        Some(format!(
                            "https://images.metahub.space/poster/medium/{imdb_id}/img"
                        ))
                    }),
                    background: None,
                    imdb_rating: a.rating_imdb.filter(|&r| r > 0.0).map(|r| format!("{r:.1}")),
                    release_info: a.year.map(|y| y.to_string()),
                    genres: a.genre.as_deref().map(split_csv).unwrap_or_default(),
                    description: a.description.clone(),
                    original_name: Some(orig),
                    kp_rating: a.rating_kp.filter(|&r| r > 0.0).map(|r| format!("{r:.1}")),
                    last_season: a.last_season,
                    country: a.country.clone(),
                    source: Some("Alloha".into()),
                },
                runtime: a.time.clone(),
                cast: a.actors.as_deref().map(split_csv).unwrap_or_default(),
                director: a.directors.as_deref().map(split_csv).unwrap_or_default(),
                trailer_youtube_id: None,
                trailer_iframe_url: a.iframe_trailer.clone().filter(|u| u.starts_with("http")),
                country: a.country.clone(),
                age_rating: a
                    .rating_mpaa
                    .clone()
                    .or_else(|| a.age_restrictions.map(|n| format!("{n}+"))),
                seasons: Vec::new(),
                episodes: Vec::new(),
            }
        } else {
            return Err("Не удалось загрузить информацию о фильме/сериале".into());
        };

        // Ensure Alloha seasons/episodes backfill if Cinemeta missed newer seasons!
        if let Some(ref a) = alloha_data {
            if let Some(ref seasons_map) = a.seasons {
                let mut season_set: BTreeSet<i32> = detail.seasons.iter().copied().collect();
                for (s_str, s_obj) in seasons_map {
                    let Ok(s_num) = s_str.parse::<i32>() else {
                        continue;
                    };
                    if s_num <= 0 {
                        continue;
                    }
                    season_set.insert(s_num);
                    if let Some(ref eps_map) = s_obj.episodes {
                        for ep_str in eps_map.keys() {
                            let Ok(ep_num) = ep_str.parse::<i32>() else {
                                continue;
                            };
                            if ep_num > 0
                                && !detail
                                    .episodes
                                    .iter()
                                    .any(|e| e.season == s_num && e.episode == ep_num)
                            {
                                detail.episodes.push(CinemaEpisode {
                                    id: format!("{imdb_id}:{s_num}:{ep_num}"),
                                    season: s_num,
                                    episode: ep_num,
                                    title: format!("Серия {ep_num}"),
                                    overview: None,
                                    thumbnail: None,
                                    released: None,
                                });
                            }
                        }
                    }
                }
                detail.seasons = season_set.into_iter().collect();
                detail.episodes.sort_by_key(|e| (e.season, e.episode));
            }
        }

        // TVMaze episode backfill for series missing episodes or thumbnails
        if media_type == "series" && detail.episodes.is_empty() {
            let tv_eps = self.fetch_tvmaze_episodes(imdb_id).await;
            if !tv_eps.is_empty() {
                let mut season_set: BTreeSet<i32> = detail.seasons.iter().copied().collect();
                for ep in tv_eps {
                    season_set.insert(ep.season);
                    detail.episodes.push(ep);
                }
                detail.seasons = season_set.into_iter().collect();
                detail.episodes.sort_by_key(|e| (e.season, e.episode));
            }
        }

        if let Some(ref k) = cache_key {
            let _ = self.cache.set(k, &detail, DEFAULT_TTL_SECS);
        }
        Ok(detail)
    }

    /// Resolves playable streams in priority order:
    /// 1. Collaps Direct Multi-Audio HLS (`master.m3u8` — 2–17+ RU/UA/Original dubs + WebVTT subs, 100% ad-free!)
    /// 2. Eneyida / HDVBUA Direct 1080p HLS `.m3u8` (+ OpenSubtitles RU/UK/EN tracks!)
    /// 3. User Stremio Addons (+ OpenSubtitles tracks)
    /// 4. Alloha Multi-Voiceover RU/UA/Subs/Original (via local `/embed-frame` wrapper so Linux `tauri://` works!)
    /// 5. Collaps Embed (if direct HLS missing) & VidSrc.me (Original + Multi-Sub fallback)
    pub async fn get_streams(
        &self,
        kind: &str,
        imdb_id: &str,
        season: Option<i32>,
        episode: Option<i32>,
    ) -> Result<Vec<CinemaStreamOption>, String> {
        let media_type = if kind == "movie" { "movie" } else { "series" };
        let s_num = season.unwrap_or(1);
        let e_num = episode.unwrap_or(1);

        let hint = self.load_title_hint(imdb_id).await;

        let (collaps_res, eneyida_res, alloha_res, addon_res, opensubs) = tokio::join!(
            async {
                tokio::time::timeout(
                    Duration::from_secs(7),
                    self.fetch_collaps_streams(media_type, imdb_id, s_num, e_num),
                )
                .await
                .unwrap_or(Ok(Vec::new()))
            },
            async {
                tokio::time::timeout(
                    Duration::from_secs(6),
                    self.fetch_eneyida_hls_streams(media_type, hint.as_ref(), s_num, e_num),
                )
                .await
                .unwrap_or(Ok(Vec::new()))
            },
            self.fetch_alloha_streams(media_type, imdb_id, s_num, e_num),
            self.fetch_stremio_addon_streams(media_type, imdb_id, s_num, e_num),
            self.fetch_opensubtitles_tracks(media_type, imdb_id, s_num, e_num),
        );

        let mut options = Vec::new();
        let mut collaps_has_direct = false;
        if let Ok(mut collaps_dubs) = collaps_res {
            if !collaps_dubs.is_empty() {
                collaps_has_direct = true;
                options.append(&mut collaps_dubs);
            }
        }
        if let Ok(mut direct_ua) = eneyida_res {
            options.append(&mut direct_ua);
        }
        options.extend(addon_res);
        if let Ok((mut alloha_dubs, _found_tmdb)) = alloha_res {
            options.append(&mut alloha_dubs);
        }

        // Attach OpenSubtitles RU/UK/EN tracks to ALL DirectVideo streams so even dub-less or
        // original-audio HLS/MP4 streams always have native toggleable subtitles!
        if !opensubs.is_empty() {
            for opt in &mut options {
                if opt.stream_kind == StreamKind::DirectVideo {
                    let mut existing_urls: HashSet<String> =
                        opt.subtitles.iter().map(|s| s.url.clone()).collect();
                    for sub in &opensubs {
                        if existing_urls.insert(sub.url.clone()) {
                            let mut clone = sub.clone();
                            if !opt.subtitles.is_empty() {
                                clone.default = false;
                            }
                            opt.subtitles.push(clone);
                        }
                    }
                }
            }
        }

        // If Collaps direct HLS didn't yield tracks, include Collaps embed wrapped in `/embed-frame`
        // (verified working on movies, series, and cartoons in Chromium without sandboxing!).
        if !collaps_has_direct {
            let collaps_embed = if media_type == "series" {
                format!("{COLLAPS_API}/embed/imdb/{imdb_id}?season={s_num}&episode={e_num}")
            } else {
                format!("{COLLAPS_API}/embed/imdb/{imdb_id}")
            };
            options.push(CinemaStreamOption {
                id: "builtin:collaps-embed".into(),
                source_name: "Collaps HD".into(),
                label: "Мультиозвучка RU/UA/Original (Collaps)".into(),
                quality: "720p/1080p".into(),
                proxy_url: Some(build_embed_frame_url(self.proxy_port, &collaps_embed)),
                url: collaps_embed,
                stream_kind: StreamKind::EmbedIframe,
                mime_type: "text/html".into(),
                language: "RU".into(),
                kind: "dub".into(),
                uhd: false,
                ad_free: false,
                sandbox_strict: false,
                subtitles: opensubs.clone(),
            });
        }

        // Reliable Original Audio + Multi-Subtitle embed fallback (verified working unsandboxed).
        let vidsrc_me_url = if media_type == "series" {
            format!("https://vidsrc.me/embed/tv?imdb={imdb_id}&season={s_num}&episode={e_num}")
        } else {
            format!("https://vidsrc.me/embed/movie?imdb={imdb_id}")
        };
        options.push(CinemaStreamOption {
            id: "builtin:vidsrc-me".into(),
            source_name: "VidSrc.me".into(),
            label: "Original + Субтитры RU/UA/EN (VidSrc.me)".into(),
            quality: "1080p".into(),
            proxy_url: Some(build_embed_frame_url(self.proxy_port, &vidsrc_me_url)),
            url: vidsrc_me_url,
            stream_kind: StreamKind::EmbedIframe,
            mime_type: "text/html".into(),
            language: "EN".into(),
            kind: "orig".into(),
            uhd: false,
            ad_free: false,
            sandbox_strict: false,
            subtitles: opensubs,
        });

        Ok(options)
    }

    /// Fetches Collaps (`api.embess.ws`, mirror `api.namy.ws`) direct multi-audio HLS (`master.m3u8`)
    /// and exposes every studio track (RU/UA/EN) as a separate native ad-free `hls.js` stream option!
    async fn fetch_collaps_streams(
        &self,
        media_type: &str,
        imdb_id: &str,
        season: i32,
        episode: i32,
    ) -> Result<Vec<CinemaStreamOption>, String> {
        let path = if media_type == "series" {
            format!("/embed/imdb/{imdb_id}?season={season}&episode={episode}")
        } else {
            format!("/embed/imdb/{imdb_id}")
        };

        let mut html = String::new();
        for base in [COLLAPS_API, COLLAPS_MIRROR] {
            let url = format!("{base}{path}");
            let Ok(resp) = self
                .http
                .get(&url)
                .header("Referer", "https://akari-anime-cloud.web.app/")
                .timeout(Duration::from_secs(4))
                .send()
                .await
            else {
                continue;
            };
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    if body.contains("makePlayer(") {
                        html = body;
                        break;
                    }
                }
            }
        }
        if html.is_empty() {
            return Ok(Vec::new());
        }

        let (hls_url, voice_names, cc_tracks) =
            match extract_collaps_media_info(&html, media_type, season, episode) {
                Some(info) => info,
                None => return Ok(Vec::new()),
            };

        let Ok(m_resp) = self
            .http
            .get(&hls_url)
            .header("Referer", COLLAPS_REFERER)
            .header("Origin", COLLAPS_API)
            .timeout(Duration::from_secs(4))
            .send()
            .await
        else {
            return Ok(Vec::new());
        };
        if !m_resp.status().is_success() {
            return Ok(Vec::new());
        }
        let master_text = m_resp.text().await.unwrap_or_default();
        if !master_text.contains("#EXTM3U") {
            return Ok(Vec::new());
        }

        let quality = detect_m3u8_quality_label(&master_text);
        let subtitles: Vec<SubtitleTrack> = cc_tracks
            .into_iter()
            .enumerate()
            .filter_map(|(idx, cc)| {
                let url = cc.url.filter(|u| u.starts_with("http"))?;
                let raw_name = cc.name.unwrap_or_else(|| format!("Субтитры #{}", idx + 1));
                let low = raw_name.to_lowercase();
                if low == "delete" || low.is_empty() {
                    return None;
                }
                let lang = if low.contains("укр") || low.contains("ukr") {
                    "uk"
                } else if low.contains("рус") || low.contains("rus") {
                    "ru"
                } else if low.contains("eng") || low.contains("англ") {
                    "en"
                } else {
                    "und"
                };
                Some(SubtitleTrack {
                    id: format!("collaps:cc:{idx}"),
                    label: raw_name,
                    language: lang.into(),
                    proxy_url: Some(build_subtitle_proxy_url(
                        self.proxy_port,
                        &url,
                        Some(COLLAPS_REFERER),
                    )),
                    url,
                    default: false,
                })
            })
            .collect();

        // Count `audio0` entries in master playlist so positional mapping to `voice_names` is exact.
        let audio0_count = master_text
            .lines()
            .filter(|ln| ln.starts_with("#EXT-X-MEDIA:") && ln.contains("GROUP-ID=\"audio0\""))
            .count();

        let mut options = Vec::new();
        if audio0_count == 0 {
            let rewritten = render_collaps_voice_playlist(
                &master_text,
                &hls_url,
                &[],
                None,
                self.proxy_port,
                COLLAPS_REFERER,
            );
            let proxy_url = build_custom_master_proxy_url(self.proxy_port, rewritten);
            options.push(CinemaStreamOption {
                id: format!("collaps:default:{season}:{episode}"),
                source_name: format!("Collaps {quality}"),
                label: format!("Основная озвучка [RU/UA · Прямой {quality}]"),
                quality: quality.into(),
                url: hls_url,
                proxy_url: Some(proxy_url),
                stream_kind: StreamKind::DirectVideo,
                mime_type: "application/x-mpegURL".into(),
                language: "RU".into(),
                kind: "dub".into(),
                uhd: false,
                ad_free: true,
                sandbox_strict: false,
                subtitles,
            });
            return Ok(options);
        }

        for idx in 0..audio0_count {
            let raw_name = voice_names
                .get(idx)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("Озвучка #{}", idx + 1));
            let name_low = raw_name.to_lowercase();
            if name_low == "delete" {
                continue;
            }
            let (lang, kind, tag) = classify_collaps_track(&raw_name);
            let rewritten = render_collaps_voice_playlist(
                &master_text,
                &hls_url,
                &voice_names,
                Some(idx),
                self.proxy_port,
                COLLAPS_REFERER,
            );
            let proxy_url = build_custom_master_proxy_url(self.proxy_port, rewritten);
            options.push(CinemaStreamOption {
                id: format!("collaps:{idx}:{season}:{episode}"),
                source_name: format!("Collaps [{lang}]"),
                label: format!("{raw_name} {tag} · Прямой {quality}"),
                quality: quality.into(),
                url: hls_url.clone(),
                proxy_url: Some(proxy_url),
                stream_kind: StreamKind::DirectVideo,
                mime_type: "application/x-mpegURL".into(),
                language: lang.into(),
                kind: kind.into(),
                uhd: false,
                ad_free: true,
                sandbox_strict: false,
                subtitles: subtitles.clone(),
            });
        }

        options.sort_by_key(|o| {
            let l = o.label.to_lowercase();
            let k = o.kind.as_str();
            let lang = o.language.as_str();
            let tier = if k == "sub" {
                5
            } else if k == "orig" {
                if l.contains("commentary") { 8 } else { 7 }
            } else if lang == "UA" {
                1
            } else if l.contains("red head")
                || l.contains("дублирован")
                || l.contains("сыендук")
                || l.contains("кубик")
            {
                0
            } else if l.contains("lostfilm")
                || l.contains("hdrezka")
                || l.contains("tvshows")
                || l.contains("jaskier")
                || l.contains("newstudio")
                || l.contains("невафильм")
                || l.contains("goblin")
                || l.contains("glanz")
                || l.contains("гланц")
            {
                2
            } else if lang == "KK" {
                6
            } else {
                3
            };
            tier
        });

        Ok(options)
    }

    /// Zero-key OpenSubtitles v3 (Stremio addon API): fetches clean RU, UK, and EN `.srt` tracks
    /// and wraps them through Akari's local `/subtitle` proxy (auto-converted to UTF-8 WebVTT).
    async fn fetch_opensubtitles_tracks(
        &self,
        media_type: &str,
        imdb_id: &str,
        season: i32,
        episode: i32,
    ) -> Vec<SubtitleTrack> {
        let stremio_id = if media_type == "series" {
            format!("{imdb_id}:{season}:{episode}")
        } else {
            imdb_id.to_string()
        };
        let url = format!("{OPENSUBTITLES_V3_BASE}/{media_type}/{stremio_id}.json");
        let Ok(resp) = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(3))
            .send()
            .await
        else {
            return Vec::new();
        };
        if !resp.status().is_success() {
            return Vec::new();
        }
        let Ok(parsed) = resp.json::<OpenSubtitlesResp>().await else {
            return Vec::new();
        };

        let mut picked: Vec<SubtitleTrack> = Vec::new();
        let mut counts: HashMap<&str, usize> = HashMap::new();
        let wanted = [
            ("rus", "ru", "Русские"),
            ("ukr", "uk", "Українські"),
            ("eng", "en", "English"),
        ];

        for (os_lang, iso_lang, display_base) in wanted {
            for sub in &parsed.subtitles {
                if !sub.lang.eq_ignore_ascii_case(os_lang) {
                    continue;
                }
                if !sub.url.starts_with("http") {
                    continue;
                }
                let c = counts.entry(iso_lang).or_insert(0);
                if *c >= 2 {
                    break;
                }
                *c += 1;
                let label = if *c == 1 {
                    display_base.to_string()
                } else {
                    format!("{display_base} #{}", *c)
                };
                picked.push(SubtitleTrack {
                    id: format!("os:{iso_lang}:{}", sub.id),
                    label,
                    language: iso_lang.into(),
                    proxy_url: Some(build_subtitle_proxy_url(self.proxy_port, &sub.url, None)),
                    url: sub.url.clone(),
                    default: picked.is_empty(),
                });
            }
        }
        picked
    }

    async fn fetch_alloha_streams(
        &self,
        media_type: &str,
        imdb_id: &str,
        season: i32,
        episode: i32,
    ) -> Result<(Vec<CinemaStreamOption>, Option<i64>), String> {
        let Some(data) = self.fetch_alloha_detail_cached(imdb_id).await else {
            return Ok((Vec::new(), None));
        };
        let tmdb_id = data.id_tmdb;
        let mut opts = Vec::new();

        let mut push_track = |tr_id: &str,
                              raw_name: String,
                              iframe: String,
                              quality_opt: Option<String>,
                              uhd_opt: Option<bool>,
                              adv_opt: Option<bool>| {
            let (lang, kind, tag) = classify_cinema_track(&raw_name);
            let uhd = uhd_opt.unwrap_or(false);
            let ad_free = !adv_opt.unwrap_or(false);
            let quality = if uhd {
                "4K / 1080p".into()
            } else {
                quality_opt.unwrap_or_else(|| "1080p".into())
            };
            opts.push(CinemaStreamOption {
                id: format!("alloha:{tr_id}"),
                source_name: format!("Alloha {tag}"),
                label: format!("{raw_name} {tag}"),
                quality,
                proxy_url: Some(build_embed_frame_url(self.proxy_port, &iframe)),
                url: iframe,
                stream_kind: StreamKind::EmbedIframe,
                mime_type: "text/html".into(),
                language: lang.into(),
                kind: kind.into(),
                uhd,
                ad_free,
                sandbox_strict: false,
                subtitles: Vec::new(),
            });
        };

        if media_type == "series" {
            let mut seen_tr = HashSet::new();
            if let Some(ep_obj) = data
                .seasons
                .as_ref()
                .and_then(|sm| sm.get(&season.to_string()))
                .and_then(|so| so.episodes.as_ref())
                .and_then(|em| em.get(&episode.to_string()))
            {
                if let Some(ref tr_map) = ep_obj.translation {
                    for (tr_id, tr) in tr_map {
                        let Some(iframe) = tr.iframe.as_ref().filter(|u| u.starts_with("http"))
                        else {
                            continue;
                        };
                        seen_tr.insert(tr_id.clone());
                        let name = tr
                            .translation
                            .clone()
                            .unwrap_or_else(|| format!("Озвучка #{tr_id}"));
                        push_track(tr_id, name, iframe.clone(), tr.quality.clone(), tr.uhd, tr.adv);
                    }
                }
            }
            // Merge any extra studios listed at series level in `translation_iframe` missing from this episode.
            if let Some(ref tr_map) = data.translation_iframe {
                for (tr_id, tr) in tr_map {
                    if seen_tr.contains(tr_id) {
                        continue;
                    }
                    let Some(base_iframe) = tr.iframe.as_ref().filter(|u| u.starts_with("http"))
                    else {
                        continue;
                    };
                    let iframe = if base_iframe.contains("season=") {
                        base_iframe.clone()
                    } else if base_iframe.contains('?') {
                        format!("{base_iframe}&season={season}&episode={episode}")
                    } else {
                        format!("{base_iframe}?season={season}&episode={episode}")
                    };
                    let name = tr
                        .name
                        .clone()
                        .unwrap_or_else(|| format!("Озвучка #{tr_id}"));
                    push_track(tr_id, name, iframe, tr.quality.clone(), tr.uhd, tr.adv);
                }
            }
        } else if let Some(ref tr_map) = data.translation_iframe {
            for (tr_id, tr) in tr_map {
                let Some(iframe) = tr.iframe.as_ref().filter(|u| u.starts_with("http")) else {
                    continue;
                };
                let name = tr
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("Озвучка #{tr_id}"));
                push_track(tr_id, name, iframe.clone(), tr.quality.clone(), tr.uhd, tr.adv);
            }
        }

        opts.sort_by_key(|o| {
            let l = o.label.to_lowercase();
            let k = o.kind.as_str();
            let lang = o.language.as_str();
            let base = if k == "sub" {
                6
            } else if k == "orig" {
                7
            } else if lang == "UA" {
                0
            } else if l.contains("red head") || l.contains("дубляж") || l.contains("дублирован") {
                1
            } else if l.contains("кубик")
                || l.contains("hdrezka")
                || l.contains("lostfilm")
                || l.contains("rhs")
                || l.contains("tvshows")
                || l.contains("пифагор")
                || l.contains("мост")
            {
                2
            } else {
                3
            };
            (base, !o.ad_free, !o.uhd)
        });

        Ok((opts, tmdb_id))
    }

    async fn fetch_eneyida_hls_streams(
        &self,
        media_type: &str,
        hint: Option<&TitleHint>,
        season: i32,
        episode: i32,
    ) -> Result<Vec<CinemaStreamOption>, String> {
        let Some(h) = hint else {
            return Ok(Vec::new());
        };
        let search_query = extract_english_name(&h.orig_name);
        if search_query.len() < 2 {
            return Ok(Vec::new());
        }

        let resp = self
            .http
            .post(format!("{ENEYIDA_ORIGIN}/index.php?do=search"))
            .form(&[
                ("do", "search"),
                ("subaction", "search"),
                ("story", search_query.as_str()),
            ])
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Ok(Vec::new());
        }
        let html = resp.text().await.unwrap_or_default();

        static ARTICLE_RE: OnceLock<Regex> = OnceLock::new();
        let art_re = ARTICLE_RE.get_or_init(|| {
            Regex::new(r#"(?s)<article[^>]*>(.*?)</article>"#).unwrap()
        });
        static HREF_RE: OnceLock<Regex> = OnceLock::new();
        let href_re = HREF_RE.get_or_init(|| {
            Regex::new(r#"href="(https://eneyida\.tv/\d+-[^"]+\.html)""#).unwrap()
        });
        static SHORT_TITLE_RE: OnceLock<Regex> = OnceLock::new();
        let st_re = SHORT_TITLE_RE.get_or_init(|| {
            Regex::new(r#"(?s)short_title[^>]*>(.*?)</a>"#).unwrap()
        });
        static SHORT_SUB_RE: OnceLock<Regex> = OnceLock::new();
        let ss_re = SHORT_SUB_RE.get_or_init(|| {
            Regex::new(r#"(?s)short_subtitle[^>]*>(.*?)</"#).unwrap()
        });

        let target_norm = search_query.to_lowercase();
        let ru_norm = h.ru_name.as_deref().unwrap_or("").to_lowercase();
        let target_year = h.year.as_deref().and_then(|y| y.get(..4)).unwrap_or("");

        // Score cards from search listing FIRST (avoids fetching spin-offs/sequels like Shrek 4 or El Camino!).
        let mut ranked_cards: Vec<(i32, String)> = Vec::new();
        for cap in art_re.captures_iter(&html) {
            let block = &cap[1];
            let Some(href) = href_re.captures(block).map(|c| c[1].to_string()) else {
                continue;
            };
            let short_title = st_re
                .captures(block)
                .map(|c| strip_html_tags(&c[1]))
                .unwrap_or_default()
                .to_lowercase();
            let card_year = ss_re
                .captures(block)
                .map(|c| strip_html_tags(&c[1]))
                .unwrap_or_default();

            let mut pre_score = 0;
            if !target_year.is_empty() && card_year.contains(target_year) {
                pre_score += 55;
            }
            if !ru_norm.is_empty() && short_title == ru_norm {
                pre_score += 45;
            }
            let href_low = href.to_lowercase();
            for bad in [
                "el-camino",
                "bezsmertnyi",
                "mini-epizody",
                "fona-ta-keyk",
                "nazavzhdy",
                "tretiy",
                "shrek-2",
                "shrektakl",
                "vechir",
                "pryvyd",
                "obshrekatysya",
            ] {
                if (href_low.contains(bad) || short_title.contains("міні-епізод") || short_title.contains("фіона"))
                    && !target_norm.contains(bad)
                    && !ru_norm.contains("2")
                    && !ru_norm.contains("3")
                    && !ru_norm.contains("4")
                {
                    pre_score -= 40;
                }
            }
            ranked_cards.push((pre_score, href));
        }
        ranked_cards.sort_by(|a, b| b.0.cmp(&a.0));

        static SUBTITLE_RE: OnceLock<Regex> = OnceLock::new();
        let sub_re = SUBTITLE_RE.get_or_init(|| {
            Regex::new(r#"(?s)class="full_header-subtitle"[^>]*>(.*?)</"#).unwrap()
        });
        static IFRAME_RE: OnceLock<Regex> = OnceLock::new();
        let iframe_re = IFRAME_RE.get_or_init(|| {
            Regex::new(r#"<iframe[^>]+src=["'](https?://(?:hdvbua\.pro|ashdi\.vip)[^"']+)["']"#)
                .unwrap()
        });

        let mut chosen_page: Option<(i32, String, String)> = None;
        for (pre_score, cand_url) in ranked_cards.into_iter().take(5) {
            let Ok(r) = self
                .http
                .get(&cand_url)
                .timeout(Duration::from_secs(4))
                .send()
                .await
            else {
                continue;
            };
            if !r.status().is_success() {
                continue;
            }
            let Ok(phtml) = r.text().await else { continue };
            let low = phtml.to_lowercase();
            let orig_sub = sub_re
                .captures(&phtml)
                .map(|c| strip_html_tags(&c[1]).to_lowercase())
                .unwrap_or_default();

            if !orig_sub.is_empty() {
                if orig_sub != target_norm && !orig_sub.contains(&target_norm) && !low.contains(&target_norm) {
                    continue;
                }
            } else if !low.contains(&target_norm) {
                continue;
            }

            let mut score = pre_score;
            if orig_sub == target_norm {
                score += 60;
            } else if orig_sub.contains(&target_norm) {
                score += 20;
            }
            if !target_year.is_empty() && low.contains(&format!("/year/{target_year}/")) {
                score += 45;
            } else if !target_year.is_empty() && low.contains(target_year) {
                score += 15;
            }
            if let Some(ifr) = iframe_re.captures(&phtml).map(|c| c[1].to_string()) {
                let is_series_url = ifr.contains("/embd/") || ifr.contains("/embed/");
                if media_type == "series" && is_series_url {
                    score += 35;
                } else if media_type == "series" && ifr.contains("/vid/") {
                    score -= 40;
                } else if media_type == "movie" && ifr.contains("/vid/") {
                    score += 20;
                }
                if chosen_page.as_ref().is_none_or(|(bs, _, _)| score > *bs) {
                    chosen_page = Some((score, ifr, phtml));
                }
                if score >= 140 {
                    break;
                }
            }
        }

        let Some((_, player_url, _page_html)) = chosen_page else {
            return Ok(Vec::new());
        };

        let player_html = self
            .http
            .get(&player_url)
            .header("Referer", format!("{ENEYIDA_ORIGIN}/"))
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .map_err(|e| e.to_string())?
            .text()
            .await
            .unwrap_or_default();

        let ref_origin = if player_url.contains("ashdi.vip") {
            "https://ashdi.vip/"
        } else {
            "https://hdvbua.pro/"
        };

        let mut pjs_subs = extract_playerjs_subtitles(&player_html);
        for sub in &mut pjs_subs {
            sub.proxy_url = Some(build_subtitle_proxy_url(
                self.proxy_port,
                &sub.url,
                Some(ref_origin),
            ));
        }

        let mut out = Vec::new();

        if media_type == "series" {
            if let Some(json_slice) = extract_playerjs_array(&player_html) {
                if let Ok(nodes) = serde_json::from_str::<Vec<HdvbNode>>(json_slice) {
                    let tracks = parse_hdvbua_series_nodes(&nodes, season, episode);
                    for (idx, (dub_title, m3u8)) in tracks.into_iter().enumerate() {
                        let (lang, kind, _) = classify_eneyida_track(&dub_title);
                        out.push(CinemaStreamOption {
                            id: format!("eneyida:{idx}:{dub_title}:{season}:{episode}"),
                            source_name: format!("Eneyida 1080p [{lang}]"),
                            label: format!("{dub_title} [{lang} · Прямой 1080p]"),
                            quality: "1080p".into(),
                            proxy_url: Some(build_stream_proxy_url(
                                self.proxy_port,
                                &m3u8,
                                Some(ref_origin),
                            )),
                            url: m3u8,
                            stream_kind: StreamKind::DirectVideo,
                            mime_type: "application/x-mpegURL".into(),
                            language: lang.into(),
                            kind: kind.into(),
                            uhd: false,
                            ad_free: true,
                            sandbox_strict: false,
                            subtitles: pjs_subs.clone(),
                        });
                    }
                }
            }
        } else {
            // Try PlayerJS multi-dub array on movies FIRST (e.g. Ukrainian + Russian + Original!)
            if let Some(json_slice) = extract_playerjs_array(&player_html) {
                if let Ok(nodes) = serde_json::from_str::<Vec<HdvbNode>>(json_slice) {
                    for (idx, node) in nodes.into_iter().enumerate() {
                        if let Some(m3u8) = node.file.filter(|u| u.contains(".m3u8")) {
                            let label_raw = if node.title.trim().is_empty() {
                                "Український дубляж".to_string()
                            } else {
                                node.title.trim().to_string()
                            };
                            let (lang, kind, _) = classify_eneyida_track(&label_raw);
                            out.push(CinemaStreamOption {
                                id: format!("eneyida:movie:{idx}"),
                                source_name: format!("Akari 1080p [{lang}]"),
                                label: format!("{label_raw} [{lang} · Прямой 1080p]"),
                                quality: "1080p".into(),
                                proxy_url: Some(build_stream_proxy_url(
                                    self.proxy_port,
                                    &m3u8,
                                    Some(ref_origin),
                                )),
                                url: m3u8,
                                stream_kind: StreamKind::DirectVideo,
                                mime_type: "application/x-mpegURL".into(),
                                language: lang.into(),
                                kind: kind.into(),
                                uhd: false,
                                ad_free: true,
                                sandbox_strict: false,
                                subtitles: pjs_subs.clone(),
                            });
                        }
                    }
                }
            }
            if out.is_empty() {
                static FILE_M3U8_RE: OnceLock<Regex> = OnceLock::new();
                let file_re = FILE_M3U8_RE.get_or_init(|| {
                    Regex::new(r#"file["']?\s*[:=]\s*["'](https?://[^"']+\.m3u8[^"']*)["']"#).unwrap()
                });
                static M3U8_RE: OnceLock<Regex> = OnceLock::new();
                let m3u8_re = M3U8_RE
                    .get_or_init(|| Regex::new(r#"https?://[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*"#).unwrap());
                let found = file_re
                    .captures(&player_html)
                    .map(|c| c[1].to_string())
                    .or_else(|| m3u8_re.find(&player_html).map(|m| m.as_str().to_string()));
                if let Some(m3u8) = found {
                    out.push(CinemaStreamOption {
                        id: "eneyida:movie:ua".into(),
                        source_name: "Akari 1080p [UA]".into(),
                        label: "Український дубляж [UA · Прямой 1080p]".into(),
                        quality: "1080p".into(),
                        proxy_url: Some(build_stream_proxy_url(
                            self.proxy_port,
                            &m3u8,
                            Some(ref_origin),
                        )),
                        url: m3u8,
                        stream_kind: StreamKind::DirectVideo,
                        mime_type: "application/x-mpegURL".into(),
                        language: "UA".into(),
                        kind: "dub".into(),
                        uhd: false,
                        ad_free: true,
                        sandbox_strict: false,
                        subtitles: pjs_subs,
                    });
                }
            }
        }

        Ok(out)
    }

    async fn fetch_stremio_addon_streams(
        &self,
        media_type: &str,
        imdb_id: &str,
        season: i32,
        episode: i32,
    ) -> Vec<CinemaStreamOption> {
        let mut options = Vec::new();
        let addons = self.addons.read().await.clone();
        let stremio_id = if media_type == "series" {
            format!("{imdb_id}:{season}:{episode}")
        } else {
            imdb_id.to_string()
        };

        for addon in addons.into_iter().filter(|a| a.enabled) {
            let base = addon
                .manifest_or_base_url
                .trim()
                .trim_end_matches("/manifest.json")
                .trim_end_matches('/');
            let stream_url = format!("{base}/stream/{media_type}/{stremio_id}.json");
            if let Ok(resp) = self
                .http
                .get(&stream_url)
                .timeout(Duration::from_secs(6))
                .send()
                .await
            {
                if let Ok(parsed) = resp.json::<StremioStreamsResp>().await {
                    for (idx, st) in parsed.streams.into_iter().enumerate().take(12) {
                        let Some(raw_url) = st.url.filter(|u| u.starts_with("http")) else {
                            continue;
                        };
                        let mime = if raw_url.contains(".m3u8") {
                            "application/x-mpegURL"
                        } else {
                            "video/mp4"
                        };
                        let lbl = st
                            .title
                            .or(st.name)
                            .unwrap_or_else(|| format!("{} #{}", addon.name, idx + 1));
                        let (lang, kind, _) = classify_cinema_track(&lbl);
                        options.push(CinemaStreamOption {
                            id: format!("addon:{}:{idx}", addon.id),
                            source_name: addon.name.clone(),
                            label: lbl,
                            quality: "HD".into(),
                            proxy_url: Some(build_stream_proxy_url(self.proxy_port, &raw_url, None)),
                            url: raw_url,
                            stream_kind: StreamKind::DirectVideo,
                            mime_type: mime.into(),
                            language: lang.into(),
                            kind: kind.into(),
                            uhd: false,
                            ad_free: true,
                            sandbox_strict: false,
                            subtitles: Vec::new(),
                        });
                    }
                }
            }
        }
        options
    }
}

fn current_year_utc() -> i32 {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(1_767_225_600);
    1970 + (secs / 31_557_600) as i32
}

fn is_season_title(title: &str) -> bool {
    let low = title.to_lowercase();
    (low.contains("сезон") || low.contains("season")) && extract_first_int(&low).is_some()
}

/// Parses BOTH HDVBUA PlayerJS JSON layouts:
/// 1. `Season -> Dub -> Episode` (e.g., Rick & Morty, Gravity Falls)
/// 2. `Dub -> Season -> Episode` (e.g., Arcane, Breaking Bad, The Boys)
/// 3. `Season -> Episode` (single-dub series)
fn parse_hdvbua_series_nodes(
    nodes: &[HdvbNode],
    target_season: i32,
    target_episode: i32,
) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for top in nodes {
        if is_season_title(&top.title) {
            // Layout A: Season -> Dub -> Episode  OR  Season -> Episode
            if extract_first_int(&top.title) != Some(target_season) {
                continue;
            }
            for child in top.folder.as_deref().unwrap_or(&[]) {
                if let Some(ref ep_nodes) = child.folder {
                    let dub_title = child.title.trim().to_string();
                    for ep in ep_nodes {
                        if extract_first_int(&ep.title) == Some(target_episode) {
                            if let Some(ref m3u8) = ep.file {
                                if m3u8.contains(".m3u8") {
                                    out.push((dub_title.clone(), m3u8.clone()));
                                }
                            }
                        }
                    }
                } else if extract_first_int(&child.title) == Some(target_episode) {
                    if let Some(ref m3u8) = child.file {
                        if m3u8.contains(".m3u8") {
                            out.push(("Українська озвучка".to_string(), m3u8.clone()));
                        }
                    }
                }
            }
        } else {
            // Layout B: Dub -> Season -> Episode
            let dub_title = if top.title.trim().is_empty() {
                "Українська озвучка".to_string()
            } else {
                top.title.trim().to_string()
            };
            for s_node in top.folder.as_deref().unwrap_or(&[]) {
                if is_season_title(&s_node.title) {
                    if extract_first_int(&s_node.title) != Some(target_season) {
                        continue;
                    }
                    for ep in s_node.folder.as_deref().unwrap_or(&[]) {
                        if extract_first_int(&ep.title) == Some(target_episode) {
                            if let Some(ref m3u8) = ep.file {
                                if m3u8.contains(".m3u8") {
                                    out.push((dub_title.clone(), m3u8.clone()));
                                }
                            }
                        }
                    }
                } else if target_season == 1 && extract_first_int(&s_node.title) == Some(target_episode) {
                    if let Some(ref m3u8) = s_node.file {
                        if m3u8.contains(".m3u8") {
                            out.push((dub_title.clone(), m3u8.clone()));
                        }
                    }
                }
            }
        }
    }
    out
}

fn classify_collaps_track(name: &str) -> (&'static str, &'static str, &'static str) {
    let low = name.to_lowercase();
    let is_ua = low.contains("укр")
        || low.contains("ukr")
        || low.contains("ledoyen")
        || low.contains("postmodern")
        || low.contains("ictv")
        || low.contains("1+1")
        || low.contains("новий канал")
        || low.contains("к1");
    let is_orig = low.contains("eng.orig")
        || low.contains("original")
        || low.contains("оригинал")
        || low.contains("оригінал")
        || low.contains("english");
    let is_kaz = low.contains("kaz");
    let is_sub = low.contains("субт") || low.contains("sub");

    if is_sub {
        return if is_ua {
            ("UA", "sub", "[Суб UA]")
        } else {
            ("RU", "sub", "[Суб RU]")
        };
    }
    if is_orig {
        return ("EN", "orig", "[Оригинал]");
    }
    if is_ua {
        return ("UA", "dub", "[UA]");
    }
    if is_kaz {
        return ("KK", "dub", "[KZ]");
    }
    ("RU", "dub", "[RU]")
}

fn extract_balanced_after(src: &str, marker: &str, open_ch: char, close_ch: char) -> Option<String> {
    let mut from = 0;
    while let Some(pos) = src[from..].find(marker) {
        let after = from + pos + marker.len();
        let rest = src[after..].trim_start();
        if rest.starts_with(open_ch) {
            let start_idx = src.len() - rest.len();
            let mut depth = 0i32;
            let mut in_str = false;
            let mut esc = false;
            for (rel_idx, ch) in src[start_idx..].char_indices() {
                if esc {
                    esc = false;
                    continue;
                }
                if in_str {
                    if ch == '\\' {
                        esc = true;
                    } else if ch == '"' {
                        in_str = false;
                    }
                    continue;
                }
                if ch == '"' {
                    in_str = true;
                } else if ch == open_ch {
                    depth += 1;
                } else if ch == close_ch {
                    depth -= 1;
                    if depth == 0 {
                        return Some(src[start_idx..start_idx + rel_idx + ch.len_utf8()].to_string());
                    }
                }
            }
        }
        from = after;
    }
    None
}

fn extract_collaps_media_info(
    html: &str,
    media_type: &str,
    season: i32,
    episode: i32,
) -> Option<(String, Vec<String>, Vec<CollapsCc>)> {
    let mp_pos = html.find("makePlayer(")?;
    let scope = &html[mp_pos..];

    if media_type == "series" {
        let seasons_json = extract_balanced_after(scope, "seasons:", '[', ']')?;
        let seasons: Vec<CollapsSeason> = serde_json::from_str(&seasons_json).ok()?;
        let s_obj = seasons.into_iter().find(|s| s.season == season)?;
        let ep_str = episode.to_string();
        let ep_obj = s_obj.episodes.into_iter().find(|e| e.episode == ep_str)?;
        let hls = ep_obj.hls.filter(|u| u.contains(".m3u8"))?;
        let names = ep_obj.audio.map(|a| a.names).unwrap_or_default();
        let cc = ep_obj.cc.unwrap_or_default();
        return Some((hls, names, cc));
    }

    static MOVIE_HLS_RE: OnceLock<Regex> = OnceLock::new();
    let hls_re = MOVIE_HLS_RE.get_or_init(|| {
        Regex::new(r#"hls:\s*"(https?://[^"]+\.m3u8[^"]*)""#).unwrap()
    });
    let hls = hls_re
        .captures(scope)
        .map(|c| c[1].replace("\\/", "/"))?;
    let names = extract_balanced_after(scope, "audio:", '{', '}')
        .and_then(|j| serde_json::from_str::<CollapsAudio>(&j).ok())
        .map(|a| a.names)
        .unwrap_or_default();
    let cc = extract_balanced_after(scope, "cc:", '[', ']')
        .and_then(|j| serde_json::from_str::<Vec<CollapsCc>>(&j).ok())
        .unwrap_or_default();
    Some((hls, names, cc))
}

fn detect_m3u8_quality_label(master: &str) -> &'static str {
    static RES_RE: OnceLock<Regex> = OnceLock::new();
    let re = RES_RE.get_or_init(|| Regex::new(r"RESOLUTION=\d+x(\d+)").unwrap());
    let max_h = re
        .captures_iter(master)
        .filter_map(|c| c[1].parse::<u32>().ok())
        .max()
        .unwrap_or(0);
    if max_h >= 1900 {
        "4K"
    } else if max_h >= 1000 {
        "1080p"
    } else if max_h >= 700 {
        "720p"
    } else {
        "HD"
    }
}

fn replace_m3u8_attr(line: &str, key: &str, value: &str, quoted: bool) -> String {
    let prefix = if quoted {
        format!("{key}=\"")
    } else {
        format!("{key}=")
    };
    let Some(idx) = line.find(&prefix) else {
        return line.to_string();
    };
    let val_start = idx + prefix.len();
    let rest = &line[val_start..];
    let val_end_rel = if quoted {
        rest.find('"').unwrap_or(rest.len())
    } else {
        rest.find(',').unwrap_or(rest.len())
    };
    let after = &rest[val_end_rel..];
    if quoted {
        format!("{}{prefix}{value}{after}", &line[..idx])
    } else {
        format!("{}{prefix}{value}{after}", &line[..idx])
    }
}

/// Rewrites a Collaps `master.m3u8` for a single chosen default voiceover:
/// - Drops duplicate `failover-audio-0` groups & stream-inf pairs so `hls.js` shows clean unique tracks/qualities
/// - Renames `NAME="..."` on each `audio0` track to the real studio name (`LostFilm`, `Сыендук`, `LeDoyen (укр)`, ...)
/// - Marks `chosen_idx` as `DEFAULT=YES,AUTOSELECT=YES` and all others as `NO`
/// - Rewrites every audio & video playlist URI through Akari's local proxy with `Referer: https://api.embess.ws/`
fn render_collaps_voice_playlist(
    master_text: &str,
    master_url: &str,
    voice_names: &[String],
    chosen_idx: Option<usize>,
    port: u16,
    referer: &str,
) -> String {
    let base_no_query = master_url.split('?').next().unwrap_or(master_url);
    let base_prefix = base_no_query
        .rsplit_once('/')
        .map(|(d, _)| format!("{d}/"))
        .unwrap_or_else(|| base_no_query.to_string());
    let origin = master_url
        .find("://")
        .map(|s| {
            let after = &master_url[s + 3..];
            let end = after.find('/').unwrap_or(after.len());
            &master_url[..s + 3 + end]
        })
        .unwrap_or("");

    let resolve = |raw: &str| -> String {
        if raw.starts_with("http://") || raw.starts_with("https://") {
            raw.to_string()
        } else if raw.starts_with("//") {
            format!("https:{raw}")
        } else if raw.starts_with('/') {
            format!("{origin}{raw}")
        } else {
            format!("{base_prefix}{}", raw.strip_prefix("./").unwrap_or(raw))
        }
    };

    let mut out = String::with_capacity(master_text.len() + 512);
    let mut audio_idx = 0usize;
    let mut skip_next_uri = false;

    for raw_line in master_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if skip_next_uri && !line.starts_with('#') {
            skip_next_uri = false;
            continue;
        }
        if line.starts_with("#EXT-X-MEDIA:") && line.contains("TYPE=AUDIO") {
            if !line.contains("GROUP-ID=\"audio0\"") {
                continue;
            }
            let this_idx = audio_idx;
            audio_idx += 1;
            let raw_name = voice_names
                .get(this_idx)
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            if raw_name.is_some_and(|n| n.eq_ignore_ascii_case("delete"))
                && chosen_idx != Some(this_idx)
            {
                continue;
            }
            let mut updated = line.to_string();
            if let Some(nm) = raw_name {
                let safe_nm = nm.replace('"', "'");
                updated = replace_m3u8_attr(&updated, "NAME", &safe_nm, true);
            }
            let is_def = chosen_idx.map(|c| c == this_idx).unwrap_or(this_idx == 0);
            updated = replace_m3u8_attr(&updated, "DEFAULT", if is_def { "YES" } else { "NO" }, false);
            updated =
                replace_m3u8_attr(&updated, "AUTOSELECT", if is_def { "YES" } else { "NO" }, false);
            if let Some(uri_pos) = updated.find("URI=\"") {
                let start = uri_pos + 5;
                if let Some(end_rel) = updated[start..].find('"') {
                    let abs = resolve(&updated[start..start + end_rel]);
                    let proxied = build_stream_proxy_url(port, &abs, Some(referer));
                    updated = format!(
                        "{}URI=\"{}\"{}",
                        &updated[..uri_pos],
                        proxied,
                        &updated[start + end_rel + 1..]
                    );
                }
            }
            out.push_str(&updated);
            out.push('\n');
            continue;
        }
        if line.starts_with("#EXT-X-STREAM-INF:") {
            if line.contains("AUDIO=\"failover-audio-") {
                skip_next_uri = true;
                continue;
            }
            out.push_str(line);
            out.push('\n');
            continue;
        }
        if !line.starts_with('#') {
            let abs = resolve(line);
            out.push_str(&build_stream_proxy_url(port, &abs, Some(referer)));
            out.push('\n');
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn normalize_kind(kind: &str) -> &'static str {
    match kind {
        "movie" => "movie",
        "series" => "series",
        _ => "all",
    }
}

fn has_cyrillic(s: &str) -> bool {
    s.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c))
}

fn strip_paren_suffix(s: &str) -> String {
    if let Some(idx) = s.rfind('(') {
        let trimmed = s[..idx].trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    s.trim().to_string()
}

fn classify_cinema_track(name: &str) -> (&'static str, &'static str, &'static str) {
    let low = name.to_lowercase();
    let is_ua = low.contains("укр") || low.contains("[ua]") || low.contains("цікава");
    let is_sub = low.contains("субтитр") || low.contains("sub");
    let is_orig = low.contains("оригинал")
        || low.contains("оригінал")
        || low.contains("original")
        || low.contains("english")
        || low.contains("англ");

    if is_sub {
        return if is_ua {
            ("UA", "sub", "[Суб UA]")
        } else {
            ("RU", "sub", "[Суб RU]")
        };
    }
    if is_orig {
        return ("EN", "orig", "[Оригинал]");
    }
    if is_ua {
        return ("UA", "dub", "[UA]");
    }
    ("RU", "dub", "[RU]")
}

fn classify_eneyida_track(name: &str) -> (&'static str, &'static str, &'static str) {
    let low = name.to_lowercase();
    let is_sub = low.contains("субтитр") || low.contains("sub");
    let is_orig = low.contains("оригінал")
        || low.contains("оригинал")
        || low.contains("original")
        || low.contains("english");
    if is_sub {
        return ("UA", "sub", "[Суб UA]");
    }
    if is_orig {
        return ("EN", "orig", "[Оригинал]");
    }
    if is_russian_dub_label(name) {
        return ("RU", "dub", "[RU]");
    }
    ("UA", "dub", "[UA]")
}

fn is_russian_dub_label(name: &str) -> bool {
    let low = name.to_lowercase();
    low.contains("рус")
        || low.contains("ru]")
        || low.contains("red head")
        || low.contains("кубик")
        || low.contains("lostfilm")
        || low.contains("дубляж")
}

fn is_tvmaze_animation(s: &TvMazeShow) -> bool {
    if s.show_type
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("animation"))
    {
        return true;
    }
    s.genres
        .as_ref()
        .is_some_and(|gs| gs.iter().any(|g| g.eq_ignore_ascii_case("animation") || g.eq_ignore_ascii_case("anime")))
}

fn split_csv(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .take(12)
        .collect()
}

fn strip_html_tags(raw: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    re.replace_all(raw, "").trim().to_string()
}

fn interleave_vecs<T>(a: Vec<T>, b: Vec<T>) -> Vec<T> {
    let mut ia = a.into_iter();
    let mut ib = b.into_iter();
    let mut out = Vec::new();
    loop {
        match (ia.next(), ib.next()) {
            (Some(x), Some(y)) => {
                out.push(x);
                out.push(y);
            }
            (Some(x), None) => out.push(x),
            (None, Some(y)) => out.push(y),
            (None, None) => break,
        }
    }
    out
}

fn map_cm_summary(m: CmMetaItem, media_type: &str) -> CinemaSummary {
    CinemaSummary {
        id: m.id,
        kind: media_type.into(),
        name: m.name,
        poster: m.poster,
        background: m.background,
        imdb_rating: m.imdb_rating.filter(|s| !s.is_empty()),
        release_info: m.release_info.or(m.year),
        genres: m.genres.unwrap_or_default(),
        description: m.description,
        original_name: None,
        kp_rating: None,
        last_season: None,
        country: None,
        source: Some("Cinemeta".into()),
    }
}

fn map_tvmaze_show(s: TvMazeShow) -> Option<CinemaSummary> {
    let imdb = s.externals.and_then(|e| e.imdb).filter(|id| id.starts_with("tt"))?;
    let poster = s
        .image
        .and_then(|im| im.medium.or(im.original))
        .or_else(|| Some(format!("https://images.metahub.space/poster/medium/{imdb}/img")));
    let rating = s.rating.and_then(|r| r.average).filter(|&v| v > 0.0).map(|v| format!("{v:.1}"));
    let year = s
        .premiered
        .as_deref()
        .and_then(|d| d.get(..4))
        .map(String::from);
    Some(CinemaSummary {
        id: imdb,
        kind: "series".into(),
        name: s.name,
        poster,
        background: None,
        imdb_rating: rating,
        release_info: year,
        genres: s.genres.unwrap_or_default().into_iter().take(4).collect(),
        description: s.summary.map(|st| strip_html_tags(&st)),
        original_name: None,
        kp_rating: None,
        last_season: None,
        country: None,
        source: Some("TVMaze".into()),
    })
}

/// Safely extracts balanced JSON array after `file: '` in PlayerJS HTML (handles `}]` inside strings).
fn extract_playerjs_array(html: &str) -> Option<&str> {
    let marker = "file:";
    let mut search_from = 0;
    while let Some(pos) = html[search_from..].find(marker) {
        let after = search_from + pos + marker.len();
        let rest = html[after..].trim_start();
        if let Some(arr_start_rel) = rest.strip_prefix('\'') {
            if arr_start_rel.starts_with('[') {
                let start_idx = html.len() - arr_start_rel.len();
                let bytes = html.as_bytes();
                let mut depth = 0i32;
                let mut in_str = false;
                let mut esc = false;
                for (i, &b) in bytes[start_idx..].iter().enumerate() {
                    if esc {
                        esc = false;
                        continue;
                    }
                    if in_str {
                        if b == b'\\' {
                            esc = true;
                        } else if b == b'"' {
                            in_str = false;
                        }
                        continue;
                    }
                    match b {
                        b'"' => in_str = true,
                        b'[' => depth += 1,
                        b']' => {
                            depth -= 1;
                            if depth == 0 {
                                return Some(&html[start_idx..=start_idx + i]);
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        search_from = after;
    }
    None
}

fn extract_english_name(display: &str) -> String {
    if let (Some(open), Some(close)) = (display.rfind('('), display.rfind(')')) {
        if close > open + 2 {
            let inner = display[open + 1..close].trim();
            if inner.chars().any(|c| c.is_ascii_alphabetic()) {
                return inner.to_string();
            }
        }
    }
    display.trim().to_string()
}

fn extract_first_int(s: &str) -> Option<i32> {
    let digits: String = s
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse::<i32>().ok()
}

// --- HDVBUA / Eneyida DTO ---
#[derive(Deserialize)]
struct HdvbNode {
    #[serde(default)]
    title: String,
    file: Option<String>,
    folder: Option<Vec<HdvbNode>>,
}

// --- Alloha DTOs ---
#[derive(Deserialize)]
struct AllohaListResp {
    #[serde(default)]
    data: Vec<AllohaListItem>,
    next_page: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct AllohaListItem {
    name: String,
    original_name: Option<String>,
    year: Option<i32>,
    category: Option<String>,
    id_imdb: Option<String>,
    poster: Option<String>,
    genre: Option<String>,
    description: Option<String>,
    country: Option<String>,
    last_season: Option<i32>,
    rating_kp: Option<f32>,
    rating_imdb: Option<f32>,
}

#[derive(Deserialize)]
struct AllohaDetailResp {
    data: Option<AllohaItemDetail>,
}

#[derive(Clone, Deserialize)]
struct AllohaItemDetail {
    name: String,
    original_name: Option<String>,
    year: Option<i32>,
    id_tmdb: Option<i64>,
    poster: Option<String>,
    description: Option<String>,
    genre: Option<String>,
    actors: Option<String>,
    directors: Option<String>,
    country: Option<String>,
    time: Option<String>,
    iframe_trailer: Option<String>,
    last_season: Option<i32>,
    age_restrictions: Option<i32>,
    rating_mpaa: Option<String>,
    rating_kp: Option<f32>,
    rating_imdb: Option<f32>,
    translation_iframe: Option<HashMap<String, AllohaMovieTr>>,
    seasons: Option<HashMap<String, AllohaSeason>>,
}

#[derive(Clone, Deserialize)]
struct AllohaMovieTr {
    name: Option<String>,
    iframe: Option<String>,
    quality: Option<String>,
    uhd: Option<bool>,
    adv: Option<bool>,
}

#[derive(Clone, Deserialize)]
struct AllohaSeason {
    episodes: Option<HashMap<String, AllohaEpisode>>,
}

#[derive(Clone, Deserialize)]
struct AllohaEpisode {
    translation: Option<HashMap<String, AllohaEpTr>>,
}

#[derive(Clone, Deserialize)]
struct AllohaEpTr {
    translation: Option<String>,
    quality: Option<String>,
    iframe: Option<String>,
    uhd: Option<bool>,
    adv: Option<bool>,
}

#[derive(Deserialize)]
struct OpenSubtitlesResp {
    #[serde(default)]
    subtitles: Vec<OpenSubtitleEntry>,
}

#[derive(Deserialize)]
struct OpenSubtitleEntry {
    #[serde(default)]
    id: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    lang: String,
}

// --- Cinemeta DTOs ---
#[derive(Deserialize)]
struct CmCatalogResp {
    #[serde(default)]
    metas: Vec<CmMetaItem>,
}

#[derive(Deserialize)]
struct CmMetaResp {
    meta: CmMetaItem,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CmMetaItem {
    id: String,
    name: String,
    poster: Option<String>,
    background: Option<String>,
    imdb_rating: Option<String>,
    release_info: Option<String>,
    year: Option<String>,
    genres: Option<Vec<String>>,
    description: Option<String>,
    runtime: Option<String>,
    cast: Option<Vec<String>>,
    director: Option<Vec<String>>,
    trailers: Option<Vec<CmTrailer>>,
    videos: Option<Vec<CmVideo>>,
}

#[derive(Deserialize)]
struct CmTrailer {
    source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CmVideo {
    id: String,
    season: Option<i32>,
    episode: Option<i32>,
    number: Option<i32>,
    name: Option<String>,
    title: Option<String>,
    overview: Option<String>,
    description: Option<String>,
    thumbnail: Option<String>,
    released: Option<String>,
    first_aired: Option<String>,
}

// --- IMDb Suggest v3 DTOs ---
#[derive(Deserialize)]
struct ImdbSuggestResp {
    #[serde(default)]
    d: Vec<ImdbSuggestItem>,
}

#[derive(Deserialize)]
struct ImdbSuggestItem {
    id: String,
    l: String,
    q: Option<String>,
    qid: Option<String>,
    y: Option<i32>,
    s: Option<String>,
    i: Option<ImdbSuggestImage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImdbSuggestImage {
    image_url: String,
}

// --- TVMaze DTOs ---
#[derive(Deserialize)]
struct TvMazeSearchHit {
    show: TvMazeShow,
}

#[derive(Deserialize)]
struct TvMazeShow {
    id: i64,
    name: String,
    #[serde(rename = "type")]
    show_type: Option<String>,
    genres: Option<Vec<String>>,
    premiered: Option<String>,
    summary: Option<String>,
    rating: Option<TvMazeRating>,
    image: Option<TvMazeImage>,
    externals: Option<TvMazeExternals>,
}

#[derive(Deserialize)]
struct TvMazeRating {
    average: Option<f32>,
}

#[derive(Deserialize)]
struct TvMazeImage {
    medium: Option<String>,
    original: Option<String>,
}

#[derive(Deserialize)]
struct TvMazeExternals {
    imdb: Option<String>,
}

#[derive(Deserialize)]
struct TvMazeEpisode {
    season: Option<i32>,
    number: Option<i32>,
    name: Option<String>,
    summary: Option<String>,
    airdate: Option<String>,
    image: Option<TvMazeImage>,
}

#[derive(Deserialize)]
struct StremioStreamsResp {
    #[serde(default)]
    streams: Vec<StremioStreamEntry>,
}

#[derive(Deserialize)]
struct StremioStreamEntry {
    name: Option<String>,
    title: Option<String>,
    url: Option<String>,
}

// --- Collaps DTOs ---
#[derive(Deserialize)]
struct CollapsSeason {
    season: i32,
    #[serde(default)]
    episodes: Vec<CollapsEpisode>,
}

#[derive(Deserialize)]
struct CollapsEpisode {
    #[serde(default)]
    episode: String,
    hls: Option<String>,
    audio: Option<CollapsAudio>,
    cc: Option<Vec<CollapsCc>>,
}

#[derive(Deserialize)]
struct CollapsAudio {
    #[serde(default)]
    names: Vec<String>,
}

#[derive(Deserialize)]
struct CollapsCc {
    url: Option<String>,
    name: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_both_hdvbua_series_layouts() {
        // Layout A: Season -> Dub -> Episode (Rick & Morty, Gravity Falls)
        let layout_a = r#"[
            {"title":"1 сезон","folder":[
                {"title":"Струґачка","folder":[
                    {"title":"1 серія","file":"https://cdn.example/rm_s1e1.m3u8"}
                ]}
            ]}
        ]"#;
        let nodes_a: Vec<HdvbNode> = serde_json::from_str(layout_a).unwrap();
        assert_eq!(
            parse_hdvbua_series_nodes(&nodes_a, 1, 1),
            vec![("Струґачка".into(), "https://cdn.example/rm_s1e1.m3u8".into())]
        );

        // Layout B: Dub -> Season -> Episode (Arcane, Breaking Bad)
        let layout_b = r#"[
            {"title":"Clan Kaizoku","folder":[
                {"title":"1 сезон","folder":[
                    {"title":"1 серія","file":"https://cdn.example/arc_s1e1.m3u8"}
                ]}
            ]},
            {"title":"AMC","folder":[
                {"title":"1 сезон","folder":[
                    {"title":"1 серія","file":"https://cdn.example/amc_s1e1.m3u8"}
                ]}
            ]}
        ]"#;
        let nodes_b: Vec<HdvbNode> = serde_json::from_str(layout_b).unwrap();
        assert_eq!(
            parse_hdvbua_series_nodes(&nodes_b, 1, 1),
            vec![
                ("Clan Kaizoku".into(), "https://cdn.example/arc_s1e1.m3u8".into()),
                ("AMC".into(), "https://cdn.example/amc_s1e1.m3u8".into()),
            ]
        );
    }

    #[test]
    fn renders_collaps_voice_playlist_cleanly() {
        let master = "\
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio0\",NAME=\"rus0\",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE=\"ru\",URI=\"https://cdn.interkh.com/a1.m3u8\"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio0\",NAME=\"ukr1\",DEFAULT=NO,AUTOSELECT=NO,LANGUAGE=\"uk\",URI=\"https://cdn.interkh.com/a2.m3u8\"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio0\",NAME=\"eng2\",DEFAULT=NO,AUTOSELECT=NO,LANGUAGE=\"en\",URI=\"https://cdn.interkh.com/a3.m3u8\"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"failover-audio-0\",NAME=\"rus0\",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE=\"ru\",URI=\"https://fb.interkh.com/a1.m3u8\"
#EXT-X-STREAM-INF:BANDWIDTH=1700000,RESOLUTION=1280x720,AUDIO=\"audio0\"
https://cdn.interkh.com/v1.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1700000,RESOLUTION=1280x720,AUDIO=\"failover-audio-0\"
https://fb.interkh.com/v1.m3u8
";
        let names = vec!["Сыендук".into(), "LeDoyen (укр)".into(), "delete".into()];
        let out = render_collaps_voice_playlist(
            master,
            "https://cdn.interkh.com/master.m3u8",
            &names,
            Some(1),
            45678,
            COLLAPS_REFERER,
        );
        assert!(!out.contains("failover-audio-0"));
        assert!(!out.contains("fb.interkh.com"));
        assert!(!out.contains("NAME=\"delete\""));
        assert!(out.contains("NAME=\"Сыендук\",DEFAULT=NO,AUTOSELECT=NO"));
        assert!(out.contains("NAME=\"LeDoyen (укр)\",DEFAULT=YES,AUTOSELECT=YES"));
        assert!(out.contains("http://127.0.0.1:45678/stream.m3u8?url="));
        assert_eq!(detect_m3u8_quality_label(master), "720p");
    }

    #[tokio::test]
    #[ignore]
    async fn live_verify_cartoons_and_series() {
        let dns = crate::dns::AkariDnsResolver::new();
        let http = Client::builder()
            .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .dns_resolver(dns.clone())
            .build()
            .unwrap();
        let port = crate::proxy::start_local_proxy(http.clone(), dns).await.unwrap();
        let tmp = std::env::temp_dir().join(format!("akari_live_cinema_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&tmp);
        let cache = Arc::new(SqliteCache::open(&tmp.join("cache.db")).unwrap());
        let svc = CinemaService::new(http.clone(), cache, port, tmp.join("addons.json"));

        let cat = svc
            .get_catalog_filtered(&CinemaCatalogFilter {
                kind: "all".into(),
                category: Some("cartoons".into()),
                search: None,
                genre: None,
                year: None,
                sort: "popular".into(),
                page: 1,
                per_page: 50,
                offline_mode: false,
            })
            .await
            .unwrap();
        println!(
            "CARTOONS BROWSE p1: {} items, sources={:?}, top5={:?}",
            cat.items.len(),
            cat.sources,
            cat.items.iter().take(5).map(|x| format!("{}({})", x.name, x.release_info.as_deref().unwrap_or("?"))).collect::<Vec<_>>()
        );
        assert!(cat.items.len() >= 15, "Cartoons browse should return >=15 items");

        let cat_search = svc
            .get_catalog_filtered(&CinemaCatalogFilter {
                kind: "all".into(),
                category: Some("cartoons".into()),
                search: Some("Рик и Морти".into()),
                genre: None,
                year: None,
                sort: "popular".into(),
                page: 1,
                per_page: 50,
                offline_mode: false,
            })
            .await
            .unwrap();
        println!(
            "CARTOONS SEARCH 'Рик и Морти': {} items, first={:?}",
            cat_search.items.len(),
            cat_search.items.first().map(|x| (&x.id, &x.name))
        );
        assert!(!cat_search.items.is_empty(), "Cartoons search should find Rick & Morty");

        let cases = [
            ("Breaking Bad", "series", "tt0903747", Some(1), Some(1)),
            ("The Boys", "series", "tt1190634", Some(1), Some(1)),
            ("Peaky Blinders", "series", "tt2442560", Some(1), Some(1)),
            ("Rick & Morty", "series", "tt2861424", Some(1), Some(1)),
            ("Arcane", "series", "tt11126994", Some(1), Some(1)),
            ("Gravity Falls", "series", "tt1865718", Some(1), Some(1)),
            ("Adventure Time", "series", "tt1305826", Some(1), Some(1)),
            ("Shrek", "movie", "tt0126029", None, None),
            ("Puss in Boots 2", "movie", "tt3915174", None, None),
            ("Matrix", "movie", "tt0133093", None, None),
        ];

        let mut failures = Vec::new();
        for (title, kind, imdb, s, e) in cases {
            let _ = svc.get_detail(kind, imdb, false).await;
            let streams = svc.get_streams(kind, imdb, s, e).await.unwrap();
            let collaps_cnt = streams.iter().filter(|x| x.id.starts_with("collaps:")).count();
            let eneyida_cnt = streams.iter().filter(|x| x.id.starts_with("eneyida:")).count();
            let alloha_cnt = streams.iter().filter(|x| x.id.starts_with("alloha:")).count();
            let max_subs = streams.iter().map(|x| x.subtitles.len()).max().unwrap_or(0);
            let ua_cnt = streams.iter().filter(|x| x.language == "UA").count();

            // Verify first Collaps direct master -> video playlist -> first TS segment through LOCAL PROXY!
            let mut seg_status = "SKIP".to_string();
            if let Some(first_c) = streams.iter().find(|x| x.id.starts_with("collaps:") && x.proxy_url.is_some()) {
                let murl = first_c.proxy_url.as_ref().unwrap();
                let mb = http.get(murl).send().await.unwrap().text().await.unwrap();
                let vline = mb.lines().find(|l| l.starts_with("http://127.0.0.1:")).unwrap_or("");
                if !vline.is_empty() {
                    let vb_resp = http.get(vline).send().await.unwrap();
                    let vb_st = vb_resp.status().as_u16();
                    let vb = vb_resp.text().await.unwrap();
                    let sline = vb.lines().find(|l| l.starts_with("http://127.0.0.1:")).unwrap_or("");
                    if !sline.is_empty() {
                        let sr = http.get(sline).header("Range", "bytes=0-1023").send().await.unwrap();
                        let sst = sr.status().as_u16();
                        let sbytes = sr.bytes().await.unwrap_or_default();
                        let sync = sbytes.first() == Some(&0x47);
                        seg_status = format!("v={vb_st} seg={sst} bytes={} sync={sync}", sbytes.len());
                        if sst >= 400 || !sync {
                            failures.push(format!("{title} collaps seg failed: {seg_status}"));
                        }
                    } else {
                        seg_status = format!("v={vb_st} NO_SEG");
                        failures.push(format!("{title} collaps no seg"));
                    }
                } else {
                    seg_status = "NO_VIDEO_URI".into();
                    failures.push(format!("{title} collaps no video uri"));
                }
            }

            // Also verify first Eneyida direct HLS playlist through LOCAL PROXY!
            let mut en_status = "NONE".to_string();
            if let Some(first_e) = streams.iter().find(|x| x.id.starts_with("eneyida:") && x.proxy_url.is_some()) {
                let eurl = first_e.proxy_url.as_ref().unwrap();
                let er = http.get(eurl).send().await.unwrap();
                let est = er.status().as_u16();
                let eb = er.text().await.unwrap_or_default();
                en_status = format!("HTTP {est} extm3u={}", eb.contains("#EXTM3U"));
            }

            println!(
                "TITLE {title:16}: total={:2} collaps={:2} eneyida={:2} alloha={:2} ua={:2} subs={:2} | C:[{seg_status}] | E:[{en_status}]",
                streams.len(), collaps_cnt, eneyida_cnt, alloha_cnt, ua_cnt, max_subs
            );
            if collaps_cnt == 0 {
                failures.push(format!("{title}: 0 Collaps direct HLS streams!"));
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
        assert!(failures.is_empty(), "Live verification failures: {failures:?}");
    }
}
