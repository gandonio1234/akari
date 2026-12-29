use futures_util::StreamExt;
use reqwest::header::{ACCEPT, AUTHORIZATION, LOCATION, USER_AGENT};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use tokio::io::AsyncWriteExt;
use tracing::{info, warn};

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_GITHUB_REPO: &str = "gandonio1234/akari";
/// Zero-rate-limit CDN manifest on Firebase Hosting — primary fast check for all users!
pub const DEFAULT_MANIFEST_URL: &str = "https://akari-anime-cloud.web.app/version.json";

const ALLOWED_ASSET_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "api.github.com",
    "akari-anime-cloud.web.app",
];

pub fn validate_asset_url(raw: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw.trim())
        .map_err(|_| "Недопустимая ссылка на файл обновления.".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Обновление разрешено скачивать только по защищённому HTTPS.".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Недопустимые учётные данные в ссылке обновления.".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "В ссылке обновления отсутствует хост.".to_string())?;
    if !ALLOWED_ASSET_HOSTS
        .iter()
        .any(|allowed| host.eq_ignore_ascii_case(allowed))
    {
        return Err(format!("Неразрешённый источник обновления: {host}"));
    }
    Ok(parsed)
}

pub fn is_valid_github_repo(repo: &str) -> bool {
    let Some((owner, name)) = repo.split_once('/') else {
        return false;
    };
    if name.contains('/') {
        return false;
    }
    let valid_segment = |seg: &str| {
        !seg.is_empty()
            && seg.len() <= 100
            && seg != "."
            && seg != ".."
            && seg
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
    };
    valid_segment(owner) && valid_segment(name)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterConfig {
    pub repo: String,
    #[serde(default)]
    pub token: String,
}

impl Default for UpdaterConfig {
    fn default() -> Self {
        Self {
            repo: DEFAULT_GITHUB_REPO.to_string(),
            token: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub changelog: String,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: u64,
    pub platform: String,
    pub repo: String,
    pub html_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub state: String, // idle | checking | downloading | installing | ready | error
    pub progress_pct: u8,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: Option<String>,
    pub downloaded_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadResult {
    pub path: String,
    pub platform: String,
    /// "android_install" | "windows_replaced" | "windows_swap" | "linux_replaced" | "saved"
    pub action: String,
    pub message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StaticVersionManifest {
    version: String,
    #[serde(default)]
    release_name: Option<String>,
    #[serde(default)]
    changelog: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    assets: HashMap<String, StaticManifestAsset>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StaticManifestAsset {
    name: String,
    url: String,
    #[serde(default)]
    size: u64,
}

#[derive(Deserialize)]
struct GhRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    published_at: Option<String>,
    html_url: Option<String>,
    assets: Vec<GhAsset>,
}

#[derive(Deserialize)]
struct GhAsset {
    name: String,
    url: String,
    browser_download_url: String,
    size: u64,
}

pub struct UpdaterService {
    http: Client,
    config_path: PathBuf,
    update_dir: PathBuf,
    config: RwLock<UpdaterConfig>,
    progress: Arc<RwLock<UpdateProgress>>,
}

/// Removes leftover `.old.exe` left by a previous Windows in-place update.
pub fn cleanup_old_windows_binary() {
    #[cfg(target_os = "windows")]
    {
        if let Ok(cur_exe) = std::env::current_exe() {
            let old_exe = cur_exe.with_extension("old.exe");
            if old_exe.exists() {
                let _ = std::fs::remove_file(&old_exe);
            }
        }
    }
}

impl UpdaterService {
    pub fn new(http: Client, data_dir: &Path, cache_dir: &Path) -> Self {
        let config_path = data_dir.join("updater.json");
        let update_dir = cache_dir.join("updates");
        let _ = std::fs::create_dir_all(&update_dir);

        let loaded = std::fs::read_to_string(&config_path)
            .ok()
            .and_then(|s| serde_json::from_str::<UpdaterConfig>(&s).ok())
            .filter(|c| is_valid_github_repo(&normalize_repo(&c.repo)))
            .unwrap_or_default();

        Self {
            http,
            config_path,
            update_dir,
            config: RwLock::new(loaded),
            progress: Arc::new(RwLock::new(UpdateProgress {
                state: "idle".into(),
                ..Default::default()
            })),
        }
    }

    pub fn current_platform() -> &'static str {
        if cfg!(target_os = "android") {
            "android"
        } else if cfg!(target_os = "windows") {
            "windows"
        } else {
            "linux"
        }
    }

    pub fn get_config(&self) -> UpdaterConfig {
        self.config
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn save_config(&self, mut next: UpdaterConfig) -> Result<UpdaterConfig, String> {
        let clean_repo = normalize_repo(&next.repo);
        if !is_valid_github_repo(&clean_repo) {
            return Err(
                "Укажите корректный репозиторий в формате owner/repo (например: gandonio1234/akari).".into(),
            );
        }
        next.repo = clean_repo;
        next.token = next.token.trim().to_string();

        if let Some(parent) = self.config_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let json = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
        std::fs::write(&self.config_path, json).map_err(|e| e.to_string())?;

        if let Ok(mut g) = self.config.write() {
            *g = next.clone();
        }
        Ok(next)
    }

    pub fn get_progress(&self) -> UpdateProgress {
        self.progress
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    fn set_progress(&self, next: UpdateProgress) {
        if let Ok(mut g) = self.progress.write() {
            *g = next;
        }
    }

    /// 3-tier resilient update check:
    /// 1) Static CDN manifest on Firebase Hosting (zero rate limits, instant on mobile 4G CGNAT)
    /// 2) GitHub Releases API (automatically retries without stale token on 401/403)
    /// 3) GitHub `/releases/latest` HTTP redirect parser (bypasses GitHub API 60/hr IP limit!)
    pub async fn check_for_update(&self) -> Result<UpdateInfo, String> {
        let cfg = self.get_config();
        let platform = Self::current_platform();
        self.set_progress(UpdateProgress {
            state: "checking".into(),
            message: Some("Проверка обновлений...".into()),
            ..Default::default()
        });

        // Tier 1: Zero-rate-limit CDN manifest (for default public repo)
        if cfg.repo.eq_ignore_ascii_case(DEFAULT_GITHUB_REPO) && cfg.token.is_empty() {
            if let Ok(info) = self.check_via_static_manifest(&cfg, platform).await {
                self.finish_check_progress(&info);
                return Ok(info);
            }
        }

        // Tier 2: GitHub API (with automatic tokenless fallback if old saved token is invalid)
        match self.check_via_github_api(&cfg, platform).await {
            Ok(info) => {
                self.finish_check_progress(&info);
                return Ok(info);
            }
            Err(api_err) => {
                warn!("GitHub API update check failed ({api_err}), trying redirect fallback");
                // Tier 3: GitHub HTML redirect fallback (never hits API 60/hr rate limit!)
                if cfg.token.is_empty() {
                    if let Ok(info) = self.check_via_github_redirect(&cfg, platform).await {
                        self.finish_check_progress(&info);
                        return Ok(info);
                    }
                }
                self.set_progress(UpdateProgress {
                    state: "error".into(),
                    message: Some(api_err.clone()),
                    ..Default::default()
                });
                Err(api_err)
            }
        }
    }

    fn finish_check_progress(&self, info: &UpdateInfo) {
        self.set_progress(UpdateProgress {
            state: "idle".into(),
            message: Some(if info.has_update {
                format!("Доступна версия v{}", info.latest_version)
            } else {
                "У вас установлена последняя версия".into()
            }),
            ..Default::default()
        });
    }

    async fn check_via_static_manifest(
        &self,
        cfg: &UpdaterConfig,
        platform: &str,
    ) -> Result<UpdateInfo, String> {
        let resp = self
            .http
            .get(DEFAULT_MANIFEST_URL)
            .header(USER_AGENT, format!("Akari/{CURRENT_VERSION}"))
            .header("Cache-Control", "no-cache")
            .timeout(std::time::Duration::from_secs(6))
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            return Err(format!("Manifest HTTP {}", resp.status().as_u16()));
        }

        let manifest: StaticVersionManifest = resp.json().await.map_err(|e| e.to_string())?;
        let latest = normalize_version(&manifest.version);
        let has_update = is_version_newer(&latest, CURRENT_VERSION);
        let asset = manifest.assets.get(platform);

        Ok(UpdateInfo {
            current_version: CURRENT_VERSION.to_string(),
            latest_version: latest.clone(),
            has_update,
            release_name: manifest
                .release_name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("Akari v{latest}")),
            changelog: manifest.changelog.unwrap_or_default(),
            published_at: manifest.published_at,
            asset_name: asset.map(|a| a.name.clone()),
            asset_url: asset.map(|a| a.url.clone()),
            asset_size: asset.map(|a| a.size).unwrap_or(0),
            platform: platform.to_string(),
            repo: cfg.repo.clone(),
            html_url: manifest.html_url.or_else(|| {
                Some(format!(
                    "https://github.com/{}/releases/tag/v{latest}",
                    cfg.repo
                ))
            }),
        })
    }

    async fn check_via_github_api(
        &self,
        cfg: &UpdaterConfig,
        platform: &str,
    ) -> Result<UpdateInfo, String> {
        let api_url = format!("https://api.github.com/repos/{}/releases/latest", cfg.repo);
        let mut use_token = !cfg.token.is_empty();

        let resp = loop {
            let mut req = self
                .http
                .get(&api_url)
                .header(USER_AGENT, format!("Akari/{CURRENT_VERSION}"))
                .header(ACCEPT, "application/vnd.github+json");
            if use_token {
                req = req.header(AUTHORIZATION, format!("Bearer {}", cfg.token));
            }
            let r = req
                .send()
                .await
                .map_err(|e| format!("Нет связи с GitHub: {e}"))?;

            // If an old saved token expired/invalidated on a public repo, retry anonymously!
            if use_token && (r.status().as_u16() == 401 || r.status().as_u16() == 403) {
                use_token = false;
                continue;
            }
            break r;
        };

        let status = resp.status();
        if status.as_u16() == 404 {
            return Err(format!("В репозитории {} пока нет опубликованных релизов.", cfg.repo));
        }
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err("Лимит запросов GitHub API исчерпан — попробуйте чуть позже.".into());
        }
        if !status.is_success() {
            return Err(format!("GitHub вернул HTTP {}", status.as_u16()));
        }

        let release: GhRelease = resp
            .json()
            .await
            .map_err(|e| format!("Ошибка ответа GitHub: {e}"))?;
        let latest = normalize_version(&release.tag_name);
        let has_update = is_version_newer(&latest, CURRENT_VERSION);

        let asset = pick_platform_asset(&release.assets, platform);
        let (asset_name, asset_url, asset_size) = match asset {
            Some(a) => {
                let url = if use_token {
                    a.url.clone()
                } else {
                    a.browser_download_url.clone()
                };
                (Some(a.name.clone()), Some(url), a.size)
            }
            None => (None, None, 0),
        };

        Ok(UpdateInfo {
            current_version: CURRENT_VERSION.to_string(),
            latest_version: latest,
            has_update,
            release_name: release
                .name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| release.tag_name.clone()),
            changelog: release.body.unwrap_or_default(),
            published_at: release.published_at,
            asset_name,
            asset_url,
            asset_size,
            platform: platform.to_string(),
            repo: cfg.repo.clone(),
            html_url: release.html_url,
        })
    }

    async fn check_via_github_redirect(
        &self,
        cfg: &UpdaterConfig,
        platform: &str,
    ) -> Result<UpdateInfo, String> {
        let no_redir = Client::builder()
            .user_agent(format!("Akari/{CURRENT_VERSION}"))
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(8))
            .build()
            .map_err(|e| e.to_string())?;

        let latest_url = format!("https://github.com/{}/releases/latest", cfg.repo);
        let resp = no_redir.get(&latest_url).send().await.map_err(|e| e.to_string())?;
        let loc = resp
            .headers()
            .get(LOCATION)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| "GitHub redirect Location missing".to_string())?;

        let tag = extract_tag_from_redirect_url(loc)
            .ok_or_else(|| "Не удалось определить тег релиза из редиректа GitHub".to_string())?;
        let latest = normalize_version(&tag);
        let has_update = is_version_newer(&latest, CURRENT_VERSION);

        let asset_name = default_asset_name_for_platform(platform).to_string();
        let asset_url = format!(
            "https://github.com/{}/releases/download/{tag}/{asset_name}",
            cfg.repo
        );

        Ok(UpdateInfo {
            current_version: CURRENT_VERSION.to_string(),
            latest_version: latest.clone(),
            has_update,
            release_name: format!("Akari v{latest}"),
            changelog: "Свежий релиз Akari на GitHub.".into(),
            published_at: None,
            asset_name: Some(asset_name),
            asset_url: Some(asset_url),
            asset_size: 0,
            platform: platform.to_string(),
            repo: cfg.repo.clone(),
            html_url: Some(loc.to_string()),
        })
    }

    pub async fn download_and_install(
        &self,
        asset_url: &str,
        asset_name: &str,
        expected_size: u64,
    ) -> Result<UpdateDownloadResult, String> {
        let cfg = self.get_config();
        let platform = Self::current_platform();
        let _ = std::fs::create_dir_all(&self.update_dir);

        let safe_name: String = asset_name
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || c == '.' || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let file_name = if safe_name.is_empty() {
            default_asset_name_for_platform(platform).to_string()
        } else {
            safe_name
        };

        let target_path = self.update_dir.join(&file_name);
        let part_path = self.update_dir.join(format!("{file_name}.part"));
        let _ = std::fs::remove_file(&part_path);

        self.set_progress(UpdateProgress {
            state: "downloading".into(),
            progress_pct: 1,
            downloaded_bytes: 0,
            total_bytes: expected_size,
            message: Some("Скачивание обновления...".into()),
            downloaded_path: None,
        });

        let parsed_url = validate_asset_url(asset_url).map_err(|msg| {
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            msg
        })?;

        let dl_client = Client::builder()
            .user_agent(format!("Akari/{CURRENT_VERSION}"))
            .connect_timeout(std::time::Duration::from_secs(12))
            .read_timeout(std::time::Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 10 {
                    return attempt.error("Слишком много перенаправлений при загрузке обновления");
                }
                match validate_asset_url(attempt.url().as_str()) {
                    Ok(_) => attempt.follow(),
                    Err(reason) => attempt.error(reason),
                }
            }))
            .build()
            .map_err(|e| {
                let msg = format!("Не удалось инициализировать загрузчик обновлений: {e}");
                self.set_progress(UpdateProgress {
                    state: "error".into(),
                    message: Some(msg.clone()),
                    ..Default::default()
                });
                msg
            })?;

        let is_gh_api_asset = parsed_url
            .host_str()
            .is_some_and(|h| h.eq_ignore_ascii_case("api.github.com"));
        let mut use_token = !cfg.token.is_empty() && is_gh_api_asset;

        let resp = loop {
            let mut req = dl_client
                .get(parsed_url.clone())
                .header(USER_AGENT, format!("Akari/{CURRENT_VERSION}"));
            if use_token {
                req = req
                    .header(AUTHORIZATION, format!("Bearer {}", cfg.token))
                    .header(ACCEPT, "application/octet-stream");
            }
            let r = req.send().await.map_err(|e| {
                let msg = format!("Ошибка загрузки обновления: {e}");
                self.set_progress(UpdateProgress {
                    state: "error".into(),
                    message: Some(msg.clone()),
                    ..Default::default()
                });
                msg
            })?;
            if use_token && (r.status().as_u16() == 401 || r.status().as_u16() == 403) {
                use_token = false;
                continue;
            }
            break r;
        };

        if !resp.status().is_success() {
            let msg = format!(
                "Сервер вернул HTTP {} при скачивании обновления",
                resp.status().as_u16()
            );
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }

        let total = resp.content_length().unwrap_or(expected_size);
        let mut file = tokio::fs::File::create(&part_path).await.map_err(|e| {
            let msg = format!("Не удалось создать файл обновления: {e}");
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            msg
        })?;

        let mut downloaded: u64 = 0;
        let mut last_pct: u8 = 1;
        let mut magic = [0u8; 4];
        let mut magic_len = 0usize;

        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| {
                let _ = std::fs::remove_file(&part_path);
                let msg = format!("Соединение прервано: {e}");
                self.set_progress(UpdateProgress {
                    state: "error".into(),
                    message: Some(msg.clone()),
                    ..Default::default()
                });
                msg
            })?;
            if magic_len < 4 {
                let take = (4 - magic_len).min(bytes.len());
                magic[magic_len..magic_len + take].copy_from_slice(&bytes[..take]);
                magic_len += take;
            }
            if let Err(e) = file.write_all(&bytes).await {
                drop(file);
                let _ = std::fs::remove_file(&part_path);
                let msg = format!("Ошибка записи на диск: {e}");
                self.set_progress(UpdateProgress {
                    state: "error".into(),
                    message: Some(msg.clone()),
                    ..Default::default()
                });
                return Err(msg);
            }
            downloaded += bytes.len() as u64;
            let pct = if total > 0 {
                ((downloaded as f64 / total as f64) * 98.0).clamp(1.0, 99.0) as u8
            } else {
                50
            };
            if pct >= last_pct + 2 || (total > 0 && downloaded >= total) {
                last_pct = pct;
                self.set_progress(UpdateProgress {
                    state: "downloading".into(),
                    progress_pct: pct,
                    downloaded_bytes: downloaded,
                    total_bytes: total,
                    message: Some(format!(
                        "Скачано {:.1} МБ{}",
                        downloaded as f64 / 1_048_576.0,
                        if total > 0 {
                            format!(" / {:.1} МБ", total as f64 / 1_048_576.0)
                        } else {
                            String::new()
                        }
                    )),
                    downloaded_path: None,
                });
            }
        }
        if let Err(e) = file.flush().await {
            drop(file);
            let _ = std::fs::remove_file(&part_path);
            let msg = format!("Ошибка сохранения файла обновления: {e}");
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }
        drop(file);

        // Integrity verification: enforce exact expected size when known, plus magic header & min size!
        if expected_size > 0 && downloaded != expected_size {
            let _ = std::fs::remove_file(&part_path);
            let msg = format!(
                "Размер скачанного обновления не совпадает (получено {} байт, ожидалось {} байт). Повторите попытку.",
                downloaded, expected_size
            );
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }
        if let Err(reason) = validate_downloaded_binary(platform, &magic[..magic_len], downloaded) {
            let _ = std::fs::remove_file(&part_path);
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(reason.clone()),
                ..Default::default()
            });
            return Err(reason);
        }

        let _ = std::fs::remove_file(&target_path);
        if let Err(e) = std::fs::rename(&part_path, &target_path) {
            let _ = std::fs::remove_file(&part_path);
            let msg = format!("Не удалось финализировать файл обновления: {e}");
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }

        let path_str = target_path.to_string_lossy().into_owned();
        info!("Update downloaded & verified: {path_str} ({downloaded} bytes)");

        self.apply_platform_update(&target_path, platform, downloaded)
    }

    fn apply_platform_update(
        &self,
        downloaded_path: &Path,
        platform: &str,
        size: u64,
    ) -> Result<UpdateDownloadResult, String> {
        let path_str = downloaded_path.to_string_lossy().into_owned();

        #[cfg(target_os = "android")]
        {
            self.set_progress(UpdateProgress {
                state: "ready".into(),
                progress_pct: 100,
                downloaded_bytes: size,
                total_bytes: size,
                message: Some("APK проверен — открываю установщик Android...".into()),
                downloaded_path: Some(path_str.clone()),
            });
            return Ok(UpdateDownloadResult {
                path: path_str,
                platform: platform.into(),
                action: "android_install".into(),
                message: "APK скачан и проверен. Нажмите «Установить» — все ваши серии, списки и настройки сохранятся.".into(),
            });
        }

        #[cfg(target_os = "windows")]
        {
            // Antivirus-clean true in-place binary replacement (zero .bat/.cmd scripts!):
            // Windows permits renaming a currently running .exe, then copying the new .exe in its place.
            if let Ok(cur_exe) = std::env::current_exe() {
                let old_exe = cur_exe.with_extension("old.exe");
                let _ = std::fs::remove_file(&old_exe);
                if std::fs::rename(&cur_exe, &old_exe).is_ok() {
                    if std::fs::copy(downloaded_path, &cur_exe).is_ok() {
                        let cur_str = cur_exe.to_string_lossy().into_owned();
                        self.set_progress(UpdateProgress {
                            state: "ready".into(),
                            progress_pct: 100,
                            downloaded_bytes: size,
                            total_bytes: size,
                            message: Some("Обновление установлено — нажмите «Перезапустить Akari»!".into()),
                            downloaded_path: Some(cur_str.clone()),
                        });
                        return Ok(UpdateDownloadResult {
                            path: cur_str,
                            platform: platform.into(),
                            action: "windows_replaced".into(),
                            message: "Новая версия установлена поверх текущей (чисто, без скриптов). Нажмите «Перезапустить Akari» — вся история и настройки сохранятся.".into(),
                        });
                    } else {
                        // Rollback if copy failed (e.g. disk full or AV lock)
                        let _ = std::fs::rename(&old_exe, &cur_exe);
                    }
                }
            }

            // Fallback when running from write-protected Program Files folder
            let _ = std::process::Command::new("explorer")
                .arg(format!("/select,{}", downloaded_path.to_string_lossy()))
                .spawn();
            self.set_progress(UpdateProgress {
                state: "ready".into(),
                progress_pct: 100,
                downloaded_bytes: size,
                total_bytes: size,
                message: Some(format!("Файл обновления открыт в проводнике: {path_str}")),
                downloaded_path: Some(path_str.clone()),
            });
            return Ok(UpdateDownloadResult {
                path: path_str,
                platform: platform.into(),
                action: "windows_swap".into(),
                message: "Новая версия скачана и выделена в проводнике (папка приложения защищена от записи). Запустите скачанный файл — все данные сохранятся.".into(),
            });
        }

        #[cfg(not(any(target_os = "android", target_os = "windows")))]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(mut perms) = std::fs::metadata(downloaded_path).map(|m| m.permissions()) {
                perms.set_mode(0o755);
                let _ = std::fs::set_permissions(downloaded_path, perms);
            }
            if let Ok(cur_exe) = std::env::current_exe() {
                let staged = cur_exe.with_extension("new");
                if std::fs::copy(downloaded_path, &staged).is_ok() {
                    if let Ok(mut perms) = std::fs::metadata(&staged).map(|m| m.permissions()) {
                        perms.set_mode(0o755);
                        let _ = std::fs::set_permissions(&staged, perms);
                    }
                    if std::fs::rename(&staged, &cur_exe).is_ok() {
                        let cur_str = cur_exe.to_string_lossy().into_owned();
                        self.set_progress(UpdateProgress {
                            state: "ready".into(),
                            progress_pct: 100,
                            downloaded_bytes: size,
                            total_bytes: size,
                            message: Some("Обновление установлено — перезапустите Akari!".into()),
                            downloaded_path: Some(cur_str.clone()),
                        });
                        return Ok(UpdateDownloadResult {
                            path: cur_str,
                            platform: platform.into(),
                            action: "linux_replaced".into(),
                            message: "Новая версия установлена поверх текущей. Нажмите «Перезапустить Akari» — все серии, списки и настройки сохранятся.".into(),
                        });
                    } else {
                        let _ = std::fs::remove_file(&staged);
                        warn!("Could not replace running Linux binary in-place");
                    }
                } else {
                    let _ = std::fs::remove_file(&staged);
                }
            }
            self.set_progress(UpdateProgress {
                state: "ready".into(),
                progress_pct: 100,
                downloaded_bytes: size,
                total_bytes: size,
                message: Some(format!("Файл сохранён: {path_str}")),
                downloaded_path: Some(path_str.clone()),
            });
            Ok(UpdateDownloadResult {
                path: path_str.clone(),
                platform: platform.into(),
                action: "saved".into(),
                message: format!("Обновление скачано: {path_str}"),
            })
        }
    }
}

