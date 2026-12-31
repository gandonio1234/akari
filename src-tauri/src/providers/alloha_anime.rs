use crate::models::{AnimeLookup, EpisodeSummary, StreamKind, StreamResult, VoiceoverInfo};
use crate::providers::{ProviderError, SourceProvider};
use async_trait::async_trait;
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

const ALLOHA_API: &str = "https://api.apbugall.org";
const ALLOHA_TOKEN: &str = "04941a9a3ca3ac16e2b4327347bbc1";
const CACHE_TTL: Duration = Duration::from_secs(20 * 60);

/// Supplementary Anime Provider via Alloha (`list=anime`).
/// Supplies extra RU/UA dubs, Russian/Ukrainian subtitles, and Original JP audio
/// when primary direct HLS providers (AniLibria / Kodik / AnimeON) lack a track or title.
pub struct AllohaAnimeProvider {
    http: Client,
    detail_cache: RwLock<HashMap<i64, (Instant, AllohaAnimeItem)>>,
}

impl AllohaAnimeProvider {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            detail_cache: RwLock::new(HashMap::new()),
        }
    }

    async fn resolve_item(&self, anime: &AnimeLookup) -> Result<AllohaAnimeItem, ProviderError> {
        if let Some((ts, cached)) = self.detail_cache.read().await.get(&anime.anilist_id) {
            if ts.elapsed() < CACHE_TTL {
                return Ok(cached.clone());
            }
        }

        let mut queries: Vec<String> = Vec::new();
        if let Some(ru) = anime.title_russian.as_deref() {
            if !ru.trim().is_empty() {
                queries.push(ru.trim().to_string());
            }
        }
        if let Some(en) = anime.title_english.as_deref() {
            if !en.trim().is_empty() && !queries.iter().any(|q| q.eq_ignore_ascii_case(en.trim())) {
                queries.push(en.trim().to_string());
            }
        }
        if !anime.title_romaji.trim().is_empty()
            && !queries
                .iter()
                .any(|q| q.eq_ignore_ascii_case(anime.title_romaji.trim()))
        {
            queries.push(anime.title_romaji.trim().to_string());
        }

        let mut best: Option<(i32, AllohaAnimeItem)> = None;
        for q in queries.into_iter().take(2) {
            let url = format!(
                "{ALLOHA_API}/?token={ALLOHA_TOKEN}&list=anime&name={}",
                urlencoding::encode(&q)
            );
            let Ok(resp) = self
                .http
                .get(&url)
                .timeout(Duration::from_secs(4))
                .send()
                .await
            else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(parsed) = resp.json::<AllohaAnimeListResp>().await else {
                continue;
            };
            for item in parsed.data.into_iter().take(8) {
                let s = score_alloha_anime(&item, anime);
                if s >= 45 && best.as_ref().is_none_or(|(bs, _)| s > *bs) {
                    best = Some((s, item));
                }
            }
            if best.as_ref().is_some_and(|(s, _)| *s >= 75) {
                break;
            }
        }

        let Some((_, matched)) = best else {
            return Err(ProviderError::TitleNotFound(anime.title_romaji.clone()));
        };

        // Fetch full detail (with seasons/episodes or translation_iframe) by KP/IMDb/token_movie
        let detail_url = if let Some(ref kp) = matched.id_kp.filter(|&k| k > 0) {
            format!("{ALLOHA_API}/?token={ALLOHA_TOKEN}&kp={kp}")
        } else if let Some(ref imdb) = matched.id_imdb.as_deref().filter(|s| s.starts_with("tt")) {
            format!("{ALLOHA_API}/?token={ALLOHA_TOKEN}&imdb={imdb}")
        } else if let Some(ref tm) = matched.token_movie.as_deref().filter(|s| !s.is_empty()) {
            format!("{ALLOHA_API}/?token={ALLOHA_TOKEN}&token_movie={tm}")
        } else {
            return Err(ProviderError::TitleNotFound(anime.title_romaji.clone()));
        };

        let resp = self
            .http
            .get(&detail_url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(ProviderError::TitleNotFound(anime.title_romaji.clone()));
        }
        let parsed: AllohaAnimeDetailResp = resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;
        let Some(item) = parsed.data else {
            return Err(ProviderError::TitleNotFound(anime.title_romaji.clone()));
        };

        {
            let mut guard = self.detail_cache.write().await;
            if guard.len() > 96 {
                guard.retain(|_, (ts, _)| ts.elapsed() < CACHE_TTL);
            }
            guard.insert(anime.anilist_id, (Instant::now(), item.clone()));
        }
        Ok(item)
    }
}

