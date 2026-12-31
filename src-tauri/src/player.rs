use crate::models::{PlayerKind, PlayerLaunchResult, StreamKind, StreamResult};
use crate::proxy::{
    build_abr_master_proxy_url, build_stream_proxy_url, build_subtitle_proxy_url,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

#[derive(Debug, Error)]
pub enum PlayerError {
    #[error("Плеер '{0}' не найден в системе. Установите его и добавьте в PATH.")]
    BinaryNotFound(String),
    #[error("Не удалось запустить плеер: {0}")]
    SpawnFailed(String),
    #[error("Видеопоток недоступен: {0}")]
    StreamUnreachable(String),
    #[error("IPC-сессия mpv не активна")]
    NoActiveSession,
    #[error("Ошибка IPC-команды mpv: {0}")]
    IpcFailed(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum MpvCommand {
    TogglePause,
    Seek { seconds: f64 },
    SetVolume { level: f64 },
    Stop,
}

struct ActiveMpvSession {
    child: Child,
    ipc_endpoint: String,
}

pub struct PlayerManager {
    proxy_port: u16,
    mpv_session: Mutex<Option<ActiveMpvSession>>,
}

impl PlayerManager {
    pub fn new(proxy_port: u16) -> Self {
        Self {
            proxy_port,
            mpv_session: Mutex::new(None),
        }
    }

    pub async fn launch(
        &self,
        player: PlayerKind,
        mut stream: StreamResult,
    ) -> Result<PlayerLaunchResult, PlayerError> {
        if stream.stream_kind == StreamKind::EmbedIframe {
            // Embed players always run cleanly inside Akari's built-in Cinema Player.
            return Ok(PlayerLaunchResult {
                mode: PlayerKind::WebView,
                launched: true,
                ipc_endpoint: None,
                stream,
                message: "Поток открыт во встроенном плеере Akari".into(),
            });
        }

        if !stream.is_local {
            if !stream.url.starts_with("https://") && !stream.url.starts_with("http://") {
                return Err(PlayerError::StreamUnreachable(
                    "Некорректный протокол URL потока".into(),
                ));
            }
            // Route direct remote streams through localhost CORS-free proxy immediately.
            // If multi-quality HLS variants exist (360p/480p/720p/1080p), synthesize a true
            // ABR Multivariant Master `.m3u8` so slow connections & skips stay instant!
            let referer = stream.headers.get("Referer").map(String::as_str);
            let is_hls = stream.mime_type.to_lowercase().contains("mpegurl")
                || stream.url.contains(".m3u8");
            if is_hls && stream.quality_urls.len() >= 2 {
                stream.proxy_url = Some(build_abr_master_proxy_url(
                    self.proxy_port,
                    &stream.quality_urls,
                    referer,
                ));
            } else {
                stream.proxy_url = Some(build_stream_proxy_url(self.proxy_port, &stream.url, referer));
            }
            for sub in &mut stream.subtitles {
                if sub.proxy_url.is_none()
                    && (sub.url.starts_with("https://") || sub.url.starts_with("http://"))
                {
                    sub.proxy_url = Some(build_subtitle_proxy_url(
                        self.proxy_port,
                        &sub.url,
                        referer,
                    ));
                }
            }
        }

        match player {
            PlayerKind::WebView => Ok(PlayerLaunchResult {
                mode: PlayerKind::WebView,
                launched: true,
                ipc_endpoint: None,
                stream,
                message: "Воспроизведение во встроенном плеере Akari".into(),
            }),
            PlayerKind::MpvEmbeddedIpc => self.launch_mpv_ipc(stream).await,
            PlayerKind::MpvExternal => self.launch_mpv_external(stream).await,
            PlayerKind::VlcExternal => self.launch_vlc_external(stream).await,
        }
    }

    async fn launch_mpv_ipc(&self, stream: StreamResult) -> Result<PlayerLaunchResult, PlayerError> {
        {
            let mut guard = self.mpv_session.lock().await;
            if let Some(mut prev) = guard.take() {
                let _ = prev.child.kill().await;
                #[cfg(unix)]
                let _ = std::fs::remove_file(&prev.ipc_endpoint);
            }
        }

        let mpv_bin = resolve_binary("mpv", &mpv_fallback_paths())
            .ok_or_else(|| PlayerError::BinaryNotFound("mpv".into()))?;
        let endpoint = make_ipc_endpoint();

        let mut cmd = Command::new(&mpv_bin);
        cmd.arg(format!("--input-ipc-server={endpoint}"))
            .arg("--force-window=yes")
            .arg("--keep-open=yes")
            .arg("--hwdec=auto-safe")
            .arg(format!("--force-media-title={}", stream.title));

        if let Some(header_arg) = format_mpv_headers(&stream) {
            cmd.arg(format!("--http-header-fields={header_arg}"));
        }
        for sub in stream.subtitles.iter().take(6) {
            let sub_src = sub.proxy_url.as_deref().unwrap_or(&sub.url);
            cmd.arg(format!("--sub-file={sub_src}"));
        }

        let child = cmd
            .arg(&stream.url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| PlayerError::SpawnFailed(e.to_string()))?;

        *self.mpv_session.lock().await = Some(ActiveMpvSession {
            child,
            ipc_endpoint: endpoint.clone(),
        });

        Ok(PlayerLaunchResult {
            mode: PlayerKind::MpvEmbeddedIpc,
            launched: true,
            ipc_endpoint: Some(endpoint),
            stream,
            message: "Запущен mpv с управлением через IPC-сокет".into(),
        })
    }

    async fn launch_mpv_external(
        &self,
        stream: StreamResult,
    ) -> Result<PlayerLaunchResult, PlayerError> {
        let mpv_bin = resolve_binary("mpv", &mpv_fallback_paths())
            .ok_or_else(|| PlayerError::BinaryNotFound("mpv".into()))?;

        let mut cmd = Command::new(&mpv_bin);
        cmd.arg("--hwdec=auto-safe")
            .arg(format!("--force-media-title={}", stream.title));

        if let Some(header_arg) = format_mpv_headers(&stream) {
            cmd.arg(format!("--http-header-fields={header_arg}"));
        }
        for sub in stream.subtitles.iter().take(6) {
            let sub_src = sub.proxy_url.as_deref().unwrap_or(&sub.url);
            cmd.arg(format!("--sub-file={sub_src}"));
        }

        cmd.arg(&stream.url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| PlayerError::SpawnFailed(e.to_string()))?;

        Ok(PlayerLaunchResult {
            mode: PlayerKind::MpvExternal,
            launched: true,
            ipc_endpoint: None,
            stream,
            message: "Поток открыт во внешнем mpv".into(),
        })
    }

    async fn launch_vlc_external(
        &self,
        stream: StreamResult,
    ) -> Result<PlayerLaunchResult, PlayerError> {
        let vlc_bin = resolve_binary("vlc", &vlc_fallback_paths())
            .ok_or_else(|| PlayerError::BinaryNotFound("vlc".into()))?;

        let mut cmd = Command::new(&vlc_bin);
        cmd.arg(format!("--meta-title={}", stream.title));
        if let Some(ua) = stream.headers.get("User-Agent") {
            cmd.arg(format!("--http-user-agent={ua}"));
        }
        if let Some(referer) = stream.headers.get("Referer") {
            cmd.arg(format!("--http-referrer={referer}"));
        }

        cmd.arg(&stream.url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| PlayerError::SpawnFailed(e.to_string()))?;

        Ok(PlayerLaunchResult {
            mode: PlayerKind::VlcExternal,
            launched: true,
            ipc_endpoint: None,
            stream,
            message: "Поток открыт в VLC".into(),
        })
    }

    pub async fn send_ipc_command(&self, command: MpvCommand) -> Result<String, PlayerError> {
        let endpoint = {
            let guard = self.mpv_session.lock().await;
            guard
                .as_ref()
                .map(|s| s.ipc_endpoint.clone())
                .ok_or(PlayerError::NoActiveSession)?
        };

        let payload = match command {
            MpvCommand::TogglePause => json!({ "command": ["cycle", "pause"] }),
            MpvCommand::Seek { seconds } => json!({ "command": ["seek", seconds, "relative"] }),
            MpvCommand::SetVolume { level } => {
                json!({ "command": ["set_property", "volume", level.clamp(0.0, 150.0)] })
            }
            MpvCommand::Stop => json!({ "command": ["quit"] }),
        };

        let line = format!("{payload}\n");
        let reply = send_raw_ipc(&endpoint, &line).await?;

        if matches!(command, MpvCommand::Stop) {
            let mut guard = self.mpv_session.lock().await;
            if let Some(mut s) = guard.take() {
                let _ = s.child.kill().await;
                #[cfg(unix)]
                let _ = std::fs::remove_file(&s.ipc_endpoint);
            }
        }

        Ok(reply)
    }
}

#[cfg(unix)]
async fn send_raw_ipc(endpoint: &str, line: &str) -> Result<String, PlayerError> {
    use tokio::net::UnixStream;
    let stream = UnixStream::connect(endpoint)
        .await
        .map_err(|e| PlayerError::IpcFailed(e.to_string()))?;
    let (read_half, mut write_half) = stream.into_split();
    write_half
        .write_all(line.as_bytes())
        .await
        .map_err(|e| PlayerError::IpcFailed(e.to_string()))?;
    let mut reader = BufReader::new(read_half);
    let mut response = String::new();
    let _ = tokio::time::timeout(Duration::from_secs(2), reader.read_line(&mut response)).await;
    Ok(response.trim().to_string())
}

#[cfg(windows)]
async fn send_raw_ipc(endpoint: &str, line: &str) -> Result<String, PlayerError> {
    use tokio::net::windows::named_pipe::ClientOptions;
    let mut client = ClientOptions::new()
        .open(endpoint)
        .map_err(|e| PlayerError::IpcFailed(e.to_string()))?;
    client
        .write_all(line.as_bytes())
        .await
        .map_err(|e| PlayerError::IpcFailed(e.to_string()))?;
    let mut reader = BufReader::new(client);
    let mut response = String::new();
    let _ = tokio::time::timeout(Duration::from_secs(2), reader.read_line(&mut response)).await;
    Ok(response.trim().to_string())
}

fn make_ipc_endpoint() -> String {
    let pid = std::process::id();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    #[cfg(unix)]
    {
        std::env::temp_dir()
            .join(format!("akari-mpv-{pid}-{ts}.sock"))
            .to_string_lossy()
            .into_owned()
    }
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\akari-mpv-{pid}-{ts}")
    }
}

fn format_mpv_headers(stream: &StreamResult) -> Option<String> {
    if stream.headers.is_empty() {
        return None;
    }
    Some(
        stream
            .headers
            .iter()
            .map(|(k, v)| format!("{k}: {v}"))
            .collect::<Vec<_>>()
            .join(","),
    )
}

fn resolve_binary(name: &str, fallbacks: &[&str]) -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        let exe_name = if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.to_string()
        };
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for fb in fallbacks {
        let p = PathBuf::from(fb);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn mpv_fallback_paths() -> Vec<&'static str> {
    #[cfg(windows)]
    {
        vec![
            r"C:\Program Files\mpv\mpv.exe",
            r"C:\ProgramData\chocolatey\bin\mpv.exe",
        ]
    }
    #[cfg(not(windows))]
    {
        vec!["/usr/bin/mpv", "/usr/local/bin/mpv"]
    }
}

fn vlc_fallback_paths() -> Vec<&'static str> {
    #[cfg(windows)]
    {
        vec![
            r"C:\Program Files\VideoLAN\VLC\vlc.exe",
            r"C:\Program Files (x86)\VideoLAN\VLC\vlc.exe",
        ]
    }
    #[cfg(not(windows))]
    {
        vec!["/usr/bin/vlc", "/usr/local/bin/vlc"]
    }
}
