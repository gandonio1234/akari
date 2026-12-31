pub mod alloha_anime;
pub mod anilibria;
pub mod animelib;
pub mod animeon;
pub mod animevost;
pub mod anitube;
pub mod kodik_extract;
pub mod yummyanime;

use crate::models::{
    AnimeLookup, CustomSourceConfig, EpisodeSummary, SkipInterval, SourcesFile, StreamKind,
    StreamResult, SubtitleTrack, VoiceoverInfo,
};
use crate::providers::alloha_anime::AllohaAnimeProvider;
use crate::providers::anilibria::AniLibriaProvider;
use crate::providers::animelib::AnimeLibProvider;
use crate::providers::animeon::AnimeOnProvider;
use crate::providers::animevost::AnimeVostProvider;
use crate::providers::anitube::AniTubeProvider;
use crate::providers::yummyanime::YummyAnimeProvider;
use async_trait::async_trait;
use futures_util::future::join_all;
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use thiserror::Error;
use tokio::sync::RwLock;
use tracing::warn;

#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("Источник '{0}' не найден")]
    ProviderNotFound(String),
    #[error("Тайтл '{0}' не найден у провайдера")]
    TitleNotFound(String),
    #[error("{0}")]
    StreamUnavailable(String),
    #[error("Ошибка сети провайдера: {0}")]
    Network(String),
    #[error("Некорректный формат ответа провайдера: {0}")]
    Parse(String),
    #[error("Ошибка конфигурации источников: {0}")]
    Config(String),
}

#[async_trait]
pub trait SourceProvider: Send + Sync {
    fn id(&self) -> &str;
    fn display_name(&self) -> &str;

    async fn get_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError>;

    async fn get_stream_url(
        &self,
        anime: &AnimeLookup,
        voiceover_id: &str,
        episode: f32,
        preferred_quality: Option<&str>,
    ) -> Result<StreamResult, ProviderError>;
}

pub struct CustomJsonProvider {
    config: CustomSourceConfig,
    http: Client,
}

impl CustomJsonProvider {
    pub fn new(config: CustomSourceConfig, http: Client) -> Self {
        Self { config, http }
    }

    fn apply_headers(&self, mut req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        for (k, v) in &self.config.headers {
            req = req.header(k, v);
        }
        req
    }
}

#[async_trait]
impl SourceProvider for CustomJsonProvider {
    fn id(&self) -> &str {
        &self.config.id
    }

    fn display_name(&self) -> &str {
        &self.config.name
    }

    async fn get_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        let base = self.config.base_url.trim_end_matches('/');
        let mal_part = anime
            .mal_id
            .map(|id| format!("&mal_id={id}"))
            .unwrap_or_default();
        let url = format!(
            "{base}/voiceovers?anilist_id={}{mal_part}&title={}",
            anime.anilist_id,
            urlencoding::encode(&anime.title_romaji)
        );

