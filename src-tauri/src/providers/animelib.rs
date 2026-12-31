use crate::models::{AnimeLookup, EpisodeSummary, StreamKind, StreamResult, VoiceoverInfo};
use crate::providers::kodik_extract::extract_kodik_direct_hls;
use crate::providers::{ProviderError, SourceProvider};
use async_trait::async_trait;
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::sync::RwLock;

const ANIMELIB_API: &str = "https://api.cdnlibs.org/api";

/// Multi-studio provider powered by public AnimeLib catalog API (Studio Band,
/// Dream Cast, AniDUB, Persona99, Дубляжная, SHIZA Project, OnWave, Crunchyroll Subtitles, etc.).
/// Uses scored multi-season matching so JoJo Part 3, Part 3 Egypt-hen, Part 4, Part 5, etc.
/// each resolve to their exact release instead of Season 1.
pub struct AnimeLibProvider {
    http: Client,
    episodes_cache: RwLock<HashMap<i64, (i64, Vec<AlEpisodeMeta>)>>,
}

impl AnimeLibProvider {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            episodes_cache: RwLock::new(HashMap::new()),
        }
    }

    fn request(&self, url: &str) -> reqwest::RequestBuilder {
        self.http
            .get(url)
            .header("Site-Id", "5")
            .header("Origin", "https://anilib.me")
            .header("Referer", "https://anilib.me/")
            .timeout(Duration::from_secs(6))
    }

    async fn resolve_anime_and_episodes(
        &self,
        anime: &AnimeLookup,
    ) -> Result<(i64, Vec<AlEpisodeMeta>), ProviderError> {
        if let Some(hit) = self.episodes_cache.read().await.get(&anime.anilist_id) {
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
        // Also try shortened franchise prefix if full subtitle yields 0 hits
        let short_romaji = anime
            .title_romaji
            .split(':')
            .next()
            .map(str::trim)
            .filter(|s| s.len() >= 4 && !queries.contains(s));
        if let Some(short) = short_romaji {
            queries.push(short);
        }

        let mut best_hit: Option<(i32, AlAnimeHit)> = None;

        for q in queries {
            let search_url = format!("{ANIMELIB_API}/anime?q={}", urlencoding::encode(q));
            let Ok(resp) = self.request(&search_url).send().await else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(search) = resp.json::<AlSearchResp>().await else {
                continue;
            };
            for candidate in search.data {
                let score = score_animelib_candidate(&candidate, anime);
                if best_hit.as_ref().is_none_or(|(best_s, _)| score > *best_s) {
                    best_hit = Some((score, candidate));
                }
            }
            // Stop early on high-confidence exact match
            if best_hit.as_ref().is_some_and(|(s, _)| *s >= 80) {
                break;
            }
        }

        let chosen = best_hit
            .map(|(_, h)| h)
            .ok_or_else(|| ProviderError::TitleNotFound(anime.title_romaji.clone()))?;

        let eps_url = format!("{ANIMELIB_API}/episodes?anime_id={}", chosen.id);
        let ep_resp = self
            .request(&eps_url)
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !ep_resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(
                "Не удалось получить список серий AnimeLib".into(),
            ));
        }

        let ep_data: AlEpisodesResp = ep_resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        let result = (chosen.id, ep_data.data);
        self.episodes_cache
            .write()
            .await
            .insert(anime.anilist_id, result.clone());
        Ok(result)
    }

    async fn fetch_episode_players(&self, ep_id: i64) -> Result<Vec<AlPlayerEntry>, ProviderError> {
        let url = format!("{ANIMELIB_API}/episodes/{ep_id}");
        let resp = self
            .request(&url)
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(format!(
                "Плееры серии недоступны (HTTP {})",
                resp.status().as_u16()
            )));
        }

        let detail: AlEpisodeDetailResp = resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        Ok(detail.data.players)
    }
}

