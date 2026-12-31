use crate::models::{
    AnimeLookup, EpisodeSummary, SkipInterval, StreamKind, StreamResult, VoiceoverInfo,
};
use crate::providers::{ProviderError, SourceProvider};
use async_trait::async_trait;
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::sync::RwLock;

const ANIMEVOST_API: &str = "https://api.animetop.info/v1";

pub struct AnimeVostProvider {
    http: Client,
    release_cache: RwLock<HashMap<i64, (i64, String)>>,
}

impl AnimeVostProvider {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            release_cache: RwLock::new(HashMap::new()),
        }
    }

    async fn resolve_release(&self, anime: &AnimeLookup) -> Result<(i64, String), ProviderError> {
        if let Some(hit) = self.release_cache.read().await.get(&anime.anilist_id) {
            return Ok(hit.clone());
        }

        let mut queries: Vec<&str> = Vec::new();
        if !anime.title_romaji.trim().is_empty() {
            queries.push(anime.title_romaji.trim());
        }
        if let Some(ref en) = anime.title_english {
            if !en.trim().is_empty() && !queries.contains(&en.trim()) {
                queries.push(en.trim());
            }
        }
        if let Some(ref ru) = anime.title_russian {
            if !ru.trim().is_empty() && !queries.contains(&ru.trim()) {
                queries.push(ru.trim());
            }
        }
        if let Some((_, sub)) = anime.title_romaji.split_once(':') {
            let trimmed = sub.trim();
            if trimmed.len() >= 5 && !queries.contains(&trimmed) {
                queries.push(trimmed);
            }
        }

        let mut best: Option<(i32, AvSearchItem)> = None;

        for q in queries {
            let Ok(resp) = self
                .http
                .post(format!("{ANIMEVOST_API}/search"))
                .form(&[("name", q)])
                .timeout(Duration::from_secs(6))
                .send()
                .await
            else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(parsed) = resp.json::<AvSearchResponse>().await else {
                continue;
            };
            let Some(items) = parsed.data else { continue };
            for item in items {
                let s = score_av_candidate(&item, anime);
                if best.as_ref().is_none_or(|(bs, _)| s > *bs) {
                    best = Some((s, item));
                }
            }
            if best.as_ref().is_some_and(|(s, _)| *s >= 95) {
                break;
            }
        }

        let chosen = best
            .filter(|(score, _)| *score >= 35)
            .map(|(_, item)| (item.id, item.title))
            .ok_or_else(|| ProviderError::TitleNotFound(anime.title_romaji.clone()))?;

        self.release_cache
            .write()
            .await
            .insert(anime.anilist_id, chosen.clone());
        Ok(chosen)
    }

    async fn fetch_playlist(&self, id: i64) -> Result<Vec<AvEpisode>, ProviderError> {
        let resp = self
            .http
            .post(format!("{ANIMEVOST_API}/playlist"))
            .form(&[("id", id.to_string())])
            .timeout(Duration::from_secs(7))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(format!(
                "AnimeVost вернул HTTP {}",
                resp.status().as_u16()
            )));
        }

        resp.json::<Vec<AvEpisode>>()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))
    }
}

