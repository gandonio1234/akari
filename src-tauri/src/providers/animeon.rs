use crate::models::{
    AnimeLookup, EpisodeSummary, StreamKind, StreamResult, SubtitleTrack, VoiceoverInfo,
};
use crate::providers::{extract_playerjs_subtitles, ProviderError, SourceProvider};
use async_trait::async_trait;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

const ANIMEON_API: &str = "https://animeon.club/api";
const VO_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const EP_CACHE_TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Clone)]
struct AnimeOnVoiceover {
    id: String,
    anime_id: i64,
    translation_id: i64,
    player_id: i64,
    player_name: String,
    studio_name: String,
    language: String,
    kind: String, // "dub" | "sub" | "orig"
    is_ashdi: bool,
    episodes_count: u32,
}

/// Official-API Ukrainian Anime Provider (`animeon.club` -> `ashdi.vip` direct 1080p HLS `.m3u8`).
/// Brings FanVoxUA, Glass Moon, Inari, Amanogawa, 4UA, Далі буде, Рідний Голос & UA subs natively!
pub struct AnimeOnProvider {
    http: Client,
    vo_cache: RwLock<HashMap<i64, (Instant, Vec<AnimeOnVoiceover>)>>,
    ep_cache: RwLock<HashMap<(i64, i64, i64), (Instant, Vec<(f32, i64)>)>>,
}

