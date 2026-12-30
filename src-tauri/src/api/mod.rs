pub mod anilist;
pub mod cinema;
pub mod jikan;
pub mod mangadex;
pub mod shikimori;

use crate::api::anilist::{AniListClient, ApiError};
use crate::api::jikan::JikanClient;
use crate::api::shikimori::{ShikimoriClient, ShikimoriLocalized};
use crate::cache::{SqliteCache, DEFAULT_TTL_SECS};
use crate::models::{
    AiringScheduleEntry, AnimeDetail, CatalogFilter, CatalogResponse, CharacterSummary,
    ExternalImportResult, FrameSearchMatch, HomeShowcase, SafeGifItem, SearchSuggestion,
    TrackedEpisodeAlert, UserListItem,
};
use futures_util::future::join_all;
use reqwest::Client;
use std::sync::Arc;
use tracing::warn;

/// Orchestrates SQLite 24-hour caching (with stale offline fallback),
/// AniList GraphQL primary API, Jikan fallback, and parallel Shikimori Russian localization.
pub struct CatalogService {
    http: Client,
    anilist: AniListClient,
    jikan: JikanClient,
    shikimori: ShikimoriClient,
    cache: Arc<SqliteCache>,
}

impl CatalogService {
    pub fn new(http: Client, cache: Arc<SqliteCache>) -> Self {
        Self {
            http: http.clone(),
            anilist: AniListClient::new(http.clone()),
            jikan: JikanClient::new(http.clone()),
            shikimori: ShikimoriClient::new(http),
            cache,
        }
    }

    pub async fn get_home_showcase(
        &self,
        include_adult: bool,
        offline_mode: bool,
        force_refresh: bool,
    ) -> Result<HomeShowcase, ApiError> {
        let key = SqliteCache::make_key("showcase_v4", &include_adult).ok();
        if let Some(ref k) = key {
            if offline_mode {
                if let Ok(Some(mut stale)) = self.cache.get_stale::<HomeShowcase>(k) {
                    stale.from_cache = true;
                    stale.offline_fallback = true;
                    return Ok(stale);
                }
                return Err(ApiError::OfflineCacheMiss);
            }
            if !force_refresh {
                if let Ok(Some(mut cached)) = self.cache.get::<HomeShowcase>(k) {
                    cached.from_cache = true;
                    return Ok(cached);
                }
            }
        }

        match self.anilist.fetch_home_showcase(include_adult).await {
            Ok(mut showcase) => {
                // Parallel Shikimori Russian localization for Hero Spotlight (~4x faster!)
                let mal_ids: Vec<Option<i64>> = showcase.hero.iter().map(|h| h.id_mal).collect();
                let ru_results = join_all(mal_ids.into_iter().map(|opt_id| async move {
                    match opt_id {
                        Some(id) => self.get_shikimori_ru(id).await,
                        None => None,
                    }
                }))
                .await;

                for (hero, ru_opt) in showcase.hero.iter_mut().zip(ru_results) {
                    if let Some(ru) = ru_opt {
                        hero.title.russian = ru.russian_title;
                        if let Some(desc_ru) = ru.russian_description {
                            let mut s: String = desc_ru.chars().take(240).collect();
                            if desc_ru.chars().count() > 240 {
                                s.push('…');
                            }
                            hero.description_short = Some(s);
                        }
                    }
                }

                if let Some(ref k) = key {
                    // Shorter 30-min TTL on Home Showcase so newly aired episodes appear automatically
                    let _ = self.cache.set(k, &showcase, 30 * 60);
                }
                Ok(showcase)
            }
            Err(err) => {
                warn!("Home showcase failed ({err}), checking stale offline cache");
                if let Some(ref k) = key {
                    if let Ok(Some(mut stale)) = self.cache.get_stale::<HomeShowcase>(k) {
                        stale.from_cache = true;
                        stale.offline_fallback = true;
                        return Ok(stale);
                    }
                }
                Err(err)
            }
        }
    }

