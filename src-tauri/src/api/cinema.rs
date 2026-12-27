use crate::cache::{SqliteCache, DEFAULT_TTL_SECS};
use crate::models::{
    CinemaAddonConfig, CinemaAddonsFile, CinemaDetail, CinemaEpisode, CinemaStreamOption,
    CinemaSummary, StreamKind,
};
use crate::proxy::build_stream_proxy_url;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::RwLock;

/// Open Stremio Cinemeta catalog & metadata API (IMDb IDs, HD posters, backdrops, episode thumbnails).
const CINEMETA_BASE: &str = "https://v3-cinemeta.strem.io";
/// Alloha open API — full Russian & Ukrainian catalog search + 12–18+ RU/UA voiceovers per title
/// (LostFilm, Кубик в Кубе, HDrezka Studio, Дубляж Red Head Sound, Украинский, Гоблин, TVShows, etc.).
const ALLOHA_API: &str = "https://api.apbugall.org";
const ALLOHA_TOKEN: &str = "04941a9a3ca3ac16e2b4327347bbc1";
/// Eneyida.tv -> hdvbua.pro — direct 1080p HLS `.m3u8` Ukrainian & Russian dubs natively inside CinemaPlayer!
const ENEYIDA_ORIGIN: &str = "https://eneyida.tv";

pub struct CinemaService {
    http: Client,
    cache: Arc<SqliteCache>,
    proxy_port: u16,
    addons_path: PathBuf,
    addons: RwLock<Vec<CinemaAddonConfig>>,
    /// Cache `imdb_id` -> `(english_title, russian_title, year)` for Eneyida HLS resolution
    title_hints: RwLock<HashMap<String, (String, Option<String>, Option<String>)>>,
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

    /// Searches BOTH Alloha (Russian/Ukrainian/English!) and Cinemeta concurrently so typing
    /// "Пацаны", "Во все тяжкие", "Дюна", "Острые козырьки", OR "The Boys" always finds everything!
    pub async fn get_catalog(
        &self,
        kind: &str,
        search: Option<&str>,
        genre: Option<&str>,
        offline_mode: bool,
    ) -> Result<Vec<CinemaSummary>, String> {
        let media_type = if kind == "movie" { "movie" } else { "series" };
        let q = search.unwrap_or("").trim();
        let g = genre.unwrap_or("").trim();

        let cache_key =
            SqliteCache::make_key("cinema_cat_v3", &(media_type, q, g)).ok();
        if let Some(ref k) = cache_key {
            if offline_mode {
                return Ok(self
                    .cache
                    .get_stale::<Vec<CinemaSummary>>(k)
                    .ok()
                    .flatten()
                    .unwrap_or_default());
            }
            if let Ok(Some(hit)) = self.cache.get::<Vec<CinemaSummary>>(k) {
                if !hit.is_empty() {
                    return Ok(hit);
                }
            }
        }

        let (alloha_res, cm_res) = tokio::join!(
            self.fetch_alloha_catalog(media_type, q),
            self.fetch_cinemeta_catalog(media_type, q, g),
        );

        let alloha_items = alloha_res.unwrap_or_default();
        let cm_items = cm_res.unwrap_or_default();

        let mut seen = HashSet::new();
        let mut merged = Vec::new();

        // When user searches (especially in Cyrillic), put Alloha RU/UA results FIRST!
        if !q.is_empty() {
            for item in alloha_items {
                if seen.insert(item.id.clone()) {
                    merged.push(item);
                }
            }
            for item in cm_items {
                if seen.insert(item.id.clone()) {
                    merged.push(item);
                }
            }
        } else {
            // Browse mode: Cinemeta top hits + Alloha RU hits interleaved
            for item in cm_items {
                if seen.insert(item.id.clone()) {
                    merged.push(item);
                }
            }
            for item in alloha_items {
                if seen.insert(item.id.clone()) {
                    merged.push(item);
                }
            }
        }

        merged.truncate(48);

        if merged.is_empty() {
            return Err("Ничего не найдено по этому запросу".into());
        }

        if let Some(ref k) = cache_key {
            let _ = self.cache.set(k, &merged, DEFAULT_TTL_SECS);
        }
        Ok(merged)
    }

