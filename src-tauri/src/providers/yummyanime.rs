use crate::models::{AnimeLookup, EpisodeSummary, StreamKind, StreamResult, VoiceoverInfo};
use crate::providers::kodik_extract::extract_kodik_direct_hls;
use crate::providers::{ProviderError, SourceProvider};
use async_trait::async_trait;
use futures_util::future::join_all;
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::sync::RwLock;

const YANITV_API: &str = "https://api.yani.tv";

/// YummyAnime multi-studio provider (`api.yani.tv`).
/// - Exact season matching via `remote_ids.myanimelist_id` / `shikimori_id`
/// - Aggregates ALL working Russian studios across `Плеер Alloha` (`alloha.yani.tv`)
///   and `Плеер Kodik` (`kodikplayer.com`): Studio Band, AniDUB, Dream Cast, SHIZA Project,
///   AniLibria, AniFilm, AniMedia, 2x2, Kansai, SovetRomantica, Subtitles, etc.
pub struct YummyAnimeProvider {
    http: Client,
    videos_cache: RwLock<HashMap<i64, Vec<YaniVideo>>>,
}

impl YummyAnimeProvider {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            videos_cache: RwLock::new(HashMap::new()),
        }
    }

    async fn resolve_videos(&self, anime: &AnimeLookup) -> Result<Vec<YaniVideo>, ProviderError> {
        if let Some(hit) = self.videos_cache.read().await.get(&anime.anilist_id) {
            return Ok(hit.clone());
        }

        let mut queries: Vec<&str> = Vec::new();
        if let Some(ref ru) = anime.title_russian {
            if !ru.trim().is_empty() {
                queries.push(ru.trim());
            }
        }
        if !anime.title_romaji.trim().is_empty() && !queries.contains(&anime.title_romaji.trim()) {
            queries.push(anime.title_romaji.trim());
        }
        if let Some(ref en) = anime.title_english {
            if !en.trim().is_empty() && !queries.contains(&en.trim()) {
                queries.push(en.trim());
            }
        }

        let mut chosen_id: Option<i64> = None;
        let mut best_fallback: Option<(i32, i64)> = None;

        for q in queries {
            let url = format!("{YANITV_API}/search?q={}&limit=10", urlencoding::encode(q));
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
            let Ok(parsed) = resp.json::<YaniSearchResp>().await else {
                continue;
            };
            if parsed.response.is_empty() {
                continue;
            }

            // Check top 5 search hits CONCURRENTLY for EXACT `myanimelist_id` / `shikimori_id` match (~5x faster!)
            if let Some(target_mal) = anime.mal_id {
                let top_ids: Vec<i64> = parsed
                    .response
                    .iter()
                    .take(5)
                    .map(|c| c.anime_id)
                    .collect();

                let checked = join_all(top_ids.into_iter().map(|cid| async move {
                    (cid, self.fetch_remote_ids(cid).await)
                }))
                .await;

                for (cid, rem_opt) in checked {
                    if let Some(rem) = rem_opt {
                        if rem.myanimelist_id == Some(target_mal)
                            || rem.shikimori_id == Some(target_mal)
                        {
                            chosen_id = Some(cid);
                            break;
                        }
                    }
                }
                if chosen_id.is_some() {
                    break;
                }
            }

            for item in &parsed.response {
                let s = score_yani_item(item, anime);
                if best_fallback.as_ref().is_none_or(|(bs, _)| s > *bs) {
                    best_fallback = Some((s, item.anime_id));
                }
            }
            if best_fallback.as_ref().is_some_and(|(s, _)| *s >= 85) {
                break;
            }
        }

        let anime_id = chosen_id
            .or_else(|| best_fallback.filter(|(s, _)| *s >= 45).map(|(_, id)| id))
            .ok_or_else(|| ProviderError::TitleNotFound(anime.title_romaji.clone()))?;

        let vids_url = format!("{YANITV_API}/anime/{anime_id}/videos");
        let resp = self
            .http
            .get(&vids_url)
            .timeout(Duration::from_secs(7))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(format!(
                "YummyAnime вернул HTTP {}",
                resp.status().as_u16()
            )));
        }

        let parsed: YaniVideosResp = resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        // Keep ONLY working embed players (Alloha & Kodikplayer — skip yummyplayer.me which sets frame-ancestors!)
        let clean: Vec<YaniVideo> = parsed
            .response
            .into_iter()
            .filter_map(|mut v| {
                let url = normalize_embed_url(&v.iframe_url)?;
                if url.contains("yummyplayer.me") {
                    return None;
                }
                v.iframe_url = url;
                Some(v)
            })
            .collect();

        if clean.is_empty() {
            return Err(ProviderError::StreamUnavailable(
                "Нет доступных видеопотоков в YummyAnime".into(),
            ));
        }

        self.videos_cache
            .write()
            .await
            .insert(anime.anilist_id, clean.clone());
        Ok(clean)
    }

    async fn fetch_remote_ids(&self, anime_id: i64) -> Option<YaniRemoteIds> {
        let url = format!("{YANITV_API}/anime/{anime_id}");
        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let parsed: YaniDetailResp = resp.json().await.ok()?;
        parsed.response.remote_ids
    }
}