    pub async fn get_catalog(&self, filter: &CatalogFilter) -> Result<CatalogResponse, ApiError> {
        let mut cache_filter = filter.clone();
        cache_filter.offline_mode = false;
        let key = SqliteCache::make_key("catalog_v3", &cache_filter).ok();

        if let Some(ref k) = key {
            if filter.offline_mode {
                if let Ok(Some(mut stale)) = self.cache.get_stale::<CatalogResponse>(k) {
                    stale.from_cache = true;
                    return Ok(stale);
                }
                return Err(ApiError::OfflineCacheMiss);
            }
            if let Ok(Some(mut cached)) = self.cache.get::<CatalogResponse>(k) {
                cached.from_cache = true;
                return Ok(cached);
            }
        }

        let response = match self.anilist.fetch_catalog(filter).await {
            Ok(res) => res,
            Err(err) => {
                warn!("AniList catalog failed ({err}), falling back to Jikan");
                match self.jikan.fetch_catalog(filter).await {
                    Ok(res) => res,
                    Err(jikan_err) => {
                        if let Some(ref k) = key {
                            if let Ok(Some(mut stale)) = self.cache.get_stale::<CatalogResponse>(k)
                            {
                                stale.from_cache = true;
                                return Ok(stale);
                            }
                        }
                        return Err(jikan_err);
                    }
                }
            }
        };

        if let Some(ref k) = key {
            let _ = self.cache.set(k, &response, DEFAULT_TTL_SECS);
        }
        Ok(response)
    }

    pub async fn search_suggestions(
        &self,
        query: &str,
        include_adult: bool,
        offline_mode: bool,
    ) -> Result<Vec<SearchSuggestion>, ApiError> {
        let key =
            SqliteCache::make_key("suggest_v2", &(query.trim().to_lowercase(), include_adult)).ok();
        if let Some(ref k) = key {
            if offline_mode {
                return Ok(self
                    .cache
                    .get_stale::<Vec<SearchSuggestion>>(k)
                    .ok()
                    .flatten()
                    .unwrap_or_default());
            }
            if let Ok(Some(cached)) = self.cache.get::<Vec<SearchSuggestion>>(k) {
                return Ok(cached);
            }
        }

        let results = match self
            .anilist
            .fetch_search_suggestions(query, include_adult)
            .await
        {
            Ok(list) => list,
            Err(err) => {
                warn!("AniList suggestions failed ({err}), falling back to Jikan");
                self.jikan
                    .fetch_search_suggestions(query, include_adult)
                    .await?
            }
        };

        if let Some(ref k) = key {
            let _ = self.cache.set(k, &results, DEFAULT_TTL_SECS);
        }
        Ok(results)
    }

    pub async fn get_anime_detail(
        &self,
        anime_id: i64,
        include_adult: bool,
        offline_mode: bool,
    ) -> Result<AnimeDetail, ApiError> {
        let key = SqliteCache::make_key("detail_v3", &(anime_id, include_adult)).ok();
        if let Some(ref k) = key {
            if offline_mode {
                if let Ok(Some(stale)) = self.cache.get_stale::<AnimeDetail>(k) {
                    return Ok(stale);
                }
                return Err(ApiError::OfflineCacheMiss);
            }
            if let Ok(Some(cached)) = self.cache.get::<AnimeDetail>(k) {
                return Ok(cached);
            }
        }

        let mut detail = match self.anilist.fetch_anime_detail(anime_id, include_adult).await {
            Ok(d) => d,
            Err(ApiError::NotFoundOrRestricted) => return Err(ApiError::NotFoundOrRestricted),
            Err(err) => {
                warn!("AniList detail failed ({err}), falling back to Jikan");
                match self.jikan.fetch_anime_detail(anime_id, include_adult).await {
                    Ok(d) => d,
                    Err(jerr) => {
                        if let Some(ref k) = key {
                            if let Ok(Some(stale)) = self.cache.get_stale::<AnimeDetail>(k) {
                                return Ok(stale);
                            }
                        }
                        return Err(jerr);
                    }
                }
            }
        };

        if let Some(mal_id) = detail.id_mal {
            if let Some(ru) = self.get_shikimori_ru(mal_id).await {
                detail.title.russian = ru.russian_title;
                detail.description_russian = ru.russian_description;
            }
        }

        if let Some(ref k) = key {
            let _ = self.cache.set(k, &detail, DEFAULT_TTL_SECS);
        }
        Ok(detail)
    }