fn classify_alloha_track(raw: &str) -> (String, &'static str, &'static str) {
    let name = raw.trim();
    let low = name.to_lowercase();
    let is_sub = low.contains("субтитр") || low.contains("sub");
    let is_orig = low.contains("оригинал") || low.contains("original") || low.contains("raw");
    let is_ua = low.contains("укр") || low.contains("ua");
    let is_en = low.contains("english") || low.contains("англ");

    if is_sub {
        let lang = if is_ua { "UA" } else if is_en { "EN" } else { "RU" };
        return (name.to_string(), lang, "sub");
    }
    if is_orig {
        return (format!("{name} (JP)"), "JP", "orig");
    }
    let lang = if is_ua { "UA" } else if is_en { "EN" } else { "RU" };
    (name.to_string(), lang, "dub")
}

fn score_alloha_anime(cand: &AllohaAnimeItem, target: &AnimeLookup) -> i32 {
    let clean = |s: &str| -> HashSet<String> {
        s.to_lowercase()
            .chars()
            .map(|c| if c.is_alphanumeric() { c } else { ' ' })
            .collect::<String>()
            .split_whitespace()
            .filter(|w| w.len() > 1)
            .map(|w| w.to_string())
            .collect()
    };

    let cand_titles: Vec<HashSet<String>> = [
        Some(cand.name.as_str()),
        cand.original_name.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(clean)
    .filter(|s| !s.is_empty())
    .collect();

    let target_titles: Vec<HashSet<String>> = [
        Some(target.title_romaji.as_str()),
        target.title_english.as_deref(),
        target.title_russian.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(clean)
    .filter(|s| !s.is_empty())
    .collect();

    let mut best_overlap: f32 = 0.0;
    for sa in &cand_titles {
        for sb in &target_titles {
            let common = sa.intersection(sb).count();
            if common == 0 {
                continue;
            }
            let ratio = common as f32 / sa.len().max(sb.len()).max(1) as f32;
            if ratio > best_overlap {
                best_overlap = ratio;
            }
        }
    }
    if best_overlap <= 0.0 {
        return 0;
    }
    let mut score = (best_overlap * 85.0) as i32;
    if let (Some(ty), Some(cy)) = (target.season_year, cand.year) {
        if ty == cy {
            score += 22;
        } else if (ty - cy).abs() >= 2 {
            score -= 22;
        }
    }
    score
}

#[async_trait]
impl SourceProvider for AllohaAnimeProvider {
    fn id(&self) -> &str {
        "alloha_anime"
    }

    fn display_name(&self) -> &str {
        "Alloha Anime (Резерв · Суб/Оригинал)"
    }

    async fn get_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        let item = self.resolve_item(anime).await?;
        let mut by_tr: HashMap<String, (String, &'static str, &'static str, Vec<f32>, bool)> =
            HashMap::new();

        if let Some(ref seasons) = item.seasons {
            // Pick season 1 (or lowest numbered season) matching this AniList entry
            let mut season_keys: Vec<(i32, &AllohaAnimeSeason)> = seasons
                .iter()
                .filter_map(|(k, v)| k.parse::<i32>().ok().filter(|&n| n > 0).map(|n| (n, v)))
                .collect();
            season_keys.sort_by_key(|(n, _)| *n);
            if let Some((_, first_season)) = season_keys.first() {
                if let Some(ref eps_map) = first_season.episodes {
                    for (ep_k, ep_obj) in eps_map {
                        let Ok(ep_num) = ep_k.parse::<f32>() else {
                            continue;
                        };
                        if let Some(ref trs) = ep_obj.translation {
                            for (tr_id, tr) in trs {
                                if !tr.iframe.as_deref().is_some_and(|u| u.starts_with("http")) {
                                    continue;
                                }
                                let raw_name = tr
                                    .translation
                                    .clone()
                                    .unwrap_or_else(|| format!("Озвучка #{tr_id}"));
                                let (name, lang, kind) = classify_alloha_track(&raw_name);
                                let uhd = tr.uhd.unwrap_or(false);
                                let entry = by_tr.entry(tr_id.clone()).or_insert_with(|| {
                                    (name, lang, kind, Vec::new(), uhd)
                                });
                                if !entry.3.iter().any(|&n| (n - ep_num).abs() < 0.01) {
                                    entry.3.push(ep_num);
                                }
                            }
                        }
                    }
                }
            }
        } else if let Some(ref trs) = item.translation_iframe {
            for (tr_id, tr) in trs {
                if !tr.iframe.as_deref().is_some_and(|u| u.starts_with("http")) {
                    continue;
                }
                let raw_name = tr
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("Озвучка #{tr_id}"));
                let (name, lang, kind) = classify_alloha_track(&raw_name);
                let uhd = tr.uhd.unwrap_or(false);
                by_tr.insert(tr_id.clone(), (name, lang, kind, vec![1.0], uhd));
            }
        }

        let mut out: Vec<VoiceoverInfo> = by_tr
            .into_iter()
            .filter_map(|(tr_id, (name, lang, kind, mut ep_nums, uhd))| {
                if ep_nums.is_empty() {
                    return None;
                }
                ep_nums.sort_by(|a, b| a.total_cmp(b));
                let qualities = if uhd {
                    vec!["4K".into(), "1080p".into(), "720p".into()]
                } else {
                    vec!["1080p".into(), "720p".into()]
                };
                let episodes: Vec<EpisodeSummary> = ep_nums
                    .into_iter()
                    .map(|n| EpisodeSummary {
                        number: n,
                        title: None,
                        duration_sec: None,
                        preview_url: None,
                        qualities: qualities.clone(),
                        opening: None,
                        ending: None,
                    })
                    .collect();
                Some(VoiceoverInfo {
                    id: format!("alloha_anime:{tr_id}"),
                    provider_id: self.id().into(),
                    provider_name: self.display_name().into(),
                    name,
                    language: lang.into(),
                    kind: kind.into(),
                    episode_count: episodes.len() as u32,
                    episodes,
                    cast_note: Some("Резервный плеер Alloha (встроенная песочница без попапов)".into()),
                    stream_kind: StreamKind::EmbedIframe,
                    downloadable: false,
                })
            })
            .collect();

        out.sort_by(|a, b| {
            b.episode_count
                .cmp(&a.episode_count)
                .then_with(|| a.name.cmp(&b.name))
        });
        out.truncate(24);
        if out.is_empty() {
            return Err(ProviderError::StreamUnavailable(
                "Нет дорожек в Alloha Anime".into(),
            ));
        }
        Ok(out)
    }

    async fn get_stream_url(
        &self,
        anime: &AnimeLookup,
        voiceover_id: &str,
        episode: f32,
        _preferred_quality: Option<&str>,
    ) -> Result<StreamResult, ProviderError> {
        let item = self.resolve_item(anime).await?;
        let target_tr = voiceover_id
            .strip_prefix("alloha_anime:")
            .unwrap_or(voiceover_id);
        let ep_key = if (episode - episode.round()).abs() < 0.01 {
            format!("{}", episode.round() as i32)
        } else {
            format!("{episode}")
        };

        let mut found: Option<(String, String, String)> = None;

        if let Some(ref seasons) = item.seasons {
            let mut season_keys: Vec<(i32, &AllohaAnimeSeason)> = seasons
                .iter()
                .filter_map(|(k, v)| k.parse::<i32>().ok().filter(|&n| n > 0).map(|n| (n, v)))
                .collect();
            season_keys.sort_by_key(|(n, _)| *n);
            if let Some((_, first_season)) = season_keys.first() {
                if let Some(tr) = first_season
                    .episodes
                    .as_ref()
                    .and_then(|em| em.get(&ep_key))
                    .and_then(|eo| eo.translation.as_ref())
                    .and_then(|tm| tm.get(target_tr))
                {
                    if let Some(ref url) = tr.iframe.as_ref().filter(|u| u.starts_with("http")) {
                        let q = if tr.uhd.unwrap_or(false) {
                            "4K / 1080p".into()
                        } else {
                            tr.quality.clone().unwrap_or_else(|| "1080p".into())
                        };
                        let name = tr
                            .translation
                            .clone()
                            .unwrap_or_else(|| format!("Alloha #{target_tr}"));
                        found = Some(((*url).clone(), q, name));
                    }
                }
            }
        } else if let Some(tr) = item
            .translation_iframe
            .as_ref()
            .and_then(|tm| tm.get(target_tr))
        {
            if let Some(ref url) = tr.iframe.as_ref().filter(|u| u.starts_with("http")) {
                let q = if tr.uhd.unwrap_or(false) {
                    "4K / 1080p".into()
                } else {
                    tr.quality.clone().unwrap_or_else(|| "1080p".into())
                };
                let name = tr
                    .name
                    .clone()
                    .unwrap_or_else(|| format!("Alloha #{target_tr}"));
                found = Some(((*url).clone(), q, name));
            }
        }

        let Some((url, quality, vo_name)) = found else {
            return Err(ProviderError::StreamUnavailable(format!(
                "Серия {episode} не найдена в Alloha Anime"
            )));
        };

        Ok(StreamResult {
            url,
            proxy_url: None,
            quality,
            mime_type: "text/html".into(),
            headers: HashMap::new(),
            episode,
            title: format!(
                "{} — Серия {}",
                anime.title_russian.as_deref().unwrap_or(&anime.title_romaji),
                ep_key
            ),
            provider_id: self.id().into(),
            voiceover_name: vo_name,
            stream_kind: StreamKind::EmbedIframe,
            opening: None,
            ending: None,
            is_local: false,
            quality_urls: HashMap::new(),
            subtitles: Vec::new(),
            sandbox_strict: true,
        })
    }
}