fn normalize_embed_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut url = if trimmed.starts_with("//") {
        format!("https:{trimmed}")
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        return None;
    };
    for blocked in ["kodik.info", "kodik.cc", "aniqit.com", "kodik.biz"] {
        if url.contains(blocked) {
            url = url.replace(blocked, "kodikplayer.com");
        }
    }
    Some(url)
}

fn score_yani_item(c: &YaniSearchItem, target: &AnimeLookup) -> i32 {
    let cand_norm = normalize_words(&c.title);
    let mut score = 0;
    for tt in [
        target.title_romaji.as_str(),
        target.title_english.as_deref().unwrap_or(""),
        target.title_russian.as_deref().unwrap_or(""),
    ] {
        let tn = normalize_words(tt);
        if tn.is_empty() {
            continue;
        }
        if cand_norm == tn {
            score = score.max(100);
        } else {
            score = score.max(word_jaccard(&cand_norm, &tn));
        }
    }
    if let (Some(ty), Some(cy)) = (target.season_year, c.year) {
        if cy == ty {
            score += 25;
        } else if (cy - ty).abs() >= 2 {
            score -= 20;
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

fn clean_dub_name(raw: &str) -> (String, &'static str, &'static str) {
    let low = raw.to_lowercase();
    let is_sub = low.contains("субтитр") || low.contains("sub");
    let is_orig = low.contains("оригинал")
        || low.contains("original")
        || low.contains("raw")
        || low.contains("японск");
    let is_ua = low.contains("укр") || low.contains("[ua]");
    let is_en = low.contains("english") || low.contains("англ");

    let stripped = raw
        .trim()
        .strip_prefix("Озвучка ")
        .or_else(|| raw.trim().strip_prefix("Субтитры "))
        .unwrap_or(raw.trim())
        .trim();

    let (kind, lang) = if is_sub {
        ("sub", if is_ua { "UA" } else if is_en { "EN" } else { "RU" })
    } else if is_orig {
        ("orig", "JP")
    } else {
        ("dub", if is_ua { "UA" } else if is_en { "EN" } else { "RU" })
    };

    let name = if stripped.is_empty() {
        match kind {
            "sub" => "Субтитры".to_string(),
            "orig" => "Оригинал (JP)".to_string(),
            _ => "Озвучка".to_string(),
        }
    } else if kind == "sub" && !stripped.to_lowercase().contains("суб") {
        format!("{stripped} (Субтитры)")
    } else if kind == "orig" && !stripped.to_lowercase().contains("ориг") {
        format!("{stripped} (Оригинал)")
    } else {
        stripped.to_string()
    };
    (name, lang, kind)
}

#[async_trait]
impl SourceProvider for YummyAnimeProvider {
    fn id(&self) -> &str {
        "yummyanime"
    }

    fn display_name(&self) -> &str {
        "YummyAnime (Прямой HLS · без рекламы)"
    }

    async fn get_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        let videos = self.resolve_videos(anime).await?;

        // Keep ONLY Kodik entries so every studio plays as a 100% ad-free DirectVideo HLS stream
        // inside Akari's CinemaPlayer (completely excluding Alloha iframe casino pre-rolls!).
        let mut groups: HashMap<String, (String, &'static str, &'static str, Vec<EpisodeSummary>)> =
            HashMap::new();

        for v in &videos {
            let player_low = v.data.player.as_deref().unwrap_or("").to_lowercase();
            let url_low = v.iframe_url.to_lowercase();
            let is_kodik = player_low.contains("kodik")
                || url_low.contains("kodik")
                || url_low.contains("aniqit");
            if !is_kodik {
                continue;
            }

            let dub_raw = v.data.dubbing.as_deref().unwrap_or("Озвучка");
            let (clean_name, lang, kind) = clean_dub_name(dub_raw);
            let ep_num = v.number.trim().parse::<f32>().unwrap_or(1.0);

            let key = format!("Kodik::{clean_name}");
            let entry = groups
                .entry(key)
                .or_insert_with(|| (clean_name.clone(), lang, kind, Vec::new()));

            if !entry
                .3
                .iter()
                .any(|existing| (existing.number - ep_num).abs() < 0.01)
            {
                entry.3.push(EpisodeSummary {
                    number: ep_num,
                    title: None,
                    duration_sec: None,
                    preview_url: None,
                    qualities: vec!["1080p".into(), "720p".into(), "480p".into(), "360p".into()],
                    opening: None,
                    ending: None,
                });
            }
        }

        let mut list: Vec<VoiceoverInfo> = groups
            .into_iter()
            .filter_map(|(key, (name, lang, kind, mut eps))| {
                if eps.is_empty() {
                    return None;
                }
                eps.sort_by(|a, b| a.number.total_cmp(&b.number));
                Some(VoiceoverInfo {
                    id: format!("yani:{key}"),
                    provider_id: self.id().into(),
                    provider_name: self.display_name().into(),
                    name,
                    language: lang.into(),
                    kind: kind.into(),
                    episode_count: eps.len() as u32,
                    episodes: eps,
                    cast_note: Some("Прямой HD поток без рекламы · встроенный плеер Akari".into()),
                    stream_kind: StreamKind::DirectVideo,
                    downloadable: true,
                })
            })
            .collect();

        // Sort: dubs first (most episodes first), then subtitles, then original
        list.sort_by(|a, b| {
            let order_k = |k: &str| match k {
                "dub" => 0,
                "sub" => 1,
                _ => 2,
            };
            order_k(&a.kind)
                .cmp(&order_k(&b.kind))
                .then_with(|| b.episode_count.cmp(&a.episode_count))
                .then_with(|| a.name.cmp(&b.name))
        });

        list.truncate(60);
        if list.is_empty() {
            return Err(ProviderError::StreamUnavailable(
                "Студии не найдены в YummyAnime".into(),
            ));
        }

        Ok(list)
    }

    async fn get_stream_url(
        &self,
        anime: &AnimeLookup,
        voiceover_id: &str,
        episode: f32,
        preferred_quality: Option<&str>,
    ) -> Result<StreamResult, ProviderError> {
        let videos = self.resolve_videos(anime).await?;
        let key = voiceover_id.strip_prefix("yani:").unwrap_or(voiceover_id);
        let (_target_player, target_dub) = key.split_once("::").unwrap_or(("Kodik", key));

        let is_kodik_video = |v: &YaniVideo| {
            let p_low = v.data.player.as_deref().unwrap_or("").to_lowercase();
            let u_low = v.iframe_url.to_lowercase();
            p_low.contains("kodik") || u_low.contains("kodik") || u_low.contains("aniqit")
        };

        let matched = videos
            .iter()
            .find(|v| {
                if !is_kodik_video(v) {
                    return false;
                }
                let ep_num = v.number.trim().parse::<f32>().unwrap_or(-1.0);
                if (ep_num - episode).abs() >= 0.01 {
                    return false;
                }
                let (clean_name, _, _) = clean_dub_name(v.data.dubbing.as_deref().unwrap_or(""));
                clean_name == target_dub
            })
            .ok_or_else(|| {
                ProviderError::StreamUnavailable(format!(
                    "Серия {episode} не найдена для студии {target_dub}"
                ))
            })?;

        let direct =
            extract_kodik_direct_hls(&self.http, &matched.iframe_url, preferred_quality).await?;

        Ok(StreamResult {
            url: direct.url,
            proxy_url: None,
            quality: direct.quality,
            mime_type: "application/x-mpegURL".into(),
            headers: direct.headers,
            episode,
            title: format!(
                "{} — Серия {}",
                anime.title_russian.as_deref().unwrap_or(&anime.title_romaji),
                episode
            ),
            provider_id: self.id().into(),
            voiceover_name: target_dub.to_string(),
            stream_kind: StreamKind::DirectVideo,
            opening: None,
            ending: None,
            is_local: false,
            quality_urls: direct.quality_urls,
            subtitles: Vec::new(),
            sandbox_strict: false,
        })
    }
}

#[derive(Deserialize)]
struct YaniSearchResp {
    #[serde(default)]
    response: Vec<YaniSearchItem>,
}

#[derive(Deserialize)]
struct YaniSearchItem {
    anime_id: i64,
    title: String,
    year: Option<i32>,
}

#[derive(Deserialize)]
struct YaniDetailResp {
    response: YaniDetailInner,
}

#[derive(Deserialize)]
struct YaniDetailInner {
    remote_ids: Option<YaniRemoteIds>,
}

#[derive(Deserialize)]
struct YaniRemoteIds {
    myanimelist_id: Option<i64>,
    shikimori_id: Option<i64>,
}

#[derive(Deserialize)]
struct YaniVideosResp {
    #[serde(default)]
    response: Vec<YaniVideo>,
}

#[derive(Clone, Deserialize)]
struct YaniVideo {
    number: String,
    iframe_url: String,
    data: YaniVideoData,
}

#[derive(Clone, Deserialize)]
struct YaniVideoData {
    player: Option<String>,
    dubbing: Option<String>,
}