    pub async fn get_season_characters(
        &self,
        anime_id: i64,
        offline_mode: bool,
    ) -> Result<Vec<CharacterSummary>, ApiError> {
        let key = SqliteCache::make_key("season_chars_v2", &anime_id).ok();
        if let Some(ref k) = key {
            if offline_mode {
                return Ok(self
                    .cache
                    .get_stale::<Vec<CharacterSummary>>(k)
                    .ok()
                    .flatten()
                    .unwrap_or_default());
            }
            if let Ok(Some(cached)) = self.cache.get::<Vec<CharacterSummary>>(k) {
                return Ok(cached);
            }
        }

        let chars = match self.anilist.fetch_season_characters(anime_id).await {
            Ok(list) => list,
            Err(err) => {
                warn!("AniList characters failed ({err}), falling back to Jikan");
                self.jikan.fetch_characters(anime_id).await?
            }
        };

        if let Some(ref k) = key {
            let _ = self.cache.set(k, &chars, DEFAULT_TTL_SECS);
        }
        Ok(chars)
    }

    async fn get_shikimori_ru(&self, mal_id: i64) -> Option<ShikimoriLocalized> {
        let key = SqliteCache::make_key("shikimori_ru_v1", &mal_id).ok()?;
        if let Ok(Some(cached)) = self.cache.get::<ShikimoriLocalized>(&key) {
            return Some(cached);
        }
        let fetched = self.shikimori.fetch_russian_info(mal_id).await?;
        let _ = self.cache.set(&key, &fetched, DEFAULT_TTL_SECS * 7);
        Some(fetched)
    }

    pub async fn import_external_list(
        &self,
        source: &str,
        username: &str,
    ) -> Result<ExternalImportResult, String> {
        let clean_user = username.trim();
        if clean_user.is_empty() {
            return Err("Введите имя пользователя.".into());
        }

        let items: Vec<UserListItem> = match source {
            "anilist" => self
                .anilist
                .fetch_user_anime_list(clean_user)
                .await
                .map_err(|e| format!("Не удалось загрузить список AniList: {e}"))?,
            "shikimori" => {
                let rates = self.shikimori.fetch_user_anime_rates(clean_user).await?;
                if rates.is_empty() {
                    return Ok(ExternalImportResult {
                        source: "shikimori".into(),
                        username: clean_user.into(),
                        imported: 0,
                        total_found: 0,
                        items: Vec::new(),
                    });
                }
                let mal_ids: Vec<i64> = rates.iter().map(|r| r.mal_id).collect();
                let resolved = self
                    .anilist
                    .resolve_mal_ids_to_anilist(&mal_ids)
                    .await
                    .map_err(|e| format!("Не удалось сопоставить тайтлы Shikimori с AniList: {e}"))?;
                let now = SqliteCache::now_epoch();
                rates
                    .into_iter()
                    .filter_map(|r| {
                        let (anilist_id, romaji, cover, total_eps, avg_score, releasing) =
                            resolved.get(&r.mal_id)?.clone();
                        Some(UserListItem {
                            anilist_id,
                            mal_id: Some(r.mal_id),
                            title_romaji: romaji,
                            title_russian: r.russian_title,
                            cover_image: cover,
                            status: r.status.clone(),
                            favorite: false,
                            track_episodes: r.status == "watching" && releasing,
                            last_known_episode: r.episodes_watched.max(0),
                            total_episodes: total_eps,
                            average_score: avg_score,
                            updated_at: now,
                        })
                    })
                    .collect()
            }
            "hikka" => {
                let hikka_entries = self.fetch_hikka_watchlist(clean_user).await?;
                if hikka_entries.is_empty() {
                    return Ok(ExternalImportResult {
                        source: "hikka".into(),
                        username: clean_user.into(),
                        imported: 0,
                        total_found: 0,
                        items: Vec::new(),
                    });
                }
                let mal_ids: Vec<i64> = hikka_entries.iter().map(|e| e.0).collect();
                let resolved = self
                    .anilist
                    .resolve_mal_ids_to_anilist(&mal_ids)
                    .await
                    .map_err(|e| format!("Не удалось сопоставить тайтлы Hikka.io с AniList: {e}"))?;
                let now = SqliteCache::now_epoch();
                hikka_entries
                    .into_iter()
                    .filter_map(|(mal_id, status, watched, ua_title)| {
                        let (anilist_id, romaji, cover, total_eps, avg_score, releasing) =
                            resolved.get(&mal_id)?.clone();
                        Some(UserListItem {
                            anilist_id,
                            mal_id: Some(mal_id),
                            title_romaji: romaji,
                            title_russian: ua_title,
                            cover_image: cover,
                            status: status.clone(),
                            favorite: false,
                            track_episodes: status == "watching" && releasing,
                            last_known_episode: watched.max(0),
                            total_episodes: total_eps,
                            average_score: avg_score,
                            updated_at: now,
                        })
                    })
                    .collect()
            }
            _ => {
                return Err(
                    "Поддерживаются источники «hikka», «anilist» и «shikimori».".into(),
                )
            }
        };

        let total_found = items.len();
        let mut imported = 0usize;
        for item in &items {
            if self.cache.upsert_user_list_item(item).is_ok() {
                imported += 1;
            }
        }

        Ok(ExternalImportResult {
            source: source.to_string(),
            username: clean_user.to_string(),
            imported,
            total_found,
            items,
        })
    }

