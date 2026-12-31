use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;

pub const BLOCKED_KIDS_MARKERS: &[&str] = &[
    "kids",
    "primarily child cast",
    "kodomo",
    "children",
    "g - all ages",
];

pub const ADULT_OR_ECCHI_GENRES: &[&str] = &["hentai", "ecchi", "erotica"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimeTitle {
    pub romaji: String,
    pub native: Option<String>,
    pub english: Option<String>,
    #[serde(default)]
    pub russian: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NextAiringEpisode {
    pub airing_at: i64,
    pub time_until_airing: i64,
    pub episode: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterSummary {
    pub id: i64,
    pub name: String,
    pub native_name: Option<String>,
    pub image_url: Option<String>,
    pub role: String,
    pub voice_actor: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimeSummary {
    pub id: i64,
    pub id_mal: Option<i64>,
    pub title: AnimeTitle,
    pub cover_image: Option<String>,
    pub banner_image: Option<String>,
    pub average_score: Option<i32>,
    pub star_rating: f32,
    pub genres: Vec<String>,
    pub season_year: Option<i32>,
    pub season: Option<String>,
    pub status: Option<String>,
    pub format: Option<String>,
    pub episodes: Option<i32>,
    #[serde(default)]
    pub next_airing_episode: Option<NextAiringEpisode>,
    #[serde(default)]
    pub description_short: Option<String>,
    pub is_adult: bool,
    pub is_ecchi: bool,
    pub main_characters: Vec<CharacterSummary>,
    pub api_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenreChampion {
    pub genre: String,
    pub anime: AnimeSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeShowcase {
    pub hero: Vec<AnimeSummary>,
    pub top_ranked: Vec<AnimeSummary>,
    pub trending: Vec<AnimeSummary>,
    #[serde(default)]
    pub airing_soon: Vec<AnimeSummary>,
    pub genre_champions: Vec<GenreChampion>,
    pub from_cache: bool,
    pub offline_fallback: bool,
    #[serde(default)]
    pub refreshed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimeRelation {
    pub id: i64,
    pub id_mal: Option<i64>,
    pub relation_type: String,
    pub title: AnimeTitle,
    pub format: Option<String>,
    pub status: Option<String>,
    pub season_year: Option<i32>,
    pub episodes: Option<i32>,
    pub cover_image: Option<String>,
    pub average_score: Option<i32>,
    pub is_adult: bool,
    pub is_ecchi: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimeDetail {
    pub id: i64,
    pub id_mal: Option<i64>,
    pub title: AnimeTitle,
    pub description: String,
    #[serde(default)]
    pub description_russian: Option<String>,
    pub cover_image: Option<String>,
    pub banner_image: Option<String>,
    pub average_score: Option<i32>,
    pub star_rating: f32,
    pub genres: Vec<String>,
    pub season_year: Option<i32>,
    pub season: Option<String>,
    pub status: Option<String>,
    pub format: Option<String>,
    pub episodes: Option<i32>,
    pub duration: Option<i32>,
    #[serde(default)]
    pub next_airing_episode: Option<NextAiringEpisode>,
    pub studios: Vec<String>,
    pub is_adult: bool,
    pub is_ecchi: bool,
    pub relations: Vec<AnimeRelation>,
    /// Chronological full franchise tree (Season 1, 2, 3, 4, OVAs, Movies, Specials)
    #[serde(default)]
    pub franchise_seasons: Vec<AnimeRelation>,
    pub main_characters: Vec<CharacterSummary>,
    pub api_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CatalogFilter {
    pub search: Option<String>,
    pub genre: Option<String>,
    pub year: Option<i32>,
    pub season: Option<String>,
    pub status: Option<String>,
    pub min_score: Option<i32>,
    pub format: Option<String>,
    pub sort: Option<String>,
    #[serde(default)]
    pub include_adult: bool,
    #[serde(default)]
    pub offline_mode: bool,
    #[serde(default = "default_page")]
    pub page: u32,
    #[serde(default = "default_per_page")]
    pub per_page: u32,
}

fn default_page() -> u32 { 1 }
fn default_per_page() -> u32 { 24 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogResponse {
    pub items: Vec<AnimeSummary>,
    pub current_page: u32,
    pub has_next_page: bool,
    pub total: Option<u32>,
    pub from_cache: bool,
    pub api_source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSuggestion {
    pub id: i64,
    pub title: AnimeTitle,
    pub season_year: Option<i32>,
    pub format: Option<String>,
    pub average_score: Option<i32>,
    pub cover_image: Option<String>,
    pub is_adult: bool,
    pub is_ecchi: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimeLookup {
    pub anilist_id: i64,
    pub mal_id: Option<i64>,
    pub title_romaji: String,
    pub title_english: Option<String>,
    pub title_native: Option<String>,
    #[serde(default)]
    pub title_russian: Option<String>,
    #[serde(default)]
    pub season_year: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkipInterval {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum StreamKind {
    #[default]
    DirectVideo,
    EmbedIframe,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeSummary {
    pub number: f32,
    pub title: Option<String>,
    pub duration_sec: Option<u32>,
    pub preview_url: Option<String>,
    pub qualities: Vec<String>,
    #[serde(default)]
    pub opening: Option<SkipInterval>,
    #[serde(default)]
    pub ending: Option<SkipInterval>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceoverInfo {
    pub id: String,
    pub provider_id: String,
    pub provider_name: String,
    pub name: String,
    pub language: String,
    pub kind: String,
    pub episode_count: u32,
    pub episodes: Vec<EpisodeSummary>,
    pub cast_note: Option<String>,
    #[serde(default)]
    pub stream_kind: StreamKind,
    #[serde(default)]
    pub downloadable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    pub id: String,
    pub label: String,
    pub language: String,
    pub url: String,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamResult {
    pub url: String,
    #[serde(default)]
    pub proxy_url: Option<String>,
    pub quality: String,
    pub mime_type: String,
    pub headers: HashMap<String, String>,
    pub episode: f32,
    pub title: String,
    pub provider_id: String,
    pub voiceover_name: String,
    #[serde(default)]
    pub stream_kind: StreamKind,
    #[serde(default)]
    pub opening: Option<SkipInterval>,
    #[serde(default)]
    pub ending: Option<SkipInterval>,
    #[serde(default)]
    pub is_local: bool,
    /// Optional multi-quality HLS variants (`"360p" -> url`, `"480p" -> url`, `"720p" -> url`, `"1080p" -> url`)
    /// used by the local proxy to synthesize a real ABR Multivariant Master `.m3u8`.
    #[serde(default)]
    pub quality_urls: HashMap<String, String>,
    #[serde(default)]
    pub subtitles: Vec<SubtitleTrack>,
    #[serde(default)]
    pub sandbox_strict: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlayerKind {
    WebView,
    MpvEmbeddedIpc,
    MpvExternal,
    VlcExternal,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayEpisodeRequest {
    pub anime: AnimeLookup,
    pub provider_id: String,
    pub voiceover_id: String,
    pub episode: f32,
    pub preferred_quality: Option<String>,
    pub player: PlayerKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerLaunchResult {
    pub mode: PlayerKind,
    pub launched: bool,
    pub ipc_endpoint: Option<String>,
    pub stream: StreamResult,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomSourceConfig {
    pub id: String,
    pub name: String,
    pub base_url: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SourcesFile {
    pub sources: Vec<CustomSourceConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchProgress {
    pub anilist_id: i64,
    pub title_romaji: String,
    pub title_russian: Option<String>,
    pub cover_image: Option<String>,
    pub episode: f32,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub provider_id: String,
    pub voiceover_id: String,
    pub voiceover_name: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeProgress {
    pub anilist_id: i64,
    pub episode: f32,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub completed: bool,
    pub provider_id: String,
    pub voiceover_id: String,
    pub voiceover_name: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserListItem {
    pub anilist_id: i64,
    #[serde(default)]
    pub mal_id: Option<i64>,
    pub title_romaji: String,
    #[serde(default)]
    pub title_russian: Option<String>,
    #[serde(default)]
    pub cover_image: Option<String>,
    /// "watching" | "planned" | "completed" | "dropped"
    pub status: String,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub track_episodes: bool,
    #[serde(default)]
    pub last_known_episode: i32,
    #[serde(default)]
    pub total_episodes: Option<i32>,
    #[serde(default)]
    pub average_score: Option<i32>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedEpisodeAlert {
    pub anilist_id: i64,
    pub title_romaji: String,
    pub title_russian: Option<String>,
    pub cover_image: Option<String>,
    pub latest_released_episode: i32,
    pub last_known_episode: i32,
    pub next_episode: Option<i32>,
    pub next_airing_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalImportResult {
    pub source: String,
    pub username: String,
    pub imported: usize,
    pub total_found: usize,
    pub items: Vec<UserListItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTask {
    pub id: i64,
    pub anilist_id: i64,
    pub anime_title: String,
    pub cover_image: Option<String>,
    pub provider_id: String,
    pub voiceover_id: String,
    pub voiceover_name: String,
    pub episode: f32,
    pub quality: String,
    pub status: String,
    pub progress_pct: u8,
    pub local_path: Option<String>,
    pub file_size_bytes: u64,
    pub error_msg: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueDownloadRequest {
    pub anime: AnimeLookup,
    pub cover_image: Option<String>,
    pub provider_id: String,
    pub voiceover_id: String,
    pub voiceover_name: String,
    pub episode: f32,
    pub preferred_quality: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMediaItem {
    pub path: String,
    pub file_name: String,
    pub folder_name: String,
    pub size_bytes: u64,
    pub proxy_url: String,
    pub mime_type: String,
}

// ================= MANGA MODELS (MangaDex v5) =================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MangaSummary {
    pub id: String,
    pub title: String,
    pub alt_title: Option<String>,
    pub description: String,
    pub cover_url: Option<String>,
    pub year: Option<i32>,
    pub status: Option<String>,
    pub tags: Vec<String>,
    pub content_rating: String,
    pub available_languages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MangaChapter {
    pub id: String,
    pub volume: Option<String>,
    pub chapter: String,
    pub title: Option<String>,
    pub language: String,
    pub pages: u32,
    pub group_name: Option<String>,
    pub published_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MangaDetail {
    pub summary: MangaSummary,
    pub authors: Vec<String>,
    pub chapters: Vec<MangaChapter>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MangaProgress {
    pub manga_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub chapter_id: String,
    pub chapter_number: String,
    pub page_index: u32,
    pub total_pages: u32,
    pub updated_at: i64,
}

// ================= MOVIES & LIVE-ACTION SERIES (Cinemeta + Stremio Addons) =================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaSummary {
    pub id: String,
    pub kind: String, // "movie" | "series"
    pub name: String,
    pub poster: Option<String>,
    pub background: Option<String>,
    pub imdb_rating: Option<String>,
    pub release_info: Option<String>,
    pub genres: Vec<String>,
    pub description: Option<String>,
    #[serde(default)]
    pub original_name: Option<String>,
    #[serde(default)]
    pub kp_rating: Option<String>,
    #[serde(default)]
    pub last_season: Option<i32>,
    #[serde(default)]
    pub country: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaCatalogFilter {
    #[serde(default = "default_cinema_kind")]
    pub kind: String, // "all" | "series" | "movie"
    #[serde(default)]
    pub category: Option<String>, // "cinema" | "cartoons"
    pub search: Option<String>,
    pub genre: Option<String>,
    pub year: Option<i32>,
    #[serde(default = "default_cinema_sort")]
    pub sort: String, // "popular" | "rating" | "year" | "views"
    #[serde(default = "default_cinema_page")]
    pub page: i32,
    #[serde(default = "default_cinema_per_page")]
    pub per_page: i32,
    #[serde(default)]
    pub offline_mode: bool,
}

fn default_cinema_kind() -> String {
    "all".into()
}
fn default_cinema_sort() -> String {
    "popular".into()
}
fn default_cinema_page() -> i32 {
    1
}
fn default_cinema_per_page() -> i32 {
    48
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaCatalogResponse {
    pub items: Vec<CinemaSummary>,
    pub current_page: i32,
    pub has_next_page: bool,
    pub sources: Vec<String>,
    pub from_cache: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaSuggestion {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub year: Option<String>,
    pub poster: Option<String>,
    pub subtitle: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaEpisode {
    pub id: String,
    pub season: i32,
    pub episode: i32,
    pub title: String,
    pub overview: Option<String>,
    pub thumbnail: Option<String>,
    pub released: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaDetail {
    pub summary: CinemaSummary,
    pub runtime: Option<String>,
    pub cast: Vec<String>,
    pub director: Vec<String>,
    pub trailer_youtube_id: Option<String>,
    #[serde(default)]
    pub trailer_iframe_url: Option<String>,
    #[serde(default)]
    pub country: Option<String>,
    #[serde(default)]
    pub age_rating: Option<String>,
    pub seasons: Vec<i32>,
    pub episodes: Vec<CinemaEpisode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaStreamOption {
    pub id: String,
    pub source_name: String,
    pub label: String,
    pub quality: String,
    pub url: String,
    pub proxy_url: Option<String>,
    pub stream_kind: StreamKind,
    pub mime_type: String,
    #[serde(default)]
    pub language: String, // "RU" | "UA" | "EN" | "JP" | "MULTI"
    #[serde(default)]
    pub kind: String, // "dub" | "sub" | "orig"
    #[serde(default)]
    pub uhd: bool,
    #[serde(default)]
    pub ad_free: bool,
    #[serde(default)]
    pub sandbox_strict: bool,
    #[serde(default)]
    pub subtitles: Vec<SubtitleTrack>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaAddonConfig {
    pub id: String,
    pub name: String,
    pub manifest_or_base_url: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CinemaAddonsFile {
    pub addons: Vec<CinemaAddonConfig>,
}

// ================= WEEKLY SCHEDULE & FRAME SEARCH (v5.5.0) =================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiringScheduleEntry {
    pub schedule_id: i64,
    pub airing_at: i64,
    pub time_until_airing: i64,
    pub episode: i32,
    pub anime_id: i64,
    pub id_mal: Option<i64>,
    pub title: AnimeTitle,
    pub cover_image: Option<String>,
    pub average_score: Option<i32>,
    pub format: Option<String>,
    pub episodes: Option<i32>,
    pub genres: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameSearchMatch {
    pub anilist_id: i64,
    pub id_mal: Option<i64>,
    pub title_romaji: String,
    pub title_english: Option<String>,
    pub title_native: Option<String>,
    pub title_russian: Option<String>,
    pub cover_image: Option<String>,
    pub is_adult: bool,
    pub episode: Option<f32>,
    pub from_sec: f64,
    pub to_sec: f64,
    pub similarity: f64,
    pub image_url: Option<String>,
    pub video_url: Option<String>,
    pub matched_pass: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafeGifItem {
    pub url: String,
    pub title: String,
    pub category: String,
    pub width: u32,
    pub height: u32,
}

pub fn score_to_stars(score: Option<i32>) -> f32 {
    match score {
        Some(s) if s > 0 => {
            let clamped = (s as f32).clamp(0.0, 100.0);
            ((clamped / 20.0) * 2.0).round() / 2.0
        }
        _ => 0.0,
    }
}

pub fn has_ecchi_or_adult_genre(genres: &[String]) -> bool {
    genres
        .iter()
        .any(|g| ADULT_OR_ECCHI_GENRES.contains(&g.trim().to_lowercase().as_str()))
}

pub fn is_blocked_for_age(
    is_adult: bool,
    genres: &[String],
    tags: &[String],
    rating: Option<&str>,
    include_adult: bool,
) -> bool {
    let has_kids_marker = genres
        .iter()
        .chain(tags.iter())
        .any(|item| BLOCKED_KIDS_MARKERS.contains(&item.trim().to_lowercase().as_str()));

    let has_kids_rating = rating.is_some_and(|r| {
        let lower = r.trim().to_lowercase();
        lower.starts_with("g -") || lower == "g" || lower.contains("children")
    });

    if has_kids_marker || has_kids_rating {
        return true;
    }

    if !include_adult && (is_adult || has_ecchi_or_adult_genre(genres)) {
        return true;
    }

    false
}

static RE_CUSTOM_SPOILER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<~spoiler~>.*?</~spoiler~>").expect("valid spoiler regex"));
static RE_ANILIST_SPOILER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)~!.*?!~").expect("valid anilist spoiler regex"));
static RE_BBCODE_SPOILER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)\[spoiler[^\]]*\].*?\[/spoiler\]").expect("valid bb spoiler"));
static RE_BBCODE_TAGS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[/?[a-zA-Z0-9_=-]+[^\]]*\]").expect("valid bb tags"));
static RE_HTML_SPOILER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<span[^>]*class=["'][^"']*spoiler[^"']*["'][^>]*>.*?</span>"#)
        .expect("valid html spoiler regex")
});
static RE_BR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>").expect("valid br regex"));
static RE_HTML_TAGS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<[^>]+>").expect("valid html tag regex"));
static RE_MULTI_NEWLINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\n{3,}").expect("valid newline regex"));

pub fn sanitize_description(raw: Option<&str>) -> String {
    let Some(input) = raw else {
        return String::new();
    };

    let s1 = RE_CUSTOM_SPOILER.replace_all(input, "");
    let s2 = RE_ANILIST_SPOILER.replace_all(&s1, "");
    let s3 = RE_BBCODE_SPOILER.replace_all(&s2, "");
    let s4 = RE_HTML_SPOILER.replace_all(&s3, "");
    let s5 = RE_BR.replace_all(&s4, "\n");
    let s6 = RE_HTML_TAGS.replace_all(&s5, "");
    let plain = RE_BBCODE_TAGS.replace_all(&s6, "");

    let decoded = plain
        .replace("[[", "")
        .replace("]]", "")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ");

    let normalized_lines: Vec<&str> = decoded.lines().map(str::trim).collect();
    let joined = normalized_lines.join("\n");
    RE_MULTI_NEWLINE.replace_all(joined.trim(), "\n\n").into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_all_spoiler_variants_and_html_and_bbcode() {
        let raw = "Начало [character=186854]Химмеля[/character].<br><~spoiler~>Секрет</~spoiler~> ~!поворот!~ [spoiler=финал]спойлер[/spoiler] <i>текст</i> &amp; финиш.";
        let cleaned = sanitize_description(Some(raw));
        assert!(!cleaned.contains("Секрет"));
        assert!(!cleaned.contains("поворот"));
        assert!(!cleaned.contains("спойлер"));
        assert!(!cleaned.contains("[character="));
        assert!(cleaned.contains("Химмеля"));
        assert!(cleaned.contains("текст & финиш."));
    }

    #[test]
    fn enforces_age_and_kids_policy() {
        assert!(is_blocked_for_age(false, &["Adventure".into()], &["Kids".into()], None, true));
        assert!(is_blocked_for_age(false, &["Comedy".into()], &[], Some("G - All Ages"), true));
        assert!(is_blocked_for_age(true, &["Action".into()], &[], None, false));
        assert!(is_blocked_for_age(false, &["Ecchi".into()], &[], None, false));
        assert!(!is_blocked_for_age(true, &["Action".into()], &[], None, true));
        assert!(!is_blocked_for_age(false, &["Action".into(), "Drama".into()], &[], None, false));
    }

    #[test]
    fn converts_score_to_half_stars() {
        assert_eq!(score_to_stars(Some(91)), 4.5);
        assert_eq!(score_to_stars(Some(80)), 4.0);
        assert_eq!(score_to_stars(Some(74)), 3.5);
        assert_eq!(score_to_stars(Some(100)), 5.0);
        assert_eq!(score_to_stars(None), 0.0);
    }
}
