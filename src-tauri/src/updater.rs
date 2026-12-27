use futures_util::StreamExt;
use reqwest::header::{ACCEPT, AUTHORIZATION, USER_AGENT};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use tokio::io::AsyncWriteExt;
use tracing::info;
#[cfg(not(any(target_os = "android", target_os = "windows")))]
use tracing::warn;

pub const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_GITHUB_REPO: &str = "gandonio1234/akari";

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
    pub action: String, // "android_install" | "windows_swap" | "linux_replaced" | "saved"
    pub message: String,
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

impl UpdaterService {
    pub fn new(http: Client, data_dir: &Path, cache_dir: &Path) -> Self {
        let config_path = data_dir.join("updater.json");
        let update_dir = cache_dir.join("updates");
        let _ = std::fs::create_dir_all(&update_dir);

        let loaded = std::fs::read_to_string(&config_path)
            .ok()
            .and_then(|s| serde_json::from_str::<UpdaterConfig>(&s).ok())
            .filter(|c| !c.repo.trim().is_empty())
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
        if clean_repo.is_empty() || !clean_repo.contains('/') {
            return Err("Укажите репозиторий в формате owner/repo (например: gandonio1234/akari)".into());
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

    pub async fn check_for_update(&self) -> Result<UpdateInfo, String> {
        let cfg = self.get_config();
        let platform = Self::current_platform();
        self.set_progress(UpdateProgress {
            state: "checking".into(),
            message: Some("Проверка обновлений...".into()),
            ..Default::default()
        });

        let api_url = format!("https://api.github.com/repos/{}/releases/latest", cfg.repo);
        let mut req = self
            .http
            .get(&api_url)
            .header(USER_AGENT, format!("Akari/{CURRENT_VERSION}"))
            .header(ACCEPT, "application/vnd.github+json");
        if !cfg.token.is_empty() {
            req = req.header(AUTHORIZATION, format!("Bearer {}", cfg.token));
        }

        let resp = req
            .send()
            .await
            .map_err(|e| {
                let msg = format!("Нет связи с GitHub: {e}");
                self.set_progress(UpdateProgress {
                    state: "error".into(),
                    message: Some(msg.clone()),
                    ..Default::default()
                });
                msg
            })?;

        let status = resp.status();
        if status.as_u16() == 404 {
            let msg = if cfg.token.is_empty() {
                format!(
                    "Репозиторий {} пока не найден или закрытый (для приватного репозитория укажите read-only токен в настройках обновлений).",
                    cfg.repo
                )
            } else {
                format!("В репозитории {} пока нет опубликованных релизов.", cfg.repo)
            };
            self.set_progress(UpdateProgress {
                state: "idle".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }
        if status.as_u16() == 401 || status.as_u16() == 403 {
            let msg = "Доступ к GitHub отклонён (проверьте токен доступа для приватного репозитория или лимит запросов).".to_string();
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }
        if !status.is_success() {
            let msg = format!("GitHub вернул HTTP {}", status.as_u16());
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }

        let release: GhRelease = resp.json().await.map_err(|e| format!("Ошибка ответа GitHub: {e}"))?;
        let latest = normalize_version(&release.tag_name);
        let has_update = is_version_newer(&latest, CURRENT_VERSION);

        let asset = pick_platform_asset(&release.assets, platform);
        let (asset_name, asset_url, asset_size) = match asset {
            Some(a) => {
                // For private repos with token, GitHub requires downloading via API `url` + Accept: application/octet-stream
                let url = if !cfg.token.is_empty() {
                    a.url.clone()
                } else {
                    a.browser_download_url.clone()
                };
                (Some(a.name.clone()), Some(url), a.size)
            }
            None => (None, None, 0),
        };

        self.set_progress(UpdateProgress {
            state: "idle".into(),
            message: Some(if has_update {
                format!("Доступна версия v{latest}")
            } else {
                "У вас установлена последняя версия".into()
            }),
            ..Default::default()
        });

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
            repo: cfg.repo,
            html_url: release.html_url,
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
            match platform {
                "android" => "Akari-update.apk".to_string(),
                "windows" => "Akari-update.exe".to_string(),
                _ => "akari-update".to_string(),
            }
        } else {
            safe_name
        };

        let target_path = self.update_dir.join(&file_name);

        self.set_progress(UpdateProgress {
            state: "downloading".into(),
            progress_pct: 1,
            downloaded_bytes: 0,
            total_bytes: expected_size,
            message: Some("Скачивание обновления...".into()),
            downloaded_path: None,
        });

        // Use a client without short 18s total timeout for 20 MB binary downloads
        let dl_client = Client::builder()
            .user_agent(format!("Akari/{CURRENT_VERSION}"))
            .connect_timeout(std::time::Duration::from_secs(10))
            .read_timeout(std::time::Duration::from_secs(60))
            .build()
            .unwrap_or_else(|_| self.http.clone());

        let mut req = dl_client
            .get(asset_url)
            .header(USER_AGENT, format!("Akari/{CURRENT_VERSION}"));
        if !cfg.token.is_empty() {
            req = req
                .header(AUTHORIZATION, format!("Bearer {}", cfg.token))
                .header(ACCEPT, "application/octet-stream");
        }

        let resp = req.send().await.map_err(|e| {
            let msg = format!("Ошибка загрузки обновления: {e}");
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            msg
        })?;

        if !resp.status().is_success() {
            let msg = format!("Сервер вернул HTTP {} при скачивании обновления", resp.status().as_u16());
            self.set_progress(UpdateProgress {
                state: "error".into(),
                message: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }

        let total = resp.content_length().unwrap_or(expected_size);
        let mut file = tokio::fs::File::create(&target_path)
            .await
            .map_err(|e| format!("Не удалось создать файл обновления: {e}"))?;

        let mut downloaded: u64 = 0;
        let mut last_pct: u8 = 1;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| {
                let msg = format!("Соединение прервано: {e}");
                self.set_progress(UpdateProgress {
                    state: "error".into(),
                    message: Some(msg.clone()),
                    ..Default::default()
                });
                msg
            })?;
            file.write_all(&bytes)
                .await
                .map_err(|e| format!("Ошибка записи на диск: {e}"))?;
            downloaded += bytes.len() as u64;
            let pct = if total > 0 {
                ((downloaded as f64 / total as f64) * 98.0).clamp(1.0, 99.0) as u8
            } else {
                50
            };
            if pct >= last_pct + 2 || downloaded == total {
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
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);

        let path_str = target_path.to_string_lossy().into_owned();
        info!("Update downloaded: {path_str} ({downloaded} bytes)");

        let result = self.apply_platform_update(&target_path, platform, downloaded)?;
        Ok(result)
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
                message: Some("APK скачан — открываю установщик Android...".into()),
                downloaded_path: Some(path_str.clone()),
            });
            return Ok(UpdateDownloadResult {
                path: path_str,
                platform: platform.into(),
                action: "android_install".into(),
                message: "APK скачан. Подтвердите установку поверх текущей версии — все ваши серии, настройки и история сохранятся.".into(),
            });
        }

        #[cfg(target_os = "windows")]
        {
            if let Ok(cur_exe) = std::env::current_exe() {
                let staged = cur_exe.with_extension("exe.new");
                if std::fs::copy(downloaded_path, &staged).is_ok() {
                    let bat_path = self.update_dir.join("akari_apply_update.cmd");
                    let pid = std::process::id();
                    let cur_s = cur_exe.to_string_lossy();
                    let staged_s = staged.to_string_lossy();
                    let bat = format!(
                        "@echo off\r\n\
                         chcp 65001 >nul\r\n\
                         timeout /t 2 /nobreak >nul\r\n\
                         :waitloop\r\n\
                         tasklist /FI \"PID eq {pid}\" 2>NUL | find \"{pid}\" >NUL\r\n\
                         if not errorlevel 1 (\r\n\
                           timeout /t 1 /nobreak >nul\r\n\
                           goto waitloop\r\n\
                         )\r\n\
                         move /Y \"{cur_s}\" \"{cur_s}.bak\" >nul 2>&1\r\n\
                         move /Y \"{staged_s}\" \"{cur_s}\" >nul 2>&1\r\n\
                         start \"\" \"{cur_s}\"\r\n\
                         del \"%~f0\" >nul 2>&1\r\n"
                    );
                    if std::fs::write(&bat_path, bat).is_ok() {
                        let _ = std::process::Command::new("cmd")
                            .args(["/C", "start", "/MIN", "", &bat_path.to_string_lossy()])
                            .spawn();
                        self.set_progress(UpdateProgress {
                            state: "ready".into(),
                            progress_pct: 100,
                            downloaded_bytes: size,
                            total_bytes: size,
                            message: Some("Обновление готово — закройте Akari для автоустановки и перезапуска.".into()),
                            downloaded_path: Some(path_str.clone()),
                        });
                        return Ok(UpdateDownloadResult {
                            path: path_str,
                            platform: platform.into(),
                            action: "windows_swap".into(),
                            message: "Обновление скачано. Приложение обновится и перезапустится автоматически. Все данные сохранятся.".into(),
                        });
                    }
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
            return Ok(UpdateDownloadResult {
                path: path_str.clone(),
                platform: platform.into(),
                action: "saved".into(),
                message: format!("Обновление сохранено: {path_str}"),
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
                        self.set_progress(UpdateProgress {
                            state: "ready".into(),
                            progress_pct: 100,
                            downloaded_bytes: size,
                            total_bytes: size,
                            message: Some("Обновление установлено — перезапустите Akari!".into()),
                            downloaded_path: Some(cur_exe.to_string_lossy().into_owned()),
                        });
                        return Ok(UpdateDownloadResult {
                            path: cur_exe.to_string_lossy().into_owned(),
                            platform: platform.into(),
                            action: "linux_replaced".into(),
                            message: "Новая версия установлена поверх текущей. Нажмите «Перезапустить», все ваши серии и история сохранятся.".into(),
                        });
                    } else {
                        warn!("Could not replace running Linux binary in-place");
                    }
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

fn normalize_repo(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_end_matches('/')
        .trim_end_matches(".git");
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
        assert!(is_version_newer("4.6.0", "4.5.0"));
        assert!(is_version_newer("v4.10.0", "4.9.9"));
        assert!(is_version_newer("5.0.0", "4.9.9"));
        assert!(!is_version_newer("4.5.0", "4.5.0"));
        assert!(!is_version_newer("4.4.9", "4.5.0"));
    }

    #[test]
    fn normalizes_github_repo_urls() {
        assert_eq!(normalize_repo("gandonio1234/akari"), "gandonio1234/akari");
        assert_eq!(
            normalize_repo("https://github.com/gandonio1234/akari.git"),
            "gandonio1234/akari"
        );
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