        let req = self.apply_headers(self.http.get(&url).timeout(Duration::from_secs(10)));
        let resp = req
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(format!(
                "Пользовательский источник '{}' вернул HTTP {}",
                self.config.name,
                resp.status().as_u16()
            )));
        }

        let parsed: CustomVoiceoversResponse = resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        Ok(parsed
            .voiceovers
            .into_iter()
            .map(|v| {
                let count = v.episodes.len() as u32;
                VoiceoverInfo {
                    id: v.id,
                    provider_id: self.config.id.clone(),
                    provider_name: self.config.name.clone(),
                    name: v.name,
                    language: v.language.unwrap_or_else(|| "RU".into()),
                    kind: v.kind.unwrap_or_else(|| "dub".into()),
                    episode_count: count,
                    episodes: v.episodes,
                    cast_note: v.cast_note,
                    stream_kind: StreamKind::DirectVideo,
                    downloadable: true,
                }
            })
            .collect())
    }

    async fn get_stream_url(
        &self,
        anime: &AnimeLookup,
        voiceover_id: &str,
        episode: f32,
        preferred_quality: Option<&str>,
    ) -> Result<StreamResult, ProviderError> {
        let base = self.config.base_url.trim_end_matches('/');
        let q = preferred_quality.unwrap_or("1080p");
        let url = format!(
            "{base}/stream?anilist_id={}&voiceover={}&episode={episode}&quality={}",
            anime.anilist_id,
            urlencoding::encode(voiceover_id),
            urlencoding::encode(q),
        );

        let req = self.apply_headers(self.http.get(&url).timeout(Duration::from_secs(10)));
        let resp = req
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(format!(
                "Поток недоступен в '{}' (HTTP {})",
                self.config.name,
                resp.status().as_u16()
            )));
        }

        let payload: CustomStreamResponse = resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        if payload.url.trim().is_empty() {
            return Err(ProviderError::StreamUnavailable(
                "Источник вернул пустой URL потока".into(),
            ));
        }

        let mut merged_headers = self.config.headers.clone();
        if let Some(extra) = payload.headers {
            merged_headers.extend(extra);
        }

        Ok(StreamResult {
            url: payload.url,
            proxy_url: None,
            quality: payload.quality.unwrap_or_else(|| q.to_string()),
            mime_type: payload
                .mime_type
                .unwrap_or_else(|| "application/x-mpegURL".into()),
            headers: merged_headers,
            episode,
            title: payload
                .title
                .unwrap_or_else(|| format!("{} — Серия {}", anime.title_romaji, episode)),
            provider_id: self.config.id.clone(),
            voiceover_name: payload
                .voiceover_name
                .unwrap_or_else(|| self.config.name.clone()),
            stream_kind: StreamKind::DirectVideo,
            opening: None,
            ending: None,
            is_local: false,
            quality_urls: HashMap::new(),
            subtitles: Vec::new(),
            sandbox_strict: false,
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomVoiceoversResponse {
    voiceovers: Vec<CustomVoiceoverItem>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomVoiceoverItem {
    id: String,
    name: String,
    language: Option<String>,
    kind: Option<String>,
    cast_note: Option<String>,
    #[serde(default)]
    episodes: Vec<EpisodeSummary>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomStreamResponse {
    url: String,
    quality: Option<String>,
    mime_type: Option<String>,
    headers: Option<HashMap<String, String>>,
    title: Option<String>,
    voiceover_name: Option<String>,
}

/// Aggregates AniLibria, AnimeVost, AnimeON, AniTube, YummyAnime, AnimeLib and user JSON sources.
pub struct ProviderRegistry {
    http: Client,
    config_path: PathBuf,
    builtin: Vec<Arc<dyn SourceProvider>>,
    custom: RwLock<Vec<Arc<dyn SourceProvider>>>,
    custom_configs: RwLock<Vec<CustomSourceConfig>>,
    /// Short in-memory cache (5 min) so reopening an anime on slow networks is instantaneous.
    vo_mem_cache: RwLock<HashMap<i64, (std::time::Instant, Vec<VoiceoverInfo>)>>,
    /// In-memory AniSkip cache (30 min TTL) keyed by (mal_id, episode_int).
    aniskip_cache: RwLock<
        HashMap<(i64, i64), (std::time::Instant, Option<SkipInterval>, Option<SkipInterval>)>,
    >,
}

impl ProviderRegistry {
    pub fn new(http: Client, config_path: PathBuf) -> Self {
        let builtin: Vec<Arc<dyn SourceProvider>> = vec![
            Arc::new(AniLibriaProvider::new(http.clone())),
            Arc::new(AnimeVostProvider::new(http.clone())),
            Arc::new(AnimeOnProvider::new(http.clone())),
            Arc::new(AniTubeProvider::new(http.clone())),
            Arc::new(YummyAnimeProvider::new(http.clone())),
            Arc::new(AnimeLibProvider::new(http.clone())),
            Arc::new(AllohaAnimeProvider::new(http.clone())),
        ];

        let configs = Self::read_config_file(&config_path).unwrap_or_default();
        let custom_providers = Self::build_custom_providers(&configs, &http);

        Self {
            http,
            config_path,
            builtin,
            custom: RwLock::new(custom_providers),
            custom_configs: RwLock::new(configs),
            vo_mem_cache: RwLock::new(HashMap::new()),
            aniskip_cache: RwLock::new(HashMap::new()),
        }
    }

    fn read_config_file(path: &Path) -> Result<Vec<CustomSourceConfig>, ProviderError> {
        if !path.exists() {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let empty = SourcesFile { sources: Vec::new() };
            let _ = std::fs::write(
                path,
                serde_json::to_string_pretty(&empty).unwrap_or_else(|_| "{\"sources\":[]}".into()),
            );
            return Ok(Vec::new());
        }

        let raw =
            std::fs::read_to_string(path).map_err(|e| ProviderError::Config(e.to_string()))?;
        let parsed: SourcesFile =
            serde_json::from_str(&raw).map_err(|e| ProviderError::Config(e.to_string()))?;
        Ok(parsed.sources)
    }

    fn build_custom_providers(
        configs: &[CustomSourceConfig],
        http: &Client,
    ) -> Vec<Arc<dyn SourceProvider>> {
        configs
            .iter()
            .filter(|c| c.enabled && !c.id.trim().is_empty() && is_safe_http_url(&c.base_url))
            .map(|c| {
                Arc::new(CustomJsonProvider::new(c.clone(), http.clone()))
                    as Arc<dyn SourceProvider>
            })
            .collect()
    }

    pub async fn list_custom_configs(&self) -> Vec<CustomSourceConfig> {
        self.custom_configs.read().await.clone()
    }

    pub async fn save_custom_configs(
        &self,
        configs: Vec<CustomSourceConfig>,
    ) -> Result<usize, ProviderError> {
        for c in &configs {
            if c.id.trim().is_empty() || c.name.trim().is_empty() {
                return Err(ProviderError::Config(
                    "Каждый источник должен иметь id и название".into(),
                ));
            }
            if !is_safe_http_url(&c.base_url) {
                return Err(ProviderError::Config(format!(
                    "Некорректный URL источника '{}': допустимы только http:// или https://",
                    c.name
                )));
            }
        }

        let file = SourcesFile {
            sources: configs.clone(),
        };
        let pretty = serde_json::to_string_pretty(&file)
            .map_err(|e| ProviderError::Config(e.to_string()))?;
        if let Some(parent) = self.config_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        std::fs::write(&self.config_path, pretty)
            .map_err(|e| ProviderError::Config(e.to_string()))?;

        let providers = Self::build_custom_providers(&configs, &self.http);
        let active_count = providers.len();
        *self.custom.write().await = providers;
        *self.custom_configs.write().await = configs;
        Ok(active_count)
    }

    /// Queries all providers concurrently so multi-studio results load fast even on poor networks.
    pub async fn get_all_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        self.get_all_voiceovers_with_refresh(anime, false).await
    }

    pub async fn get_all_voiceovers_with_refresh(
        &self,
        anime: &AnimeLookup,
        force_refresh: bool,
    ) -> Result<Vec<VoiceoverInfo>, ProviderError> {
        // Fast 5-minute RAM cache hit avoids waiting on 6 providers on repeat visits
        if !force_refresh {
            let guard = self.vo_mem_cache.read().await;
            if let Some((ts, cached)) = guard.get(&anime.anilist_id) {
                if ts.elapsed() < Duration::from_secs(300) && !cached.is_empty() {
                    return Ok(cached.clone());
                }
            }
        } else {
            self.vo_mem_cache.write().await.remove(&anime.anilist_id);
        }

        let mut all_providers = self.builtin.clone();
        all_providers.extend(self.custom.read().await.iter().cloned());

        let futures = all_providers.into_iter().map(|provider| {
            let lookup = anime.clone();
            async move {
                let res = match tokio::time::timeout(
                    Duration::from_millis(6200),
                    provider.get_voiceovers(&lookup),
                )
                .await
                {
                    Ok(inner) => inner,
                    Err(_) => Err(ProviderError::Network("Таймаут провайдера (6.2с)".into())),
                };
                (provider.display_name().to_string(), res)
            }
        });

        let outcomes = join_all(futures).await;
        let mut results = Vec::new();
        let mut errors = Vec::new();

        for (name, outcome) in outcomes {
            match outcome {
                Ok(mut list) => results.append(&mut list),
                Err(err) => {
                    warn!("Provider '{name}' returned no voiceovers: {err}");
                    errors.push(format!("{name}: {err}"));
                }
            }
        }

        if results.is_empty() {
            let detail = if errors.is_empty() {
                "Нет активных провайдеров озвучки".into()
            } else {
                errors.join(" | ")
            };
            return Err(ProviderError::StreamUnavailable(detail));
        }

        // Sort by DirectVideo preference + episode count DESC BEFORE deduplication so fuller
        // and ad-free direct releases always win over partial or embed duplicates!
        results.sort_by(|a, b| {
            let a_direct = a.stream_kind == StreamKind::DirectVideo;
            let b_direct = b.stream_kind == StreamKind::DirectVideo;
            b_direct
                .cmp(&a_direct)
                .then_with(|| b.episode_count.cmp(&a.episode_count))
        });

        // Keep fast ad-free Kodik direct HLS AniLibria alongside anilibria.rs 1080p backup!
        let mut seen = std::collections::HashSet::new();
        results.retain(|vo| {
            let norm = vo
                .name
                .to_lowercase()
                .replace("(резерв 1080p)", "")
                .replace("(прямой hls)", "")
                .replace(".tv", "")
                .trim()
                .to_string();
            let is_libria = norm.contains("anilibria") || norm.contains("анилибрия");
            let kind_tag = match vo.stream_kind {
                StreamKind::DirectVideo => "direct",
                StreamKind::EmbedIframe => "embed",
            };
            let key = if is_libria {
                // Keep one fast Kodik direct HLS AniLibria + one anilibria.rs 1080p direct backup
                let bucket = if vo.provider_id == "anilibria" {
                    "libria_backup"
                } else {
                    "libria_fast"
                };
                format!("{bucket}::{}::{kind_tag}", vo.kind)
            } else {
                format!("{norm}::{}::{}::{kind_tag}", vo.language, vo.kind)
            };
            seen.insert(key)
        });

        // Order: Fast ad-free AniLibria direct HLS first, then AnimeVost/AniTube/AnimeON UA,
        // then popular flagship dubs (Studio Band, AniDUB, Dream Cast, SHIZA, JAM Club, etc.),
        // then AniLibria 1080p backup, then remaining direct dubs, then embed dubs, then subtitles & original.
        results.sort_by(|a, b| {
            let rank = |vo: &VoiceoverInfo| -> u8 {
                let low = vo.name.to_lowercase();
                if vo.kind == "orig" {
                    return 9;
                }
                if vo.kind == "sub" {
                    return if vo.stream_kind == StreamKind::DirectVideo {
                        7
                    } else {
                        8
                    };
                }
                let is_libria = low.contains("anilibria") || low.contains("анилибрия");
                if is_libria && vo.provider_id != "anilibria" && vo.stream_kind == StreamKind::DirectVideo {
                    return 0;
                }
                if vo.provider_id == "animevost"
                    || vo.provider_id == "animeon"
                    || vo.provider_id == "anitube"
                {
                    return 1;
                }
                if vo.stream_kind == StreamKind::DirectVideo
                    && [
                        "studio band",
                        "студийная банда",
                        "anidub",
                        "dream cast",
                        "shiza",
                        "jam",
                        "anistar",
                        "sovetromantica",
                        "дубляжная",
                        "2x2",
                        "реанимедиа",
                        "reanimedia",
                        "kansai",
                        "anifilm",
                    ]
                    .iter()
                    .any(|kw| low.contains(kw))
                {
                    return 2;
                }
                if vo.provider_id == "anilibria" {
                    return 3;
                }
                if vo.stream_kind == StreamKind::DirectVideo {
                    return 4;
                }
                6
            };
            rank(a)
                .cmp(&rank(b))
                .then_with(|| b.episode_count.cmp(&a.episode_count))
                .then_with(|| a.name.cmp(&b.name))
        });

        {
            let mut guard = self.vo_mem_cache.write().await;
            if guard.len() > 64 {
                guard.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(300));
            }
            guard.insert(anime.anilist_id, (std::time::Instant::now(), results.clone()));
        }

        Ok(results)
    }

    /// Queries AniSkip open API (`api.aniskip.com/v2`) to attach exact Opening & Ending
    /// skip intervals to ANY direct anime video stream (cached 30 min in RAM).
    pub async fn fetch_aniskip_intervals(
        &self,
        mal_id: i64,
        episode: f32,
    ) -> (Option<SkipInterval>, Option<SkipInterval>) {
        let ep_int = episode.round() as i64;
        if mal_id <= 0 || ep_int <= 0 {
            return (None, None);
        }
        let cache_key = (mal_id, ep_int);
        {
            let guard = self.aniskip_cache.read().await;
            if let Some((ts, cached_op, cached_ed)) = guard.get(&cache_key) {
                let ttl = if cached_op.is_some() || cached_ed.is_some() {
                    Duration::from_secs(1800)
                } else {
                    Duration::from_secs(600)
                };
                if ts.elapsed() < ttl {
                    return (cached_op.clone(), cached_ed.clone());
                }
            }
        }
        let url = format!(
            "https://api.aniskip.com/v2/skip-times/{mal_id}/{ep_int}?types=op&types=ed&types=mixed-op&types=mixed-ed&types=recap&episodeLength=0"
        );
        let Ok(resp) = self
            .http
            .get(&url)
            .timeout(Duration::from_millis(2800))
            .send()
            .await
        else {
            return (None, None);
        };
        if !resp.status().is_success() {
            // Only cache 404 (definitively no skip data); don't poison cache on transient 429/5xx!
            if resp.status().as_u16() == 404 {
                let mut guard = self.aniskip_cache.write().await;
                if guard.len() > 256 {
                    guard.retain(|_, (ts, _, _)| ts.elapsed() < Duration::from_secs(1800));
                }
                guard.insert(cache_key, (std::time::Instant::now(), None, None));
            }
            return (None, None);
        }
        let Ok(parsed) = resp.json::<AniSkipResp>().await else {
            return (None, None);
        };
        let mut op: Option<SkipInterval> = None;
        let mut mixed_op: Option<SkipInterval> = None;
        let mut ed: Option<SkipInterval> = None;
        let mut mixed_ed: Option<SkipInterval> = None;
        for item in parsed.results {
            let span = SkipInterval {
                start: item.interval.start_time,
                end: item.interval.end_time,
            };
            if span.end <= span.start || span.end - span.start < 10.0 {
                continue;
            }
            match item.skip_type.as_str() {
                "op" if op.is_none() => op = Some(span),
                "mixed-op" if mixed_op.is_none() => mixed_op = Some(span),
                "ed" if ed.is_none() => ed = Some(span),
                "mixed-ed" if mixed_ed.is_none() => mixed_ed = Some(span),
                _ => {}
            }
        }
        let final_op = op.or(mixed_op);
        let final_ed = ed.or(mixed_ed);
        {
            let mut guard = self.aniskip_cache.write().await;
            if guard.len() > 256 {
                guard.retain(|_, (ts, _, _)| ts.elapsed() < Duration::from_secs(1800));
            }
            guard.insert(
                cache_key,
                (std::time::Instant::now(), final_op.clone(), final_ed.clone()),
            );
        }
        (final_op, final_ed)
    }

    pub async fn get_stream_url(
        &self,
        provider_id: &str,
        anime: &AnimeLookup,
        voiceover_id: &str,
        episode: f32,
        preferred_quality: Option<&str>,
    ) -> Result<StreamResult, ProviderError> {
        if let Some(p) = self.builtin.iter().find(|p| p.id() == provider_id) {
            return p
                .get_stream_url(anime, voiceover_id, episode, preferred_quality)
                .await;
        }
        let custom_guard = self.custom.read().await;
        if let Some(p) = custom_guard.iter().find(|p| p.id() == provider_id) {
            return p
                .get_stream_url(anime, voiceover_id, episode, preferred_quality)
                .await;
        }
        Err(ProviderError::ProviderNotFound(provider_id.to_string()))
    }
}

fn is_safe_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.starts_with("https://") || trimmed.starts_with("http://")
}

/// Parses PlayerJS / Ashdi / HDVBUA `subtitle:` specs (e.g. `"[Українські]https://...vtt,[Русские]https://...srt"`)
/// into structured `SubtitleTrack` entries so native `<video>` and `mpv` render subtitles seamlessly.
pub fn extract_playerjs_subtitles(html: &str) -> Vec<SubtitleTrack> {
    use regex::Regex;
    use std::sync::OnceLock;

    static SUB_ATTR_RE: OnceLock<Regex> = OnceLock::new();
    let attr_re = SUB_ATTR_RE.get_or_init(|| {
        Regex::new(r#"subtitle["']?\s*[:=]\s*["']([^"']{8,2000})["']"#).unwrap()
    });
    static LABELED_URL_RE: OnceLock<Regex> = OnceLock::new();
    let labeled_re = LABELED_URL_RE.get_or_init(|| {
        Regex::new(r#"(?:\[([^\]]+)\])?\s*(https?://[^,\s"'<>\\]+\.(?:vtt|srt)[^,\s"'<>\\]*)"#)
            .unwrap()
    });
    static ANY_SUB_RE: OnceLock<Regex> = OnceLock::new();
    let any_re = ANY_SUB_RE
        .get_or_init(|| Regex::new(r#"https?://[^\s"'<>\\]+\.(?:vtt|srt)[^\s"'<>\\]*"#).unwrap());

    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let push_track = |out: &mut Vec<SubtitleTrack>,
                      seen: &mut std::collections::HashSet<String>,
                      label_opt: Option<&str>,
                      raw_url: &str| {
        let url = raw_url.replace("\\/", "/");
        if !url.starts_with("http") || !seen.insert(url.clone()) {
            return;
        }
        let label = label_opt
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("Субтитры")
            .to_string();
        let low = label.to_lowercase();
        let language = if low.contains("укр") || low.contains("ukr") || low.contains("ua") {
            "uk"
        } else if low.contains("eng") || low.contains("англ") {
            "en"
        } else if low.contains("jap") || low.contains("яп") || low.contains("orig") {
            "ja"
        } else {
            "ru"
        };
        let idx = out.len();
        out.push(SubtitleTrack {
            id: format!("pjs:{idx}"),
            label,
            language: language.into(),
            url,
            proxy_url: None,
            default: idx == 0,
        });
    };

    for cap in attr_re.captures_iter(html) {
        let spec = &cap[1];
        for m in labeled_re.captures_iter(spec) {
            push_track(&mut out, &mut seen, m.get(1).map(|g| g.as_str()), &m[2]);
        }
    }

    if out.is_empty() {
        for m in any_re.find_iter(html) {
            push_track(&mut out, &mut seen, None, m.as_str());
            if out.len() >= 4 {
                break;
            }
        }
    }

    out.truncate(8);
    out
}

#[derive(Deserialize)]
struct AniSkipResp {
    #[serde(default)]
    results: Vec<AniSkipResult>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AniSkipResult {
    skip_type: String,
    interval: AniSkipInterval,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AniSkipInterval {
    start_time: f64,
    end_time: f64,
}

#[cfg(test)]
mod live_audit {
    use super::*;
    use crate::models::AnimeLookup;

    #[tokio::test]
    #[ignore]
    async fn live_audit_all_voiceovers() {
        let dns = crate::dns::AkariDnsResolver::new();
        let http = Client::builder()
            .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .dns_resolver(dns)
            .connect_timeout(Duration::from_secs(6))
            .read_timeout(Duration::from_secs(15))
            .tcp_nodelay(true)
            .build()
            .unwrap();
        let tmp = std::env::temp_dir().join("akari_audit_sources.json");
        let reg = ProviderRegistry::new(http.clone(), tmp);

        let titles = vec![
            AnimeLookup {
                anilist_id: 20605,
                mal_id: Some(22319),
                title_romaji: "Tokyo Ghoul".into(),
                title_english: Some("Tokyo Ghoul".into()),
                title_russian: Some("Токийский гуль".into()),
                title_native: None,
                season_year: Some(2014),
            },
            AnimeLookup {
                anilist_id: 20474,
                mal_id: Some(20899),
                title_romaji: "JoJo no Kimyou na Bouken: Stardust Crusaders".into(),
                title_english: Some("JoJo's Bizarre Adventure: Stardust Crusaders".into()),
                title_russian: Some("Невероятные приключения ДжоДжо: Рыцари звёздной пыли".into()),
                title_native: None,
                season_year: Some(2014),
            },
            AnimeLookup {
                anilist_id: 154587,
                mal_id: Some(52991),
                title_romaji: "Sousou no Frieren".into(),
                title_english: Some("Frieren: Beyond Journey's End".into()),
                title_russian: Some("Провожающая в последний путь Фрирен".into()),
                title_native: None,
                season_year: Some(2023),
            },
        ];

        for anime in titles {
            println!("\n================ {} ================", anime.title_romaji);
            let vos = match reg.get_all_voiceovers(&anime).await {
                Ok(v) => v,
                Err(e) => {
                    println!("  ERROR get_all_voiceovers: {e}");
                    continue;
                }
            };
            println!("  Found {} voiceovers:", vos.len());
            let mut ok_count = 0usize;
            let mut fail_count = 0usize;
            for vo in vos.iter().take(12) {
                let ep = vo.episodes.first().map(|e| e.number).unwrap_or(1.0);
                match reg.get_stream_url(&vo.provider_id, &anime, &vo.id, ep, Some("720p")).await {
                    Ok(st) => {
                        let mut req = http.get(&st.url).timeout(Duration::from_secs(10));
                        if st.mime_type.contains("mp4") {
                            req = req.header("Range", "bytes=0-4095");
                        }
                        for (k, v) in &st.headers {
                            req = req.header(k, v);
                        }
                        match req.send().await {
                            Ok(resp) => {
                                let code = resp.status().as_u16();
                                let body_ok = if code == 200 || code == 206 {
                                    let bytes = resp.bytes().await.unwrap_or_default();
                                    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(64)]);
                                    st.mime_type.contains("mp4") || head.contains("#EXTM3U") || bytes.len() > 200
                                } else {
                                    false
                                };
                                if body_ok {
                                    ok_count += 1;
                                    println!("  [OK  ] {:<32} ({:<10}) {:?} {} -> HTTP {} {}", vo.name, vo.provider_id, st.stream_kind, st.quality, code, &st.url[..st.url.len().min(60)]);
                                } else {
                                    fail_count += 1;
                                    println!("  [FAIL] {:<32} ({:<10}) HTTP {} -> {}", vo.name, vo.provider_id, code, &st.url[..st.url.len().min(70)]);
                                }
                            }
                            Err(e) => {
                                fail_count += 1;
                                println!("  [ERR ] {:<32} ({:<10}) net err: {}", vo.name, vo.provider_id, e);
                            }
                        }
                    }
                    Err(e) => {
                        fail_count += 1;
                        println!("  [FAIL] {:<32} ({:<10}) get_stream_url err: {}", vo.name, vo.provider_id, e);
                    }
                }
            }
            println!("  SUMMARY {}: {} OK / {} FAIL (checked first {} of {})", anime.title_romaji, ok_count, fail_count, vos.len().min(12), vos.len());
        }
    }
}
