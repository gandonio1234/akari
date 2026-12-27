use crate::api::anilist::ApiError;
use crate::models::{
    has_ecchi_or_adult_genre, is_blocked_for_age, sanitize_description, score_to_stars,
    AnimeDetail, AnimeSummary, AnimeTitle, CatalogFilter, CatalogResponse, CharacterSummary,
    SearchSuggestion,
};
use reqwest::{Client, StatusCode};
use serde::Deserialize;
use std::time::Duration;
use tokio::time::sleep;

const JIKAN_BASE: &str = "https://api.jikan.moe/v4";
/// MAL genre IDs to exclude: Kids (15), Hentai (12), Erotica (49), Ecchi (9).
const JIKAN_KIDS_GENRE_ID: &str = "15";

pub struct JikanClient {
    http: Client,
}

impl JikanClient {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    async fn get_json<T: for<'de> Deserialize<'de>>(&self, url: &str) -> Result<T, ApiError> {
        let mut last_err = None;
        for attempt in 0..3_u32 {
            let resp = match self.http.get(url).send().await {
                Ok(r) => r,
                Err(e) => {
                    last_err = Some(ApiError::Http(e));
                    sleep(Duration::from_millis(600 * (1 << attempt))).await;
                    continue;
                }
            };

            let status = resp.status();
            if status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error() {
                last_err = Some(ApiError::UpstreamStatus(
                    status.as_u16(),
                    "Jikan temporarily unavailable".into(),
                ));
                sleep(Duration::from_millis(900 * (1 << attempt))).await;
                continue;
            }
            if !status.is_success() {
                let text = resp.text().await.unwrap_or_default();
                return Err(ApiError::UpstreamStatus(status.as_u16(), text));
            }

            return resp
                .json::<T>()
                .await
                .map_err(|e| ApiError::Parse(e.to_string()));
        }
        Err(last_err.unwrap_or(ApiError::RateLimited))
    }

