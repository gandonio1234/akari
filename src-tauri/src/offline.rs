use crate::cache::SqliteCache;
use crate::models::{
    AnimeLookup, DownloadTask, EnqueueDownloadRequest, LocalMediaItem, StreamKind,
};
use crate::providers::ProviderRegistry;
use crate::proxy::build_local_proxy_url;
use futures_util::StreamExt;
use reqwest::header::REFERER;
use reqwest::Client;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::Notify;
use tracing::{info, warn};

/// Sequential offline download worker + local media scanner.
/// Works 100% cross-platform:
/// - Desktop with `ffmpeg` installed: remuxes HLS -> clean single `.mp4` (great for VLC/mpv).
/// - Android / Windows / Linux without `ffmpeg`: pure-Rust native HLS downloader saves
///   resumable `.ts` segments + local `playlist.m3u8` played offline via Akari's local proxy + `hls.js`!
pub struct OfflineManager {
    cache: Arc<SqliteCache>,
    providers: Arc<ProviderRegistry>,
    http: Client,
    download_dir: PathBuf,
    proxy_port: u16,
    wake: Arc<Notify>,
}

impl OfflineManager {
    pub fn new(
        cache: Arc<SqliteCache>,
        providers: Arc<ProviderRegistry>,
        http: Client,
        download_dir: PathBuf,
        proxy_port: u16,
    ) -> Arc<Self> {
        let _ = std::fs::create_dir_all(&download_dir);
        let _ = cache.reset_interrupted_downloads();
        let mgr = Arc::new(Self {
            cache,
            providers,
            http,
            download_dir,
            proxy_port,
            wake: Arc::new(Notify::new()),
        });
        Self::spawn_worker(Arc::clone(&mgr));
        mgr
    }

    pub fn download_dir(&self) -> &Path {
        &self.download_dir
    }

    pub fn enqueue(&self, req: EnqueueDownloadRequest) -> Result<DownloadTask, String> {
        let title = req
            .anime
            .title_russian
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| req.anime.title_romaji.clone());

        let task = DownloadTask {
            id: 0,
            anilist_id: req.anime.anilist_id,
            anime_title: title,
            cover_image: req.cover_image,
            provider_id: req.provider_id,
            voiceover_id: req.voiceover_id,
            voiceover_name: req.voiceover_name,
            episode: req.episode,
            quality: req.preferred_quality.unwrap_or_else(|| "720p".into()),
            status: "queued".into(),
            progress_pct: 0,
            local_path: None,
            file_size_bytes: 0,
            error_msg: None,
            created_at: SqliteCache::now_epoch(),
        };

        let id = self
            .cache
            .insert_download(&task)
            .map_err(|e| e.to_string())?;
        self.wake.notify_one();