#[derive(Deserialize)]
struct AllohaAnimeListResp {
    #[serde(default)]
    data: Vec<AllohaAnimeItem>,
}

#[derive(Deserialize)]
struct AllohaAnimeDetailResp {
    data: Option<AllohaAnimeItem>,
}

#[derive(Clone, Deserialize)]
struct AllohaAnimeItem {
    #[serde(default)]
    name: String,
    original_name: Option<String>,
    year: Option<i32>,
    id_kp: Option<i64>,
    id_imdb: Option<String>,
    token_movie: Option<String>,
    translation_iframe: Option<HashMap<String, AllohaAnimeMovieTr>>,
    seasons: Option<HashMap<String, AllohaAnimeSeason>>,
}

#[derive(Clone, Deserialize)]
struct AllohaAnimeMovieTr {
    name: Option<String>,
    iframe: Option<String>,
    quality: Option<String>,
    uhd: Option<bool>,
}

#[derive(Clone, Deserialize)]
struct AllohaAnimeSeason {
    episodes: Option<HashMap<String, AllohaAnimeEpisode>>,
}

#[derive(Clone, Deserialize)]
struct AllohaAnimeEpisode {
    translation: Option<HashMap<String, AllohaAnimeEpTr>>,
}

#[derive(Clone, Deserialize)]
struct AllohaAnimeEpTr {
    translation: Option<String>,
    quality: Option<String>,
    iframe: Option<String>,
    uhd: Option<bool>,
}