fn score_av_candidate(item: &AvSearchItem, target: &AnimeLookup) -> i32 {
    let cand_low = item.title.to_lowercase();
    let target_all = format!(
        "{} {} {}",
        target.title_romaji,
        target.title_english.as_deref().unwrap_or(""),
        target.title_russian.as_deref().unwrap_or("")
    )
    .to_lowercase();

    // Compare against the clean part before '[' (strip "[1-12 из 12]")
    let cand_clean = cand_low.split('[').next().unwrap_or(&cand_low).trim();
    let mut score = token_overlap(cand_clean, &target_all);

    if let (Some(ty), Some(ref cy)) = (target.season_year, &item.year) {
        if let Ok(cy_num) = cy.trim().parse::<i32>() {
            if cy_num == ty {
                score += 40;
            } else if (cy_num - ty).abs() >= 2 {
                score -= 22;
            }
        }
    }

    // Strongly penalize Season 2/3/4/OVA/Movie/Re mismatch (fixes Tokyo Ghoul S1 vs S3 Re!)
    let season_markers: &[(&[&str], &[&str])] = &[
        (&["второй сезон", "season 2", "2nd season", "√a", "root a"], &["season 2", "2nd", "√a", "root a", "второй", "2 сезон"]),
        (&["третий сезон", "season 3", "3rd season"], &["season 3", "3rd", "третий", "3 сезон", ": re", ":re"]),
        (&["четвертый сезон", "season 4", "4th season"], &["season 4", "4th", "четвертый", "4 сезон", "re 2nd"]),
        (&["ова", "ova"], &["ova", "ова"]),
        (&["фильм", "movie"], &["movie", "фильм"]),
        (&[": re", ":re", "перерождение"], &[": re", ":re", "перерождение"]),
    ];

    for (cand_keys, target_keys) in season_markers {
        let c_has = cand_clean.contains_any(cand_keys);
        let t_has = target_all.contains_any(target_keys);
        if c_has && t_has {
            score += 30;
        } else if c_has != t_has {
            score -= 35;
        }
    }

    for key in [
        "egypt",
        "stardust",
        "diamond",
        "golden wind",
        "ougon",
        "stone ocean",
        "final",
    ] {
        let t_has = target_all.contains(key);
        let c_has = cand_clean.contains(key);
        if t_has && c_has {
            score += 30;
        } else if t_has != c_has {
            score -= 22;
        }
    }

    score
}

trait ContainsAny {
    fn contains_any(&self, patterns: &[&str]) -> bool;
}

impl ContainsAny for str {
    fn contains_any(&self, patterns: &[&str]) -> bool {
        patterns.iter().any(|p| self.contains(p))
    }
}

fn token_overlap(a: &str, b: &str) -> i32 {
    let clean = |s: &str| -> HashSet<String> {
        s.chars()
            .map(|c| if c.is_alphanumeric() { c } else { ' ' })
            .collect::<String>()
            .split_whitespace()
            .filter(|w| w.len() > 2)
            .map(|w| w.to_string())
            .collect()
    };
    let sa = clean(a);
    let sb = clean(b);
    if sa.is_empty() || sb.is_empty() {
        return 0;
    }
    let common = sa.intersection(&sb).count();
    ((common as f32 / sa.len().min(sb.len()).max(1) as f32) * 75.0) as i32
}

#[async_trait]
impl SourceProvider for AnimeVostProvider {
    fn id(&self) -> &str {
        "animevost"
    }

    fn display_name(&self) -> &str {
        "AnimeVost (MP4 Direct)"
    }

    async fn get_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        let (release_id, _title) = self.resolve_release(anime).await?;
        let playlist = self.fetch_playlist(release_id).await?;

        let mut episodes: Vec<EpisodeSummary> = playlist
            .into_iter()
            .enumerate()
            .filter_map(|(idx, ep)| {
                let mut qualities = Vec::new();
                if ep.hd.as_ref().is_some_and(|u| !u.is_empty()) {
                    qualities.push("720p".into());
                }
                if ep.std.as_ref().is_some_and(|u| !u.is_empty()) {
                    qualities.push("480p".into());
                }
                if qualities.is_empty() {
                    return None;
                }
                let ep_num = parse_ep_number(&ep.name).unwrap_or((idx + 1) as f32);
                let opening = ep
                    .markers
                    .as_ref()
                    .and_then(|m| m.opening.as_ref())
                    .and_then(|t| t.to_interval());
                let ending = ep
                    .markers
                    .as_ref()
                    .and_then(|m| m.ending.as_ref())
                    .and_then(|t| t.to_interval());

                Some(EpisodeSummary {
                    number: ep_num,
                    title: Some(ep.name),
                    duration_sec: None,
                    preview_url: ep.preview,
                    qualities,
                    opening,
                    ending,
                })
            })
            .collect();

        episodes.sort_by(|a, b| a.number.total_cmp(&b.number));
        if episodes.is_empty() {
            return Err(ProviderError::StreamUnavailable(
                "Нет доступных серий в AnimeVost".into(),
            ));
        }