        Ok(DownloadTask { id, ..task })
    }

    pub fn list_downloads(&self) -> Result<Vec<DownloadTask>, String> {
        self.cache.list_downloads().map_err(|e| e.to_string())
    }

    pub fn delete_download(&self, id: i64, delete_file: bool) -> Result<(), String> {
        let path = self.cache.delete_download(id).map_err(|e| e.to_string())?;
        if delete_file {
            if let Some(p) = path {
                let pb = PathBuf::from(&p);
                // If this is a native-Rust HLS offline folder (`.../ep01_xxx.hls/playlist.m3u8`), remove the whole folder
                if pb
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n == "playlist.m3u8")
                    .unwrap_or(false)
                {
                    if let Some(parent) = pb.parent() {
                        let _ = std::fs::remove_dir_all(parent);
                    }
                } else if pb.is_dir() {
                    let _ = std::fs::remove_dir_all(&pb);
                } else {
                    let _ = std::fs::remove_file(&pb);
                }
            }
        }
        Ok(())
    }

    pub fn find_local_episode(
        &self,
        anilist_id: i64,
        episode: f32,
        provider_id: &str,
        voiceover_id: &str,
    ) -> Option<PathBuf> {
        let task = self
            .cache
            .find_completed_download(anilist_id, episode)
            .ok()??;
        if task.provider_id != provider_id || task.voiceover_id != voiceover_id {
            return None;
        }
        let path = PathBuf::from(task.local_path?);
        (path.is_file() && std::fs::metadata(&path).map(|m| m.len() > 128).unwrap_or(false))
            .then_some(path)
    }

    pub fn scan_local_library(&self, extra_dir: Option<&str>) -> Vec<LocalMediaItem> {
        let mut roots = vec![self.download_dir.clone()];
        if let Some(extra) = extra_dir {
            let trimmed = extra.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if p.is_dir() && !roots.contains(&p) {
                    roots.push(p);
                }
            }
        }

        let mut items = Vec::new();
        for root in roots {
            collect_media_files(&root, 0, self.proxy_port, &mut items);
        }
        items.sort_by(|a, b| a.file_name.to_lowercase().cmp(&b.file_name.to_lowercase()));
        items
    }

    fn spawn_worker(mgr: Arc<Self>) {
        tauri::async_runtime::spawn(async move {
            loop {
                match mgr.cache.next_queued_download() {
                    Ok(Some(task)) => {
                        mgr.process_single_download(task).await;
                    }
                    _ => {
                        mgr.wake.notified().await;
                    }
                }
            }
        });
    }

    async fn process_single_download(&self, task: DownloadTask) {
        let _ = self
            .cache
            .update_download_state(task.id, "downloading", 2, None, 0, None);

        let lookup = AnimeLookup {
            anilist_id: task.anilist_id,
            mal_id: None,
            title_romaji: task.anime_title.clone(),
            title_english: None,
            title_native: None,
            title_russian: Some(task.anime_title.clone()),
            season_year: None,
        };

        let stream = match self
            .providers
            .get_stream_url(
                &task.provider_id,
                &lookup,
                &task.voiceover_id,
                task.episode,
                Some(&task.quality),
            )
            .await
        {
            Ok(s) => s,
            Err(err) => {
                let _ = self.cache.update_download_state(
                    task.id,
                    "failed",
                    0,
                    None,
                    0,
                    Some(&err.to_string()),
                );
                return;
            }
        };

        if stream.stream_kind == StreamKind::EmbedIframe {
            let _ = self.cache.update_download_state(
                task.id,
                "failed",
                0,
                None,
                0,
                Some("Этот источник поддерживает только онлайн-просмотр"),
            );
            return;
        }

        let safe_folder = sanitize_filename(&task.anime_title);
        let target_dir = self.download_dir.join(&safe_folder);
        let _ = std::fs::create_dir_all(&target_dir);
        let base_name = format!(
            "ep{:02}_{}_{}",
            task.episode.round() as i64,
            sanitize_filename(&task.voiceover_name),
            sanitize_filename(&task.quality)
        );

        let is_hls = stream.url.contains(".m3u8")
            || stream.mime_type.to_lowercase().contains("mpegurl");

        let result: Result<(PathBuf, u64), String> = if is_hls {
            let mp4_path = target_dir.join(format!("{base_name}.mp4"));
            // Prefer ffmpeg remux to single `.mp4` on Desktop when available;
            // otherwise (Android, Windows without ffmpeg) use pure-Rust resumable HLS segment downloader!
            let try_ffmpeg = if cfg!(target_os = "android") {
                None
            } else {
                Some(
                    self.download_hls_ffmpeg(&stream.url, &stream.headers, &mp4_path, task.id)
                        .await,
                )
            };

            match try_ffmpeg {
                Some(Ok(bytes)) => Ok((mp4_path, bytes)),
                _ => {
                    let _ = std::fs::remove_file(&mp4_path);
                    let hls_dir = target_dir.join(format!("{base_name}.hls"));
                    let target_url = pick_best_quality_url(&stream.quality_urls, &task.quality)
                        .unwrap_or(&stream.url);
                    self.download_hls_native(target_url, &stream.headers, &hls_dir, task.id)
                        .await
                }
            }
        } else {
            let mp4_path = target_dir.join(format!("{base_name}.mp4"));
            self.download_direct_mp4(&stream.url, &stream.headers, &mp4_path, task.id)
                .await
                .map(|bytes| (mp4_path, bytes))
        };

        match result {
            Ok((out_path, bytes)) => {
                let out_str = out_path.to_string_lossy().into_owned();
                info!("Offline episode ready: {out_str} ({bytes} bytes)");
                let _ = self.cache.update_download_state(
                    task.id,
                    "completed",
                    100,
                    Some(&out_str),
                    bytes,
                    None,
                );
            }
            Err(err) => {
                warn!("Download #{} failed: {err}", task.id);
                let _ = self.cache.update_download_state(
                    task.id,
                    "failed",
                    0,
                    None,
                    0,
                    Some(&err),
                );
            }
        }
    }

    async fn download_hls_ffmpeg(
        &self,
        m3u8_url: &str,
        headers: &HashMap<String, String>,
        out_path: &Path,
        task_id: i64,
    ) -> Result<u64, String> {
        let _ = self
            .cache
            .update_download_state(task_id, "downloading", 10, None, 0, None);

        let mut cmd = Command::new("ffmpeg");
        cmd.arg("-y").arg("-loglevel").arg("error");
        if !headers.is_empty() {
            let hdr_block: String = headers
                .iter()
                .map(|(k, v)| format!("{k}: {v}\r\n"))
                .collect();
            cmd.arg("-headers").arg(hdr_block);
        }
        let status = cmd
            .arg("-i")
            .arg(m3u8_url)
            .arg("-c")
            .arg("copy")
            .arg("-bsf:a")
            .arg("aac_adtstoasc")
            .arg("-movflags")
            .arg("+faststart")
            .arg(out_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .status()
            .await
            .map_err(|e| format!("ffmpeg unavailable: {e}"))?;

        if !status.success() {
            return Err("ffmpeg exited with error".into());
        }

        let size = std::fs::metadata(out_path).map(|m| m.len()).unwrap_or(0);
        if size < 1024 {
            return Err("ffmpeg created empty file".into());
        }
        Ok(size)
    }

    /// Pure-Rust resumable HLS downloader (works on Android, Windows, Linux with zero external tools!).
    async fn download_hls_native(
        &self,
        m3u8_url: &str,
        headers: &HashMap<String, String>,
        out_dir: &Path,
        task_id: i64,
    ) -> Result<(PathBuf, u64), String> {
        std::fs::create_dir_all(out_dir)
            .map_err(|e| format!("Не удалось создать папку для серии: {e}"))?;

        let referer = headers
            .get("Referer")
            .or_else(|| headers.get("referer"))
            .map(|s| s.as_str());

        let (media_url, manifest_text) = self.fetch_media_playlist(m3u8_url, referer).await?;
        let segments = parse_hls_segments(&manifest_text, &media_url);
        if segments.is_empty() {
            return Err("Плейлист серии не содержит видео-сегментов".into());
        }
        if manifest_text.contains("#EXT-X-KEY:METHOD=AES-128") {
            return Err("Поток защищён шифрованием AES-128 — скачивание недоступно".into());
        }

        let total_segs = segments.len();
        let mut total_bytes: u64 = 0;
        let mut local_playlist = String::from("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n");
        let max_dur = segments
            .iter()
            .map(|s| s.duration.ceil() as u64)
            .max()
            .unwrap_or(6)
            .max(1);
        local_playlist.push_str(&format!("#EXT-X-TARGETDURATION:{max_dur}\n"));

        let mut last_pct: u8 = 0;
        for (idx, seg) in segments.iter().enumerate() {
            let seg_name = format!("{idx:05}.ts");
            let seg_path = out_dir.join(&seg_name);

            // Resume support: keep already downloaded segments intact
            let existing_len = std::fs::metadata(&seg_path).map(|m| m.len()).unwrap_or(0);
            let seg_len = if existing_len > 512 {
                existing_len
            } else {
                self.download_segment_with_retry(&seg.url, referer, &seg_path)
                    .await?
            };
            total_bytes += seg_len;

            local_playlist.push_str(&format!("#EXTINF:{:.3},\n{seg_name}\n", seg.duration));

            let pct = (((idx + 1) as f64 / total_segs as f64) * 98.0).clamp(1.0, 99.0) as u8;
            if pct >= last_pct + 2 || idx + 1 == total_segs {
                last_pct = pct;
                let _ = self.cache.update_download_state(
                    task_id,
                    "downloading",
                    pct,
                    None,
                    total_bytes,
                    None,
                );
            }
        }
        local_playlist.push_str("#EXT-X-ENDLIST\n");

        let playlist_path = out_dir.join("playlist.m3u8");
        tokio::fs::write(&playlist_path, local_playlist)
            .await
            .map_err(|e| format!("Ошибка записи локального плейлиста: {e}"))?;

        Ok((playlist_path, total_bytes))
    }

    async fn fetch_media_playlist(
        &self,
        url: &str,
        referer: Option<&str>,
    ) -> Result<(String, String), String> {
        let mut req = self.http.get(url);
        if let Some(r) = referer {
            req = req.header(REFERER, r);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("Не удалось загрузить плейлист серии: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {} при загрузке плейлиста", resp.status().as_u16()));
        }
        let body = resp.text().await.map_err(|e| e.to_string())?;

        // If this is a master playlist, pick the first valid media variant URL
        if body.contains("#EXT-X-STREAM-INF") {
            let mut next_url: Option<String> = None;
            let mut saw_stream = false;
            for line in body.lines() {
                let t = line.trim();
                if t.starts_with("#EXT-X-STREAM-INF") {
                    saw_stream = true;
                } else if saw_stream && !t.is_empty() && !t.starts_with('#') {
                    next_url = Some(resolve_hls_url(t, url));
                    break;
                }
            }
            if let Some(variant) = next_url {
                let mut req2 = self.http.get(&variant);
                if let Some(r) = referer {
                    req2 = req2.header(REFERER, r);
                }
                let resp2 = req2.send().await.map_err(|e| e.to_string())?;
                if resp2.status().is_success() {
                    let body2 = resp2.text().await.map_err(|e| e.to_string())?;
                    return Ok((variant, body2));
                }
            }
        }
        Ok((url.to_string(), body))
    }

    async fn download_segment_with_retry(
        &self,
        url: &str,
        referer: Option<&str>,
        out_path: &Path,
    ) -> Result<u64, String> {
        let delays_ms = [250_u64, 700, 1400, 2500];
        let mut last_err = String::new();

        for attempt in 0..=delays_ms.len() {
            let mut req = self.http.get(url);
            if let Some(r) = referer {
                req = req.header(REFERER, r);
            }
            match req.send().await {
                Ok(resp) if resp.status().is_success() => {
                    match resp.bytes().await {
                        Ok(bytes) if !bytes.is_empty() => {
                            let tmp = out_path.with_extension("ts.part");
                            tokio::fs::write(&tmp, &bytes)
                                .await
                                .map_err(|e| e.to_string())?;
                            tokio::fs::rename(&tmp, out_path)
                                .await
                                .map_err(|e| e.to_string())?;
                            return Ok(bytes.len() as u64);
                        }
                        Ok(_) => last_err = "Пустой сегмент".into(),
                        Err(e) => last_err = e.to_string(),
                    }
                }
                Ok(resp) => {
                    last_err = format!("HTTP {}", resp.status().as_u16());
                }
                Err(e) => {
                    last_err = e.to_string();
                }
            }
            if attempt < delays_ms.len() {
                tokio::time::sleep(std::time::Duration::from_millis(delays_ms[attempt])).await;
            }
        }
        Err(format!("Не удалось скачать фрагмент серии: {last_err}"))
    }

    async fn download_direct_mp4(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
        out_path: &Path,
        task_id: i64,
    ) -> Result<u64, String> {
        let mut req = self.http.get(url);
        if let Some(r) = headers.get("Referer").or_else(|| headers.get("referer")) {
            req = req.header(REFERER, r);
        }
        let resp = req.send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {} при загрузке MP4", resp.status().as_u16()));
        }

        let total = resp.content_length().unwrap_or(0);
        let mut file = tokio::fs::File::create(out_path)
            .await
            .map_err(|e| e.to_string())?;
        let mut downloaded: u64 = 0;
        let mut last_pct: u8 = 5;
        let mut stream = resp.bytes_stream();

        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| e.to_string())?;
            file.write_all(&bytes).await.map_err(|e| e.to_string())?;
            downloaded += bytes.len() as u64;
            if total > 0 {
                let pct = ((downloaded as f64 / total as f64) * 95.0).clamp(5.0, 99.0) as u8;
                if pct >= last_pct + 4 {
                    last_pct = pct;
                    let _ = self.cache.update_download_state(
                        task_id,
                        "downloading",
                        pct,
                        None,
                        downloaded,
                        None,
                    );
                }
            }
        }
        file.flush().await.map_err(|e| e.to_string())?;
        Ok(downloaded)
    }
}