pub fn default_asset_name_for_platform(platform: &str) -> &'static str {
    match platform {
        "android" => "Akari-Android.apk",
        "windows" => "Akari-Windows-x64.exe",
        _ => "akari-linux-x86_64",
    }
}

pub fn extract_tag_from_redirect_url(url: &str) -> Option<String> {
    let idx = url.find("/releases/tag/")?;
    let tag = &url[idx + "/releases/tag/".len()..];
    let clean = tag.split(['?', '#', '/']).next()?.trim();
    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

pub fn validate_downloaded_binary(platform: &str, magic: &[u8], size: u64) -> Result<(), String> {
    if size < 1_000_000 {
        return Err(format!(
            "Файл обновления слишком маленький ({} КБ) — возможно, загрузка прервалась. Повторите попытку.",
            size / 1024
        ));
    }
    match platform {
        "android" => {
            if magic.len() < 4 || magic != [0x50, 0x4B, 0x03, 0x04] {
                return Err("Скачанный APK повреждён (неверный заголовок архива).".into());
            }
        }
        "windows" => {
            if magic.len() < 2 || magic[0] != b'M' || magic[1] != b'Z' {
                return Err("Скачанный Windows-файл повреждён (неверный PE-заголовок).".into());
            }
        }
        _ => {
            if magic.len() < 4 || magic != [0x7F, b'E', b'L', b'F'] {
                return Err("Скачанный Linux-бинарник повреждён (неверный ELF-заголовок).".into());
            }
        }
    }
    Ok(())
}

fn normalize_repo(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    let trimmed = trimmed.strip_suffix(".git").unwrap_or(trimmed);
    if let Some(rest) = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("http://github.com/"))
        .or_else(|| trimmed.strip_prefix("github.com/"))
    {
        return rest.to_string();
    }
    trimmed.to_string()
}