    pub async fn check_tracked_updates(&self) -> Result<Vec<TrackedEpisodeAlert>, String> {
        let all = self.cache.list_user_lists(None).map_err(|e| e.to_string())?;
        let tracked: Vec<UserListItem> = all
            .into_iter()
            .filter(|it| it.track_episodes || it.status == "watching")
            .take(40)
            .collect();
        if tracked.is_empty() {
            return Ok(Vec::new());
        }

        let ids: Vec<i64> = tracked.iter().map(|it| it.anilist_id).collect();
        let cache_key = SqliteCache::make_key("tracked_airing_v1", &ids).ok();
        let status_map = if let Some(ref k) = cache_key {
            if let Ok(Some(cached)) = self.cache.get(k) {
                cached
            } else {
                let fetched = self
                    .anilist
                    .fetch_airing_status_batch(&ids)
                    .await
                    .map_err(|e| e.to_string())?;
                let _ = self.cache.set(k, &fetched, 10 * 60);
                fetched
            }
        } else {
            self.anilist
                .fetch_airing_status_batch(&ids)
                .await
                .map_err(|e| e.to_string())?
        };

        let mut alerts = Vec::new();
        for item in tracked {
            let Some((total_eps, next_ep, next_at, status)) = status_map.get(&item.anilist_id) else {
                continue;
            };
            let latest_released = match (next_ep, total_eps, status.as_deref()) {
                (Some(n), _, _) if *n > 1 => n - 1,
                (None, Some(tot), Some("FINISHED")) => *tot,
                _ => continue,
            };
            if latest_released > item.last_known_episode {
                alerts.push(TrackedEpisodeAlert {
                    anilist_id: item.anilist_id,
                    title_romaji: item.title_romaji,
                    title_russian: item.title_russian,
                    cover_image: item.cover_image,
                    latest_released_episode: latest_released,
                    last_known_episode: item.last_known_episode,
                    next_episode: *next_ep,
                    next_airing_at: *next_at,
                });
            }
        }
        Ok(alerts)
    }