    pub async fn fetch_catalog(&self, filter: &CatalogFilter) -> Result<CatalogResponse, ApiError> {
        let mut params: Vec<(String, String)> = vec![
            ("page".into(), filter.page.max(1).to_string()),
            ("limit".into(), filter.per_page.clamp(6, 25).to_string()),
        ];

        if !filter.include_adult {
            params.push(("sfw".into(), "true".into()));
            params.push(("genres_exclude".into(), format!("{JIKAN_KIDS_GENRE_ID},9,12,49")));
        } else {
            params.push(("genres_exclude".into(), JIKAN_KIDS_GENRE_ID.into()));
        }

        if let Some(ref s) = filter.search {
            if !s.trim().is_empty() {
                params.push(("q".into(), s.trim().to_string()));
            }
        }
        if let Some(ref g) = filter.genre {
            if let Some(id) = map_genre_to_mal_id(g) {
                params.push(("genres".into(), id.to_string()));
            }
        }
        if let Some(ref status) = filter.status {
            let mapped = match status.to_uppercase().as_str() {
                "RELEASING" => Some("airing"),
                "FINISHED" => Some("complete"),
                "NOT_YET_RELEASED" => Some("upcoming"),
                _ => None,
            };
            if let Some(st) = mapped {
                params.push(("status".into(), st.into()));
            }
        }
        if let Some(ref fmt) = filter.format {
            let mapped = match fmt.to_uppercase().as_str() {
                "TV" => Some("tv"),
                "MOVIE" => Some("movie"),
                "OVA" => Some("ova"),
                "ONA" => Some("ona"),
                "SPECIAL" => Some("special"),
                _ => None,
            };
            if let Some(f) = mapped {
                params.push(("type".into(), f.into()));
            }
        }
        if let Some(min_score) = filter.min_score {
            if min_score > 0 {
                params.push(("min_score".into(), format!("{:.1}", min_score as f32 / 10.0)));
            }
        }
        if let Some(year) = filter.year {
            params.push(("start_date".into(), format!("{year}-01-01")));
            params.push(("end_date".into(), format!("{year}-12-31")));
        }

        let (order_by, sort_dir) = match filter.sort.as_deref().unwrap_or("POPULARITY_DESC") {
            "SCORE_DESC" => ("score", "desc"),
            "START_DATE_DESC" => ("start_date", "desc"),
            "TITLE_ROMAJI" => ("title", "asc"),
            _ => ("members", "desc"),
        };
        params.push(("order_by".into(), order_by.into()));
        params.push(("sort".into(), sort_dir.into()));

        let query_str = params
            .into_iter()
            .map(|(k, v)| format!("{}={}", urlencoding::encode(&k), urlencoding::encode(&v)))
            .collect::<Vec<_>>()
            .join("&");

        let url = format!("{JIKAN_BASE}/anime?{query_str}");
        let resp: JikanListResponse = self.get_json(&url).await?;

        let items = resp
            .data
            .into_iter()
            .filter_map(|item| map_jikan_summary(item, filter.include_adult))
            .collect();

        Ok(CatalogResponse {
            items,
            current_page: resp.pagination.current_page.unwrap_or(filter.page.max(1)),
            has_next_page: resp.pagination.has_next_page.unwrap_or(false),
            total: resp.pagination.items.and_then(|i| i.total),
            from_cache: false,
            api_source: "jikan".into(),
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
        let sfw = if include_adult { "" } else { "&sfw=true" };
        let url = format!(
            "{JIKAN_BASE}/anime?q={}&limit=8&genres_exclude={}{sfw}",
            urlencoding::encode(trimmed),
            if include_adult { "15" } else { "15,9,12,49" }
        );
        let resp: JikanListResponse = self.get_json(&url).await?;

        Ok(resp
            .data
            .into_iter()
            .filter_map(|item| {
                let genres: Vec<String> = item.genres.into_iter().map(|g| g.name).collect();
                let is_adult = item
                    .rating
                    .as_deref()
                    .is_some_and(|r| r.contains("Rx") || r.contains("R+"));
                if is_blocked_for_age(
                    is_adult,
                    &genres,
                    &[],
                    item.rating.as_deref(),
                    include_adult,
                ) {
                    return None;
                }
                let is_ecchi = has_ecchi_or_adult_genre(&genres);
                Some(SearchSuggestion {
                    id: item.mal_id,
                    title: AnimeTitle {
                        romaji: item.title,
                        native: item.title_japanese,
                        english: item.title_english,
                        russian: None,
                    },
                    season_year: item.year,
                    format: item.media_type,
                    average_score: item.score.map(|s| (s * 10.0).round() as i32),
                    cover_image: item.images.jpg.image_url,
                    is_adult,
                    is_ecchi,
                })
            })
            .collect())
    }

    pub async fn fetch_anime_detail(
        &self,
        mal_id: i64,
        include_adult: bool,
    ) -> Result<AnimeDetail, ApiError> {
        let url = format!("{JIKAN_BASE}/anime/{mal_id}/full");
        let resp: JikanSingleResponse = self.get_json(&url).await?;
        let item = resp.data;

        let genres: Vec<String> = item.genres.into_iter().map(|g| g.name).collect();
        let is_adult = item
            .rating
            .as_deref()
            .is_some_and(|r| r.contains("Rx") || r.contains("R+"));
        if is_blocked_for_age(
            is_adult,
            &genres,
            &[],
            item.rating.as_deref(),
            include_adult,
        ) {
            return Err(ApiError::NotFoundOrRestricted);
        }

        let main_characters = self.fetch_characters(mal_id).await.unwrap_or_default();
        let average_score = item.score.map(|s| (s * 10.0).round() as i32);
        let is_ecchi = has_ecchi_or_adult_genre(&genres);

        Ok(AnimeDetail {
            id: item.mal_id,
            id_mal: Some(item.mal_id),
            title: AnimeTitle {
                romaji: item.title,
                native: item.title_japanese,
                english: item.title_english,
                russian: None,
            },
            description: sanitize_description(item.synopsis.as_deref()),
            description_russian: None,
            cover_image: item.images.jpg.large_image_url.or(item.images.jpg.image_url),
            banner_image: None,
            average_score,
            star_rating: score_to_stars(average_score),
            genres,
            season_year: item.year,
            season: item.season.map(|s| s.to_uppercase()),
            status: map_jikan_status(item.status.as_deref()),
            format: item.media_type,
            episodes: item.episodes,
            duration: None,
            next_airing_episode: None,
            studios: item.studios.into_iter().map(|s| s.name).collect(),
            is_adult,
            is_ecchi,
            relations: Vec::new(),
            franchise_seasons: Vec::new(),
            main_characters,
            api_source: "jikan".into(),
        })
    }

    pub async fn fetch_characters(&self, mal_id: i64) -> Result<Vec<CharacterSummary>, ApiError> {
        let url = format!("{JIKAN_BASE}/anime/{mal_id}/characters");
        let resp: JikanCharactersResponse = self.get_json(&url).await?;
        Ok(resp
            .data
            .into_iter()
            .filter(|c| c.role.eq_ignore_ascii_case("Main"))
            .take(12)
            .map(|c| {
                let va = c
                    .voice_actors
                    .into_iter()
                    .find(|v| v.language.eq_ignore_ascii_case("Japanese"))
                    .map(|v| v.person.name);
                CharacterSummary {
                    id: c.character.mal_id,
                    name: c.character.name,
                    native_name: None,
                    image_url: c.character.images.jpg.image_url,
                    role: "MAIN".into(),
                    voice_actor: va,
                }
            })
            .collect())
    }
}

fn map_jikan_summary(item: JikanAnime, include_adult: bool) -> Option<AnimeSummary> {
    let genres: Vec<String> = item.genres.into_iter().map(|g| g.name).collect();
    let is_adult = item
        .rating
        .as_deref()
        .is_some_and(|r| r.contains("Rx") || r.contains("R+"));

    if is_blocked_for_age(
        is_adult,
        &genres,
        &[],
        item.rating.as_deref(),
        include_adult,
    ) {
        return None;
    }

    let average_score = item.score.map(|s| (s * 10.0).round() as i32);
    let is_ecchi = has_ecchi_or_adult_genre(&genres);

    Some(AnimeSummary {
        id: item.mal_id,
        id_mal: Some(item.mal_id),
        title: AnimeTitle {
            romaji: item.title,
            native: item.title_japanese,
            english: item.title_english,
            russian: None,
        },
        cover_image: item.images.jpg.large_image_url.or(item.images.jpg.image_url),
        banner_image: None,
        average_score,
        star_rating: score_to_stars(average_score),
        genres,
        season_year: item.year,
        season: item.season.map(|s| s.to_uppercase()),
        status: map_jikan_status(item.status.as_deref()),
        format: item.media_type,
        episodes: item.episodes,
        next_airing_episode: None,
        description_short: None,
        is_adult,
        is_ecchi,
        main_characters: Vec::new(),
        api_source: "jikan".into(),
    })
}

fn map_jikan_status(raw: Option<&str>) -> Option<String> {
    raw.map(|s| match s {
        "Currently Airing" => "RELEASING".into(),
        "Finished Airing" => "FINISHED".into(),
        "Not yet aired" => "NOT_YET_RELEASED".into(),
        other => other.to_uppercase(),
    })
}

fn map_genre_to_mal_id(name: &str) -> Option<u32> {
    match name.trim().to_lowercase().as_str() {
        "action" => Some(1),
        "adventure" => Some(2),
        "comedy" => Some(4),
        "drama" => Some(8),
        "ecchi" => Some(9),
        "fantasy" => Some(10),
        "horror" => Some(14),
        "mecha" => Some(18),
        "music" => Some(19),
        "mystery" => Some(7),
        "psychological" => Some(40),
        "romance" => Some(22),
        "sci-fi" => Some(24),
        "slice of life" => Some(36),
        "sports" => Some(30),
        "supernatural" => Some(37),
        "thriller" => Some(41),
        _ => None,
    }
}

#[derive(Deserialize)]
struct JikanListResponse {
    data: Vec<JikanAnime>,
    pagination: JikanPagination,
}

#[derive(Deserialize)]
struct JikanSingleResponse {
    data: JikanAnime,
}

#[derive(Deserialize)]
struct JikanPagination {
    current_page: Option<u32>,
    has_next_page: Option<bool>,
    items: Option<JikanPaginationItems>,
}

#[derive(Deserialize)]
struct JikanPaginationItems {
    total: Option<u32>,
}

#[derive(Deserialize)]
struct JikanAnime {
    mal_id: i64,
    title: String,
    title_english: Option<String>,
    title_japanese: Option<String>,
    synopsis: Option<String>,
    score: Option<f32>,
    year: Option<i32>,
    season: Option<String>,
    status: Option<String>,
    #[serde(rename = "type")]
    media_type: Option<String>,
    episodes: Option<i32>,
    rating: Option<String>,
    images: JikanImages,
    #[serde(default)]
    genres: Vec<JikanNamed>,
    #[serde(default)]
    studios: Vec<JikanNamed>,
}

#[derive(Deserialize)]
struct JikanImages {
    jpg: JikanJpg,
}

#[derive(Deserialize)]
struct JikanJpg {
    image_url: Option<String>,
    large_image_url: Option<String>,
}

#[derive(Deserialize)]
struct JikanNamed {
    name: String,
}

#[derive(Deserialize)]
struct JikanCharactersResponse {
    data: Vec<JikanCharacterEntry>,
}

#[derive(Deserialize)]
struct JikanCharacterEntry {
    role: String,
    character: JikanCharacterNode,
    #[serde(default)]
    voice_actors: Vec<JikanVoiceActor>,
}

#[derive(Deserialize)]
struct JikanCharacterNode {
    mal_id: i64,
    name: String,
    images: JikanImages,
}

#[derive(Deserialize)]
struct JikanVoiceActor {
    language: String,
    person: JikanNamed,
}
