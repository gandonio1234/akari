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

const ANILIBERTY_API: &str = "https://aniliberty.top/api/v1";
const ANILIBERTY_ORIGIN: &str = "https://aniliberty.top";

pub struct AniLibriaProvider {
    http: Client,
    release_id_map: RwLock<HashMap<i64, i64>>,
}

impl AniLibriaProvider {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            release_id_map: RwLock::new(HashMap::new()),
        }
    }

    async fn resolve_release_id(&self, anime: &AnimeLookup) -> Result<i64, ProviderError> {
        if let Some(&cached_id) = self.release_id_map.read().await.get(&anime.anilist_id) {
            return Ok(cached_id);
        }

        let mut queries: Vec<&str> = Vec::new();
        if let Some(ref en) = anime.title_english {
            if !en.trim().is_empty() {
                queries.push(en.trim());
            }
        }
        if !anime.title_romaji.trim().is_empty() && !queries.contains(&anime.title_romaji.trim()) {
            queries.push(anime.title_romaji.trim());
        }
        if let Some(ref ru) = anime.title_russian {
            if !ru.trim().is_empty() && !queries.contains(&ru.trim()) {
                queries.push(ru.trim());
            }
        }

        let mut best: Option<(i32, i64)> = None;

        for query in queries {
            let url = format!(
                "{ANILIBERTY_API}/app/search/releases?query={}",
                urlencoding::encode(query)
            );
            let Ok(resp) = self
                .http
                .get(&url)
                .timeout(Duration::from_secs(6))
                .send()
                .await
            else {
                continue;
            };

            if !resp.status().is_success() {
                continue;
            }

            let Ok(candidates) = resp.json::<Vec<AniLibertySearchItem>>().await else {
                continue;
            };
            if candidates.is_empty() {
                continue;
            }

            // 1. Exact MAL ID match always wins immediately
            if let Some(target_mal) = anime.mal_id {
                if let Some(hit) = candidates
                    .iter()
                    .find(|c| c.mal.as_ref().and_then(|m| m.id) == Some(target_mal))
                {
                    self.release_id_map
                        .write()
                        .await
                        .insert(anime.anilist_id, hit.id);
                    return Ok(hit.id);
                }
            }

            // 2. Score all candidates strictly (NEVER blindly return candidates[0]!)
            for cand in &candidates {
                let s = score_aniliberty_candidate(cand, anime);
                if best.as_ref().is_none_or(|(bs, _)| s > *bs) {
                    best = Some((s, cand.id));
                }
            }
            if best.as_ref().is_some_and(|(s, _)| *s >= 90) {
                break;
            }
        }

        // Require high confidence (>= 50) so unrelated titles are NEVER returned
        if let Some((score, id)) = best {
            if score >= 50 {
                self.release_id_map
                    .write()
                    .await
                    .insert(anime.anilist_id, id);
                return Ok(id);
            }
        }

        Err(ProviderError::TitleNotFound(anime.title_romaji.clone()))
    }

    async fn fetch_release(&self, release_id: i64) -> Result<AniLibertyRelease, ProviderError> {
        let url = format!("{ANILIBERTY_API}/anime/releases/{release_id}");
        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(7))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(format!(
                "AniLibria API вернул статус {}",
                resp.status().as_u16()
            )));
        }

        resp.json::<AniLibertyRelease>()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))
    }
}

fn score_aniliberty_candidate(c: &AniLibertySearchItem, target: &AnimeLookup) -> i32 {
    let cand_texts = [
        c.name.main.as_str(),
        c.name.english.as_deref().unwrap_or(""),
        c.name.alternative.as_deref().unwrap_or(""),
    ];
    let target_texts = [
        target.title_romaji.as_str(),
        target.title_english.as_deref().unwrap_or(""),
        target.title_russian.as_deref().unwrap_or(""),
    ];

    let mut score = 0;
    for ct in cand_texts {
        let cn = normalize_words(ct);
        if cn.is_empty() {
            continue;
        }
        for tt in target_texts {
            let tn = normalize_words(tt);
            if tn.is_empty() {
                continue;
            }
            if cn == tn {
                score = score.max(100);
            } else {
                score = score.max(word_jaccard(&cn, &tn));
            }
        }
    }

    if let (Some(ty), Some(cy)) = (target.season_year, c.year) {
        if cy == ty {
            score += 25;
        } else if (cy - ty).abs() >= 2 {
            score -= 20;
        }
    }

    // Distinguish Season 1 vs Season 2/3/4/Re/OVA/Movie/Final
    let t_all = format!(
        "{} {} {}",
        target.title_romaji,
        target.title_english.as_deref().unwrap_or(""),
        target.title_russian.as_deref().unwrap_or("")
    )
    .to_lowercase();
    let c_all = format!(
        "{} {} {}",
        c.name.main,
        c.name.english.as_deref().unwrap_or(""),
        c.name.alternative.as_deref().unwrap_or("")
    )
    .to_lowercase();

    for key in [
        "season 2",
        "season 3",
        "season 4",
        "2nd season",
        "3rd season",
        "final",
        "ova",
        "movie",
        "фильм",
        ": re",
        ":re",
        "√a",
        "root a",
        "egypt",
        "stardust",
        "diamond",
        "golden wind",
        "stone ocean",
    ] {
        let th = t_all.contains(key);
        let ch = c_all.contains(key);
        if th && ch {
            score += 25;
        } else if th != ch {
            score -= 28;
        }
    }

    score
}