impl AnimeOnProvider {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            vo_cache: RwLock::new(HashMap::new()),
            ep_cache: RwLock::new(HashMap::new()),
        }
    }

    async fn resolve_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<AnimeOnVoiceover>, ProviderError> {
        if let Some((ts, hit)) = self.vo_cache.read().await.get(&anime.anilist_id) {
            if ts.elapsed() < VO_CACHE_TTL && !hit.is_empty() {
                return Ok(hit.clone());
            }
        }

        let animeon_id = self.search_animeon_id(anime).await?;
        let url = format!("{ANIMEON_API}/player/{animeon_id}/translations");
        let resp = self
            .http
            .get(&url)
            .header("Accept", "application/json")
            .header("Referer", "https://animeon.club/")
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(ProviderError::TitleNotFound(anime.title_romaji.clone()));
        }

        let payload: AnimeOnTranslationsResp = resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        let mut list = Vec::new();
        for entry in payload.translations {
            let name = entry.translation.name.trim().to_string();
            if name.is_empty() {
                continue;
            }
            let lower = name.to_lowercase();
            let is_orig = lower.contains("оригінал")
                || lower.contains("оригинал")
                || lower.contains("original")
                || lower.contains("raw");
            let is_en = lower == "english" || lower == "англійська" || lower.contains("english");
            let is_sub = entry.translation.is_sub
                || lower.contains("субтитр")
                || lower.contains("sub");
            let (language, kind) = if is_sub {
                (if is_en { "EN" } else { "UA" }.to_string(), "sub".to_string())
            } else if is_orig {
                ("JP".to_string(), "orig".to_string())
            } else if is_en {
                ("EN".to_string(), "dub".to_string())
            } else {
                ("UA".to_string(), "dub".to_string())
            };

            // Prefer Ashdi (direct 1080p HLS `.m3u8`, zero ads!), then Moon, then Fenix
            let best_player = entry
                .player
                .iter()
                .filter(|p| p.episodes_count > 0)
                .max_by_key(|p| {
                    let pname = p.name.to_lowercase();
                    let tier = if pname.contains("ashdi") {
                        300
                    } else if pname.contains("moon") {
                        200
                    } else if pname.contains("fenix") {
                        150
                    } else {
                        100
                    };
                    (tier, p.episodes_count)
                });

            let Some(player) = best_player else {
                continue;
            };
            let is_ashdi = player.name.to_lowercase().contains("ashdi");

            list.push(AnimeOnVoiceover {
                id: format!(
                    "animeon:{}:{}:{}",
                    animeon_id, entry.translation.id, player.id
                ),
                anime_id: animeon_id,
                translation_id: entry.translation.id,
                player_id: player.id,
                player_name: player.name.clone(),
                studio_name: name,
                language,
                kind,
                is_ashdi,
                episodes_count: player.episodes_count,
            });
        }

        if list.is_empty() {
            return Err(ProviderError::TitleNotFound(anime.title_romaji.clone()));
        }

        // Prioritize UA dubs with direct Ashdi HLS and highest episode count, keeping subs & orig
        list.sort_by(|a, b| {
            let order_k = |k: &str| match k {
                "dub" => 0,
                "sub" => 1,
                _ => 2,
            };
            order_k(&a.kind)
                .cmp(&order_k(&b.kind))
                .then_with(|| b.is_ashdi.cmp(&a.is_ashdi))
                .then_with(|| b.episodes_count.cmp(&a.episodes_count))
        });

        {
            let mut guard = self.vo_cache.write().await;
            if guard.len() > 128 {
                guard.retain(|_, (ts, _)| ts.elapsed() < VO_CACHE_TTL);
            }
            guard.insert(anime.anilist_id, (Instant::now(), list.clone()));
        }
        Ok(list)
    }

    async fn search_animeon_id(&self, anime: &AnimeLookup) -> Result<i64, ProviderError> {
        let mut queries: Vec<String> = Vec::new();
        if let Some(en) = anime.title_english.as_deref() {
            if !en.trim().is_empty() {
                queries.push(en.trim().to_string());
            }
        }
        if !anime.title_romaji.trim().is_empty() {
            queries.push(anime.title_romaji.trim().to_string());
        }
        if let Some(ru) = anime.title_russian.as_deref() {
            if !ru.trim().is_empty() {
                queries.push(ru.trim().to_string());
            }
        }
        // Short fallback query (first 2 significant words of English/Romaji)
        let short_base = anime
            .title_english
            .as_deref()
            .unwrap_or(&anime.title_romaji);
        let short_q: String = short_base
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.len() >= 3)
            .take(2)
            .collect::<Vec<_>>()
            .join(" ");
        if !short_q.is_empty() && !queries.iter().any(|q| q.eq_ignore_ascii_case(&short_q)) {
            queries.push(short_q);
        }

        let mut best: Option<(i32, i64)> = None;

        for q in queries.into_iter().take(3) {
            let url = format!("{ANIMEON_API}/anime/search?text={}", urlencoding::encode(&q));
            let Ok(resp) = self
                .http
                .get(&url)
                .header("Accept", "application/json")
                .header("Referer", "https://animeon.club/")
                .timeout(Duration::from_secs(7))
                .send()
                .await
            else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(parsed) = resp.json::<AnimeOnSearchResp>().await else {
                continue;
            };

            for item in parsed.result.into_iter().take(12) {
                let score = score_animeon_match(&item, anime);
                if score >= 36 && best.as_ref().is_none_or(|(bs, _)| score > *bs) {
                    best = Some((score, item.id));
                }
            }
            if best.as_ref().is_some_and(|(s, _)| *s >= 72) {
                break;
            }
        }

        best.map(|(_, id)| id)
            .ok_or_else(|| ProviderError::TitleNotFound(anime.title_romaji.clone()))
    }

    async fn resolve_episode_ids(
        &self,
        anime_id: i64,
        translation_id: i64,
        player_id: i64,
    ) -> Result<Vec<(f32, i64)>, ProviderError> {
        let key = (anime_id, translation_id, player_id);
        if let Some((ts, hit)) = self.ep_cache.read().await.get(&key) {
            if ts.elapsed() < EP_CACHE_TTL && !hit.is_empty() {
                return Ok(hit.clone());
            }
        }

        let url = format!(
            "{ANIMEON_API}/player/{anime_id}/episodes?translationId={translation_id}&playerId={player_id}"
        );
        let resp = self
            .http
            .get(&url)
            .header("Accept", "application/json")
            .header("Referer", "https://animeon.club/")
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(
                "Не удалось загрузить список серий AnimeON".into(),
            ));
        }

        let parsed: AnimeOnEpisodesResp = resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        let mut eps: Vec<(f32, i64)> = parsed
            .episodes
            .into_iter()
            .map(|e| (e.episode, e.id))
            .collect();
        eps.sort_by(|a, b| a.0.total_cmp(&b.0));

        {
            let mut guard = self.ep_cache.write().await;
            if guard.len() > 256 {
                guard.retain(|_, (ts, _)| ts.elapsed() < EP_CACHE_TTL);
            }
            guard.insert(key, (Instant::now(), eps.clone()));
        }
        Ok(eps)
    }

    async fn extract_ashdi_hls(&self, ashdi_url: &str) -> Option<(String, Vec<SubtitleTrack>)> {
        let html = self
            .http
            .get(ashdi_url)
            .header("Referer", "https://animeon.club/")
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .ok()?
            .text()
            .await
            .ok()?;

        static M3U8_RE: OnceLock<Regex> = OnceLock::new();
        let re = M3U8_RE.get_or_init(|| {
            Regex::new(r#"https?://[^"'\s\\<>]+\.m3u8[^"'\s\\<>]*"#).expect("valid m3u8 regex")
        });
        let m3u8 = re.find(&html).map(|m| m.as_str().replace("\\/", "/"))?;
        let subs = extract_playerjs_subtitles(&html);
        Some((m3u8, subs))
    }
}

