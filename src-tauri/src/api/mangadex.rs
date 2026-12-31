use crate::cache::{SqliteCache, DEFAULT_TTL_SECS};
use crate::models::{MangaChapter, MangaDetail, MangaSummary};
use crate::proxy::build_image_proxy_url;
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

const MANGADEX_API: &str = "https://api.mangadex.org";
const MANGADEX_REFERER: &str = "https://mangadex.org/";
const MANGADEX_UA: &str = "Akari/6.0.0 (+https://github.com/gandonio1234/akari)";

const MANGALIB_API: &str = "https://api.cdnlibs.org/api";
const MANGALIB_ORIGIN: &str = "https://mangalib.me";
const MANGALIB_REFERER: &str = "https://mangalib.me/";
const MANGALIB_IMG_SERVER: &str = "https://img2.imglib.info";

/// Dual-Engine Manga Service combining:
/// 1. **MangaLib (`api.cdnlibs.org`, Site-Id: 1)** — virtually complete Russian manga database
///    (One Piece, Jujutsu Kaisen, JoJo Steel Ball Run & Stone Ocean in color, Tokyo Ghoul,
///    Chainsaw Man, Berserk, Solo Leveling, Naruto, Bleach, One-Punch Man, etc.)
/// 2. **MangaDex (`api.mangadex.org`)** — multi-language catalog (RU / UA / EN / JA)
pub struct MangaDexService {
    http: Client,
    cache: Arc<SqliteCache>,
    proxy_port: u16,
}

impl MangaDexService {
    pub fn new(http: Client, cache: Arc<SqliteCache>, proxy_port: u16) -> Self {
        Self {
            http,
            cache,
            proxy_port,
        }
    }