struct HlsSegment {
    duration: f64,
    url: String,
}

fn parse_hls_segments(manifest: &str, base_url: &str) -> Vec<HlsSegment> {
    let mut out = Vec::new();
    let mut cur_dur: f64 = 6.0;
    for line in manifest.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("#EXTINF:") {
            if let Some(d_str) = rest.split(',').next() {
                if let Ok(d) = d_str.trim().parse::<f64>() {
                    if d > 0.0 {
                        cur_dur = d;
                    }
                }
            }
            continue;
        }
        if trimmed.starts_with('#') {
            continue;
        }
        out.push(HlsSegment {
            duration: cur_dur,
            url: resolve_hls_url(trimmed, base_url),
        });
    }
    out
}

fn resolve_hls_url(target: &str, base_url: &str) -> String {
    if target.starts_with("http://") || target.starts_with("https://") {
        return target.to_string();
    }
    if target.starts_with("//") {
        return format!("https:{target}");
    }
    let no_query = base_url.split('?').next().unwrap_or(base_url);
    if target.starts_with('/') {
        if let Some(scheme_end) = no_query.find("://") {
            let after = &no_query[scheme_end + 3..];
            let host_end = after.find('/').unwrap_or(after.len());
            return format!("{}{}", &no_query[..scheme_end + 3 + host_end], target);
        }
    }
    let prefix = no_query
        .rsplit_once('/')
        .map(|(dir, _)| format!("{dir}/"))
        .unwrap_or_else(|| no_query.to_string());
    let clean = target.strip_prefix("./").unwrap_or(target);
    format!("{prefix}{clean}")
}