    pub async fn get_weekly_schedule(
        &self,
        include_adult: bool,
        offline_mode: bool,
        force_refresh: bool,
    ) -> Result<Vec<AiringScheduleEntry>, ApiError> {
        let key = SqliteCache::make_key("schedule_v1", &include_adult).ok();
        if let Some(ref k) = key {
            if offline_mode {
                if let Ok(Some(stale)) = self.cache.get_stale::<Vec<AiringScheduleEntry>>(k) {
                    return Ok(stale);
                }
                return Err(ApiError::OfflineCacheMiss);
            }
            if !force_refresh {
                if let Ok(Some(cached)) = self.cache.get::<Vec<AiringScheduleEntry>>(k) {
                    return Ok(cached);
                }
            }
        }

        match self.anilist.fetch_weekly_schedule(include_adult).await {
            Ok(list) => {
                if let Some(ref k) = key {
                    let _ = self.cache.set(k, &list, 30 * 60);
                }
                Ok(list)
            }
            Err(err) => {
                warn!("Weekly schedule failed ({err}), checking stale offline cache");
                if let Some(ref k) = key {
                    if let Ok(Some(stale)) = self.cache.get_stale::<Vec<AiringScheduleEntry>>(k) {
                        return Ok(stale);
                    }
                }
                Err(err)
            }
        }
    }

    /// High-accuracy multi-pass anime frame search via Trace.moe (`api.trace.moe`)
    /// + parallel Shikimori Russian localization & AniList cover enrichment.
    /// Runs primary cleaned frame + optional smart 16:9 center-crop concurrently and merges
    /// results by highest similarity!
    pub async fn search_anime_by_frame(
        &self,
        image_bytes: Vec<u8>,
        mime_type: &str,
        alt_crop_bytes: Option<Vec<u8>>,
        image_url: Option<String>,
        include_adult: bool,
    ) -> Result<Vec<FrameSearchMatch>, String> {
        let mut raw_hits: Vec<FrameSearchMatch> = Vec::new();
        let mut last_err: Option<String> = None;

        if let Some(ref url_raw) = image_url {
            let trimmed = url_raw.trim();
            if !trimmed.is_empty() {
                if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
                    return Err("Ссылка на картинку должна начинаться с https:// или http://".into());
                }
                let endpoint = format!(
                    "https://api.trace.moe/search?anilistInfo&cutBorders&url={}",
                    urlencoding::encode(trimmed)
                );
                match self
                    .query_tracemoe_get(&endpoint, include_adult, "url")
                    .await
                {
                    Ok(mut hits) => raw_hits.append(&mut hits),
                    Err(e) => last_err = Some(e),
                }
            }
        }

        if raw_hits.is_empty() && !image_bytes.is_empty() {
            if image_bytes.len() > 10 * 1024 * 1024 {
                return Err("Размер изображения должен быть до 10 МБ.".into());
            }
            let ct = match mime_type.trim().to_lowercase().as_str() {
                "image/png" => "image/png",
                "image/webp" => "image/webp",
                "image/gif" => "image/gif",
                _ => "image/jpeg",
            };

            let primary_fut = self.query_tracemoe_post(image_bytes, ct, include_adult, "primary");
            let alt_fut = async {
                if let Some(crop) = alt_crop_bytes {
                    if !crop.is_empty() && crop.len() <= 10 * 1024 * 1024 {
                        return Some(
                            self.query_tracemoe_post(crop, "image/jpeg", include_adult, "crop16x9")
                                .await,
                        );
                    }
                }
                None
            };

            let (p_res, a_res) = tokio::join!(primary_fut, alt_fut);
            match p_res {
                Ok(mut hits) => raw_hits.append(&mut hits),
                Err(e) => last_err = Some(e),
            }
            if let Some(res) = a_res {
                match res {
                    Ok(mut hits) => raw_hits.append(&mut hits),
                    Err(e) => {
                        if last_err.is_none() {
                            last_err = Some(e);
                        }
                    }
                }
            }
        }

        if raw_hits.is_empty() {
            if let Some(err) = last_err {
                return Err(err);
            }
            return Ok(Vec::new());
        }