    fn ml_get(&self, url: &str) -> reqwest::RequestBuilder {
        self.http
            .get(url)
            .header("Site-Id", "1")
            .header("Origin", MANGALIB_ORIGIN)
            .header("Referer", MANGALIB_REFERER)
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(9))
    }

    /// MangaDex blocks browser User-Agent strings with a JS/HTML challenge, whereas a clean
    /// application User-Agent returns full 200 OK JSON + cover images reliably.
    fn md_get(&self, url: &str) -> reqwest::RequestBuilder {
        self.http
            .get(url)
            .header("User-Agent", MANGADEX_UA)
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(10))
    }

    fn proxy_summary_cover(&self, mut item: MangaSummary) -> MangaSummary {
        item.cover_url = item
            .cover_url
            .map(|u| proxy_manga_cover_url(self.proxy_port, &u));
        item
    }

    fn proxy_detail_cover(&self, mut detail: MangaDetail) -> MangaDetail {
        detail.summary = self.proxy_summary_cover(detail.summary);
        detail
    }

    pub async fn search_manga(
        &self,
        query: Option<&str>,
        lang: &str,
        include_adult: bool,
        page: u32,
        offline_mode: bool,
    ) -> Result<Vec<MangaSummary>, String> {
        let q_norm = query.unwrap_or("").trim().to_string();
        let cache_key = SqliteCache::make_key(
            "manga_dual_v3",
            &(&q_norm, lang, include_adult, page),
        )
        .ok();

        if let Some(ref k) = cache_key {
            if offline_mode {
                let items = self
                    .cache
                    .get_stale::<Vec<MangaSummary>>(k)
                    .ok()
                    .flatten()
                    .unwrap_or_default();
                return Ok(items
                    .into_iter()
                    .map(|m| self.proxy_summary_cover(m))
                    .collect());
            }
            if let Ok(Some(hit)) = self.cache.get::<Vec<MangaSummary>>(k) {
                if !hit.is_empty() {
                    return Ok(hit
                        .into_iter()
                        .map(|m| self.proxy_summary_cover(m))
                        .collect());
                }
            }
        }

        // Only query MangaLib when Russian/Ukrainian is selected (or as fallback if MangaDex is empty)
        let prefer_ml = lang == "ru" || lang == "uk";
        let (ml_res, md_res) = if prefer_ml {
            tokio::join!(
                self.search_mangalib(&q_norm, include_adult, page),
                self.search_mangadex(&q_norm, lang, include_adult, page),
            )
        } else {
            let md = self.search_mangadex(&q_norm, lang, include_adult, page).await;
            let ml = if md.as_ref().map(|v| v.len()).unwrap_or(0) < 4 {
                self.search_mangalib(&q_norm, include_adult, page).await
            } else {
                Ok(Vec::new())
            };
            (ml, md)
        };

        let ml_items = ml_res.unwrap_or_default();
        let md_items = md_res.unwrap_or_default();

        if ml_items.is_empty() && md_items.is_empty() {
            return Err("Не удалось загрузить каталог манги — проверьте интернет".into());
        }

        // Merge & deduplicate by normalized title (prefer MangaLib first on RU/UK so major
        // titles like One Piece, JJK, JoJo SBR, Tokyo Ghoul always have full RU chapters!)
        let mut seen = HashSet::new();
        let mut merged = Vec::new();

        let (first, second) = if prefer_ml {
            (ml_items, md_items)
        } else {
            (md_items, ml_items)
        };

        // Interleave results so both sources are well-represented on page 1
        let max_len = first.len().max(second.len());
        for i in 0..max_len {
            if let Some(item) = first.get(i) {
                let key = normalize_title(&item.title);
                if seen.insert(key) {
                    merged.push(item.clone());
                }
            }
            if let Some(item) = second.get(i) {
                let key = normalize_title(&item.title);
                if seen.insert(key) {
                    merged.push(item.clone());
                }
            }
        }

        merged.truncate(36);

        // Store RAW HTTPS cover URLs in SQLite cache (never ephemeral localhost proxy ports!)
        if let Some(ref k) = cache_key {
            let _ = self.cache.set(k, &merged, DEFAULT_TTL_SECS);
        }
        Ok(merged
            .into_iter()
            .map(|m| self.proxy_summary_cover(m))
            .collect())
    }

    async fn search_mangalib(
        &self,
        q: &str,
        include_adult: bool,
        page: u32,
    ) -> Result<Vec<MangaSummary>, String> {
        let url = if !q.is_empty() {
            format!(
                "{MANGALIB_API}/manga?q={}&page={page}",
                urlencoding::encode(q)
            )
        } else {
            format!("{MANGALIB_API}/manga?page={page}&sort_by=views")
        };

        let resp = self
            .ml_get(&url)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("MangaLib HTTP {}", resp.status().as_u16()));
        }

        let parsed: MlListResp = resp.json().await.map_err(|e| e.to_string())?;
        let items: Vec<MangaSummary> = parsed
            .data
            .into_iter()
            .filter_map(|m| map_mangalib_summary(m, include_adult))
            .take(24)
            .collect();
        Ok(items)
    }

    async fn search_mangadex(
        &self,
        q: &str,
        lang: &str,
        include_adult: bool,
        page: u32,
    ) -> Result<Vec<MangaSummary>, String> {
        let offset = (page.saturating_sub(1)) * 24;
        let md_lang = map_md_lang(lang);
        let mut url = format!(
            "{MANGADEX_API}/manga?limit=24&offset={offset}&includes[]=cover_art&contentRating[]=safe&contentRating[]=suggestive"
        );
        if q.is_empty() {
            url.push_str(&format!(
                "&availableTranslatedLanguage[]={md_lang}&order[followedCount]=desc"
            ));
        } else {
            // For search, don't strictly exclude titles that only have RU/EN/UA chapters
            url.push_str(&format!(
                "&title={}&order[relevance]=desc",
                urlencoding::encode(q)
            ));
        }
        if include_adult {
            url.push_str("&contentRating[]=erotica");
        }

        let resp = self
            .md_get(&url)
            .send()
            .await
            .map_err(|e| format!("MangaDex недоступен: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("MangaDex HTTP {}", resp.status().as_u16()));
        }

        let parsed: MdListResp = resp
            .json()
            .await
            .map_err(|e| format!("Ошибка разбора MangaDex: {e}"))?;

        let items: Vec<MangaSummary> = parsed
            .data
            .into_iter()
            .filter_map(|m| map_manga_summary(m, lang, include_adult))
            .collect();
        Ok(items)
    }

    pub async fn get_manga_detail(
        &self,
        manga_id: &str,
        lang: &str,
        include_adult: bool,
        offline_mode: bool,
    ) -> Result<MangaDetail, String> {
        if let Some(slug) = manga_id.strip_prefix("ml:") {
            return self
                .get_mangalib_detail(slug, include_adult, offline_mode)
                .await;
        }
        self.get_mangadex_detail(manga_id, lang, include_adult, offline_mode)
            .await
    }

    async fn get_mangalib_detail(
        &self,
        slug: &str,
        include_adult: bool,
        offline_mode: bool,
    ) -> Result<MangaDetail, String> {
        let cache_key =
            SqliteCache::make_key("mangalib_detail_v2", &(slug, include_adult)).ok();
        if let Some(ref k) = cache_key {
            if offline_mode {
                return self
                    .cache
                    .get_stale::<MangaDetail>(k)
                    .ok()
                    .flatten()
                    .map(|d| self.proxy_detail_cover(d))
                    .ok_or_else(|| "Манга отсутствует в офлайн-кэше".into());
            }
            if let Ok(Some(hit)) = self.cache.get::<MangaDetail>(k) {
                return Ok(self.proxy_detail_cover(hit));
            }
        }

        let info_url = format!(
            "{MANGALIB_API}/manga/{slug}?fields[]=summary&fields[]=genres&fields[]=tags&fields[]=authors&fields[]=artists"
        );
        let ch_url = format!("{MANGALIB_API}/manga/{slug}/chapters");

        let (info_res, ch_res) = tokio::join!(
            self.ml_get(&info_url).send(),
            self.ml_get(&ch_url).send(),
        );

        let info_resp = info_res.map_err(|e| format!("MangaLib недоступен: {e}"))?;
        if !info_resp.status().is_success() {
            return Err(format!("MangaLib HTTP {}", info_resp.status().as_u16()));
        }
        let raw_info: MlSingleResp = info_resp.json().await.map_err(|e| e.to_string())?;
        let m = raw_info.data;

        let mut authors: Vec<String> = Vec::new();
        for a in m.authors.iter().flatten().chain(m.artists.iter().flatten()) {
            let name = a.name.trim();
            if !name.is_empty() && !authors.iter().any(|x| x == name) {
                authors.push(name.to_string());
            }
        }

        let summary = map_mangalib_summary(m, include_adult)
            .ok_or_else(|| "Манга скрыта возрастным фильтром".to_string())?;

        let mut chapters: Vec<MangaChapter> = Vec::new();
        if let Ok(resp) = ch_res {
            if resp.status().is_success() {
                if let Ok(parsed) = resp.json::<MlChaptersResp>().await {
                    let mut seen_ch = HashSet::new();
                    for ch in parsed.data {
                        let vol = ch.volume.unwrap_or_else(|| "1".into());
                        let num = ch.number.unwrap_or_else(|| "0".into());
                        if !seen_ch.insert((vol.clone(), num.clone())) {
                            continue;
                        }
                        let group_name = ch
                            .branches
                            .as_ref()
                            .and_then(|bs| bs.first())
                            .and_then(|b| b.teams.as_ref())
                            .and_then(|ts| ts.first())
                            .map(|t| t.name.clone());
                        chapters.push(MangaChapter {
                            id: format!("ml:{slug}|{vol}|{num}"),
                            volume: Some(vol),
                            chapter: num,
                            title: ch.name.filter(|s| !s.trim().is_empty()),
                            language: "ru".into(),
                            pages: 0,
                            group_name,
                            published_at: None,
                        });
                    }
                    sort_manga_chapters(&mut chapters);
                }
            }
        }

        let detail = MangaDetail {
            summary,
            authors,
            chapters,
        };
        if let Some(ref k) = cache_key {
            let _ = self.cache.set(k, &detail, DEFAULT_TTL_SECS);
        }
        Ok(self.proxy_detail_cover(detail))
    }

    async fn get_mangadex_detail(
        &self,
        manga_id: &str,
        lang: &str,
        include_adult: bool,
        offline_mode: bool,
    ) -> Result<MangaDetail, String> {
        let cache_key =
            SqliteCache::make_key("mangadex_detail_v3", &(manga_id, lang, include_adult)).ok();
        if let Some(ref k) = cache_key {
            if offline_mode {
                return self
                    .cache
                    .get_stale::<MangaDetail>(k)
                    .ok()
                    .flatten()
                    .map(|d| self.proxy_detail_cover(d))
                    .ok_or_else(|| "Манга отсутствует в офлайн-кэше".into());
            }
            if let Ok(Some(hit)) = self.cache.get::<MangaDetail>(k) {
                return Ok(self.proxy_detail_cover(hit));
            }
        }

        let info_url = format!(
            "{MANGADEX_API}/manga/{manga_id}?includes[]=cover_art&includes[]=author&includes[]=artist"
        );
        let md_lang = map_md_lang(lang);
        let mut langs = vec![md_lang];
        for extra in ["ru", "uk", "en"] {
            if !langs.contains(&extra) {
                langs.push(extra);
            }
        }
        let lang_qs: String = langs
            .iter()
            .map(|l| format!("&translatedLanguage[]={l}"))
            .collect();
        let feed_url = format!(
            "{MANGADEX_API}/manga/{manga_id}/feed?limit=500{lang_qs}&order[volume]=asc&order[chapter]=asc&includes[]=scanlation_group&contentRating[]=safe&contentRating[]=suggestive{}",
            if include_adult { "&contentRating[]=erotica" } else { "" }
        );

        let (info_res, feed_res) = tokio::join!(
            self.md_get(&info_url).send(),
            self.md_get(&feed_url).send()
        );

        let info_resp = info_res.map_err(|e| e.to_string())?;
        if !info_resp.status().is_success() {
            return Err(format!("MangaDex HTTP {}", info_resp.status().as_u16()));
        }
        let raw_manga: MdSingleResp = info_resp.json().await.map_err(|e| e.to_string())?;

        let mut authors: Vec<String> = Vec::new();
        for rel in &raw_manga.data.relationships {
            if rel.rel_type == "author" || rel.rel_type == "artist" {
                if let Some(name) = rel.attributes.as_ref().and_then(|a| a.name.clone()) {
                    if !authors.iter().any(|existing| existing == &name) {
                        authors.push(name);
                    }
                }
            }
        }

        let summary = map_manga_summary(raw_manga.data, lang, include_adult)
            .ok_or_else(|| "Манга скрыта возрастным фильтром".to_string())?;

        let mut chapters: Vec<MangaChapter> = Vec::new();
        if let Ok(fr) = feed_res {
            if fr.status().is_success() {
                if let Ok(feed) = fr.json::<MdFeedResp>().await {
                    let mut all: Vec<MangaChapter> = feed
                        .data
                        .into_iter()
                        .filter(|c| c.attributes.pages > 0 && c.attributes.external_url.is_none())
                        .map(|c| {
                            let group_name = c
                                .relationships
                                .into_iter()
                                .find(|r| r.rel_type == "scanlation_group")
                                .and_then(|r| r.attributes.and_then(|a| a.name));
                            MangaChapter {
                                id: c.id,
                                volume: c.attributes.volume,
                                chapter: c.attributes.chapter.unwrap_or_else(|| "0".into()),
                                title: c.attributes.title.filter(|s| !s.trim().is_empty()),
                                language: c.attributes.translated_language,
                                pages: c.attributes.pages,
                                group_name,
                                published_at: c.attributes.publish_at,
                            }
                        })
                        .collect();

                    let has_primary = all.iter().any(|c| c.language == md_lang);
                    if has_primary {
                        all.retain(|c| c.language == md_lang);
                    } else if all.iter().any(|c| c.language == "ru") {
                        all.retain(|c| c.language == "ru");
                    } else if all.iter().any(|c| c.language == "en") {
                        all.retain(|c| c.language == "en");
                    }
                    // Deduplicate multi-group duplicates of the same (volume, chapter), keeping max pages
                    let mut best_by_ch: HashMap<(String, String), MangaChapter> = HashMap::new();
                    for ch in all {
                        let k = (ch.volume.clone().unwrap_or_default(), ch.chapter.clone());
                        let replace = best_by_ch
                            .get(&k)
                            .is_none_or(|prev| ch.pages > prev.pages);
                        if replace {
                            best_by_ch.insert(k, ch);
                        }
                    }
                    let mut deduped: Vec<MangaChapter> = best_by_ch.into_values().collect();
                    sort_manga_chapters(&mut deduped);
                    chapters = deduped;
                }
            }
        }

        let detail = MangaDetail {
            summary,
            authors,
            chapters,
        };

        if let Some(ref k) = cache_key {
            let _ = self.cache.set(k, &detail, DEFAULT_TTL_SECS);
        }
        Ok(self.proxy_detail_cover(detail))
    }

    pub async fn get_chapter_pages(&self, chapter_id: &str) -> Result<Vec<String>, String> {
        if let Some(rest) = chapter_id.strip_prefix("ml:") {
            return self.get_mangalib_chapter_pages(rest).await;
        }
        self.get_mangadex_chapter_pages(chapter_id).await
    }

    async fn get_mangalib_chapter_pages(&self, spec: &str) -> Result<Vec<String>, String> {
        let parts: Vec<&str> = spec.splitn(3, '|').collect();
        if parts.len() != 3 {
            return Err("Некорректный идентификатор главы MangaLib".into());
        }
        let (slug, vol, num) = (parts[0], parts[1], parts[2]);
        let url = format!(
            "{MANGALIB_API}/manga/{slug}/chapter?number={}&volume={}",
            urlencoding::encode(num),
            urlencoding::encode(vol)
        );
        let resp = self
            .ml_get(&url)
            .send()
            .await
            .map_err(|e| format!("Не удалось загрузить страницы MangaLib: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("MangaLib chapter HTTP {}", resp.status().as_u16()));
        }

        let parsed: MlChapterDetailResp = resp.json().await.map_err(|e| e.to_string())?;
        let pages: Vec<String> = parsed
            .data
            .pages
            .into_iter()
            .filter_map(|p| {
                let raw = p.url.trim();
                if raw.is_empty() {
                    return None;
                }
                let full = if raw.starts_with("http://") || raw.starts_with("https://") {
                    raw.to_string()
                } else {
                    let clean_path = raw.trim_start_matches('/');
                    format!("{MANGALIB_IMG_SERVER}/{clean_path}")
                };
                Some(build_image_proxy_url(
                    self.proxy_port,
                    &full,
                    Some(MANGALIB_REFERER),
                ))
            })
            .collect();

        if pages.is_empty() {
            return Err("Страницы этой главы недоступны на сервере MangaLib".into());
        }
        Ok(pages)
    }

    async fn get_mangadex_chapter_pages(&self, chapter_id: &str) -> Result<Vec<String>, String> {
        let url = format!("{MANGADEX_API}/at-home/server/{chapter_id}");
        let resp = self
            .md_get(&url)
            .send()
            .await
            .map_err(|e| format!("Не удалось загрузить страницы главы: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("MangaDex at-home HTTP {}", resp.status().as_u16()));
        }

        let parsed: MdAtHomeResp = resp.json().await.map_err(|e| e.to_string())?;
        let base = parsed.base_url.trim_end_matches('/');
        let hash = parsed.chapter.hash;

        // Prefer full-resolution `data` (crisp text); fall back to `data-saver` only if empty.
        let (folder, files) = if !parsed.chapter.data.is_empty() {
            ("data", parsed.chapter.data)
        } else {
            ("data-saver", parsed.chapter.data_saver)
        };

        let pages: Vec<String> = files
            .into_iter()
            .map(|file| {
                let direct = format!("{base}/{folder}/{hash}/{file}");
                build_image_proxy_url(self.proxy_port, &direct, Some(MANGADEX_REFERER))
            })
            .collect();

        if pages.is_empty() {
            return Err("Страницы этой главы недоступны на сервере".into());
        }
        Ok(pages)
    }
}

/// Wraps a raw manga cover URL into the live local image proxy, and cleanly rewrites any
/// stale `127.0.0.1:{old_port}/image?url=...` saved from an older session!
pub fn proxy_manga_cover_url(proxy_port: u16, url: &str) -> String {
    let raw = unwrap_local_image_proxy(url);
    if raw.contains("mangadex.org") || raw.contains("mangadex.network") {
        build_image_proxy_url(proxy_port, &raw, Some(MANGADEX_REFERER))
    } else if raw.contains("imglib.info")
        || raw.contains("cdnlibs.org")
        || raw.contains("cdnrulib.link")
        || raw.contains("mangalib.me")
    {
        build_image_proxy_url(proxy_port, &raw, Some(MANGALIB_REFERER))
    } else if raw.starts_with("http://") || raw.starts_with("https://") {
        build_image_proxy_url(proxy_port, &raw, None)
    } else {
        raw
    }
}

pub fn unwrap_local_image_proxy(url: &str) -> String {
    let trimmed = url.trim();
    if let Some(rest) = trimmed.strip_prefix("http://127.0.0.1:") {
        if let Some(q_idx) = rest.find("/image?") {
            let query = &rest[q_idx + 7..];
            for pair in query.split('&') {
                if let Some(enc) = pair.strip_prefix("url=") {
                    if let Ok(decoded) = urlencoding::decode(enc) {
                        return decoded.into_owned();
                    }
                }
            }
        }
    }
    trimmed.to_string()
}

fn sort_manga_chapters(chapters: &mut [MangaChapter]) {
    chapters.sort_by(|a, b| {
        let va = a
            .volume
            .as_deref()
            .and_then(|v| v.parse::<f32>().ok())
            .unwrap_or(9999.0);
        let vb = b
            .volume
            .as_deref()
            .and_then(|v| v.parse::<f32>().ok())
            .unwrap_or(9999.0);
        let ca = a.chapter.parse::<f32>().unwrap_or(99999.0);
        let cb = b.chapter.parse::<f32>().unwrap_or(99999.0);
        va.total_cmp(&vb).then_with(|| ca.total_cmp(&cb))
    });
}

fn normalize_title(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn extract_ml_summary(val: &serde_json::Value) -> String {
    if let Some(s) = val.as_str() {
        return s.trim().to_string();
    }
    let mut parts: Vec<String> = Vec::new();
    fn walk(node: &serde_json::Value, out: &mut Vec<String>) {
        if let Some(obj) = node.as_object() {
            if let Some(text) = obj.get("text").and_then(|v| v.as_str()) {
                out.push(text.to_string());
            }
            if let Some(children) = obj.get("content").and_then(|v| v.as_array()) {
                for child in children {
                    walk(child, out);
                }
                if obj.get("type").and_then(|v| v.as_str()) == Some("paragraph") {
                    out.push("\n".to_string());
                }
            }
        } else if let Some(arr) = node.as_array() {
            for item in arr {
                walk(item, out);
            }
        }
    }
    walk(val, &mut parts);
    parts.concat().trim().to_string()
}

fn map_md_lang(lang: &str) -> &'static str {
    match lang {
        "uk" => "uk",
        "en" => "en",
        "ja" => "ja",
        _ => "ru",
    }
}

fn map_mangalib_summary(
    m: MlMangaItem,
    include_adult: bool,
) -> Option<MangaSummary> {
    let age_id = m.age_restriction.as_ref().and_then(|a| a.id).unwrap_or(0);
    let is_adult = age_id >= 4;
    if is_adult && !include_adult {
        return None;
    }

    let title = m
        .rus_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| m.name.as_deref().filter(|s| !s.trim().is_empty()))
        .or_else(|| m.eng_name.as_deref().filter(|s| !s.trim().is_empty()))
        .unwrap_or("Без названия")
        .to_string();

    let alt_title = m
        .eng_name
        .filter(|s| !s.trim().is_empty() && s != &title)
        .or_else(|| m.name.filter(|s| !s.trim().is_empty() && s != &title));

    let cover_url = m
        .cover
        .and_then(|c| c.default.or(c.thumbnail))
        .filter(|u| u.starts_with("http"));

    let year = m
        .release_date
        .as_deref()
        .and_then(|s| s.get(..4))
        .and_then(|y| y.parse::<i32>().ok());

    let mut tags: Vec<String> = m
        .genres
        .unwrap_or_default()
        .into_iter()
        .chain(m.tags.unwrap_or_default())
        .map(|g| g.name)
        .take(8)
        .collect();
    if tags.is_empty() {
        tags.push("MangaLib RU".into());
    }

    let description = m
        .summary
        .as_ref()
        .map(extract_ml_summary)
        .unwrap_or_default();

    Some(MangaSummary {
        id: format!("ml:{}", m.slug_url),
        title,
        alt_title,
        description,
        cover_url,
        year,
        status: m.status.and_then(|s| s.label),
        tags,
        content_rating: if is_adult { "erotica".into() } else { "safe".into() },
        available_languages: vec!["ru".into()],
    })
}

fn pick_localized(map: &HashMap<String, String>, preferred: &[&str]) -> Option<String> {
    for &key in preferred {
        if let Some(val) = map.get(key) {
            if !val.trim().is_empty() {
                return Some(val.trim().to_string());
            }
        }
    }
    map.values()
        .find(|v| !v.trim().is_empty())
        .map(|v| v.trim().to_string())
}

fn map_manga_summary(
    m: MdMangaData,
    lang: &str,
    include_adult: bool,
) -> Option<MangaSummary> {
    let rating = m
        .attributes
        .content_rating
        .unwrap_or_else(|| "safe".into());
    if rating == "pornographic" || (rating == "erotica" && !include_adult) {
        return None;
    }

    let pref_keys: Vec<&str> = match lang {
        "ru" => vec!["ru", "en", "ja-ro", "ja"],
        "uk" => vec!["uk", "ru", "en", "ja-ro"],
        "ja" => vec!["ja", "ja-ro", "en"],
        _ => vec!["en", "ja-ro", "ru", "ja"],
    };

    let mut title = pick_localized(&m.attributes.title, &pref_keys);
    if lang == "ru" || lang == "uk" {
        for alt in &m.attributes.alt_titles {
            if let Some(v) = alt.get(lang).or_else(|| alt.get("ru")) {
                if !v.trim().is_empty() {
                    title = Some(v.trim().to_string());
                    break;
                }
            }
        }
    }
    let primary_title = title.unwrap_or_else(|| "Untitled Manga".into());
    let alt_title = pick_localized(&m.attributes.title, &["en", "ja-ro", "ja"])
        .filter(|t| t != &primary_title);

    let description = pick_localized(&m.attributes.description, &pref_keys).unwrap_or_default();

    let cover_file = m
        .relationships
        .iter()
        .find(|r| r.rel_type == "cover_art")
        .and_then(|r| r.attributes.as_ref())
        .and_then(|a| a.file_name.clone());

    let cover_url = cover_file
        .map(|fname| format!("https://uploads.mangadex.org/covers/{}/{fname}.512.jpg", m.id));

    let tags: Vec<String> = m
        .attributes
        .tags
        .into_iter()
        .filter_map(|t| pick_localized(&t.attributes.name, &["en", "ru"]))
        .take(8)
        .collect();

    Some(MangaSummary {
        id: m.id,
        title: primary_title,
        alt_title,
        description,
        cover_url,
        year: m.attributes.year,
        status: m.attributes.status,
        tags,
        content_rating: rating,
        available_languages: m.attributes.available_translated_languages,
    })
}

// --- MangaLib DTOs ---

#[derive(Deserialize)]
struct MlListResp {
    #[serde(default)]
    data: Vec<MlMangaItem>,
}

#[derive(Deserialize)]
struct MlSingleResp {
    data: MlMangaItem,
}

#[derive(Deserialize)]
struct MlMangaItem {
    slug_url: String,
    name: Option<String>,
    rus_name: Option<String>,
    eng_name: Option<String>,
    summary: Option<serde_json::Value>,
    #[serde(rename = "releaseDate")]
    release_date: Option<String>,
    cover: Option<MlCover>,
    status: Option<MlLabel>,
    #[serde(rename = "ageRestriction")]
    age_restriction: Option<MlAge>,
    genres: Option<Vec<MlNamed>>,
    tags: Option<Vec<MlNamed>>,
    authors: Option<Vec<MlNamed>>,
    artists: Option<Vec<MlNamed>>,
}

#[derive(Deserialize)]
struct MlCover {
    default: Option<String>,
    thumbnail: Option<String>,
}

#[derive(Deserialize)]
struct MlLabel {
    label: Option<String>,
}

#[derive(Deserialize)]
struct MlAge {
    id: Option<i32>,
}

#[derive(Deserialize)]
struct MlNamed {
    name: String,
}

#[derive(Deserialize)]
struct MlChaptersResp {
    #[serde(default)]
    data: Vec<MlChapterEntry>,
}

#[derive(Deserialize)]
struct MlChapterEntry {
    volume: Option<String>,
    number: Option<String>,
    name: Option<String>,
    branches: Option<Vec<MlBranch>>,
}

#[derive(Deserialize)]
struct MlBranch {
    teams: Option<Vec<MlNamed>>,
}

#[derive(Deserialize)]
struct MlChapterDetailResp {
    data: MlChapterDetailData,
}

#[derive(Deserialize)]
struct MlChapterDetailData {
    #[serde(default)]
    pages: Vec<MlPageEntry>,
}

#[derive(Deserialize)]
struct MlPageEntry {
    url: String,
}

// --- MangaDex DTOs ---

#[derive(Deserialize)]
struct MdListResp {
    #[serde(default)]
    data: Vec<MdMangaData>,
}

#[derive(Deserialize)]
struct MdSingleResp {
    data: MdMangaData,
}

#[derive(Deserialize)]
struct MdMangaData {
    id: String,
    attributes: MdMangaAttr,
    #[serde(default)]
    relationships: Vec<MdRelation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MdMangaAttr {
    #[serde(default)]
    title: HashMap<String, String>,
    #[serde(default)]
    alt_titles: Vec<HashMap<String, String>>,
    #[serde(default)]
    description: HashMap<String, String>,
    year: Option<i32>,
    status: Option<String>,
    content_rating: Option<String>,
    #[serde(default)]
    tags: Vec<MdTag>,
    #[serde(default)]
    available_translated_languages: Vec<String>,
}

#[derive(Deserialize)]
struct MdTag {
    attributes: MdTagAttr,
}

#[derive(Deserialize)]
struct MdTagAttr {
    #[serde(default)]
    name: HashMap<String, String>,
}

#[derive(Deserialize)]
struct MdRelation {
    #[serde(rename = "type")]
    rel_type: String,
    attributes: Option<MdRelAttr>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MdRelAttr {
    file_name: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
struct MdFeedResp {
    #[serde(default)]
    data: Vec<MdChapterData>,
}

#[derive(Deserialize)]
struct MdChapterData {
    id: String,
    attributes: MdChapterAttr,
    #[serde(default)]
    relationships: Vec<MdRelation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MdChapterAttr {
    volume: Option<String>,
    chapter: Option<String>,
    title: Option<String>,
    translated_language: String,
    pages: u32,
    publish_at: Option<String>,
    external_url: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MdAtHomeResp {
    base_url: String,
    chapter: MdAtHomeChapter,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MdAtHomeChapter {
    hash: String,
    #[serde(default)]
    data: Vec<String>,
    #[serde(default)]
    data_saver: Vec<String>,
}