fn pick_best_quality_url<'a>(
    variants: &'a HashMap<String, String>,
    preferred: &str,
) -> Option<&'a String> {
    if let Some(u) = variants.get(preferred) {
        return Some(u);
    }
    for q in ["720p", "1080p", "480p", "360p"] {
        if let Some(u) = variants.get(q) {
            return Some(u);
        }
    }
    variants.values().next()
}

fn collect_media_files(dir: &Path, depth: usize, proxy_port: u16, out: &mut Vec<LocalMediaItem>) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            // Treat `.hls` directories as a single playable offline episode
            let playlist = path.join("playlist.m3u8");
            if playlist.is_file() {
                let total_bytes = std::fs::read_dir(&path)
                    .ok()
                    .map(|rd| {
                        rd.flatten()
                            .filter_map(|e| e.metadata().ok().map(|m| m.len()))
                            .sum()
                    })
                    .unwrap_or(0);
                let path_str = playlist.to_string_lossy().into_owned();
                let dir_name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().trim_end_matches(".hls").to_string())
                    .unwrap_or_else(|| "episode".into());
                let folder_name = path
                    .parent()
                    .and_then(|p| p.file_name())
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "Akari".into());
                out.push(LocalMediaItem {
                    proxy_url: build_local_proxy_url(proxy_port, &path_str),
                    path: path_str,
                    file_name: format!("{dir_name} (HLS)"),
                    folder_name,
                    size_bytes: total_bytes,
                    mime_type: "application/vnd.apple.mpegurl".into(),
                });
                continue;
            }
            collect_media_files(&path, depth + 1, proxy_port, out);
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_lowercase())
            .unwrap_or_default();
        let mime = match ext.as_str() {
            "mp4" | "m4v" => "video/mp4",
            "webm" => "video/webm",
            "mkv" => "video/x-matroska",
            _ => continue,
        };
        let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let path_str = path.to_string_lossy().into_owned();
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let folder_name = path
            .parent()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Akari".into());

        out.push(LocalMediaItem {
            proxy_url: build_local_proxy_url(proxy_port, &path_str),
            path: path_str,
            file_name,
            folder_name,
            size_bytes,
            mime_type: mime.into(),
        });
    }
}

fn sanitize_filename(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == ' ' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "anime".into()
    } else {
        trimmed.chars().take(64).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hls_segments_and_resolves_relative_paths() {
        let sample = "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.000,\n./seg0.ts\n#EXTINF:5.500,\nseg1.ts\n#EXT-X-ENDLIST\n";
        let segs = parse_hls_segments(sample, "https://cdn.example/video/720/index.m3u8?token=abc");
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].url, "https://cdn.example/video/720/seg0.ts");
        assert_eq!(segs[1].url, "https://cdn.example/video/720/seg1.ts");
        assert!((segs[1].duration - 5.5).abs() < 0.01);
    }
}
