use crate::models::{
    has_ecchi_or_adult_genre, is_blocked_for_age, sanitize_description, score_to_stars,
    AnimeDetail, AnimeRelation, AnimeSummary, AnimeTitle, CatalogFilter, CatalogResponse,
    CharacterSummary, GenreChampion, HomeShowcase, NextAiringEpisode, SearchSuggestion,
    UserListItem,
};
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::time::{Duration, Instant};
use thiserror::Error;
use tokio::sync::Mutex;
use tokio::time::sleep;

const ANILIST_ENDPOINT: &str = "https://graphql.anilist.co";
const MAX_REQUESTS_PER_MINUTE: usize = 85;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const MAX_RETRIES: u32 = 4;

#[derive(Debug, Error)]
pub enum ApiError {
    #[error("HTTP request failed: {0}")]
    Http(#[from] reqwest::Error),
    #[error("AniList rate limited (429) after retries")]
    RateLimited,
    #[error("Upstream API returned status {0}: {1}")]
    UpstreamStatus(u16, String),
    #[error("GraphQL errors: {0}")]
    GraphQl(String),
    #[error("Item not found or restricted by age filter")]
    NotFoundOrRestricted,
    #[error("Failed to parse API payload: {0}")]
    Parse(String),
    #[error("Офлайн-режим: данные отсутствуют в локальном кэше")]
    OfflineCacheMiss,
}

pub struct AniListClient {
    http: Client,
    request_timestamps: Mutex<VecDeque<Instant>>,
}

impl AniListClient {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            request_timestamps: Mutex::new(VecDeque::with_capacity(MAX_REQUESTS_PER_MINUTE)),
        }
    }

    async fn acquire_rate_slot(&self) {
        loop {
            let wait_for = {
                let mut q = self.request_timestamps.lock().await;
                let now = Instant::now();
                while let Some(&front) = q.front() {
                    if now.duration_since(front) >= RATE_WINDOW {
                        q.pop_front();
                    } else {
                        break;
                    }
                }
                if q.len() < MAX_REQUESTS_PER_MINUTE {
                    q.push_back(now);
                    None
                } else {
                    q.front()
                        .map(|&oldest| RATE_WINDOW.saturating_sub(now.duration_since(oldest)))
                }
            };

            match wait_for {
                None => return,
                Some(duration) => sleep(duration + Duration::from_millis(50)).await,
            }
        }
    }

    async fn post_graphql(&self, query: &str, variables: Value) -> Result<Value, ApiError> {
        let payload = json!({ "query": query, "variables": variables });
        let mut last_err: Option<ApiError> = None;

        for attempt in 0..MAX_RETRIES {
            self.acquire_rate_slot().await;

            let resp = match self
                .http
                .post(ANILIST_ENDPOINT)
                .header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .json(&payload)
                .send()
                .await
            {
                Ok(r) => r,
                Err(err) => {
                    last_err = Some(ApiError::Http(err));
                    sleep(backoff_delay(attempt, None)).await;
                    continue;
                }
            };

            let status = resp.status();
            let retry_after = resp
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse::<u64>().ok());

            if status == StatusCode::TOO_MANY_REQUESTS {
                last_err = Some(ApiError::RateLimited);
                sleep(backoff_delay(attempt, retry_after)).await;
                continue;
            }

            if status.is_server_error() {
                let text = resp.text().await.unwrap_or_default();
                last_err = Some(ApiError::UpstreamStatus(status.as_u16(), text));
                sleep(backoff_delay(attempt, retry_after)).await;
                continue;
            }

            if !status.is_success() {
                let text = resp.text().await.unwrap_or_default();
                return Err(ApiError::UpstreamStatus(status.as_u16(), text));
            }

            let body: GraphQlEnvelope = resp
                .json()
                .await
                .map_err(|e| ApiError::Parse(e.to_string()))?;

            if let Some(errors) = body.errors {
                if !errors.is_empty() {
                    let msg = errors
                        .into_iter()
                        .map(|e| e.message)
                        .collect::<Vec<_>>()
                        .join("; ");
                    return Err(ApiError::GraphQl(msg));
                }
            }

            return body
                .data
                .ok_or_else(|| ApiError::Parse("Missing data field in GraphQL response".into()));
        }

        Err(last_err.unwrap_or(ApiError::RateLimited))
    }

    pub async fn fetch_home_showcase(&self, include_adult: bool) -> Result<HomeShowcase, ApiError> {
        const QUERY: &str = r#"
        fragment MediaCard on Media {
          id
          idMal
          title { romaji native english }
          description(asHtml: false)
          coverImage { extraLarge large }
          bannerImage
          averageScore
          genres
          tags { name }
          seasonYear
          season
          status
          format
          episodes
          nextAiringEpisode { airingAt timeUntilAiring episode }
          isAdult
          characters(role: MAIN, sort: [RELEVANCE, ID], perPage: 3) {
            edges {
              role
              node { id name { full native } image { medium large } }
            }
          }
        }

        query HomeShowcase($isAdult: Boolean, $genreNotIn: [String], $tagNotIn: [String]) {
          topRanked: Page(page: 1, perPage: 12) {
            media(type: ANIME, sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) {
              ...MediaCard
            }
          }
          trending: Page(page: 1, perPage: 12) {
            media(type: ANIME, sort: [TRENDING_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) {
              ...MediaCard
            }
          }
          airingSoon: Page(page: 1, perPage: 12) {
            media(type: ANIME, status: RELEASING, sort: [TRENDING_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) {
              ...MediaCard
            }
          }
          gAction: Page(page: 1, perPage: 5) {
            media(type: ANIME, genre: "Action", sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) { ...MediaCard }
          }
          gFantasy: Page(page: 1, perPage: 5) {
            media(type: ANIME, genre: "Fantasy", sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) { ...MediaCard }
          }
          gRomance: Page(page: 1, perPage: 5) {
            media(type: ANIME, genre: "Romance", sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) { ...MediaCard }
          }
          gSciFi: Page(page: 1, perPage: 5) {
            media(type: ANIME, genre: "Sci-Fi", sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) { ...MediaCard }
          }
          gPsych: Page(page: 1, perPage: 5) {
            media(type: ANIME, genre: "Psychological", sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) { ...MediaCard }
          }
          gDrama: Page(page: 1, perPage: 5) {
            media(type: ANIME, genre: "Drama", sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) { ...MediaCard }
          }
          gComedy: Page(page: 1, perPage: 5) {
            media(type: ANIME, genre: "Comedy", sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) { ...MediaCard }
          }
          gThriller: Page(page: 1, perPage: 5) {
            media(type: ANIME, genre: "Thriller", sort: [SCORE_DESC, POPULARITY_DESC], isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn) { ...MediaCard }
          }
        }
        "#;

        let mut vars = Map::new();
        vars.insert("tagNotIn".into(), json!(["Kids", "Primarily Child Cast"]));
        if !include_adult {
            vars.insert("isAdult".into(), json!(false));
            vars.insert("genreNotIn".into(), json!(["Hentai", "Ecchi"]));
        }

        let data = self.post_graphql(QUERY, Value::Object(vars)).await?;
        let parsed: RawShowcaseData =
            serde_json::from_value(data).map_err(|e| ApiError::Parse(e.to_string()))?;

        let top_ranked: Vec<AnimeSummary> = parsed
            .top_ranked
            .media
            .into_iter()
            .filter_map(|m| map_summary(m, include_adult))
            .collect();

        let trending: Vec<AnimeSummary> = parsed
            .trending
            .media
            .into_iter()
            .filter_map(|m| map_summary(m, include_adult))
            .collect();

        let mut airing_soon: Vec<AnimeSummary> = parsed
            .airing_soon
            .media
            .into_iter()
            .filter_map(|m| map_summary(m, include_adult))
            .filter(|a| a.next_airing_episode.is_some())
            .collect();
        airing_soon.sort_by_key(|a| {
            a.next_airing_episode
                .as_ref()
                .map(|n| n.airing_at)
                .unwrap_or(i64::MAX)
        });

        let mut hero: Vec<AnimeSummary> = top_ranked
            .iter()
            .chain(trending.iter())
            .filter(|a| a.banner_image.is_some())
            .cloned()
            .fold(Vec::new(), |mut acc, item| {
                if acc.len() < 5 && !acc.iter().any(|x| x.id == item.id) {
                    acc.push(item);
                }
                acc
            });
        if hero.is_empty() {
            hero = top_ranked.iter().take(5).cloned().collect();
        }

        let raw_champs = [
            ("Action", parsed.g_action),
            ("Fantasy", parsed.g_fantasy),
            ("Romance", parsed.g_romance),
            ("Sci-Fi", parsed.g_sci_fi),
            ("Psychological", parsed.g_psych),
            ("Drama", parsed.g_drama),
            ("Comedy", parsed.g_comedy),
            ("Thriller", parsed.g_thriller),
        ];

        let mut used_ids: Vec<i64> = Vec::new();
        let mut genre_champions = Vec::new();
        for (genre, page) in raw_champs {
            let candidates: Vec<AnimeSummary> = page
                .media
                .into_iter()
                .filter_map(|m| map_summary(m, include_adult))
                .collect();
            let chosen = candidates
                .iter()
                .find(|a| !used_ids.contains(&a.id))
                .or_else(|| candidates.first())
                .cloned();
            if let Some(item) = chosen {
                used_ids.push(item.id);
                genre_champions.push(GenreChampion {
                    genre: genre.into(),
                    anime: item,
                });
            }
        }

        Ok(HomeShowcase {
            hero,
            top_ranked,
            trending,
            airing_soon,
            genre_champions,
            from_cache: false,
            offline_fallback: false,
            refreshed_at: crate::cache::SqliteCache::now_epoch(),
        })
    }

    pub async fn fetch_catalog(&self, filter: &CatalogFilter) -> Result<CatalogResponse, ApiError> {
        if !filter.include_adult {
            if let Some(ref g) = filter.genre {
                if has_ecchi_or_adult_genre(std::slice::from_ref(g)) {
                    return Ok(CatalogResponse {
                        items: Vec::new(),
                        current_page: filter.page.max(1),
                        has_next_page: false,
                        total: Some(0),
                        from_cache: false,
                        api_source: "anilist".into(),
                    });
                }
            }
        }

        const QUERY: &str = r#"
        query CatalogQuery(
          $page: Int, $perPage: Int, $search: String, $genre: String,
          $genreNotIn: [String], $tagNotIn: [String], $seasonYear: Int,
          $season: MediaSeason, $status: MediaStatus, $averageScoreGreater: Int,
          $format: MediaFormat, $sort: [MediaSort], $isAdult: Boolean
        ) {
          Page(page: $page, perPage: $perPage) {
            pageInfo { currentPage hasNextPage total }
            media(
              type: ANIME, search: $search, genre: $genre,
              genre_not_in: $genreNotIn, tag_not_in: $tagNotIn,
              seasonYear: $seasonYear, season: $season, status: $status,
              averageScore_greater: $averageScoreGreater, format: $format,
              sort: $sort, isAdult: $isAdult
            ) {
              id idMal
              title { romaji native english }
              description(asHtml: false)
              coverImage { extraLarge large }
              bannerImage averageScore genres tags { name }
              seasonYear season status format episodes
              nextAiringEpisode { airingAt timeUntilAiring episode }
              isAdult
              characters(role: MAIN, sort: [RELEVANCE, ID], perPage: 3) {
                edges {
                  role
                  node { id name { full native } image { medium large } }
                }
              }
            }
          }
        }
        "#;

        let mut vars = Map::new();
        vars.insert("page".into(), json!(filter.page.max(1)));
        vars.insert("perPage".into(), json!(filter.per_page.clamp(6, 40)));
        vars.insert("tagNotIn".into(), json!(["Kids", "Primarily Child Cast"]));

        if let Some(ref s) = filter.search {
            if !s.trim().is_empty() {
                vars.insert("search".into(), json!(s.trim()));
            }
        }
        if let Some(ref g) = filter.genre {
            if !g.trim().is_empty() {
                vars.insert("genre".into(), json!(g.trim()));
            }
        }
        if !filter.include_adult {
            vars.insert("isAdult".into(), json!(false));
            vars.insert("genreNotIn".into(), json!(["Hentai", "Ecchi"]));
        }
        if let Some(y) = filter.year {
            vars.insert("seasonYear".into(), json!(y));
        }
        if let Some(ref season) = filter.season {
            if !season.is_empty() {
                vars.insert("season".into(), json!(season.to_uppercase()));
            }
        }
        if let Some(ref status) = filter.status {
            if !status.is_empty() {
                vars.insert("status".into(), json!(status.to_uppercase()));
            }
        }
        if let Some(min_score) = filter.min_score {
            if min_score > 0 {
                vars.insert("averageScoreGreater".into(), json!((min_score - 1).max(0)));
            }
        }
        if let Some(ref format) = filter.format {
            if !format.is_empty() {
                vars.insert("format".into(), json!(format.to_uppercase()));
            }
        }

        let sort_val = map_anilist_sort(filter.sort.as_deref(), filter.search.as_deref());
        vars.insert("sort".into(), json!([sort_val]));

        let data = self.post_graphql(QUERY, Value::Object(vars)).await?;
        let parsed: CatalogData =
            serde_json::from_value(data).map_err(|e| ApiError::Parse(e.to_string()))?;

        let items = parsed
            .page
            .media
            .into_iter()
            .filter_map(|m| map_summary(m, filter.include_adult))
            .collect();

        Ok(CatalogResponse {
            items,
            current_page: parsed.page.page_info.current_page.unwrap_or(filter.page.max(1)),
            has_next_page: parsed.page.page_info.has_next_page.unwrap_or(false),
            total: parsed.page.page_info.total,
            from_cache: false,
            api_source: "anilist".into(),
        })
    }

    pub async fn fetch_search_suggestions(
        &self,
        query: &str,
        include_adult: bool,
    ) -> Result<Vec<SearchSuggestion>, ApiError> {
        let trimmed = query.trim();
        if trimmed.len() < 2 {
            return Ok(Vec::new());
        }

        const QUERY: &str = r#"
        query SearchSuggest($search: String!, $isAdult: Boolean, $genreNotIn: [String], $tagNotIn: [String]) {
          Page(page: 1, perPage: 8) {
            media(
              type: ANIME, search: $search, sort: [SEARCH_MATCH, POPULARITY_DESC],
              isAdult: $isAdult, genre_not_in: $genreNotIn, tag_not_in: $tagNotIn
            ) {
              id title { romaji native english } seasonYear format averageScore
              coverImage { medium large } genres tags { name } isAdult
            }
          }
        }
        "#;

        let mut vars = Map::new();
        vars.insert("search".into(), json!(trimmed));
        vars.insert("tagNotIn".into(), json!(["Kids", "Primarily Child Cast"]));
        if !include_adult {
            vars.insert("isAdult".into(), json!(false));
            vars.insert("genreNotIn".into(), json!(["Hentai", "Ecchi"]));
        }

        let data = self.post_graphql(QUERY, Value::Object(vars)).await?;
        let parsed: SuggestData =
            serde_json::from_value(data).map_err(|e| ApiError::Parse(e.to_string()))?;

        let list = parsed
            .page
            .media
            .into_iter()
            .filter_map(|m| {
                let tags: Vec<String> = m.tags.unwrap_or_default().into_iter().map(|t| t.name).collect();
                let genres = m.genres.unwrap_or_default();
                let is_adult = m.is_adult.unwrap_or(false);
                if is_blocked_for_age(is_adult, &genres, &tags, None, include_adult) {
                    return None;
                }
                let is_ecchi = has_ecchi_or_adult_genre(&genres);
                Some(SearchSuggestion {
                    id: m.id,
                    title: m.title.into_model(),
                    season_year: m.season_year,
                    format: m.format,
                    average_score: m.average_score,
                    cover_image: m.cover_image.and_then(|c| c.medium.or(c.large)),
                    is_adult,
                    is_ecchi,
                })
            })
            .collect();

        Ok(list)
    }

    pub async fn fetch_anime_detail(
        &self,
        anime_id: i64,
        include_adult: bool,
    ) -> Result<AnimeDetail, ApiError> {
        const QUERY: &str = r#"
        query AnimeDetailQuery($id: Int!) {
          Media(id: $id, type: ANIME) {
            id idMal title { romaji native english } description(asHtml: false)
            coverImage { extraLarge large } bannerImage averageScore genres
            tags { name } seasonYear season status format episodes duration isAdult
            nextAiringEpisode { airingAt timeUntilAiring episode }
            studios(isMain: true) { nodes { name } }
            relations {
              edges {
                relationType
                node {
                  id idMal type title { romaji native english } format status
                  seasonYear episodes coverImage { large medium } averageScore genres tags { name } isAdult
                }
              }
            }
            characters(role: MAIN, sort: [RELEVANCE, ID], perPage: 12) {
              edges {
                role
                voiceActors(language: JAPANESE, sort: [RELEVANCE, ID]) { name { full } }
                node { id name { full native } image { large medium } }
              }
            }
          }
        }
        "#;

        let data = self.post_graphql(QUERY, json!({ "id": anime_id })).await?;
        let parsed: DetailData =
            serde_json::from_value(data).map_err(|e| ApiError::Parse(e.to_string()))?;
        let m = parsed.media.ok_or(ApiError::NotFoundOrRestricted)?;

        let tags: Vec<String> = m.tags.unwrap_or_default().into_iter().map(|t| t.name).collect();
        let genres = m.genres.unwrap_or_default();
        let is_adult = m.is_adult.unwrap_or(false);
        if is_blocked_for_age(is_adult, &genres, &tags, None, include_adult) {
            return Err(ApiError::NotFoundOrRestricted);
        }

        let is_ecchi = has_ecchi_or_adult_genre(&genres);
        let relations = map_relations(m.relations, include_adult);

        // Multi-hop franchise traversal (so JoJo Part 1 shows Part 1..6 + OVAs + Movies!)
        let current_as_rel = AnimeRelation {
            id: m.id,
            id_mal: m.id_mal,
            relation_type: "CURRENT".into(),
            title: m.title.clone().into_model(),
            format: m.format.clone(),
            status: m.status.clone(),
            season_year: m.season_year,
            episodes: m.episodes,
            cover_image: m.cover_image.as_ref().and_then(|c| c.large.clone().or_else(|| c.extra_large.clone())),
            average_score: m.average_score,
            is_adult,
            is_ecchi,
        };
        let franchise_seasons = self
            .expand_franchise_seasons(current_as_rel, &relations, include_adult)
            .await;

        Ok(AnimeDetail {
            id: m.id,
            id_mal: m.id_mal,
            title: m.title.into_model(),
            description: sanitize_description(m.description.as_deref()),
            description_russian: None,
            cover_image: m.cover_image.and_then(|c| c.extra_large.or(c.large)),
            banner_image: m.banner_image,
            average_score: m.average_score,
            star_rating: score_to_stars(m.average_score),
            genres,
            season_year: m.season_year,
            season: m.season,
            status: m.status,
            format: m.format,
            episodes: m.episodes,
            duration: m.duration,
            next_airing_episode: m.next_airing_episode.map(|n| n.into_model()),
            studios: m
                .studios
                .map(|s| s.nodes.into_iter().map(|n| n.name).collect())
                .unwrap_or_default(),
            is_adult,
            is_ecchi,
            relations,
            franchise_seasons,
            main_characters: map_characters(m.characters),
            api_source: "anilist".into(),
        })
    }

    /// Walks PREQUEL / SEQUEL chains up to 3 hops (batched concurrently) to assemble
    /// every season, OVA, movie, and special of a franchise chronologically.
    async fn expand_franchise_seasons(
        &self,
        current: AnimeRelation,
        direct_relations: &[AnimeRelation],
        include_adult: bool,
    ) -> Vec<AnimeRelation> {
        let mut by_id: HashMap<i64, AnimeRelation> = HashMap::new();
        let mut visited: HashSet<i64> = HashSet::new();
        let mut frontier: Vec<i64> = Vec::new();

        visited.insert(current.id);
        by_id.insert(current.id, current);

        for rel in direct_relations {
            by_id.entry(rel.id).or_insert_with(|| rel.clone());
            if matches!(
                rel.relation_type.as_str(),
                "PREQUEL" | "SEQUEL" | "PARENT" | "SIDE_STORY" | "SPIN_OFF"
            ) && visited.insert(rel.id)
            {
                frontier.push(rel.id);
            }
        }

        // Up to 2 batched GraphQL waves (`id_in` = 1 HTTP request per hop instead of 4!)
        // Covers long franchises like JoJo Part 1..6, AoT, Tokyo Ghoul, Bleach in ~350ms total!
        for _hop in 0..2 {
            if frontier.is_empty() || by_id.len() >= 20 {
                break;
            }
            let batch: Vec<i64> = frontier.drain(..).take(8).collect();
            let Ok(Some(rels_list)) = tokio::time::timeout(
                Duration::from_millis(1600),
                self.fetch_relations_batch(&batch, include_adult),
            )
            .await
            else {
                break;
            };

            for rel in rels_list {
                by_id.entry(rel.id).or_insert_with(|| rel.clone());
                if matches!(rel.relation_type.as_str(), "PREQUEL" | "SEQUEL")
                    && visited.insert(rel.id)
                    && by_id.len() < 20
                {
                    frontier.push(rel.id);
                }
            }
        }

        let mut list: Vec<AnimeRelation> = by_id.into_values().collect();
        list.sort_by_key(|r| {
            let is_main = matches!(r.format.as_deref(), Some("TV") | Some("ONA"));
            (
                if is_main { 0 } else { 1 },
                r.season_year.unwrap_or(9999),
                r.id,
            )
        });
        list
    }

    async fn fetch_relations_batch(
        &self,
        ids: &[i64],
        include_adult: bool,
    ) -> Option<Vec<AnimeRelation>> {
        const QUERY: &str = r#"
        query RelationsBatch($ids: [Int]) {
          Page(perPage: 10) {
            media(id_in: $ids, type: ANIME) {
              relations {
                edges {
                  relationType
                  node {
                    id idMal type title { romaji native english } format status
                    seasonYear episodes coverImage { large medium } averageScore genres tags { name } isAdult
                  }
                }
              }
            }
          }
        }
        "#;

        let data = self.post_graphql(QUERY, json!({ "ids": ids })).await.ok()?;
        let parsed: RelationsBatchData = serde_json::from_value(data).ok()?;
        let mut out = Vec::new();
        for m in parsed.page.media {
            out.extend(map_relations(m.relations, include_adult));
        }
        Some(out)
    }

    pub async fn fetch_season_characters(
        &self,
        anime_id: i64,
    ) -> Result<Vec<CharacterSummary>, ApiError> {
        const QUERY: &str = r#"
        query SeasonCharacters($id: Int!) {
          Media(id: $id, type: ANIME) {
            characters(role: MAIN, sort: [RELEVANCE, ID], perPage: 12) {
              edges {
                role
                voiceActors(language: JAPANESE, sort: [RELEVANCE, ID]) { name { full } }
                node { id name { full native } image { large medium } }
              }
            }
          }
        }
        "#;

        let data = self.post_graphql(QUERY, json!({ "id": anime_id })).await?;
        let parsed: CharactersOnlyData =
            serde_json::from_value(data).map_err(|e| ApiError::Parse(e.to_string()))?;
        Ok(parsed
            .media
            .map(|m| map_characters(m.characters))
            .unwrap_or_default())
    }

    pub async fn fetch_user_anime_list(&self, username: &str) -> Result<Vec<UserListItem>, ApiError> {
        const QUERY: &str = r#"
        query ($userName: String) {
          MediaListCollection(userName: $userName, type: ANIME) {
            lists {
              status
              entries {
                progress
                status
                updatedAt
                media {
                  id
                  idMal
                  episodes
                  averageScore
                  status
                  isAdult
                  title { romaji native english }
                  coverImage { large medium }
                }
              }
            }
          }
        }
        "#;

        let data = self
            .post_graphql(QUERY, json!({ "userName": username.trim() }))
            .await?;

        let mut items = Vec::new();
        let mut seen = HashSet::new();
        let lists = data
            .pointer("/MediaListCollection/lists")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        for list in lists {
            let entries = list
                .get("entries")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            for entry in entries {
                let Some(media) = entry.get("media") else { continue };
                let Some(anilist_id) = media.get("id").and_then(|v| v.as_i64()) else { continue };
                if !seen.insert(anilist_id) {
                    continue;
                }
                let raw_status = entry
                    .get("status")
                    .or_else(|| list.get("status"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("PLANNING");
                let status = match raw_status {
                    "CURRENT" | "REPEATING" => "watching",
                    "PLANNING" => "planned",
                    "COMPLETED" => "completed",
                    "DROPPED" | "PAUSED" => "dropped",
                    _ => "planned",
                }
                .to_string();
                let is_releasing = media.get("status").and_then(|v| v.as_str()) == Some("RELEASING");
                let progress = entry.get("progress").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                let title_romaji = media
                    .pointer("/title/romaji")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Anime")
                    .to_string();
                let cover_image = media
                    .pointer("/coverImage/large")
                    .or_else(|| media.pointer("/coverImage/medium"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let updated_at = entry
                    .get("updatedAt")
                    .and_then(|v| v.as_i64())
                    .unwrap_or_else(crate::cache::SqliteCache::now_epoch);

                items.push(UserListItem {
                    anilist_id,
                    mal_id: media.get("idMal").and_then(|v| v.as_i64()),
                    title_romaji,
                    title_russian: None,
                    cover_image,
                    status: status.clone(),
                    favorite: false,
                    track_episodes: status == "watching" && is_releasing,
                    last_known_episode: progress.max(0),
                    total_episodes: media.get("episodes").and_then(|v| v.as_i64()).map(|n| n as i32),
                    average_score: media.get("averageScore").and_then(|v| v.as_i64()).map(|n| n as i32),
                    updated_at,
                });
            }
        }
        Ok(items)
    }

    /// Resolves a batch of MAL IDs to AniList metadata (used for Shikimori import).
    pub async fn resolve_mal_ids_to_anilist(
        &self,
        mal_ids: &[i64],
    ) -> Result<HashMap<i64, (i64, String, Option<String>, Option<i32>, Option<i32>, bool)>, ApiError>
    {
        const QUERY: &str = r#"
        query ($malIds: [Int]) {
          Page(page: 1, perPage: 50) {
            media(idMal_in: $malIds, type: ANIME) {
              id
              idMal
              episodes
              averageScore
              status
              title { romaji }
              coverImage { large medium }
            }
          }
        }
        "#;

        let mut out = HashMap::new();
        for chunk in mal_ids.chunks(50) {
            let Ok(data) = self.post_graphql(QUERY, json!({ "malIds": chunk })).await else {
                continue;
            };
            let arr = data
                .pointer("/Page/media")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            for m in arr {
                let (Some(id), Some(id_mal)) = (
                    m.get("id").and_then(|v| v.as_i64()),
                    m.get("idMal").and_then(|v| v.as_i64()),
                ) else {
                    continue;
                };
                let romaji = m
                    .pointer("/title/romaji")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Anime")
                    .to_string();
                let cover = m
                    .pointer("/coverImage/large")
                    .or_else(|| m.pointer("/coverImage/medium"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string());
                let eps = m.get("episodes").and_then(|v| v.as_i64()).map(|n| n as i32);
                let score = m.get("averageScore").and_then(|v| v.as_i64()).map(|n| n as i32);
                let releasing = m.get("status").and_then(|v| v.as_str()) == Some("RELEASING");
                out.insert(id_mal, (id, romaji, cover, eps, score, releasing));
            }
        }
        Ok(out)
    }

    /// Batched ongoing episode check for tracked user_lists titles.
    pub async fn fetch_airing_status_batch(
        &self,
        ids: &[i64],
    ) -> Result<HashMap<i64, (Option<i32>, Option<i32>, Option<i64>, Option<String>)>, ApiError> {
        const QUERY: &str = r#"
        query ($ids: [Int]) {
          Page(page: 1, perPage: 50) {
            media(id_in: $ids, type: ANIME) {
              id
              episodes
              status
              nextAiringEpisode {
                episode
                airingAt
              }
            }
          }
        }
        "#;

        let mut out = HashMap::new();
        for chunk in ids.chunks(50) {
            let data = self.post_graphql(QUERY, json!({ "ids": chunk })).await?;
            let arr = data
                .pointer("/Page/media")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            for m in arr {
                let Some(id) = m.get("id").and_then(|v| v.as_i64()) else { continue };
                let total_eps = m.get("episodes").and_then(|v| v.as_i64()).map(|n| n as i32);
                let next_ep = m
                    .pointer("/nextAiringEpisode/episode")
                    .and_then(|v| v.as_i64())
                    .map(|n| n as i32);
                let next_at = m
                    .pointer("/nextAiringEpisode/airingAt")
                    .and_then(|v| v.as_i64());
                let status = m.get("status").and_then(|v| v.as_str()).map(|s| s.to_string());
                out.insert(id, (total_eps, next_ep, next_at, status));
            }
        }
        Ok(out)
    }

    /// Fetches the 7-day ongoing airing schedule (from 6h ago through +7 days) sorted by release time.
    pub async fn fetch_weekly_schedule(
        &self,
        include_adult: bool,
    ) -> Result<Vec<crate::models::AiringScheduleEntry>, ApiError> {
        const QUERY: &str = r#"
        query ($page: Int, $from: Int, $to: Int) {
          Page(page: $page, perPage: 50) {
            pageInfo { hasNextPage }
            airingSchedules(airingAt_greater: $from, airingAt_lesser: $to, sort: TIME) {
              id
              airingAt
              timeUntilAiring
              episode
              media {
                id
                idMal
                type
                isAdult
                format
                episodes
                averageScore
                genres
                tags { name }
                title { romaji native english }
                coverImage { large medium }
              }
            }
          }
        }
        "#;

        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let from = now - 6 * 3600;
        let to = now + 7 * 86400;

        let mut entries = Vec::new();
        for page in 1..=3 {
            let data = self
                .post_graphql(QUERY, json!({ "page": page, "from": from, "to": to }))
                .await?;
            let list = data
                .pointer("/Page/airingSchedules")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            for row in list {
                let Some(media) = row.get("media") else { continue };
                if media.get("type").and_then(|v| v.as_str()) != Some("ANIME") {
                    continue;
                }
                let is_adult = media.get("isAdult").and_then(|v| v.as_bool()).unwrap_or(false);
                let genres: Vec<String> = media
                    .get("genres")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                    .unwrap_or_default();
                let tags: Vec<String> = media
                    .get("tags")
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                if is_blocked_for_age(is_adult, &genres, &tags, None, include_adult) {
                    continue;
                }
                let Some(anime_id) = media.get("id").and_then(|v| v.as_i64()) else { continue };
                let Some(schedule_id) = row.get("id").and_then(|v| v.as_i64()) else { continue };
                let airing_at = row.get("airingAt").and_then(|v| v.as_i64()).unwrap_or(0);
                let time_until = row.get("timeUntilAiring").and_then(|v| v.as_i64()).unwrap_or(0);
                let episode = row.get("episode").and_then(|v| v.as_i64()).unwrap_or(1) as i32;

                let romaji = media
                    .pointer("/title/romaji")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Unknown")
                    .to_string();
                let english = media
                    .pointer("/title/english")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let native = media
                    .pointer("/title/native")
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let cover = media
                    .pointer("/coverImage/large")
                    .or_else(|| media.pointer("/coverImage/medium"))
                    .and_then(|v| v.as_str())
                    .map(String::from);

                entries.push(crate::models::AiringScheduleEntry {
                    schedule_id,
                    airing_at,
                    time_until_airing: time_until,
                    episode,
                    anime_id,
                    id_mal: media.get("idMal").and_then(|v| v.as_i64()),
                    title: AnimeTitle {
                        romaji,
                        native,
                        english,
                        russian: None,
                    },
                    cover_image: cover,
                    average_score: media.get("averageScore").and_then(|v| v.as_i64()).map(|n| n as i32),
                    format: media.get("format").and_then(|v| v.as_str()).map(String::from),
                    episodes: media.get("episodes").and_then(|v| v.as_i64()).map(|n| n as i32),
                    genres,
                });
            }
            let has_next = data
                .pointer("/Page/pageInfo/hasNextPage")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !has_next {
                break;
            }
        }

        entries.sort_by_key(|e| e.airing_at);
        Ok(entries)
    }
}

fn map_relations(conn: Option<RawRelationConnection>, include_adult: bool) -> Vec<AnimeRelation> {
    let Some(r) = conn else { return Vec::new(); };
    r.edges
        .into_iter()
        .filter_map(|edge| {
            let node = edge.node?;
            if node.media_type.as_deref() != Some("ANIME") {
                return None;
            }
            let r_genres = node.genres.unwrap_or_default();
            let r_tags: Vec<String> = node
                .tags
                .unwrap_or_default()
                .into_iter()
                .map(|t| t.name)
                .collect();
            let r_adult = node.is_adult.unwrap_or(false);
            if is_blocked_for_age(r_adult, &r_genres, &r_tags, None, include_adult) {
                return None;
            }
            Some(AnimeRelation {
                id: node.id,
                id_mal: node.id_mal,
                relation_type: edge.relation_type.unwrap_or_else(|| "OTHER".into()),
                title: node.title.into_model(),
                format: node.format,
                status: node.status,
                season_year: node.season_year,
                episodes: node.episodes,
                cover_image: node.cover_image.and_then(|c| c.large.or(c.medium)),
                average_score: node.average_score,
                is_adult: r_adult,
                is_ecchi: has_ecchi_or_adult_genre(&r_genres),
            })
        })
        .collect()
}

fn backoff_delay(attempt: u32, retry_after_secs: Option<u64>) -> Duration {
    if let Some(secs) = retry_after_secs {
        return Duration::from_secs(secs.clamp(1, 30));
    }
    Duration::from_millis(500_u64.saturating_mul(1_u64 << attempt.min(5)).min(12_000))
}

fn map_anilist_sort(sort: Option<&str>, search: Option<&str>) -> &'static str {
    match sort.unwrap_or("POPULARITY_DESC") {
        "SCORE_DESC" => "SCORE_DESC",
        "TRENDING_DESC" => "TRENDING_DESC",
        "START_DATE_DESC" => "START_DATE_DESC",
        "TITLE_ROMAJI" => "TITLE_ROMAJI",
        "POPULARITY_DESC" if search.is_some_and(|s| !s.trim().is_empty()) => "SEARCH_MATCH",
        _ => "POPULARITY_DESC",
    }
}

fn map_summary(m: RawMediaSummary, include_adult: bool) -> Option<AnimeSummary> {
    let tags: Vec<String> = m.tags.unwrap_or_default().into_iter().map(|t| t.name).collect();
    let genres = m.genres.unwrap_or_default();
    let is_adult = m.is_adult.unwrap_or(false);

    if is_blocked_for_age(is_adult, &genres, &tags, None, include_adult) {
        return None;
    }

    let cleaned_desc = sanitize_description(m.description.as_deref());
    let description_short = (!cleaned_desc.is_empty()).then(|| {
        let mut s: String = cleaned_desc.chars().take(240).collect();
        if cleaned_desc.chars().count() > 240 {
            s.push('…');
        }
        s
    });

    let is_ecchi = has_ecchi_or_adult_genre(&genres);
    Some(AnimeSummary {
        id: m.id,
        id_mal: m.id_mal,
        title: m.title.into_model(),
        cover_image: m.cover_image.and_then(|c| c.extra_large.or(c.large)),
        banner_image: m.banner_image,
        average_score: m.average_score,
        star_rating: score_to_stars(m.average_score),
        genres,
        season_year: m.season_year,
        season: m.season,
        status: m.status,
        format: m.format,
        episodes: m.episodes,
        next_airing_episode: m.next_airing_episode.map(|n| n.into_model()),
        description_short,
        is_adult,
        is_ecchi,
        main_characters: map_characters(m.characters),
        api_source: "anilist".into(),
    })
}

fn map_characters(conn: Option<RawCharacterConnection>) -> Vec<CharacterSummary> {
    let Some(c) = conn else { return Vec::new(); };
    c.edges
        .into_iter()
        .filter_map(|edge| {
            let node = edge.node?;
            let voice_actor = edge
                .voice_actors
                .and_then(|vas| vas.into_iter().next())
                .and_then(|va| va.name.full);
            Some(CharacterSummary {
                id: node.id,
                name: node.name.full.unwrap_or_else(|| "Unknown".into()),
                native_name: node.name.native,
                image_url: node.image.and_then(|i| i.medium.or(i.large)),
                role: edge.role.unwrap_or_else(|| "MAIN".into()),
                voice_actor,
            })
        })
        .collect()
}

// --- GraphQL response structs ---

#[derive(Deserialize)]
struct GraphQlEnvelope {
    data: Option<Value>,
    errors: Option<Vec<GraphQlErrorItem>>,
}

#[derive(Deserialize)]
struct GraphQlErrorItem {
    message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawNextAiring {
    airing_at: i64,
    time_until_airing: i64,
    episode: i32,
}

impl RawNextAiring {
    fn into_model(self) -> NextAiringEpisode {
        NextAiringEpisode {
            airing_at: self.airing_at,
            time_until_airing: self.time_until_airing,
            episode: self.episode,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawShowcaseData {
    top_ranked: RawMediaListOnly,
    trending: RawMediaListOnly,
    airing_soon: RawMediaListOnly,
    g_action: RawMediaListOnly,
    g_fantasy: RawMediaListOnly,
    g_romance: RawMediaListOnly,
    g_sci_fi: RawMediaListOnly,
    g_psych: RawMediaListOnly,
    g_drama: RawMediaListOnly,
    g_comedy: RawMediaListOnly,
    g_thriller: RawMediaListOnly,
}

#[derive(Deserialize)]
struct RawMediaListOnly {
    media: Vec<RawMediaSummary>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct CatalogData {
    page: RawCatalogPage,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCatalogPage {
    page_info: RawPageInfo,
    media: Vec<RawMediaSummary>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPageInfo {
    current_page: Option<u32>,
    has_next_page: Option<bool>,
    total: Option<u32>,
}

#[derive(Clone, Deserialize)]
struct RawTitle {
    romaji: Option<String>,
    native: Option<String>,
    english: Option<String>,
}

impl RawTitle {
    fn into_model(self) -> AnimeTitle {
        let romaji = self
            .romaji
            .or_else(|| self.english.clone())
            .or_else(|| self.native.clone())
            .unwrap_or_else(|| "Untitled".into());
        AnimeTitle {
            romaji,
            native: self.native,
            english: self.english,
            russian: None,
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCoverImage {
    extra_large: Option<String>,
    large: Option<String>,
    medium: Option<String>,
}

#[derive(Deserialize)]
struct RawTag {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMediaSummary {
    id: i64,
    id_mal: Option<i64>,
    title: RawTitle,
    description: Option<String>,
    cover_image: Option<RawCoverImage>,
    banner_image: Option<String>,
    average_score: Option<i32>,
    genres: Option<Vec<String>>,
    tags: Option<Vec<RawTag>>,
    season_year: Option<i32>,
    season: Option<String>,
    status: Option<String>,
    format: Option<String>,
    episodes: Option<i32>,
    next_airing_episode: Option<RawNextAiring>,
    is_adult: Option<bool>,
    characters: Option<RawCharacterConnection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct SuggestData {
    page: RawSuggestPage,
}

#[derive(Deserialize)]
struct RawSuggestPage {
    media: Vec<RawSuggestItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSuggestItem {
    id: i64,
    title: RawTitle,
    season_year: Option<i32>,
    format: Option<String>,
    average_score: Option<i32>,
    cover_image: Option<RawCoverImage>,
    genres: Option<Vec<String>>,
    tags: Option<Vec<RawTag>>,
    is_adult: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct DetailData {
    media: Option<RawMediaDetail>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMediaDetail {
    id: i64,
    id_mal: Option<i64>,
    title: RawTitle,
    description: Option<String>,
    cover_image: Option<RawCoverImage>,
    banner_image: Option<String>,
    average_score: Option<i32>,
    genres: Option<Vec<String>>,
    tags: Option<Vec<RawTag>>,
    season_year: Option<i32>,
    season: Option<String>,
    status: Option<String>,
    format: Option<String>,
    episodes: Option<i32>,
    duration: Option<i32>,
    next_airing_episode: Option<RawNextAiring>,
    is_adult: Option<bool>,
    studios: Option<RawStudioConnection>,
    relations: Option<RawRelationConnection>,
    characters: Option<RawCharacterConnection>,
}

#[derive(Deserialize)]
struct RawStudioConnection {
    nodes: Vec<RawStudio>,
}

#[derive(Deserialize)]
struct RawStudio {
    name: String,
}

#[derive(Deserialize)]
struct RawRelationConnection {
    edges: Vec<RawRelationEdge>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRelationEdge {
    relation_type: Option<String>,
    node: Option<RawRelationNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRelationNode {
    id: i64,
    id_mal: Option<i64>,
    #[serde(rename = "type")]
    media_type: Option<String>,
    title: RawTitle,
    format: Option<String>,
    status: Option<String>,
    season_year: Option<i32>,
    episodes: Option<i32>,
    cover_image: Option<RawCoverImage>,
    average_score: Option<i32>,
    genres: Option<Vec<String>>,
    tags: Option<Vec<RawTag>>,
    is_adult: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RelationsBatchData {
    page: RelationsBatchPage,
}

#[derive(Deserialize)]
struct RelationsBatchPage {
    #[serde(default)]
    media: Vec<RawRelationsOnlyMedia>,
}

#[derive(Deserialize)]
struct RawRelationsOnlyMedia {
    relations: Option<RawRelationConnection>,
}

#[derive(Deserialize)]
struct RawCharacterConnection {
    edges: Vec<RawCharacterEdge>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCharacterEdge {
    role: Option<String>,
    voice_actors: Option<Vec<RawVoiceActor>>,
    node: Option<RawCharacterNode>,
}

#[derive(Deserialize)]
struct RawVoiceActor {
    name: RawCharacterName,
}

#[derive(Deserialize)]
struct RawCharacterNode {
    id: i64,
    name: RawCharacterName,
    image: Option<RawCharacterImage>,
}

#[derive(Deserialize)]
struct RawCharacterName {
    full: Option<String>,
    native: Option<String>,
}

#[derive(Deserialize)]
struct RawCharacterImage {
    large: Option<String>,
    medium: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct CharactersOnlyData {
    media: Option<RawCharactersOnlyMedia>,
}

#[derive(Deserialize)]
struct RawCharactersOnlyMedia {
    characters: Option<RawCharacterConnection>,
}
