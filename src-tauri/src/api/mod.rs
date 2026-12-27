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
    AnimeDetail, CatalogFilter, CatalogResponse, CharacterSummary, HomeShowcase, SearchSuggestion,
};
use futures_util::future::join_all;
use reqwest::Client;
use std::sync::Arc;
use tracing::warn;

/// Orchestrates SQLite 24-hour caching (with stale offline fallback),
/// AniList GraphQL primary API, Jikan fallback, and parallel Shikimori Russian localization.
pub struct CatalogService {
    anilist: AniListClient,
    jikan: JikanClient,
    shikimori: ShikimoriClient,
    cache: Arc<SqliteCache>,
}

impl CatalogService {
    pub fn new(http: Client, cache: Arc<SqliteCache>) -> Self {
        Self {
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
}
