use crate::cache::{SqliteCache, DEFAULT_TTL_SECS};
use crate::models::{
    CinemaAddonConfig, CinemaAddonsFile, CinemaCatalogFilter, CinemaCatalogResponse,
    CinemaDetail, CinemaEpisode, CinemaStreamOption, CinemaSuggestion, CinemaSummary, StreamKind,
};
use crate::proxy::build_stream_proxy_url;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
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
        }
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

    /// Instant zero-key autocomplete for Movies & Series (IMDb Suggest v3 + Alloha RU/UA).
    /// Handles Cyrillic ("во все тяжкие", "дюна", "интерстеллар") AND Latin queries.
    pub async fn search_suggestions(
        &self,
        query: &str,
        kind: &str,
        offline_mode: bool,
    ) -> Result<Vec<CinemaSuggestion>, String> {
        let q = query.trim();
        if q.chars().count() < 2 {
            return Ok(Vec::new());
        }
        let norm_kind = normalize_kind(kind);
        let q_low = q.to_lowercase();
        let cache_key = SqliteCache::make_key("cinema_suggest_v1", &(norm_kind, &q_low)).ok();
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

        let (alloha_res, imdb_res) = tokio::join!(
            self.fetch_alloha_catalog(norm_kind, q, None, "views", 1),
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

        let cache_key =
            SqliteCache::make_key("cinema_cat_v4", &(norm_kind, &q_low, g, year, sort, page)).ok();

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
            let (alloha_res, imdb_res, cm_movie_res, cm_series_res, tvmaze_res) = tokio::join!(
                self.fetch_alloha_catalog(norm_kind, q, year, sort, page),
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
                        self.fetch_tvmaze_search(q).await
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
            let (cm_m_res, cm_s_res, alloha_m_res, alloha_s_res, tvmaze_res) = tokio::join!(
                async {
                    if norm_kind == "all" || norm_kind == "movie" {
                        self.fetch_cinemeta_browse("movie", g, year, sort, cm_skip)
                            .await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
                async {
                    if norm_kind == "all" || norm_kind == "series" {
                        self.fetch_cinemeta_browse("series", g, year, sort, cm_skip)
                            .await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
                async {
                    if g.is_empty() && (norm_kind == "all" || norm_kind == "movie") {
                        self.fetch_alloha_catalog("movie", "", year, sort, page)
                            .await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
                async {
                    if g.is_empty() && (norm_kind == "all" || norm_kind == "series") {
                        self.fetch_alloha_catalog("series", "", year, sort, page)
                            .await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
                async {
                    // Enrich deep series browsing with TVMaze (240 shows/page, tens of thousands!)
                    if g.is_empty() && year.is_none() && sort == "popular" && norm_kind == "series"
                    {
                        self.fetch_tvmaze_browse(page).await
                    } else {
                        Ok((Vec::new(), false))
                    }
                },
            );

            let (cm_m, cm_m_more) = cm_m_res.unwrap_or_default();
            let (cm_s, cm_s_more) = cm_s_res.unwrap_or_default();
            let (al_m, al_m_more) = alloha_m_res.unwrap_or_default();
            let (al_s, al_s_more) = alloha_s_res.unwrap_or_default();
            let (tv_s, tv_more) = tvmaze_res.unwrap_or_default();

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
    ) -> Result<(Vec<CinemaSummary>, bool), String> {
        let order_param = match sort {
            "year" => "year",
            "views" => "views",
            _ => "rating_imdb",
        };
        let url = if !q.is_empty() {
            let mut u = format!(
                "{ALLOHA_API}/?token={ALLOHA_TOKEN}&list&name={}&page={page}",
                urlencoding::encode(q)
            );
            if let Some(y) = year {
                u.push_str(&format!("&year={y}"));
            }
            u
        } else {
            let list_param = if media_type == "movie" {
                "movie"
            } else {
                "serial"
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
            let item_kind = if cat_low.contains("сериал") {
                "series"
            } else if cat_low.contains("фильм") {
                "movie"
            } else if media_type == "movie" {
                "movie"
            } else {
                "series"
            };
            // Skip pure anime duplicates in browse mode if not searching
            if q.is_empty() && cat_low.contains("аниме") {
                continue;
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
        let items: Vec<CinemaSummary> = parsed
            .metas
            .into_iter()
            .filter(|m| m.poster.is_some() && m.id.starts_with("tt"))
            .map(|m| map_cm_summary(m, media_type))
            .collect();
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

    async fn fetch_tvmaze_search(&self, q: &str) -> Result<Vec<CinemaSummary>, String> {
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
            .filter_map(|h| map_tvmaze_show(h.show))
            .collect())
    }

    async fn fetch_tvmaze_browse(&self, page: i32) -> Result<(Vec<CinemaSummary>, bool), String> {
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
        let alloha_url = format!("{ALLOHA_API}/?token={ALLOHA_TOKEN}&imdb={imdb_id}");

        let (cm_res, alloha_res) = tokio::join!(
            self.http.get(&cm_url).timeout(Duration::from_secs(9)).send(),
            self.http.get(&alloha_url).timeout(Duration::from_secs(7)).send(),
        );

        let alloha_data: Option<AllohaItemDetail> = match alloha_res {
            Ok(r) if r.status().is_success() => r
                .json::<AllohaDetailResp>()
                .await
                .ok()
                .and_then(|p| p.data),
            _ => None,
        };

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
    /// 1. Eneyida / HDVBUA Direct 1080p HLS `.m3u8`
    /// 2. Alloha Multi-Voiceover RU/UA
    /// 3. User Stremio Addons
    /// 4. VidSrc HD & MultiEmbed HD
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

        let (eneyida_res, alloha_res, addon_res) = tokio::join!(
            async {
                tokio::time::timeout(
                    Duration::from_secs(4),
                    self.fetch_eneyida_hls_streams(media_type, hint.as_ref(), s_num, e_num),
                )
                .await
                .unwrap_or(Ok(Vec::new()))
            },
            self.fetch_alloha_streams(media_type, imdb_id, s_num, e_num),
            self.fetch_stremio_addon_streams(media_type, imdb_id, s_num, e_num),
        );

        let mut options = Vec::new();
        if let Ok(mut direct_ua) = eneyida_res {
            options.append(&mut direct_ua);
        }
        if let Ok(mut alloha_dubs) = alloha_res {
            options.append(&mut alloha_dubs);
        }
        options.extend(addon_res);

        let vidsrc_url = if media_type == "series" {
            format!("https://vidsrc.sh/embed/tv?imdb={imdb_id}&season={s_num}&episode={e_num}")
        } else {
            format!("https://vidsrc.sh/embed/movie?imdb={imdb_id}")
        };
        options.push(CinemaStreamOption {
            id: "builtin:vidsrc".into(),
            source_name: "VidSrc".into(),
            label: "Original + Субтитры (VidSrc HD)".into(),
            quality: "1080p".into(),
            url: vidsrc_url,
            proxy_url: None,
            stream_kind: StreamKind::EmbedIframe,
            mime_type: "text/html".into(),
        });

        let multi_url = if media_type == "series" {
            format!("https://multiembed.mov/?video_id={imdb_id}&s={s_num}&e={e_num}")
        } else {
            format!("https://multiembed.mov/?video_id={imdb_id}")
        };
        options.push(CinemaStreamOption {
            id: "builtin:multiembed".into(),
            source_name: "MultiEmbed".into(),
            label: "Original HD (MultiEmbed)".into(),
            quality: "1080p".into(),
            url: multi_url,
            proxy_url: None,
            stream_kind: StreamKind::EmbedIframe,
            mime_type: "text/html".into(),
        });

        Ok(options)
    }

    async fn fetch_alloha_streams(
        &self,
        media_type: &str,
        imdb_id: &str,
        season: i32,
        episode: i32,
    ) -> Result<Vec<CinemaStreamOption>, String> {
        let url = format!("{ALLOHA_API}/?token={ALLOHA_TOKEN}&imdb={imdb_id}");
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

        let parsed: AllohaDetailResp = resp.json().await.map_err(|e| e.to_string())?;
        let Some(data) = parsed.data else {
            return Ok(Vec::new());
        };

        let mut opts = Vec::new();

        if media_type == "series" {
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
                        let name = tr
                            .translation
                            .clone()
                            .unwrap_or_else(|| format!("Озвучка #{tr_id}"));
                        let is_ua = is_ukrainian_dub_label(&name);
                        let tag = if is_ua { "[UA]" } else { "[RU]" };
                        let quality = if tr.uhd.unwrap_or(false) {
                            "4K / 1080p".into()
                        } else {
                            tr.quality.clone().unwrap_or_else(|| "1080p".into())
                        };
                        opts.push(CinemaStreamOption {
                            id: format!("alloha:{tr_id}"),
                            source_name: format!("Alloha {tag}"),
                            label: format!("{name} {tag}"),
                            quality,
                            url: iframe.clone(),
                            proxy_url: None,
                            stream_kind: StreamKind::EmbedIframe,
                            mime_type: "text/html".into(),
                        });
                    }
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
                let is_ua = is_ukrainian_dub_label(&name);
                let tag = if is_ua { "[UA]" } else { "[RU]" };
                let quality = if tr.uhd.unwrap_or(false) {
                    "4K / 1080p".into()
                } else {
                    tr.quality.clone().unwrap_or_else(|| "1080p".into())
                };
                opts.push(CinemaStreamOption {
                    id: format!("alloha:{tr_id}"),
                    source_name: format!("Alloha {tag}"),
                    label: format!("{name} {tag}"),
                    quality,
                    url: iframe.clone(),
                    proxy_url: None,
                    stream_kind: StreamKind::EmbedIframe,
                    mime_type: "text/html".into(),
                });
            }
        }

        opts.sort_by_key(|o| {
            let l = o.label.to_lowercase();
            if l.contains("украин") || l.contains("укр.") {
                0
            } else if l.contains("red head") || l.contains("дубляж") || l.contains("дублирован") {
                1
            } else if l.contains("кубик") || l.contains("hdrezka") || l.contains("lostfilm") {
                2
            } else if l.contains("оригинал") || l.contains("субтитр") {
                5
            } else {
                3
            }
        });

        Ok(opts)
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

        static ARTICLE_LINK_RE: OnceLock<Regex> = OnceLock::new();
        let art_re = ARTICLE_LINK_RE.get_or_init(|| {
            Regex::new(r#"(?s)<article[^>]*>.*?href="(https://eneyida\.tv/\d+-[^"]+\.html)".*?</article>"#).unwrap()
        });
        let target_norm = search_query.to_lowercase();
        let target_year = h.year.as_deref().and_then(|y| y.get(..4)).unwrap_or("");

        let mut chosen_page: Option<(i32, String, String)> = None;
        let candidates: Vec<String> = art_re
            .captures_iter(&html)
            .map(|c| c[1].to_string())
            .take(3)
            .collect();

        for cand_url in candidates {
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
            if !low.contains(&target_norm) {
                continue;
            }
            let mut score = 60;
            if !target_year.is_empty() && low.contains(target_year) {
                score += 30;
            }
            if chosen_page.as_ref().is_none_or(|(bs, _, _)| score > *bs) {
                chosen_page = Some((score, cand_url, phtml));
            }
            if score >= 90 {
                break;
            }
        }

        let Some((_, _page_url, page_html)) = chosen_page else {
            return Ok(Vec::new());
        };

        static IFRAME_RE: OnceLock<Regex> = OnceLock::new();
        let iframe_re = IFRAME_RE.get_or_init(|| {
            Regex::new(r#"<iframe[^>]+src=["'](https?://(?:hdvbua\.pro|ashdi\.vip)[^"']+)["']"#)
                .unwrap()
        });
        let Some(player_url) = iframe_re.captures(&page_html).map(|c| c[1].to_string()) else {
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

        let mut out = Vec::new();

        if media_type == "series" {
            if let Some(json_slice) = extract_playerjs_array(&player_html) {
                if let Ok(seasons) = serde_json::from_str::<Vec<HdvbNode>>(json_slice) {
                    for s_node in seasons {
                        let s_parsed = extract_first_int(&s_node.title).unwrap_or(1);
                        if s_parsed != season {
                            continue;
                        }
                        for dub_node in s_node.folder.unwrap_or_default() {
                            let dub_title = dub_node.title.trim().to_string();
                            let tag = if is_russian_dub_label(&dub_title) {
                                "RU"
                            } else {
                                "UA"
                            };
                            if let Some(ep_nodes) = dub_node.folder {
                                for ep_node in ep_nodes {
                                    let ep_parsed = extract_first_int(&ep_node.title).unwrap_or(0);
                                    if ep_parsed == episode {
                                        if let Some(m3u8) =
                                            ep_node.file.filter(|u| u.contains(".m3u8"))
                                        {
                                            out.push(CinemaStreamOption {
                                                id: format!("eneyida:{dub_title}:{season}:{episode}"),
                                                source_name: format!("Akari 1080p [{tag}]"),
                                                label: format!("{dub_title} [{tag} · Прямой 1080p]"),
                                                quality: "1080p".into(),
                                                proxy_url: Some(build_stream_proxy_url(
                                                    self.proxy_port,
                                                    &m3u8,
                                                    Some(ref_origin),
                                                )),
                                                url: m3u8,
                                                stream_kind: StreamKind::DirectVideo,
                                                mime_type: "application/x-mpegURL".into(),
                                            });
                                        }
                                    }
                                }
                            } else if let Some(m3u8) = dub_node.file.filter(|u| u.contains(".m3u8"))
                            {
                                let ep_parsed = extract_first_int(&dub_title).unwrap_or(0);
                                if ep_parsed == episode {
                                    out.push(CinemaStreamOption {
                                        id: format!("eneyida:ua:{season}:{episode}"),
                                        source_name: "Akari 1080p [UA]".into(),
                                        label: "Українська озвучка [UA · Прямой 1080p]".into(),
                                        quality: "1080p".into(),
                                        proxy_url: Some(build_stream_proxy_url(
                                            self.proxy_port,
                                            &m3u8,
                                            Some(ref_origin),
                                        )),
                                        url: m3u8,
                                        stream_kind: StreamKind::DirectVideo,
                                        mime_type: "application/x-mpegURL".into(),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        } else {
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
                });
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
                        options.push(CinemaStreamOption {
                            id: format!("addon:{}:{idx}", addon.id),
                            source_name: addon.name.clone(),
                            label: st
                                .title
                                .or(st.name)
                                .unwrap_or_else(|| format!("{} #{}", addon.name, idx + 1)),
                            quality: "HD".into(),
                            proxy_url: Some(build_stream_proxy_url(self.proxy_port, &raw_url, None)),
                            url: raw_url,
                            stream_kind: StreamKind::DirectVideo,
                            mime_type: mime.into(),
                        });
                    }
                }
            }
        }
        options
    }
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

fn is_ukrainian_dub_label(name: &str) -> bool {
    let low = name.to_lowercase();
    low.contains("укр") || low.contains("ua") || low.contains("цікава")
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

#[derive(Deserialize)]
struct AllohaItemDetail {
    name: String,
    original_name: Option<String>,
    year: Option<i32>,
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

#[derive(Deserialize)]
struct AllohaMovieTr {
    name: Option<String>,
    iframe: Option<String>,
    quality: Option<String>,
    uhd: Option<bool>,
}

#[derive(Deserialize)]
struct AllohaSeason {
    episodes: Option<HashMap<String, AllohaEpisode>>,
}

#[derive(Deserialize)]
struct AllohaEpisode {
    translation: Option<HashMap<String, AllohaEpTr>>,
}

#[derive(Deserialize)]
struct AllohaEpTr {
    translation: Option<String>,
    quality: Option<String>,
    iframe: Option<String>,
    uhd: Option<bool>,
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
