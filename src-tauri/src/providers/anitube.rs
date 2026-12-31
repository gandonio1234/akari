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
use std::time::Duration;
use tokio::sync::RwLock;

const ANITUBE_ORIGIN: &str = "https://anitube.in.ua";

#[derive(Clone)]
struct AniTubeVoiceover {
    id: String,
    studio_name: String,
    is_sub: bool,
    episodes: Vec<(f32, String)>, // (ep_num, ashdi_or_moonanime_url)
}

/// Ukrainian Anime Provider (`anitube.in.ua` -> `ashdi.vip` direct 1080p HLS `.m3u8`!).
/// Brings real Ukrainian dubs (FanVoxUA, Amanogawa, Glass Moon, Юіґень, Inari, UFDub,
/// MoonAnime, Субтитри) playing natively inside Akari's built-in hls.js CinemaPlayer!
pub struct AniTubeProvider {
    http: Client,
    cache: RwLock<HashMap<i64, Vec<AniTubeVoiceover>>>,
}

impl AniTubeProvider {
    pub fn new(http: Client) -> Self {
        Self {
            http,
            cache: RwLock::new(HashMap::new()),
        }
    }

    async fn resolve_voiceovers(
        &self,
        anime: &AnimeLookup,
    ) -> Result<Vec<AniTubeVoiceover>, ProviderError> {
        if let Some(hit) = self.cache.read().await.get(&anime.anilist_id) {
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
        queries.truncate(2);

        let mut best_url: Option<(i32, String)> = None;

        for q in queries {
            let Ok(resp) = self
                .http
                .post(format!("{ANITUBE_ORIGIN}/index.php?do=search"))
                .form(&[("do", "search"), ("subaction", "search"), ("story", q)])
                .timeout(Duration::from_secs(3))
                .send()
                .await
            else {
                continue;
            };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(html) = resp.text().await else {
                continue;
            };

            for (url, title) in extract_anitube_search_results(&html) {
                let s = score_anitube_candidate(&title, &url, anime);
                if best_url.as_ref().is_none_or(|(bs, _)| s > *bs) {
                    best_url = Some((s, url));
                }
            }
            if best_url.as_ref().is_some_and(|(s, _)| *s >= 75) {
                break;
            }
        }

        let page_url = best_url
            .filter(|(s, _)| *s >= 28)
            .map(|(_, u)| u)
            .ok_or_else(|| ProviderError::TitleNotFound(anime.title_romaji.clone()))?;

        let page_html = self
            .http
            .get(&page_url)
            .timeout(Duration::from_secs(7))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?
            .text()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        let news_id = extract_news_id(&page_url, &page_html)
            .ok_or_else(|| ProviderError::Parse("news_id не найден на AniTube".into()))?;
        let user_hash = extract_dle_hash(&page_html)
            .ok_or_else(|| ProviderError::Parse("user_hash не найден на AniTube".into()))?;

        let pl_url = format!(
            "{ANITUBE_ORIGIN}/engine/ajax/playlists.php?news_id={news_id}&xfield=playlist&user_hash={user_hash}"
        );
        let pl_resp = self
            .http
            .get(&pl_url)
            .header("X-Requested-With", "XMLHttpRequest")
            .header("Referer", &page_url)
            .timeout(Duration::from_secs(7))
            .send()
            .await
            .map_err(|e| ProviderError::Network(e.to_string()))?;

        if !pl_resp.status().is_success() {
            return Err(ProviderError::StreamUnavailable(
                "Плейлист AniTube недоступен".into(),
            ));
        }

        let parsed: AniTubePlaylistResp = pl_resp
            .json()
            .await
            .map_err(|e| ProviderError::Parse(e.to_string()))?;

        if !parsed.success {
            return Err(ProviderError::StreamUnavailable(
                "Пустой плейлист AniTube".into(),
            ));
        }

        let voiceovers = parse_anitube_playlist_html(&parsed.response);
        if voiceovers.is_empty() {
            return Err(ProviderError::StreamUnavailable(
                "Украинские озвучки не найдены на AniTube".into(),
            ));
        }

        self.cache
            .write()
            .await
            .insert(anime.anilist_id, voiceovers.clone());
        Ok(voiceovers)
    }

    async fn extract_ashdi_hls(&self, ashdi_url: &str) -> Option<(String, Vec<SubtitleTrack>)> {
        let resp = self
            .http
            .get(ashdi_url)
            .header("Referer", format!("{ANITUBE_ORIGIN}/"))
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let html = resp.text().await.ok()?;
        static M3U8_RE: OnceLock<Regex> = OnceLock::new();
        let re = M3U8_RE
            .get_or_init(|| Regex::new(r#"https?://[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*"#).unwrap());
        let m3u8 = re.find(&html).map(|m| m.as_str().replace("\\/", "/"))?;
        let subs = extract_playerjs_subtitles(&html);
        Some((m3u8, subs))
    }
}

fn extract_anitube_search_results(html: &str) -> Vec<(String, String)> {
    static LINK_RE: OnceLock<Regex> = OnceLock::new();
    let re = LINK_RE.get_or_init(|| {
        Regex::new(r#"<a[^>]+href="(https://anitube\.in\.ua/\d+-[^"]+\.html)"[^>]*>([^<]{3,140})</a>"#)
            .unwrap()
    });
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for cap in re.captures_iter(html) {
        let url = cap[1].to_string();
        let title = cap[2].trim().to_string();
        if seen.insert(url.clone()) {
            out.push((url, title));
        }
    }
    out
}

fn score_anitube_candidate(title: &str, url: &str, target: &AnimeLookup) -> i32 {
    let cand_all = format!("{title} {}", url.replace('-', " ")).to_lowercase();
    let target_all = format!(
        "{} {} {}",
        target.title_romaji,
        target.title_english.as_deref().unwrap_or(""),
        target.title_russian.as_deref().unwrap_or("")
    )
    .to_lowercase();

    let clean = |s: &str| -> HashSet<String> {
        s.chars()
            .map(|c| if c.is_alphanumeric() { c } else { ' ' })
            .collect::<String>()
            .split_whitespace()
            .filter(|w| w.len() > 2)
            .map(|w| w.to_string())
            .collect()
    };
    let sa = clean(&cand_all);
    let sb = clean(&target_all);
    if sa.is_empty() || sb.is_empty() {
        return 0;
    }
    let common = sa.intersection(&sb).count();
    let mut score = ((common as f32 / sb.len().min(sa.len()).max(1) as f32) * 80.0) as i32;

    if let Some(ty) = target.season_year {
        if cand_all.contains(&ty.to_string()) {
            score += 20;
        }
    }

    for key in ["ova", "фильм", "фільм", "movie", "season 2", "season 3", "2 сезон", "3 сезон"] {
        let ch = cand_all.contains(key);
        let th = target_all.contains(key);
        if ch && th {
            score += 20;
        } else if ch != th {
            score -= 18;
        }
    }

    score
}

fn extract_news_id(url: &str, html: &str) -> Option<String> {
    static URL_ID_RE: OnceLock<Regex> = OnceLock::new();
    let re = URL_ID_RE.get_or_init(|| Regex::new(r"anitube\.in\.ua/(\d+)-").unwrap());
    if let Some(cap) = re.captures(url) {
        return Some(cap[1].to_string());
    }
    static HTML_ID_RE: OnceLock<Regex> = OnceLock::new();
    let re2 = HTML_ID_RE.get_or_init(|| Regex::new(r#"data-news_id=["'](\d+)["']"#).unwrap());
    re2.captures(html).map(|c| c[1].to_string())
}

fn extract_dle_hash(html: &str) -> Option<String> {
    static HASH_RE: OnceLock<Regex> = OnceLock::new();
    let re = HASH_RE.get_or_init(|| Regex::new(r#"dle_login_hash\s*=\s*['"]([a-f0-9]+)['"]"#).unwrap());
    re.captures(html).map(|c| c[1].to_string())
}

fn parse_anitube_playlist_html(html: &str) -> Vec<AniTubeVoiceover> {
    static NODE_RE: OnceLock<Regex> = OnceLock::new();
    let node_re = NODE_RE.get_or_init(|| {
        Regex::new(r#"<li[^>]*data-id="([^"]+)"[^>]*>([^<]+)</li>"#).unwrap()
    });
    static FILE_RE: OnceLock<Regex> = OnceLock::new();
    let file_re = FILE_RE.get_or_init(|| {
        Regex::new(r#"<li[^>]*data-file="([^"]+)"[^>]*data-id="([^"]+)"[^>]*>([^<]+)</li>"#)
            .unwrap()
    });
    static FILE_ALT_RE: OnceLock<Regex> = OnceLock::new();
    let file_alt_re = FILE_ALT_RE.get_or_init(|| {
        Regex::new(r#"<li[^>]*data-id="([^"]+)"[^>]*data-file="([^"]+)"[^>]*>([^<]+)</li>"#)
            .unwrap()
    });

    // Map hierarchy node `data-id` -> label (e.g. "0_0" => "Озвучення", "0_0_0" => "FanVoxUA")
    let mut labels: HashMap<String, String> = HashMap::new();
    for cap in node_re.captures_iter(html) {
        let id = cap[1].trim().to_string();
        let label = cap[2].trim().to_string();
        if !label.is_empty() && !cap[0].contains("data-file=") {
            labels.insert(id, label);
        }
    }

    // Collect episodes grouped by `data-id` branch
    let mut branches: HashMap<String, Vec<(f32, String)>> = HashMap::new();
    let mut push_ep = |branch_id: String, raw_file: String, label: &str| {
        let url = if raw_file.starts_with("//") {
            format!("https:{raw_file}")
        } else {
            raw_file
        };
        if !url.starts_with("http") {
            return;
        }
        let ep_num = parse_ep_num(label);
        let list = branches.entry(branch_id).or_default();
        let num = ep_num.unwrap_or((list.len() + 1) as f32);
        if !list.iter().any(|(n, _)| (*n - num).abs() < 0.01) {
            list.push((num, url));
        }
    };

    for cap in file_re.captures_iter(html) {
        push_ep(cap[2].to_string(), cap[1].to_string(), &cap[3]);
    }
    for cap in file_alt_re.captures_iter(html) {
        push_ep(cap[1].to_string(), cap[2].to_string(), &cap[3]);
    }

    // Collapse branches per studio (preferring Ashdi direct HLS branches over MoonAnime!)
    let mut by_studio: HashMap<(String, bool), AniTubeVoiceover> = HashMap::new();

    for (branch_id, mut eps) in branches {
        if eps.is_empty() {
            continue;
        }
        eps.sort_by(|a, b| a.0.total_cmp(&b.0));

        // Walk ancestors of `branch_id` ("0_0_0_0" -> "0_0_0" -> "0_0") to build studio name & sub flag
        let parts: Vec<&str> = branch_id.split('_').collect();
        let mut is_sub = false;
        let mut studio = String::new();
        for len in 2..=parts.len() {
            let prefix = parts[..len].join("_");
            if let Some(lbl) = labels.get(&prefix) {
                let low = lbl.to_lowercase();
                if low.contains("субтитр") || low.contains("sub") {
                    is_sub = true;
                } else if low.contains("озвучен") || low.contains("плеєр") || low.contains("ashdi") || low.contains("moon") || low.contains("tortuga") {
                    continue;
                } else {
                    studio = lbl.clone();
                }
            }
        }
        if studio.is_empty() {
            studio = if is_sub {
                "Українські субтитри".into()
            } else {
                "Українська озвучка".into()
            };
        }

        let is_ashdi = eps.first().is_some_and(|(_, u)| u.contains("ashdi.vip"));
        let key = (studio.to_lowercase(), is_sub);
        let replace = match by_studio.get(&key) {
            None => true,
            Some(prev) => {
                let prev_ashdi = prev.episodes.first().is_some_and(|(_, u)| u.contains("ashdi.vip"));
                (is_ashdi && !prev_ashdi) || (is_ashdi == prev_ashdi && eps.len() > prev.episodes.len())
            }
        };

        if replace {
            by_studio.insert(
                key,
                AniTubeVoiceover {
                    id: format!("anitube:{branch_id}"),
                    studio_name: studio,
                    is_sub,
                    episodes: eps,
                },
            );
        }
    }

    let mut out: Vec<AniTubeVoiceover> = by_studio.into_values().collect();
    out.sort_by(|a, b| {
        let a_ashdi = a.episodes.first().is_some_and(|(_, u)| u.contains("ashdi.vip"));
        let b_ashdi = b.episodes.first().is_some_and(|(_, u)| u.contains("ashdi.vip"));
        a.is_sub
            .cmp(&b.is_sub)
            .then_with(|| b_ashdi.cmp(&a_ashdi))
            .then_with(|| b.episodes.len().cmp(&a.episodes.len()))
    });
    out
}

fn parse_ep_num(label: &str) -> Option<f32> {
    let digits: String = label
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    digits.parse::<f32>().ok()
}

#[async_trait]
impl SourceProvider for AniTubeProvider {
    fn id(&self) -> &str {
        "anitube"
    }

    fn display_name(&self) -> &str {
        "AniTube UA (1080p HLS)"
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
                let is_ashdi = vo
                    .episodes
                    .first()
                    .is_some_and(|(_, u)| u.contains("ashdi.vip"));
                let episodes: Vec<EpisodeSummary> = vo
                    .episodes
                    .iter()
                    .map(|(num, _)| EpisodeSummary {
                        number: *num,
                        title: None,
                        duration_sec: None,
                        preview_url: None,
                        qualities: if is_ashdi {
                            vec!["1080p".into(), "720p".into()]
                        } else {
                            vec!["HD".into()]
                        },
                        opening: None,
                        ending: None,
                    })
                    .collect();

                VoiceoverInfo {
                    id: vo.id,
                    provider_id: self.id().into(),
                    provider_name: self.display_name().into(),
                    name: if vo.is_sub {
                        format!("{} [UA Суб]", vo.studio_name)
                    } else {
                        format!("{} [UA]", vo.studio_name)
                    },
                    language: "UA".into(),
                    kind: if vo.is_sub { "sub".into() } else { "dub".into() },
                    episode_count: episodes.len() as u32,
                    episodes,
                    cast_note: Some(if is_ashdi {
                        "Прямой 1080p HLS поток (українська озвучка, без реклами)".into()
                    } else {
                        "Українська озвучка (вбудований плеєр)".into()
                    }),
                    stream_kind: if is_ashdi {
                        StreamKind::DirectVideo
                    } else {
                        StreamKind::EmbedIframe
                    },
                    downloadable: is_ashdi,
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
                ProviderError::StreamUnavailable("Выбранная озвучка AniTube не найдена".into())
            })?;

        let (_, ep_url) = vo
            .episodes
            .iter()
            .find(|(n, _)| (*n - episode).abs() < 0.01)
            .ok_or_else(|| {
                ProviderError::StreamUnavailable(format!("Серія {episode} не знайдена на AniTube"))
            })?;

        let title = format!(
            "{} — Серія {}",
            anime.title_russian.as_deref().unwrap_or(&anime.title_romaji),
            episode
        );
        let vo_label = if vo.is_sub {
            format!("{} [UA Суб]", vo.studio_name)
        } else {
            format!("{} [UA]", vo.studio_name)
        };

        // If Ashdi player -> extract DIRECT 1080p HLS `.m3u8` + subtitles for native Akari CinemaPlayer!
        if ep_url.contains("ashdi.vip") {
            if let Some((m3u8, subtitles)) = self.extract_ashdi_hls(ep_url).await {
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

        // Fallback to clean embed iframe (MoonAnime / Ashdi embed)
        Ok(StreamResult {
            url: ep_url.clone(),
            proxy_url: None,
            quality: "1080p".into(),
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
struct AniTubePlaylistResp {
    success: bool,
    #[serde(default)]
    response: String,
}