fn normalize_words(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_alphanumeric() {
                c.to_lowercase().next().unwrap_or(c)
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn word_jaccard(a: &str, b: &str) -> i32 {
    let sa: HashSet<&str> = a.split_whitespace().filter(|w| w.len() > 1).collect();
    let sb: HashSet<&str> = b.split_whitespace().filter(|w| w.len() > 1).collect();
    if sa.is_empty() || sb.is_empty() {
        return 0;
    }
    let common = sa.intersection(&sb).count();
    let union = sa.union(&sb).count().max(1);
    ((common as f32 / union as f32) * 85.0) as i32
}

#[async_trait]
impl SourceProvider for AniLibriaProvider {
    fn id(&self) -> &str {
        "anilibria"
    }

    fn display_name(&self) -> &str {
        "AniLibria (1080p HLS)"
    }

    async fn get_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        let release_id = self.resolve_release_id(anime).await?;
        let release = self.fetch_release(release_id).await?;

        if release.is_blocked_by_copyrights.unwrap_or(false)
            || release.is_blocked_by_geo.unwrap_or(false)
        {
            return Err(ProviderError::StreamUnavailable(
                "Релиз ограничен правообладателем или регионом в AniLibria".into(),
            ));
        }

        let voice_actors: Vec<String> = release
            .members
            .unwrap_or_default()
            .into_iter()
            .filter(|m| {
                m.role
                    .as_ref()
                    .and_then(|r| r.value.as_deref())
                    .is_some_and(|v| v == "voicing")
            })
            .map(|m| m.nickname)
            .collect();

        let cast_note = (!voice_actors.is_empty())
            .then(|| format!("Озвучили: {}", voice_actors.join(", ")));

        let mut episodes: Vec<EpisodeSummary> = release
            .episodes
            .unwrap_or_default()
            .into_iter()
            .filter_map(|ep| {
                let mut qualities = Vec::new();
                if ep.hls_1080.as_ref().is_some_and(|u| !u.is_empty()) {
                    qualities.push("1080p".into());
                }
                if ep.hls_720.as_ref().is_some_and(|u| !u.is_empty()) {
                    qualities.push("720p".into());
                }
                if ep.hls_480.as_ref().is_some_and(|u| !u.is_empty()) {
                    qualities.push("480p".into());
                }
                if qualities.is_empty() {
                    return None;
                }
                let preview_url = ep
                    .preview
                    .and_then(|p| p.preview.or(p.src))
                    .map(|rel| absolutize_asset(&rel));
                Some(EpisodeSummary {
                    number: ep.ordinal,
                    title: ep.name,
                    duration_sec: ep.duration,
                    preview_url,
                    qualities,
                    opening: ep.opening.and_then(|o| o.into_interval()),
                    ending: ep.ending.and_then(|e| e.into_interval()),
                })
            })
            .collect();

        episodes.sort_by(|a, b| a.number.total_cmp(&b.number));
        if episodes.is_empty() {
            return Err(ProviderError::StreamUnavailable(
                "Нет доступных HLS-серий в AniLibria".into(),
            ));
        }

        Ok(vec![VoiceoverInfo {
            id: format!("anilibria:{release_id}"),
            provider_id: self.id().into(),
            provider_name: self.display_name().into(),
            name: "AniLibria (Резерв 1080p)".into(),
            language: "RU".into(),
            kind: "dub".into(),
            episode_count: episodes.len() as u32,
            episodes,
            cast_note,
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
            .strip_prefix("anilibria:")
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&id| id > 0)
        {
            Some(id) => id,
            None => self.resolve_release_id(anime).await?,
        };

        let release = self.fetch_release(release_id).await?;
        let ep = release
            .episodes
            .unwrap_or_default()
            .into_iter()
            .find(|e| (e.ordinal - episode).abs() < 0.01)
            .ok_or_else(|| {
                ProviderError::StreamUnavailable(format!(
                    "Серия {episode} не найдена в релизе AniLibria"
                ))
            })?;

        let (quality, url) = pick_hls_quality(&ep, preferred_quality).ok_or_else(|| {
            ProviderError::StreamUnavailable(format!("Поток для серии {episode} недоступен"))
        })?;

        let mut quality_urls = HashMap::new();
        if let Some(ref u) = ep.hls_1080 {
            if !u.is_empty() {
                quality_urls.insert("1080p".into(), strip_ad_query(u));
            }
        }
        if let Some(ref u) = ep.hls_720 {
            if !u.is_empty() {
                quality_urls.insert("720p".into(), strip_ad_query(u));
            }
        }
        if let Some(ref u) = ep.hls_480 {
            if !u.is_empty() {
                quality_urls.insert("480p".into(), strip_ad_query(u));
            }
        }

        let ep_label = ep
            .name
            .map(|n| format!("{} — Серия {} {}", release.name.main, format_ep(episode), n))
            .unwrap_or_else(|| format!("{} — Серия {}", release.name.main, format_ep(episode)));

        Ok(StreamResult {
            url,
            proxy_url: None,
            quality,
            mime_type: "application/x-mpegURL".into(),
            headers: HashMap::new(),
            episode,
            title: ep_label,
            provider_id: self.id().into(),
            voiceover_name: "AniLibria".into(),
            stream_kind: StreamKind::DirectVideo,
            opening: ep.opening.and_then(|o| o.into_interval()),
            ending: ep.ending.and_then(|e| e.into_interval()),
            is_local: false,
            quality_urls,
            subtitles: Vec::new(),
            sandbox_strict: false,
        })
    }
}

fn strip_ad_query(url: &str) -> String {
    // Strip AniLibria's `?isWithVideoAds=1...` query string which triggers HTTP 503 on
    // cache.libria.fun and injects midroll ads — the bare `.m3u8` URL returns clean 200 OK!
    if url.contains("isWithVideoAds") {
        url.split('?').next().unwrap_or(url).to_string()
    } else {
        url.to_string()
    }
}

fn pick_hls_quality(ep: &AniLibertyEpisode, preferred: Option<&str>) -> Option<(String, String)> {
    let available: Vec<(&str, Option<&String>)> = vec![
        ("1080p", ep.hls_1080.as_ref().filter(|s| !s.is_empty())),
        ("720p", ep.hls_720.as_ref().filter(|s| !s.is_empty())),
        ("480p", ep.hls_480.as_ref().filter(|s| !s.is_empty())),
    ];
    if let Some(pref) = preferred {
        if let Some((q, Some(u))) = available.iter().find(|(q, _)| q.eq_ignore_ascii_case(pref)) {
            return Some(((*q).to_string(), strip_ad_query(u)));
        }
    }
    available
        .into_iter()
        .find_map(|(q, u)| u.map(|url| (q.to_string(), strip_ad_query(url))))
}

fn absolutize_asset(rel: &str) -> String {
    if rel.starts_with("http://") || rel.starts_with("https://") {
        rel.to_string()
    } else {
        format!("{ANILIBERTY_ORIGIN}{rel}")
    }
}

fn format_ep(n: f32) -> String {
    if n.fract().abs() < 0.01 {
        format!("{}", n.round() as i64)
    } else {
        format!("{n:.1}")
    }
}

#[derive(Deserialize)]
struct AniLibertySearchItem {
    id: i64,
    year: Option<i32>,
    name: AniLibertyName,
    mal: Option<AniLibertyExternalRef>,
}

#[derive(Deserialize)]
struct AniLibertyExternalRef {
    id: Option<i64>,
}

#[derive(Deserialize)]
struct AniLibertyName {
    main: String,
    english: Option<String>,
    alternative: Option<String>,
}

#[derive(Deserialize)]
struct AniLibertyRelease {
    name: AniLibertyName,
    is_blocked_by_geo: Option<bool>,
    is_blocked_by_copyrights: Option<bool>,
    members: Option<Vec<AniLibertyMember>>,
    episodes: Option<Vec<AniLibertyEpisode>>,
}

#[derive(Deserialize)]
struct AniLibertyMember {
    nickname: String,
    role: Option<AniLibertyRole>,
}

#[derive(Deserialize)]
struct AniLibertyRole {
    value: Option<String>,
}

#[derive(Deserialize)]
struct AniLibertyTiming {
    start: Option<f64>,
    stop: Option<f64>,
}

impl AniLibertyTiming {
    fn into_interval(self) -> Option<SkipInterval> {
        let (s, e) = (self.start?, self.stop?);
        (e > s && s >= 0.0).then_some(SkipInterval { start: s, end: e })
    }
}

#[derive(Deserialize)]
struct AniLibertyEpisode {
    ordinal: f32,
    name: Option<String>,
    duration: Option<u32>,
    preview: Option<AniLibertyPreview>,
    opening: Option<AniLibertyTiming>,
    ending: Option<AniLibertyTiming>,
    hls_1080: Option<String>,
    hls_720: Option<String>,
    hls_480: Option<String>,
}

#[derive(Deserialize)]
struct AniLibertyPreview {
    src: Option<String>,
    preview: Option<String>,
}