pub fn normalize_version(tag: &str) -> String {
    tag.trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+'])
        .next()
        .unwrap_or("0.0.0")
        .to_string()
}

pub fn is_version_newer(candidate: &str, current: &str) -> bool {
    let parse = |s: &str| -> Vec<u64> {
        normalize_version(s)
            .split('.')
            .map(|p| p.parse::<u64>().unwrap_or(0))
            .collect()
    };
    let a = parse(candidate);
    let b = parse(current);
    let max_len = a.len().max(b.len());
    for i in 0..max_len {
        let av = *a.get(i).unwrap_or(&0);
        let bv = *b.get(i).unwrap_or(&0);
        if av != bv {
            return av > bv;
        }
    }
    false
}

fn pick_platform_asset<'a>(assets: &'a [GhAsset], platform: &str) -> Option<&'a GhAsset> {
    match platform {
        "android" => assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".apk")),
        "windows" => assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".exe")),
        _ => assets
            .iter()
            .find(|a| {
                let n = a.name.to_lowercase();
                n.contains("linux") && !n.ends_with(".apk") && !n.ends_with(".exe")
            })
            .or_else(|| {
                assets.iter().find(|a| {
                    let n = a.name.to_lowercase();
                    n.ends_with(".appimage") || n == "akari"
                })
            }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions_correctly() {
        assert!(is_version_newer("5.2.0", "5.1.1"));
        assert!(is_version_newer("v4.10.0", "4.9.9"));
        assert!(is_version_newer("5.0.0", "4.9.9"));
        assert!(!is_version_newer("5.2.0", "5.2.0"));
        assert!(!is_version_newer("5.1.1", "5.2.0"));
    }

    #[test]
    fn parses_github_redirect_tag() {
        assert_eq!(
            extract_tag_from_redirect_url("https://github.com/gandonio1234/akari/releases/tag/v5.2.0"),
            Some("v5.2.0".into())
        );
        assert_eq!(
            extract_tag_from_redirect_url("https://github.com/gandonio1234/akari/releases"),
            None
        );
    }

    #[test]
    fn validates_magic_headers_per_platform() {
        assert!(validate_downloaded_binary("android", &[0x50, 0x4B, 0x03, 0x04], 15_000_000).is_ok());
        assert!(validate_downloaded_binary("android", b"<htm", 15_000_000).is_err());
        assert!(validate_downloaded_binary("windows", &[b'M', b'Z', 0x90, 0x00], 15_000_000).is_ok());
        assert!(validate_downloaded_binary("windows", b"<!DO", 15_000_000).is_err());
        assert!(validate_downloaded_binary("linux", &[0x7F, b'E', b'L', b'F'], 15_000_000).is_ok());
        assert!(validate_downloaded_binary("linux", &[0x7F, b'E', b'L', b'F'], 50_000).is_err());
    }

    #[test]
    fn normalizes_github_repo_urls() {
        assert_eq!(normalize_repo("gandonio1234/akari"), "gandonio1234/akari");
        assert_eq!(
            normalize_repo("https://github.com/gandonio1234/akari.git"),
            "gandonio1234/akari"
        );
        assert_eq!(normalize_repo("owner/my-project"), "owner/my-project");
    }

    #[test]
    fn validates_github_repo_strictly() {
        assert!(is_valid_github_repo("gandonio1234/akari"));
        assert!(is_valid_github_repo("my_org/app-v1.2"));
        assert!(!is_valid_github_repo(""));
        assert!(!is_valid_github_repo("owner/"));
        assert!(!is_valid_github_repo("owner/repo/extra"));
        assert!(!is_valid_github_repo("owner/.."));
        assert!(!is_valid_github_repo("owner/repo?foo=bar"));
        assert!(!is_valid_github_repo("owner/repo name"));
    }

    #[test]
    fn enforces_https_and_host_allowlist_for_assets() {
        assert!(validate_asset_url(
            "https://github.com/gandonio1234/akari/releases/download/v5.2.3/Akari-Android.apk"
        )
        .is_ok());
        assert!(validate_asset_url("https://api.github.com/repos/gandonio1234/akari/releases/assets/1").is_ok());
        assert!(validate_asset_url("https://akari-anime-cloud.web.app/releases/Akari.apk").is_ok());
        assert!(validate_asset_url("https://objects.githubusercontent.com/file").is_ok());
        assert!(validate_asset_url("https://release-assets.githubusercontent.com/file").is_ok());
        // Must reject HTTP, spoofed substring hosts, and userinfo
        assert!(validate_asset_url("http://github.com/gandonio1234/akari/releases/download/v1/a.apk").is_err());
        assert!(validate_asset_url("https://evil.example/api.github.com/payload.exe").is_err());
        assert!(validate_asset_url("https://github.com.evil.example/payload.exe").is_err());
        assert!(validate_asset_url("https://user:pass@github.com/gandonio1234/akari").is_err());
    }

    #[test]
    fn picks_matching_asset_per_platform() {
        let assets = vec![
            GhAsset {
                name: "Akari-Android.apk".into(),
                url: "api/apk".into(),
                browser_download_url: "dl/apk".into(),
                size: 19_000_000,
            },
            GhAsset {
                name: "Akari-Windows-x64.exe".into(),
                url: "api/exe".into(),
                browser_download_url: "dl/exe".into(),
                size: 18_000_000,
            },
            GhAsset {
                name: "akari-linux-x86_64".into(),
                url: "api/lin".into(),
                browser_download_url: "dl/lin".into(),
                size: 15_000_000,
            },
        ];
        assert_eq!(
            pick_platform_asset(&assets, "android").map(|a| a.name.as_str()),
            Some("Akari-Android.apk")
        );
        assert_eq!(
            pick_platform_asset(&assets, "windows").map(|a| a.name.as_str()),
            Some("Akari-Windows-x64.exe")
        );
        assert_eq!(
            pick_platform_asset(&assets, "linux").map(|a| a.name.as_str()),
            Some("akari-linux-x86_64")
        );
    }
}