        Ok(vec![VoiceoverInfo {
            id: format!("animevost:{release_id}"),
            provider_id: self.id().into(),
            provider_name: self.display_name().into(),
            name: "AnimeVost".into(),
            language: "RU".into(),
            kind: "dub".into(),
            episode_count: episodes.len() as u32,
            episodes,
            cast_note: Some("Прямой MP4 поток (мгновенная перемотка, можно скачать офлайн)".into()),
            stream_kind: StreamKind::DirectVideo,
            downloadable: true,
        }])
    }

    async fn get_stream_url(
        &self,
        anime: &AnimeLookup,
        voiceover_id: &str,
        episode: f32,
        preferred_quality: Option<&str>,
    ) -> Result<StreamResult, ProviderError> {
        let release_id = match voiceover_id
            .strip_prefix("animevost:")
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&id| id > 0)
        {
            Some(id) => id,
            None => self.resolve_release(anime).await?.0,
        };

        let playlist = self.fetch_playlist(release_id).await?;
        let ep = playlist
            .into_iter()
            .enumerate()
            .find(|(idx, e)| {
                let n = parse_ep_number(&e.name).unwrap_or((idx + 1) as f32);
                (n - episode).abs() < 0.01
            })
            .map(|(_, e)| e)
            .ok_or_else(|| {
                ProviderError::StreamUnavailable(format!("Серия {episode} не найдена в AnimeVost"))
            })?;

        let want_sd = preferred_quality.is_some_and(|q| q == "480p");
        let (quality, url) = if want_sd {
            ep.std
                .filter(|u| !u.is_empty())
                .map(|u| ("480p".into(), u))
                .or_else(|| ep.hd.filter(|u| !u.is_empty()).map(|u| ("720p".into(), u)))
        } else {
            ep.hd
                .filter(|u| !u.is_empty())
                .map(|u| ("720p".into(), u))
                .or_else(|| ep.std.filter(|u| !u.is_empty()).map(|u| ("480p".into(), u)))
        }
        .ok_or_else(|| {
            ProviderError::StreamUnavailable(format!("Видеофайл серии {episode} недоступен"))
        })?;

        let opening = ep
            .markers
            .as_ref()
            .and_then(|m| m.opening.as_ref())
            .and_then(|t| t.to_interval());
        let ending = ep
            .markers
            .as_ref()
            .and_then(|m| m.ending.as_ref())
            .and_then(|t| t.to_interval());

        Ok(StreamResult {
            url,
            proxy_url: None,
            quality,
            mime_type: "video/mp4".into(),
            headers: HashMap::new(),
            episode,
            title: format!(
                "{} — {}",
                anime.title_russian.as_deref().unwrap_or(&anime.title_romaji),
                ep.name
            ),
            provider_id: self.id().into(),
            voiceover_name: "AnimeVost".into(),
            stream_kind: StreamKind::DirectVideo,
            opening,
            ending,
            is_local: false,
            quality_urls: HashMap::new(),
            subtitles: Vec::new(),
            sandbox_strict: false,
        })
    }
}

fn parse_ep_number(name: &str) -> Option<f32> {
    let digits: String = name
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    digits.parse::<f32>().ok()
}

#[derive(Deserialize)]
struct AvSearchResponse {
    data: Option<Vec<AvSearchItem>>,
}

#[derive(Deserialize)]
struct AvSearchItem {
    id: i64,
    title: String,
    year: Option<String>,
}

#[derive(Deserialize)]
struct AvEpisode {
    name: String,
    hd: Option<String>,
    std: Option<String>,
    preview: Option<String>,
    markers: Option<AvMarkers>,
}

#[derive(Deserialize)]
struct AvMarkers {
    opening: Option<AvSpan>,
    ending: Option<AvSpan>,
}

#[derive(Deserialize)]
struct AvSpan {
    start: f64,
    end: f64,
}

impl AvSpan {
    fn to_interval(&self) -> Option<SkipInterval> {
        (self.end > self.start && self.start >= 0.0).then_some(SkipInterval {
            start: self.start,
            end: self.end,
        })
    }
}