fn score_animelib_candidate(c: &AlAnimeHit, target: &AnimeLookup) -> i32 {
    let mut score = 0;
    let cand_texts = [
        c.name.as_deref().unwrap_or(""),
        c.eng_name.as_deref().unwrap_or(""),
        c.rus_name.as_deref().unwrap_or(""),
    ];
    let target_texts = [
        target.title_romaji.as_str(),
        target.title_english.as_deref().unwrap_or(""),
        target.title_russian.as_deref().unwrap_or(""),
    ];

    for ct in cand_texts {
        let cn = normalize(ct);
        if cn.is_empty() {
            continue;
        }
        for tt in target_texts {
            let tn = normalize(tt);
            if tn.is_empty() {
                continue;
            }
            if cn == tn {
                score = score.max(100);
            } else if cn.contains(&tn) || tn.contains(&cn) {
                score = score.max(65);
            } else {
                let overlap = token_overlap(&cn, &tn);
                score = score.max(overlap);
            }
        }
    }

    // Strongly distinguish parts/seasons like Egypt-hen, Season 2, Part 3, Part 4, Stone Ocean
    let target_all = format!(
        "{} {} {}",
        target.title_romaji,
        target.title_english.as_deref().unwrap_or(""),
        target.title_russian.as_deref().unwrap_or("")
    )
    .to_lowercase();
    let cand_all = format!(
        "{} {} {}",
        c.name.as_deref().unwrap_or(""),
        c.eng_name.as_deref().unwrap_or(""),
        c.rus_name.as_deref().unwrap_or("")
    )
    .to_lowercase();

    for key in [
        "egypt",
        "stardust",
        "diamond",
        "golden wind",
        "ougon",
        "stone ocean",
        "steel ball",
        "part 2",
        "part 3",
        "part 4",
        "part 5",
        "part 6",
        "season 2",
        "season 3",
        "season 4",
        "final",
        "ova",
        "movie",
    ] {
        let t_has = target_all.contains(key);
        let c_has = cand_all.contains(key);
        if t_has && c_has {
            score += 35;
        } else if t_has != c_has {
            score -= 22;
        }
    }

    if let (Some(ty), Some(ref rd)) = (target.season_year, &c.release_date) {
        if rd.contains(&ty.to_string()) {
            score += 20;
        }
    }

    score
}