        // Sort highest similarity first, then deduplicate by (anilist_id, episode) keeping best match!
        raw_hits.sort_by(|a, b| b.similarity.total_cmp(&a.similarity));
        let mut best_map: Vec<FrameSearchMatch> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for hit in raw_hits {
            let key = (hit.anilist_id, hit.episode.map(|e| (e * 10.0) as i32));
            if seen.insert(key) {
                best_map.push(hit);
                if best_map.len() >= 8 {
                    break;
                }
            }
        }

        // Enrich top matches in parallel with Russian title (Shikimori) using fast SQLite cache
        let mal_ids: Vec<Option<i64>> = best_map.iter().map(|m| m.id_mal).collect();
        let ru_results = join_all(mal_ids.into_iter().map(|opt_id| async move {
            match opt_id {
                Some(id) => self.get_shikimori_ru(id).await,
                None => None,
            }
        }))
        .await;

        for (hit, ru_opt) in best_map.iter_mut().zip(ru_results) {
            if let Some(ru) = ru_opt {
                if ru.russian_title.is_some() {
                    hit.title_russian = ru.russian_title;
                }
            }
        }

        Ok(best_map)
    }

    async fn query_tracemoe_get(
        &self,
        url: &str,
        include_adult: bool,
        pass_label: &str,
    ) -> Result<Vec<FrameSearchMatch>, String> {
        let resp = self
            .http
            .get(url)
            .timeout(std::time::Duration::from_secs(16))
            .send()
            .await
            .map_err(|e| format!("Не удалось связаться с Trace.moe: {e}"))?;
        self.parse_tracemoe_response(resp, include_adult, pass_label)
            .await
    }

    async fn query_tracemoe_post(
        &self,
        image_bytes: Vec<u8>,
        content_type: &str,
        include_adult: bool,
        pass_label: &str,
    ) -> Result<Vec<FrameSearchMatch>, String> {
        let resp = self
            .http
            .post("https://api.trace.moe/search?anilistInfo&cutBorders")
            .header("Content-Type", content_type)
            .timeout(std::time::Duration::from_secs(18))
            .body(image_bytes)
            .send()
            .await
            .map_err(|e| format!("Не удалось связаться с Trace.moe: {e}"))?;
        self.parse_tracemoe_response(resp, include_adult, pass_label)
            .await
    }

    async fn parse_tracemoe_response(
        &self,
        resp: reqwest::Response,
        include_adult: bool,
        pass_label: &str,
    ) -> Result<Vec<FrameSearchMatch>, String> {
        if !resp.status().is_success() {
            let code = resp.status().as_u16();
            return Err(format!(
                "Сервер распознавания кадра вернул HTTP {code}. Попробуйте другой кадр или режим кропа."
            ));
        }

        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Некорректный ответ Trace.moe: {e}"))?;

        if let Some(err_str) = body.get("error").and_then(|v| v.as_str()) {
            if !err_str.trim().is_empty() {
                return Err(format!("Ошибка поиска по кадру: {err_str}"));
            }
        }

        let arr = body
            .get("result")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut out = Vec::new();
        for item in arr {
            let Some(ani) = item.get("anilist") else { continue };
            let anilist_id = ani.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            if anilist_id <= 0 {
                continue;
            }
            let is_adult = ani.get("isAdult").and_then(|v| v.as_bool()).unwrap_or(false);
            if !include_adult && is_adult {
                continue;
            }
            let id_mal = ani.get("idMal").and_then(|v| v.as_i64());
            let episode = item.get("episode").and_then(|v| {
                v.as_f64()
                    .map(|n| n as f32)
                    .or_else(|| v.as_str().and_then(|s| s.parse::<f32>().ok()))
            });
            let title_romaji = ani
                .pointer("/title/romaji")
                .and_then(|v| v.as_str())
                .unwrap_or("Unknown")
                .to_string();
            let title_english = ani
                .pointer("/title/english")
                .and_then(|v| v.as_str())
                .map(String::from);
            let title_native = ani
                .pointer("/title/native")
                .and_then(|v| v.as_str())
                .map(String::from);
            let from_sec = item.get("from").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let to_sec = item.get("to").and_then(|v| v.as_f64()).unwrap_or(from_sec);
            let similarity = item.get("similarity").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let image_url = item.get("image").and_then(|v| v.as_str()).map(String::from);
            let video_url = item.get("video").and_then(|v| v.as_str()).map(String::from);

            out.push(FrameSearchMatch {
                anilist_id,
                id_mal,
                title_romaji,
                title_english,
                title_native,
                title_russian: None,
                cover_image: None,
                is_adult,
                episode,
                from_sec,
                to_sec,
                similarity,
                image_url,
                video_url,
                matched_pass: pass_label.to_string(),
            });
        }
        Ok(out)
    }

    /// Fetches public anime watchlist from Hikka.io (`POST /watch/{username}/list`).
    /// Returns tuples: `(mal_id, normalized_status, episodes_watched, ua_or_en_title)`.
    async fn fetch_hikka_watchlist(
        &self,
        username: &str,
    ) -> Result<Vec<(i64, String, i32, Option<String>)>, String> {
        let mut all = Vec::new();
        let enc = urlencoding::encode(username);
        for page in 1..=6 {
            let url = format!("https://api.hikka.io/watch/{enc}/list?page={page}&size=50");
            let resp = self
                .http
                .post(&url)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .body("{}")
                .timeout(std::time::Duration::from_secs(10))
                .send()
                .await
                .map_err(|e| format!("Не удалось связаться с Hikka.io: {e}"))?;

            if resp.status().as_u16() == 404 {
                return Err(format!("Пользователь «{username}» не найден на Hikka.io."));
            }
            if !resp.status().is_success() {
                return Err(format!(
                    "Hikka.io вернул HTTP {}. Проверьте, что список пользователя открыт.",
                    resp.status().as_u16()
                ));
            }
            let body: serde_json::Value = resp
                .json()
                .await
                .map_err(|e| format!("Некорректный ответ Hikka.io: {e}"))?;

            let rows = body
                .get("list")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            if rows.is_empty() {
                break;
            }
            for row in rows {
                let Some(mal_id) = row.pointer("/anime/mal_id").and_then(|v| v.as_i64()) else {
                    continue;
                };
                if mal_id <= 0 {
                    continue;
                }
                let raw_status = row
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("planned")
                    .to_lowercase();
                let status = match raw_status.as_str() {
                    "watching" => "watching",
                    "completed" => "completed",
                    "on_hold" | "paused" => "on_hold",
                    "dropped" => "dropped",
                    _ => "planned",
                }
                .to_string();
                let watched = row.get("episodes").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                let ua_title = row
                    .pointer("/anime/title_ua")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                all.push((mal_id, status, watched, ua_title));
            }
            let total_pages = body
                .pointer("/pagination/pages")
                .and_then(|v| v.as_i64())
                .unwrap_or(1);
            if page >= total_pages {
                break;
            }
        }
        Ok(all)
    }

    /// Strict SFW-ONLY anime GIF search (`nekos.best/api/v2` strictly curated SFW endpoints).
    /// Zero 18+ content possible; supports both Russian/English mood keywords and anime title search!
    pub async fn search_safe_gifs(
        &self,
        query: &str,
        category: Option<&str>,
    ) -> Result<Vec<SafeGifItem>, String> {
        const SAFE_CATEGORIES: &[&str] = &[
            "happy", "laugh", "smile", "hug", "pat", "wave", "wink", "blush", "dance",
            "smug", "clap", "thumbsup", "highfive", "cry", "pout", "shrug", "facepalm",
            "sleep", "stare", "poke", "think", "bored", "nod", "nope", "run", "yeet",
            "baka", "yawn", "lurk",
        ];

        let q_trim = query.trim();
        let mapped_cat: Option<&str> = if let Some(c) = category.filter(|s| !s.trim().is_empty()) {
            let low = c.trim().to_lowercase();
            SAFE_CATEGORIES.iter().copied().find(|&x| x == low)
        } else if !q_trim.is_empty() {
            let low = q_trim.to_lowercase();
            if low.contains("рад") || low.contains("счаст") || low.contains("ура") || low.contains("happy") {
                Some("happy")
            } else if low.contains("смех") || low.contains("хах") || low.contains("лол") || low.contains("ржу") || low.contains("laugh") {
                Some("laugh")
            } else if low.contains("улыб") || low.contains("smile") {
                Some("smile")
            } else if low.contains("обним") || low.contains("hug") {
                Some("hug")
            } else if low.contains("глад") || low.contains("pat") {
                Some("pat")
            } else if low.contains("привет") || low.contains("пока") || low.contains("wave") || low.contains("хай") {
                Some("wave")
            } else if low.contains("подмиг") || low.contains("wink") {
                Some("wink")
            } else if low.contains("смущ") || low.contains("любов") || low.contains("мил") || low.contains("blush") {
                Some("blush")
            } else if low.contains("танц") || low.contains("dance") || low.contains("вайб") {
                Some("dance")
            } else if low.contains("крут") || low.contains("пафос") || low.contains("smug") || low.contains("имба") {
                Some("smug")
            } else if low.contains("аплод") || low.contains("браво") || low.contains("clap") {
                Some("clap")
            } else if low.contains("лайк") || low.contains("класс") || low.contains("ок") || low.contains("thumbs") {
                Some("thumbsup")
            } else if low.contains("плач") || low.contains("груст") || low.contains("cry") || low.contains("печал") {
                Some("cry")
            } else if low.contains("зл") || low.contains("обид") || low.contains("pout") {
                Some("pout")
            } else if low.contains("хз") || low.contains("плеч") || low.contains("shrug") {
                Some("shrug")
            } else if low.contains("фейспалм") || low.contains("рукалицо") || low.contains("кринж") || low.contains("facepalm") {
                Some("facepalm")
            } else if low.contains("сон") || low.contains("спат") || low.contains("sleep") {
                Some("sleep")
            } else if low.contains("шок") || low.contains("смотр") || low.contains("stare") {
                Some("stare")
            } else if low.contains("дума") || low.contains("think") {
                Some("think")
            } else if low.contains("нет") || low.contains("nope") {
                Some("nope")
            } else if low.contains("да") || low.contains("кив") || low.contains("nod") {
                Some("nod")
            } else {
                None
            }
        } else {
            Some("happy")
        };

        let url = if let Some(cat) = mapped_cat {
            format!("https://nekos.best/api/v2/{cat}?amount=16")
        } else {
            format!(
                "https://nekos.best/api/v2/search?query={}&type=2&amount=16",
                urlencoding::encode(q_trim)
            )
        };

        let resp = self
            .http
            .get(&url)
            .header("Accept", "application/json")
            .timeout(std::time::Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Не удалось загрузить GIF: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Сервис SFW GIF вернул HTTP {}.", resp.status().as_u16()));
        }

        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Некорректный ответ сервиса GIF: {e}"))?;

        let arr = body
            .get("results")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let cat_label = mapped_cat.unwrap_or("anime").to_string();
        let mut out = Vec::new();
        for item in arr {
            let Some(gif_url) = item.get("url").and_then(|v| v.as_str()) else {
                continue;
            };
            // Strict SFW allowlist: only verified nekos.best/api/v2/*.gif
            if !gif_url.starts_with("https://nekos.best/api/v2/") || !gif_url.ends_with(".gif") {
                continue;
            }
            let title = item
                .get("anime_name")
                .and_then(|v| v.as_str())
                .unwrap_or("Аниме GIF")
                .to_string();
            let width = item
                .pointer("/dimensions/width")
                .and_then(|v| v.as_u64())
                .unwrap_or(480) as u32;
            let height = item
                .pointer("/dimensions/height")
                .and_then(|v| v.as_u64())
                .unwrap_or(270) as u32;
            out.push(SafeGifItem {
                url: gif_url.to_string(),
                title,
                category: cat_label.clone(),
                width,
                height,
            });
        }
        Ok(out)
    }
}