    async fn fetch_alloha_catalog(
        &self,
        media_type: &str,
        q: &str,
    ) -> Result<Vec<CinemaSummary>, String> {
        let list_param = if media_type == "movie" {
            "movie"
        } else {
            "serial"
        };
        let url = if !q.is_empty() {
            // Search across all categories when searching so user finds movies/series regardless of tab
            format!(
                "{ALLOHA_API}/?token={ALLOHA_TOKEN}&list&name={}",
                urlencoding::encode(q)
            )
        } else {
            format!("{ALLOHA_API}/?token={ALLOHA_TOKEN}&list={list_param}&order=rating_imdb")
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
            } else {
                media_type
            };
            // Skip pure anime duplicates in browse mode if not searching
            if q.is_empty() && cat_low.contains("аниме") {
                continue;
            }
            let poster = item
                .poster
                .filter(|p| p.starts_with("http"))
                .unwrap_or_else(|| format!("https://images.metahub.space/poster/medium/{imdb}/img"));

            let rating = item
                .rating_imdb
                .filter(|&r| r > 0.0)
                .map(|r| format!("{r:.1}"))
                .or_else(|| {
                    item.rating_kp
                        .filter(|&r| r > 0.0)
                        .map(|r| format!("{r:.1}"))
                });

            out.push(CinemaSummary {
                id: imdb,
                kind: item_kind.into(),
                name: item.name,
                poster: Some(poster),
                background: None,
                imdb_rating: rating,
                release_info: item.year.map(|y| y.to_string()),
                genres: item
                    .genre
                    .map(|g| {
                        g.split(',')
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .take(3)
                            .collect()
                    })
                    .unwrap_or_default(),
                description: item.description,
            });
        }
        Ok(out)
    }

    async fn fetch_cinemeta_catalog(
        &self,
        media_type: &str,
        q: &str,
        g: &str,
    ) -> Result<Vec<CinemaSummary>, String> {
        let url = if !q.is_empty() {
            format!(
                "{CINEMETA_BASE}/catalog/{media_type}/top/search={}.json",
                urlencoding::encode(q)
            )
        } else if !g.is_empty() {
            format!(
                "{CINEMETA_BASE}/catalog/{media_type}/top/genre={}.json",
                urlencoding::encode(g)
            )
        } else {
            format!("{CINEMETA_BASE}/catalog/{media_type}/top.json")
        };

        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(9))
            .send()
            .await
            .map_err(|e| format!("Каталог фильмов/сериалов недоступен: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Cinemeta HTTP {}", resp.status().as_u16()));
        }

        let parsed: CmCatalogResp = resp.json().await.map_err(|e| e.to_string())?;
        Ok(parsed
            .metas
            .into_iter()
            .filter(|m| m.poster.is_some())
            .take(36)
            .map(|m| CinemaSummary {
                id: m.id,
                kind: media_type.into(),
                name: m.name,
                poster: m.poster,
                background: m.background,
                imdb_rating: m.imdb_rating.filter(|s| !s.is_empty()),
                release_info: m.release_info.or(m.year),
                genres: m.genres.unwrap_or_default(),
                description: m.description,
            })
            .collect())
    }

    pub async fn get_detail(
        &self,
        kind: &str,
        imdb_id: &str,
        offline_mode: bool,
    ) -> Result<CinemaDetail, String> {
        let media_type = if kind == "movie" { "movie" } else { "series" };
        let cache_key = SqliteCache::make_key("cinema_meta_v2", &(media_type, imdb_id)).ok();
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
                let eng = extract_english_name(&hit.summary.name);
                self.title_hints.write().await.insert(
                    imdb_id.to_string(),
                    (eng, Some(hit.summary.name.clone()), hit.summary.release_info.clone()),
                );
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

            self.title_hints.write().await.insert(
                imdb_id.to_string(),
                (
                    orig_name,
                    alloha_data.as_ref().map(|a| a.name.clone()),
                    m.release_info.clone().or(m.year.clone()),
                ),
            );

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
                },
                runtime: m.runtime,
                cast: m.cast.unwrap_or_default(),
                director: m.director.unwrap_or_default(),
                trailer_youtube_id,
                seasons: season_set.into_iter().collect(),
                episodes,
            }
        } else if let Some(ref a) = alloha_data {
            let orig = a
                .original_name
                .clone()
                .unwrap_or_else(|| a.name.clone());
            self.title_hints.write().await.insert(
                imdb_id.to_string(),
                (orig, Some(a.name.clone()), a.year.map(|y| y.to_string())),
            );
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
                    genres: Vec::new(),
                    description: a.description.clone(),
                },
                runtime: None,
                cast: Vec::new(),
                director: Vec::new(),
                trailer_youtube_id: None,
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

        if let Some(ref k) = cache_key {
            let _ = self.cache.set(k, &detail, DEFAULT_TTL_SECS);
        }
        Ok(detail)
    }

    /// Resolves playable streams in priority order:
    /// 1. **Eneyida / HDVBUA Direct 1080p HLS `.m3u8`** (Ukrainian & Russian dubs like Цікава Ідея,
    ///    HDrezka Studio, DZUSKI playing NATIVELY inside Akari's built-in hls.js CinemaPlayer!)
    /// 2. **Alloha Multi-Voiceover RU/UA** (12–18+ studios: Кубик в Кубе, LostFilm, HDrezka Studio,
    ///    Дубляж Red Head Sound, Украинский, Гоблин, AlexFilm, Jaskier, TVShows, Оригинал)
    /// 3. **User Stremio Addons** (`cinema_addons.json`)
    /// 4. **VidSrc HD & MultiEmbed HD** (Original + Multi-Sub backups)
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

        let hint = self.title_hints.read().await.get(imdb_id).cloned();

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

        // Reliable open international backups at the end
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
                        let Some(iframe) = tr.iframe.as_ref().filter(|u| u.starts_with("http")) else {
                            continue;
                        };
                        let name = tr.translation.clone().unwrap_or_else(|| format!("Озвучка #{tr_id}"));
                        let is_ua = name.to_lowercase().contains("укр");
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
                let name = tr.name.clone().unwrap_or_else(|| format!("Озвучка #{tr_id}"));
                let is_ua = name.to_lowercase().contains("укр");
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

        // Prioritize top Russian & Ukrainian studios first (Дубляж, Red Head Sound, Кубик в Кубе, LostFilm, HDrezka, Украинский)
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

    /// Searches Eneyida.tv -> hdvbua.pro to extract DIRECT 1080p HLS `.m3u8` Ukrainian & Russian dubs
    /// that play natively inside Akari's custom `hls.js` CinemaPlayer!
    async fn fetch_eneyida_hls_streams(
        &self,
        media_type: &str,
        hint: Option<&(String, Option<String>, Option<String>)>,
        season: i32,
        episode: i32,
    ) -> Result<Vec<CinemaStreamOption>, String> {
        let Some((orig_name, _ru_name, year_opt)) = hint else {
            return Ok(Vec::new());
        };
        let search_query = extract_english_name(orig_name);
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

        // Extract ONLY actual search result cards (`<article class="short..."`), NEVER sidebar links!
        static ARTICLE_LINK_RE: OnceLock<Regex> = OnceLock::new();
        let art_re = ARTICLE_LINK_RE.get_or_init(|| {
            Regex::new(r#"(?s)<article[^>]*>.*?href="(https://eneyida\.tv/\d+-[^"]+\.html)".*?</article>"#).unwrap()
        });
        let target_norm = search_query.to_lowercase();
        let target_year = year_opt
            .as_deref()
            .and_then(|y| y.get(..4))
            .unwrap_or("");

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
            // Strictly verify the Eneyida page actually mentions our original English title!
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

        // Series JSON tree: file: '[{"title":"1 сезон","folder":[{"title":"Цікава Ідея","folder":[{"title":"1 серія","file":"https://...m3u8"}]}]}]'
        static TREE_RE: OnceLock<Regex> = OnceLock::new();
        let tree_re = TREE_RE.get_or_init(|| Regex::new(r#"file:\s*'(\[\{.*?\}\])'"#).unwrap());
        if media_type == "series" {
            if let Some(cap) = tree_re.captures(&player_html) {
                if let Ok(seasons) = serde_json::from_str::<Vec<HdvbNode>>(&cap[1]) {
                    for s_node in seasons {
                        let s_parsed = extract_first_int(&s_node.title).unwrap_or(1);
                        if s_parsed != season {
                            continue;
                        }
                        for dub_node in s_node.folder.unwrap_or_default() {
                            let dub_title = dub_node.title.trim().to_string();
                            // Either nested episodes folder OR direct episode node
                            if let Some(ep_nodes) = dub_node.folder {
                                for ep_node in ep_nodes {
                                    let ep_parsed = extract_first_int(&ep_node.title).unwrap_or(0);
                                    if ep_parsed == episode {
                                        if let Some(m3u8) =
                                            ep_node.file.filter(|u| u.contains(".m3u8"))
                                        {
                                            out.push(CinemaStreamOption {
                                                id: format!("eneyida:{dub_title}:{season}:{episode}"),
                                                source_name: "Akari 1080p [UA]".into(),
                                                label: format!("{dub_title} [UA · Прямой 1080p]"),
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
            // Movie: direct single .m3u8 in player_html
            static M3U8_RE: OnceLock<Regex> = OnceLock::new();
            let m3u8_re = M3U8_RE
                .get_or_init(|| Regex::new(r#"https?://[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*"#).unwrap());
            if let Some(m) = m3u8_re.find(&player_html) {
                let m3u8 = m.as_str().to_string();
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

fn extract_english_name(display: &str) -> String {
    // Turn "Пацаны (The Boys)" -> "The Boys"; otherwise keep the trimmed name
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
}

#[derive(Deserialize)]
struct AllohaListItem {
    name: String,
    year: Option<i32>,
    category: Option<String>,
    id_imdb: Option<String>,
    poster: Option<String>,
    genre: Option<String>,
    description: Option<String>,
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