fn normalize(s: &str) -> String {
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

fn token_overlap(a: &str, b: &str) -> i32 {
    let sa: HashSet<&str> = a.split_whitespace().filter(|w| w.len() > 1).collect();
    let sb: HashSet<&str> = b.split_whitespace().filter(|w| w.len() > 1).collect();
    if sa.is_empty() || sb.is_empty() {
        return 0;
    }
    let common = sa.intersection(&sb).count();
    let union = sa.union(&sb).count().max(1);
    ((common as f32 / union as f32) * 80.0) as i32
}

#[async_trait]
impl SourceProvider for AnimeLibProvider {
    fn id(&self) -> &str {
        "animelib"
    }

    fn display_name(&self) -> &str {
        "AnimeLib (30+ студий)"
    }

    async fn get_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        let (_anime_id, eps) = self.resolve_anime_and_episodes(anime).await?;
        let first_ep = eps
            .first()
            .ok_or_else(|| ProviderError::StreamUnavailable("Нет серий в AnimeLib".into()))?;

        let players = self.fetch_episode_players(first_ep.id).await?;

        let episode_summaries: Vec<EpisodeSummary> = eps
            .iter()
            .enumerate()
            .map(|(i, e)| EpisodeSummary {
                number: e.number.parse::<f32>().unwrap_or((i + 1) as f32),
                title: e.name.clone().filter(|s| !s.trim().is_empty()),
                duration_sec: None,
                preview_url: None,
                qualities: vec!["1080p".into(), "720p".into(), "480p".into()],
                opening: None,
                ending: None,
            })
            .collect();

        let mut seen = HashSet::new();
        let mut voiceovers = Vec::new();

        for p in players {
            let Some(ref src) = p.src else { continue };
            let src_low = src.to_lowercase();
            if src.trim().is_empty()
                || (!src_low.contains("kodik") && !src_low.contains("aniqit"))
            {
                continue;
            }
            let team_name = p
                .team
                .as_ref()
                .map(|t| t.name.trim().to_string())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| "Озвучка".into());

            let kind_label = p
                .translation_type
                .as_ref()
                .and_then(|t| t.label.as_deref())
                .unwrap_or("Озвучка");
            let kind_low = kind_label.to_lowercase();
            let team_low = team_name.to_lowercase();
            let kind = if kind_low.contains("суб") || team_low.contains("субтитр") {
                "sub"
            } else if kind_low.contains("ориг")
                || kind_low.contains("raw")
                || team_low.contains("оригинал")
                || team_low.contains("original")
                || team_low.contains("raw")
            {
                "orig"
            } else {
                "dub"
            };
            let language = if kind == "orig" {
                "JP"
            } else if team_low.contains("укр") || team_low.contains("[ua]") {
                "UA"
            } else if team_low.contains("english") || team_low.contains("англ") {
                "EN"
            } else {
                "RU"
            };
            let dedup_key = format!("{}::{kind}", team_name.to_lowercase());
            if !seen.insert(dedup_key) {
                continue;
            }

            let display_name = match kind {
                "sub" if !team_low.contains("суб") => format!("{team_name} (Субтитры)"),
                "orig" if !team_low.contains("ориг") => format!("{team_name} (Оригинал)"),
                _ => team_name.clone(),
            };

            voiceovers.push(VoiceoverInfo {
                id: format!("animelib:{team_name}:{kind}"),
                provider_id: self.id().into(),
                provider_name: self.display_name().into(),
                name: display_name,
                language: language.into(),
                kind: kind.into(),
                episode_count: episode_summaries.len() as u32,
                episodes: episode_summaries.clone(),
                cast_note: Some("Прямой HD поток без рекламы · встроенный плеер Akari".into()),
                stream_kind: StreamKind::DirectVideo,
                downloadable: true,
            });

            if voiceovers.len() >= 50 {
                break;
            }
        }

        if voiceovers.is_empty() {
            return Err(ProviderError::StreamUnavailable(
                "Студии озвучки не найдены в AnimeLib".into(),
            ));
        }

        Ok(voiceovers)
    }

    async fn get_stream_url(
        &self,
        anime: &AnimeLookup,
        voiceover_id: &str,
        episode: f32,
        preferred_quality: Option<&str>,
    ) -> Result<StreamResult, ProviderError> {
        let (_anime_id, eps) = self.resolve_anime_and_episodes(anime).await?;
        let ep_meta = eps
            .iter()
            .enumerate()
            .find(|(idx, e)| {
                let n = e.number.parse::<f32>().unwrap_or((idx + 1) as f32);
                (n - episode).abs() < 0.01
            })
            .map(|(_, e)| e)
            .ok_or_else(|| {
                ProviderError::StreamUnavailable(format!("Серия {episode} не найдена в AnimeLib"))
            })?;

        let players = self.fetch_episode_players(ep_meta.id).await?;
        let rest = voiceover_id.strip_prefix("animelib:").unwrap_or(voiceover_id);
        let (target_team, target_kind) = rest.rsplit_once(':').unwrap_or((rest, "dub"));

        let matched = players
            .iter()
            .find(|p| {
                let Some(ref src) = p.src else { return false };
                let src_low = src.to_lowercase();
                if src.trim().is_empty()
                    || (!src_low.contains("kodik") && !src_low.contains("aniqit"))
                {
                    return false;
                }
                let team = p.team.as_ref().map(|t| t.name.trim()).unwrap_or("");
                let kind_low = p
                    .translation_type
                    .as_ref()
                    .and_then(|t| t.label.as_deref())
                    .unwrap_or("")
                    .to_lowercase();
                let team_low = team.to_lowercase();
                let p_kind = if kind_low.contains("суб") || team_low.contains("субтитр") {
                    "sub"
                } else if kind_low.contains("ориг")
                    || kind_low.contains("raw")
                    || team_low.contains("оригинал")
                    || team_low.contains("original")
                    || team_low.contains("raw")
                {
                    "orig"
                } else {
                    "dub"
                };
                team.eq_ignore_ascii_case(target_team) && p_kind == target_kind
            })
            .ok_or_else(|| {
                ProviderError::StreamUnavailable(format!(
                    "Серия {episode} недоступна для студии {target_team}"
                ))
            })?;

        let raw_src = matched
            .src
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| ProviderError::StreamUnavailable("Пустая ссылка плеера".into()))?;

        let mut embed_url = if raw_src.starts_with("//") {
            format!("https:{raw_src}")
        } else {
            raw_src.to_string()
        };
        // Rewrite DNS-blocked kodik.info / kodik.cc / aniqit.com to working kodikplayer.com mirror!
        for blocked in ["kodik.info", "kodik.cc", "aniqit.com", "kodik.biz"] {
            if embed_url.contains(blocked) {
                embed_url = embed_url.replace(blocked, "kodikplayer.com");
            }
        }

        let team_display = matched
            .team
            .as_ref()
            .map(|t| t.name.clone())
            .unwrap_or_else(|| target_team.to_string());

        let direct = extract_kodik_direct_hls(&self.http, &embed_url, preferred_quality).await?;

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
            voiceover_name: team_display,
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
struct AlSearchResp {
    data: Vec<AlAnimeHit>,
}

#[derive(Deserialize)]
struct AlAnimeHit {
    id: i64,
    name: Option<String>,
    rus_name: Option<String>,
    eng_name: Option<String>,
    #[serde(rename = "releaseDate")]
    release_date: Option<String>,
}

#[derive(Deserialize)]
struct AlEpisodesResp {
    data: Vec<AlEpisodeMeta>,
}

#[derive(Clone, Deserialize)]
struct AlEpisodeMeta {
    id: i64,
    number: String,
    name: Option<String>,
}

#[derive(Deserialize)]
struct AlEpisodeDetailResp {
    data: AlEpisodeDetailData,
}

#[derive(Deserialize)]
struct AlEpisodeDetailData {
    #[serde(default)]
    players: Vec<AlPlayerEntry>,
}

#[derive(Deserialize)]
struct AlPlayerEntry {
    src: Option<String>,
    team: Option<AlNamed>,
    translation_type: Option<AlLabelled>,
}

#[derive(Deserialize)]
struct AlNamed {
    name: String,
}

#[derive(Deserialize)]
struct AlLabelled {
    label: Option<String>,
}