fn score_animeon_match(cand: &AnimeOnSearchItem, target: &AnimeLookup) -> i32 {
    let tokenize = |s: &str| -> HashSet<String> {
        s.to_lowercase()
            .chars()
            .map(|c| if c.is_alphanumeric() { c } else { ' ' })
            .collect::<String>()
            .split_whitespace()
            .filter(|w| w.len() > 2)
            .map(|w| w.to_string())
            .collect()
    };

    let cand_titles: Vec<HashSet<String>> = [
        cand.title_en.as_deref(),
        cand.title_ua.as_deref(),
        cand.hikka_slug.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(tokenize)
    .filter(|s| !s.is_empty())
    .collect();

    let target_titles: Vec<HashSet<String>> = [
        Some(target.title_romaji.as_str()),
        target.title_english.as_deref(),
        target.title_russian.as_deref(),
    ]
    .into_iter()
    .flatten()
    .map(tokenize)
    .filter(|s| !s.is_empty())
    .collect();

    let mut best_overlap: f32 = 0.0;
    for sa in &cand_titles {
        for sb in &target_titles {
            let common = sa.intersection(sb).count();
            if common == 0 {
                continue;
            }
            let ratio = common as f32 / sa.len().min(sb.len()).max(1) as f32;
            if ratio > best_overlap {
                best_overlap = ratio;
            }
        }
    }

    if best_overlap <= 0.0 {
        return 0;
    }

    let mut score = (best_overlap * 80.0) as i32;

    if let (Some(ty), Some(cy)) = (target.season_year, cand.release_year()) {
        if ty == cy {
            score += 22;
        } else if (ty - cy).abs() > 2 {
            score -= 14;
        }
    }

    let cand_all = format!(
        "{} {} {}",
        cand.title_en.as_deref().unwrap_or(""),
        cand.title_ua.as_deref().unwrap_or(""),
        cand.hikka_slug.as_deref().unwrap_or(""),
    )
    .to_lowercase();
    let target_all = format!(
        "{} {} {}",
        target.title_romaji,
        target.title_english.as_deref().unwrap_or(""),
        target.title_russian.as_deref().unwrap_or("")
    )
    .to_lowercase();

    for key in ["season 2", "season 3", "season 4", "2nd season", "3rd season", "movie", "ova", "фільм"] {
        let ch = cand_all.contains(key);
        let th = target_all.contains(key);
        if ch && th {
            score += 18;
        } else if ch != th {
            score -= 16;
        }
    }

    score
}

#[async_trait]
impl SourceProvider for AnimeOnProvider {
    fn id(&self) -> &str {
        "animeon"
    }

    fn display_name(&self) -> &str {
        "AnimeON UA (1080p HLS)"
    }

    async fn get_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        let list = self.resolve_voiceovers(anime).await?;

        Ok(list
            .into_iter()
            .take(24)
            .map(|vo| {
                let episodes: Vec<EpisodeSummary> = (1..=vo.episodes_count)
                    .map(|n| EpisodeSummary {
                        number: n as f32,
                        title: None,
                        duration_sec: None,
                        preview_url: None,
                        qualities: if vo.is_ashdi {
                            vec!["1080p".into(), "720p".into()]
                        } else {
                            vec!["HD".into()]
                        },
                        opening: None,
                        ending: None,
                    })
                    .collect();

                let display_name = match vo.kind.as_str() {
                    "sub" => format!("{} [{} Суб]", vo.studio_name, vo.language),
                    "orig" => format!("{} [Оригинал JP]", vo.studio_name),
                    _ => format!("{} [{}]", vo.studio_name, vo.language),
                };

                VoiceoverInfo {
                    id: vo.id,
                    provider_id: self.id().into(),
                    provider_name: self.display_name().into(),
                    name: display_name,
                    language: vo.language,
                    kind: vo.kind,
                    episode_count: episodes.len() as u32,
                    episodes,
                    cast_note: Some(if vo.is_ashdi {
                        format!("AnimeON · {} · прямой 1080p HLS без рекламы", vo.player_name)
                    } else {
                        format!("AnimeON · {} · українська озвучка", vo.player_name)
                    }),
                    stream_kind: if vo.is_ashdi {
                        StreamKind::DirectVideo
                    } else {
                        StreamKind::EmbedIframe
                    },
                    downloadable: vo.is_ashdi,
                }
            })
            .collect())
    }

    async fn get_stream_url(
        &self,
        anime: &AnimeLookup,
        voiceover_id: &str,
        episode: f32,
        _preferred_quality: Option<&str>,
    ) -> Result<StreamResult, ProviderError> {
        let list = self.resolve_voiceovers(anime).await?;
        let vo = list
            .iter()
            .find(|v| v.id == voiceover_id)
            .ok_or_else(|| {
                ProviderError::StreamUnavailable("Озвучка AnimeON не найдена".into())
            })?;

        let ep_ids = self
            .resolve_episode_ids(vo.anime_id, vo.translation_id, vo.player_id)
            .await?;

        let (_, ep_id) = ep_ids
            .iter()
            .find(|(num, _)| (*num - episode).abs() < 0.01)
            .ok_or_else(|| {
                ProviderError::StreamUnavailable(format!("Серія {episode} не знайдена на AnimeON"))
            })?;

        let ep_resp = self
            .http
            .get(format!("{ANIMEON_API}/player/{ep_id}/episode"))
            .header("Accept", "application/json")
            .header("Referer", "https://animeon.club/")
            .timeout(Duration::from_secs(8))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !ep_resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(
                "Не удалось получить ссылку на поток AnimeON".into(),
            ));
        }

        let video: AnimeOnEpisodeVideoResp = ep_resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        let title = format!(
            "{} — Серія {}",
            anime.title_russian.as_deref().unwrap_or(&anime.title_romaji),
            episode
        );

        let vo_label = match vo.kind.as_str() {
            "sub" => format!("{} [{} Суб]", vo.studio_name, vo.language),
            "orig" => format!("{} [Оригинал JP]", vo.studio_name),
            _ => format!("{} [{}]", vo.studio_name, vo.language),
        };

        if video.video_url.contains("ashdi.vip") {
            if let Some((m3u8, subtitles)) = self.extract_ashdi_hls(&video.video_url).await {
                let mut headers = HashMap::new();
                headers.insert("Referer".into(), "https://ashdi.vip/".into());
                return Ok(StreamResult {
                    url: m3u8,
                    proxy_url: None,
                    quality: "1080p".into(),
                    mime_type: "application/x-mpegURL".into(),
                    headers,
                    episode,
                    title,
                    provider_id: self.id().into(),
                    voiceover_name: vo_label,
                    stream_kind: StreamKind::DirectVideo,
                    opening: None,
                    ending: None,
                    is_local: false,
                    quality_urls: HashMap::new(),
                    subtitles,
                    sandbox_strict: false,
                });
            }
        }

        Ok(StreamResult {
            url: video.video_url,
            proxy_url: None,
            quality: "HD".into(),
            mime_type: "text/html".into(),
            headers: HashMap::new(),
            episode,
            title,
            provider_id: self.id().into(),
            voiceover_name: vo_label,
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
struct AnimeOnSearchResp {
    #[serde(default)]
    result: Vec<AnimeOnSearchItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnimeOnSearchItem {
    id: i64,
    #[serde(default)]
    title_ua: Option<String>,
    #[serde(default)]
    title_en: Option<String>,
    #[serde(default)]
    hikka_slug: Option<String>,
    #[serde(default)]
    release_date: Option<String>,
}

impl AnimeOnSearchItem {
    fn release_year(&self) -> Option<i32> {
        self.release_date
            .as_deref()
            .and_then(|s| s.get(0..4))
            .and_then(|y| y.parse::<i32>().ok())
    }
}

#[derive(Deserialize)]
struct AnimeOnTranslationsResp {
    #[serde(default)]
    translations: Vec<AnimeOnTranslationEntry>,
}

#[derive(Deserialize)]
struct AnimeOnTranslationEntry {
    translation: AnimeOnTranslationInfo,
    #[serde(default)]
    player: Vec<AnimeOnPlayerInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnimeOnTranslationInfo {
    id: i64,
    name: String,
    #[serde(default)]
    is_sub: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnimeOnPlayerInfo {
    id: i64,
    name: String,
    #[serde(default)]
    episodes_count: u32,
}

#[derive(Deserialize)]
struct AnimeOnEpisodesResp {
    #[serde(default)]
    episodes: Vec<AnimeOnEpisodeRow>,
}

#[derive(Deserialize)]
struct AnimeOnEpisodeRow {
    id: i64,
    episode: f32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnimeOnEpisodeVideoResp {
    video_url: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scores_matching_title_and_year_higher() {
        let lookup = AnimeLookup {
            anilist_id: 154587,
            mal_id: Some(52991),
            title_romaji: "Sousou no Frieren".into(),
            title_english: Some("Frieren: Beyond Journey's End".into()),
            title_native: None,
            title_russian: Some("Провожающая в последний путь Фрирен".into()),
            season_year: Some(2023),
        };
        let good = AnimeOnSearchItem {
            id: 924,
            title_ua: Some("Проводжальниця Фрірен".into()),
            title_en: Some("Frieren: Beyond Journey's End".into()),
            hikka_slug: Some("sousou-no-frieren-ad4e3e".into()),
            release_date: Some("2023-09-29".into()),
        };
        let bad = AnimeOnSearchItem {
            id: 999,
            title_ua: Some("Інше аніме".into()),
            title_en: Some("Something Else Movie".into()),
            hikka_slug: None,
            release_date: Some("2018-01-01".into()),
        };
        assert!(score_animeon_match(&good, &lookup) > 80);
        assert!(score_animeon_match(&bad, &lookup) < 20);
    }
}
