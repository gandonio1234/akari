use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[cfg(not(target_os = "android"))]
use std::io::Read;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};
#[cfg(not(target_os = "android"))]
use tracing::warn;

static NONCE_COUNTER: AtomicU64 = AtomicU64::new(1);

#[cfg(not(target_os = "android"))]
const OP_HANDSHAKE: u32 = 0;
#[cfg(not(target_os = "android"))]
const OP_FRAME: u32 = 1;
#[cfg(not(target_os = "android"))]
const OP_CLOSE: u32 = 2;
#[cfg(not(target_os = "android"))]
const OP_PING: u32 = 3;
#[cfg(not(target_os = "android"))]
const OP_PONG: u32 = 4;

pub const DEFAULT_AVATAR_BASE: &str = "https://akari-anime-cloud.web.app/avatars";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordRpcConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// "auto" (tracks Akari anime/manga/rooms) | "custom" (fixed custom status studio)
    #[serde(default = "default_mode")]
    pub mode: String,
    /// Discord Application ID (17-20 digit snowflake from discord.com/developers/applications)
    #[serde(default)]
    pub client_id: String,
    /// Discord Activity Type: 0 = Playing, 2 = Listening, 3 = Watching
    #[serde(default = "default_activity_type")]
    pub activity_type: u8,
    #[serde(default = "default_details")]
    pub details: String,
    #[serde(default = "default_state")]
    pub state: String,
    #[serde(default = "default_large_image")]
    pub large_image: String,
    #[serde(default = "default_large_text")]
    pub large_text: String,
    #[serde(default = "default_small_image")]
    pub small_image: String,
    #[serde(default = "default_small_text")]
    pub small_text: String,
    #[serde(default = "default_true")]
    pub show_timer: bool,
    #[serde(default = "default_button_label")]
    pub button_label: String,
    #[serde(default = "default_button_url")]
    pub button_url: String,
}

fn default_true() -> bool {
    true
}
fn default_mode() -> String {
    "auto".into()
}
fn default_activity_type() -> u8 {
    3
}
fn default_details() -> String {
    "Смотрит аниме в Akari".into()
}
fn default_state() -> String {
    "В сети · Без рекламы".into()
}
fn default_large_image() -> String {
    format!("{DEFAULT_AVATAR_BASE}/anime-kaneki.jpg")
}
fn default_large_text() -> String {
    "Akari · Канеки Кен".into()
}
fn default_small_image() -> String {
    format!("{DEFAULT_AVATAR_BASE}/icon-kaneki.png")
}
fn default_small_text() -> String {
    format!("Akari v{}", env!("CARGO_PKG_VERSION"))
}
fn default_button_label() -> String {
    "Скачать Akari".into()
}
fn default_button_url() -> String {
    "https://github.com/gandonio1234/akari".into()
}

impl Default for DiscordRpcConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: default_mode(),
            client_id: String::new(),
            activity_type: default_activity_type(),
            details: default_details(),
            state: default_state(),
            large_image: default_large_image(),
            large_text: default_large_text(),
            small_image: default_small_image(),
            small_text: default_small_text(),
            show_timer: true,
            button_label: default_button_label(),
            button_url: default_button_url(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordPresenceInput {
    pub details: String,
    pub state: Option<String>,
    pub large_image: Option<String>,
    pub large_text: Option<String>,
    pub small_image: Option<String>,
    pub small_text: Option<String>,
    pub activity_type: Option<u8>,
    pub start_timestamp: Option<i64>,
    pub button_label: Option<String>,
    pub button_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiscordRpcStatus {
    pub supported: bool,
    pub enabled: bool,
    pub connected: bool,
    pub has_client_id: bool,
    pub socket_path: Option<String>,
    pub last_error: Option<String>,
    pub active_details: Option<String>,
    pub active_state: Option<String>,
    pub last_updated_at: i64,
}

#[cfg(all(unix, not(target_os = "android")))]
struct ActiveConn {
    stream: std::os::unix::net::UnixStream,
    client_id: String,
    socket_path: String,
}

#[cfg(windows)]
struct ActiveConn {
    stream: std::fs::File,
    client_id: String,
    socket_path: String,
}

#[cfg(target_os = "android")]
struct ActiveConn;

pub struct DiscordRpcService {
    config_path: PathBuf,
    config: RwLock<DiscordRpcConfig>,
    conn: Mutex<Option<ActiveConn>>,
    status: RwLock<DiscordRpcStatus>,
    session_start: i64,
}

impl DiscordRpcService {
    pub fn new(data_dir: &Path) -> Self {
        let config_path = data_dir.join("discord_rpc.json");
        let loaded = std::fs::read_to_string(&config_path)
            .ok()
            .and_then(|s| serde_json::from_str::<DiscordRpcConfig>(&s).ok())
            .unwrap_or_default();

        let supported = !cfg!(target_os = "android");
        let has_client_id = is_valid_client_id(&loaded.client_id);

        Self {
            config_path,
            config: RwLock::new(loaded.clone()),
            conn: Mutex::new(None),
            status: RwLock::new(DiscordRpcStatus {
                supported,
                enabled: loaded.enabled,
                connected: false,
                has_client_id,
                socket_path: None,
                last_error: None,
                active_details: None,
                active_state: None,
                last_updated_at: 0,
            }),
            session_start: now_epoch_secs(),
        }
    }

    pub fn get_config(&self) -> DiscordRpcConfig {
        self.config
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn get_status(&self) -> DiscordRpcStatus {
        self.status
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn save_config(&self, mut next: DiscordRpcConfig) -> Result<DiscordRpcConfig, String> {
        next.client_id = next
            .client_id
            .chars()
            .filter(|c| c.is_ascii_digit())
            .take(24)
            .collect();
        next.details = next.details.trim().chars().take(128).collect();
        next.state = next.state.trim().chars().take(128).collect();
        next.large_image = next.large_image.trim().chars().take(512).collect();
        if !next.large_image.is_empty() && !is_valid_asset_image(&next.large_image) {
            next.large_image.clear();
        }
        next.large_text = next.large_text.trim().chars().take(128).collect();
        next.small_image = next.small_image.trim().chars().take(512).collect();
        if !next.small_image.is_empty() && !is_valid_asset_image(&next.small_image) {
            next.small_image.clear();
        }
        next.small_text = next.small_text.trim().chars().take(128).collect();
        next.button_label = next.button_label.trim().chars().take(32).collect();
        next.button_url = next.button_url.trim().chars().take(512).collect();
        if !next.button_url.is_empty() && !is_valid_http_url(&next.button_url) {
            next.button_url.clear();
        }
        if next.mode != "custom" {
            next.mode = "auto".into();
        }
        if !matches!(next.activity_type, 0 | 2 | 3) {
            next.activity_type = 3;
        }

        if let Some(parent) = self.config_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let json = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
        std::fs::write(&self.config_path, json).map_err(|e| e.to_string())?;

        let prev_client_id = self.get_config().client_id;
        if let Ok(mut g) = self.config.write() {
            *g = next.clone();
        }

        // If client ID changed or RPC was disabled, reset live connection cleanly
        if !next.enabled || prev_client_id != next.client_id {
            self.disconnect_locked();
        }

        if !next.enabled {
            self.update_status(|st| {
                st.enabled = false;
                st.connected = false;
                st.has_client_id = is_valid_client_id(&next.client_id);
                st.last_error = None;
                st.active_details = None;
                st.active_state = None;
            });
            return Ok(next);
        }

        self.update_status(|st| {
            st.enabled = true;
            st.has_client_id = is_valid_client_id(&next.client_id);
            st.last_error = None;
        });

        Ok(next)
    }

    pub fn set_presence(&self, input: DiscordPresenceInput) -> DiscordRpcStatus {
        let cfg = self.get_config();
        if !cfg.enabled {
            return self.get_status();
        }
        let effective = if cfg.mode == "custom" {
            self.build_custom_payload(&cfg)
        } else {
            DiscordPresenceInput {
                details: input.details,
                state: input.state,
                large_image: input.large_image.or_else(|| {
                    (!cfg.large_image.is_empty()).then_some(cfg.large_image.clone())
                }),
                large_text: input.large_text.or_else(|| {
                    (!cfg.large_text.is_empty()).then_some(cfg.large_text.clone())
                }),
                small_image: input.small_image.or_else(|| {
                    (!cfg.small_image.is_empty()).then_some(cfg.small_image.clone())
                }),
                small_text: input.small_text.or_else(|| {
                    (!cfg.small_text.is_empty()).then_some(cfg.small_text.clone())
                }),
                activity_type: input.activity_type.or(Some(cfg.activity_type)),
                start_timestamp: if cfg.show_timer {
                    input.start_timestamp.or(Some(self.session_start))
                } else {
                    None
                },
                button_label: input.button_label.or_else(|| {
                    (!cfg.button_label.is_empty()).then_some(cfg.button_label.clone())
                }),
                button_url: input.button_url.or_else(|| {
                    (!cfg.button_url.is_empty()).then_some(cfg.button_url.clone())
                }),
            }
        };
        self.apply_presence(effective)
    }

    pub fn apply_custom_now(&self) -> DiscordRpcStatus {
        let cfg = self.get_config();
        if !cfg.enabled {
            return self.get_status();
        }
        let payload = self.build_custom_payload(&cfg);
        self.apply_presence(payload)
    }

    pub fn clear_presence(&self) -> DiscordRpcStatus {
        #[cfg(not(target_os = "android"))]
        {
            if let Ok(mut guard) = self.conn.lock() {
                if let Some(ref mut active) = *guard {
                    let frame = build_clear_activity_frame(std::process::id());
                    let _ = send_ipc_frame(&mut active.stream, OP_FRAME, &frame);
                }
            }
        }
        self.disconnect_locked();
        self.update_status(|st| {
            st.connected = false;
            st.active_details = None;
            st.active_state = None;
            st.last_error = None;
            st.last_updated_at = now_epoch_secs();
        });
        self.get_status()
    }

    fn build_custom_payload(&self, cfg: &DiscordRpcConfig) -> DiscordPresenceInput {
        DiscordPresenceInput {
            details: if cfg.details.is_empty() {
                "В сети · Akari".into()
            } else {
                cfg.details.clone()
            },
            state: (!cfg.state.is_empty()).then_some(cfg.state.clone()),
            large_image: (!cfg.large_image.is_empty()).then_some(cfg.large_image.clone()),
            large_text: (!cfg.large_text.is_empty()).then_some(cfg.large_text.clone()),
            small_image: (!cfg.small_image.is_empty()).then_some(cfg.small_image.clone()),
            small_text: (!cfg.small_text.is_empty()).then_some(cfg.small_text.clone()),
            activity_type: Some(cfg.activity_type),
            start_timestamp: if cfg.show_timer {
                Some(self.session_start)
            } else {
                None
            },
            button_label: (!cfg.button_label.is_empty()).then_some(cfg.button_label.clone()),
            button_url: (!cfg.button_url.is_empty()).then_some(cfg.button_url.clone()),
        }
    }

    fn apply_presence(&self, input: DiscordPresenceInput) -> DiscordRpcStatus {
        let cfg = self.get_config();
        let has_id = is_valid_client_id(&cfg.client_id);

        #[cfg(target_os = "android")]
        {
            let _ = input;
            self.update_status(|st| {
                st.supported = false;
                st.enabled = cfg.enabled;
                st.connected = false;
                st.has_client_id = has_id;
                st.last_error = Some(
                    "Discord Rich Presence доступен на ПК (Windows и Linux) — мобильный Discord не открывает локальный IPC-сокет.".into(),
                );
            });
            return self.get_status();
        }

        #[cfg(not(target_os = "android"))]
        {
            if !has_id {
                self.update_status(|st| {
                    st.supported = true;
                    st.enabled = cfg.enabled;
                    st.connected = false;
                    st.has_client_id = false;
                    st.last_error = Some(
                        "Укажите Application ID своего приложения Discord (создаётся за 15 секунд на discord.com/developers/applications).".into(),
                    );
                });
                return self.get_status();
            }

            let frame = build_set_activity_frame(std::process::id(), &input);
            let mut guard = match self.conn.lock() {
                Ok(g) => g,
                Err(_) => return self.get_status(),
            };

            // Try existing socket first; reconnect once ONLY on transport/disconnect errors
            let mut send_result: Result<String, String> = Err("not connected".into());
            let mut should_reconnect = true;
            if let Some(ref mut active) = *guard {
                if active.client_id == cfg.client_id {
                    match send_activity_frame(&mut active.stream, &frame) {
                        Ok(()) => {
                            send_result = Ok(active.socket_path.clone());
                            should_reconnect = false;
                        }
                        Err(IpcReadError::Logical(msg)) => {
                            warn!("Discord rejected SET_ACTIVITY: {msg}");
                            send_result = Err(msg);
                            should_reconnect = false;
                        }
                        Err(IpcReadError::ServerClose(msg)) => {
                            warn!("Discord closed IPC on SET_ACTIVITY: {msg}");
                            *guard = None;
                            send_result = Err(msg);
                            should_reconnect = false;
                        }
                        Err(IpcReadError::Timeout) => {
                            send_result = Ok(active.socket_path.clone());
                            should_reconnect = false;
                        }
                        Err(IpcReadError::Closed(_)) | Err(IpcReadError::Io(_)) => {
                            *guard = None;
                        }
                    }
                } else {
                    *guard = None;
                }
            }

            if should_reconnect {
                match connect_and_handshake(&cfg.client_id) {
                    Ok(mut fresh) => match send_activity_frame(&mut fresh.stream, &frame) {
                        Ok(()) | Err(IpcReadError::Timeout) => {
                            let sp = fresh.socket_path.clone();
                            *guard = Some(fresh);
                            send_result = Ok(sp);
                        }
                        Err(IpcReadError::Logical(msg)) => {
                            warn!("Discord SET_ACTIVITY rejected: {msg}");
                            *guard = Some(fresh);
                            send_result = Err(msg);
                        }
                        Err(e) => {
                            warn!("Discord SET_ACTIVITY failed: {e}");
                            send_result = Err(e.to_string());
                        }
                    },
                    Err(e) => {
                        send_result = Err(e);
                    }
                }
            }

            drop(guard);

            match send_result {
                Ok(socket_path) => {
                    self.update_status(|st| {
                        st.supported = true;
                        st.enabled = cfg.enabled;
                        st.connected = true;
                        st.has_client_id = true;
                        st.socket_path = Some(socket_path);
                        st.last_error = None;
                        st.active_details = Some(input.details.clone());
                        st.active_state = input.state.clone();
                        st.last_updated_at = now_epoch_secs();
                    });
                }
                Err(err) => {
                    self.update_status(|st| {
                        st.supported = true;
                        st.enabled = cfg.enabled;
                        st.connected = false;
                        st.has_client_id = true;
                        st.last_error = Some(err);
                        st.last_updated_at = now_epoch_secs();
                    });
                }
            }

            self.get_status()
        }
    }

    fn disconnect_locked(&self) {
        if let Ok(mut g) = self.conn.lock() {
            #[cfg(not(target_os = "android"))]
            if let Some(ref mut active) = *g {
                let _ = send_ipc_frame(&mut active.stream, OP_CLOSE, &json!({}));
            }
            *g = None;
        }
    }

    fn update_status<F: FnOnce(&mut DiscordRpcStatus)>(&self, f: F) {
        if let Ok(mut g) = self.status.write() {
            f(&mut g);
        }
    }
}

pub fn is_valid_client_id(id: &str) -> bool {
    let trimmed = id.trim();
    trimmed.len() >= 17 && trimmed.len() <= 22 && trimmed.chars().all(|c| c.is_ascii_digit())
}

pub fn is_valid_http_url(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 512 || s.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    reqwest::Url::parse(s)
        .ok()
        .is_some_and(|u| matches!(u.scheme(), "https" | "http") && u.host_str().is_some())
}

/// Accepts either a safe `https://` / `http://` image URL or a Discord Developer Portal asset key
/// with no whitespace, control characters, or arbitrary URI schemes.
pub fn is_valid_asset_image(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 512 || s.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    if s.contains(':') {
        is_valid_http_url(s)
    } else {
        true
    }
}

fn now_epoch_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn encode_ipc_packet(opcode: u32, payload: &Value) -> Result<Vec<u8>, String> {
    let body = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    let mut buf = Vec::with_capacity(8 + body.len());
    buf.extend_from_slice(&opcode.to_le_bytes());
    buf.extend_from_slice(&(body.len() as u32).to_le_bytes());
    buf.extend_from_slice(&body);
    Ok(buf)
}

pub fn send_ipc_frame<W: Write>(writer: &mut W, opcode: u32, payload: &Value) -> Result<(), String> {
    let packet = encode_ipc_packet(opcode, payload)?;
    writer.write_all(&packet).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
#[derive(Debug)]
enum IpcReadError {
    Timeout,
    Closed(String),
    ServerClose(String),
    Logical(String),
    Io(String),
}

#[cfg(not(target_os = "android"))]
impl std::fmt::Display for IpcReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            IpcReadError::Timeout => {
                write!(f, "Discord не ответил вовремя (проверьте, что Discord открыт и выполнен вход)")
            }
            IpcReadError::Closed(m)
            | IpcReadError::ServerClose(m)
            | IpcReadError::Logical(m)
            | IpcReadError::Io(m) => write!(f, "{m}"),
        }
    }
}

#[cfg(not(target_os = "android"))]
fn read_exact_retry<R: Read>(reader: &mut R, buf: &mut [u8]) -> Result<(), IpcReadError> {
    let mut offset = 0;
    while offset < buf.len() {
        match reader.read(&mut buf[offset..]) {
            Ok(0) => {
                return Err(IpcReadError::Closed(
                    "Discord закрыл IPC-соединение (проверьте Application ID)".into(),
                ));
            }
            Ok(n) => offset += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                return Err(IpcReadError::Timeout);
            }
            Err(e) => return Err(IpcReadError::Io(e.to_string())),
        }
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
fn read_ipc_frame_typed<R: Read>(reader: &mut R) -> Result<(u32, Value), IpcReadError> {
    let mut header = [0u8; 8];
    read_exact_retry(reader, &mut header)?;
    let opcode = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if len > 1_048_576 {
        return Err(IpcReadError::Io("Discord IPC frame too large".into()));
    }
    let mut body = vec![0u8; len];
    if len > 0 {
        read_exact_retry(reader, &mut body)?;
    }
    let val: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body).map_err(|e| IpcReadError::Io(e.to_string()))?
    };
    Ok((opcode, val))
}

#[cfg(not(target_os = "android"))]
pub fn read_ipc_frame<R: Read>(reader: &mut R) -> Result<(u32, Value), String> {
    read_ipc_frame_typed(reader).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn send_and_read_frame<S: Read + Write>(
    stream: &mut S,
    opcode: u32,
    payload: &Value,
) -> Result<Value, IpcReadError> {
    send_ipc_frame(stream, opcode, payload).map_err(IpcReadError::Io)?;
    let expected_nonce = payload.get("nonce").and_then(|v| v.as_str());

    for _ in 0..6 {
        let (resp_op, resp_val) = read_ipc_frame_typed(stream)?;
        if resp_op == OP_PING {
            let _ = send_ipc_frame(stream, OP_PONG, &resp_val);
            continue;
        }
        if resp_op == OP_CLOSE {
            let msg = resp_val
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Discord закрыл соединение (проверьте Application ID)");
            return Err(IpcReadError::ServerClose(msg.to_string()));
        }
        if resp_val.get("evt").and_then(|v| v.as_str()) == Some("ERROR") {
            let msg = resp_val
                .pointer("/data/message")
                .and_then(|v| v.as_str())
                .unwrap_or("Discord отклонил статус");
            return Err(IpcReadError::Logical(msg.to_string()));
        }
        if let Some(want) = expected_nonce {
            if resp_val.get("nonce").and_then(|v| v.as_str()) != Some(want) {
                continue;
            }
            return Ok(resp_val);
        }
        // Handshake (no nonce): wait strictly for READY dispatch
        if resp_val.get("evt").and_then(|v| v.as_str()) == Some("READY") {
            return Ok(resp_val);
        }
    }
    Err(IpcReadError::Timeout)
}

/// Sends `SET_ACTIVITY` over an already handshaked Discord IPC stream.
/// Official Discord replies with a matching `nonce` frame; third-party bridges
/// (such as Vesktop's arRPC) sometimes apply the activity silently without sending
/// an ack frame — so a pure read timeout after a clean write is treated as accepted
/// instead of throwing raw Linux `os error 11` (EAGAIN / WouldBlock).
#[cfg(not(target_os = "android"))]
fn send_activity_frame<S: Read + Write>(
    stream: &mut S,
    payload: &Value,
) -> Result<(), IpcReadError> {
    match send_and_read_frame(stream, OP_FRAME, payload) {
        Ok(_) | Err(IpcReadError::Timeout) => Ok(()),
        Err(e) => Err(e),
    }
}

pub fn build_set_activity_frame(pid: u32, input: &DiscordPresenceInput) -> Value {
    let mut activity = serde_json::Map::new();
    let details = input.details.trim();
    if !details.is_empty() {
        activity.insert("details".into(), json!(details));
    }
    if let Some(ref st) = input.state {
        let s = st.trim();
        if !s.is_empty() {
            activity.insert("state".into(), json!(s));
        }
    }
    if let Some(kind) = input.activity_type {
        if matches!(kind, 0 | 2 | 3) {
            activity.insert("type".into(), json!(kind));
        }
    }
    if let Some(start) = input.start_timestamp {
        if start > 0 {
            activity.insert("timestamps".into(), json!({ "start": start }));
        }
    }

    let mut assets = serde_json::Map::new();
    if let Some(ref img) = input.large_image {
        let s = img.trim();
        if !s.is_empty() && is_valid_asset_image(s) {
            assets.insert("large_image".into(), json!(s));
        }
    }
    if let Some(ref txt) = input.large_text {
        let s = txt.trim();
        if !s.is_empty() {
            assets.insert("large_text".into(), json!(s));
        }
    }
    if let Some(ref img) = input.small_image {
        let s = img.trim();
        if !s.is_empty() && is_valid_asset_image(s) {
            assets.insert("small_image".into(), json!(s));
        }
    }
    if let Some(ref txt) = input.small_text {
        let s = txt.trim();
        if !s.is_empty() {
            assets.insert("small_text".into(), json!(s));
        }
    }
    if !assets.is_empty() {
        activity.insert("assets".into(), Value::Object(assets));
    }

    if let (Some(ref label), Some(ref url)) = (&input.button_label, &input.button_url) {
        let l = label.trim();
        let u = url.trim();
        if !l.is_empty() && is_valid_http_url(u) {
            activity.insert(
                "buttons".into(),
                json!([{ "label": l.chars().take(32).collect::<String>(), "url": u }]),
            );
        }
    }

    let nonce = format!(
        "akari-{}-{}-{}",
        pid,
        now_epoch_secs(),
        NONCE_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    json!({
        "cmd": "SET_ACTIVITY",
        "args": {
            "pid": pid,
            "activity": Value::Object(activity)
        },
        "nonce": nonce
    })
}

pub fn build_clear_activity_frame(pid: u32) -> Value {
    json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": pid, "activity": Value::Null },
        "nonce": format!(
            "akari-clear-{}-{}",
            now_epoch_secs(),
            NONCE_COUNTER.fetch_add(1, Ordering::Relaxed)
        )
    })
}

#[cfg(all(unix, not(target_os = "android")))]
fn candidate_unix_sockets() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut base_roots: Vec<PathBuf> = Vec::new();
    for var in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"] {
        if let Ok(val) = std::env::var(var) {
            if !val.trim().is_empty() {
                let p = PathBuf::from(&val);
                if !base_roots.contains(&p) {
                    base_roots.push(p);
                }
            }
        }
    }
    // Fallback to /run/user/<uid> if XDG_RUNTIME_DIR was stripped by launcher/desktop entry
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        for line in status.lines() {
            if let Some(rest) = line.strip_prefix("Uid:") {
                if let Some(uid) = rest.split_whitespace().next() {
                    let run_user = PathBuf::from(format!("/run/user/{uid}"));
                    if run_user.exists() && !base_roots.contains(&run_user) {
                        base_roots.push(run_user);
                    }
                }
                break;
            }
        }
    }

    for p in base_roots {
        if !dirs.contains(&p) {
            dirs.push(p.clone());
        }
        for sub in [
            "app/com.discordapp.Discord",
            "app/com.discordapp.DiscordCanary",
            "app/com.discordapp.DiscordPTB",
            "app/dev.vencord.Vesktop",
            "app/org.equicord.Equibop",
            "app/io.github.spacingbat3.webcord",
            "app/dev.dorion.Dorion",
            "app/xyz.armcord.ArmCord",
            "snap.discord",
        ] {
            let sp = p.join(sub);
            if !dirs.contains(&sp) {
                dirs.push(sp);
            }
        }
    }
    let tmp = PathBuf::from("/tmp");
    if !dirs.contains(&tmp) {
        dirs.push(tmp);
    }

    let mut paths = Vec::new();
    for dir in dirs {
        for i in 0..10 {
            paths.push(dir.join(format!("discord-ipc-{i}")));
        }
    }
    paths
}

#[cfg(all(unix, not(target_os = "android")))]
fn connect_and_handshake(client_id: &str) -> Result<ActiveConn, String> {
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    let mut last_err = String::from(
        "Discord не запущен или IPC-сокет не найден. Откройте Discord (или Vesktop) на компьютере.",
    );

    for path in candidate_unix_sockets() {
        if !path.exists() {
            continue;
        }
        match UnixStream::connect(&path) {
            Ok(mut stream) => {
                let _ = stream.set_read_timeout(Some(Duration::from_millis(5000)));
                let _ = stream.set_write_timeout(Some(Duration::from_millis(3000)));
                let handshake = json!({ "v": 1, "client_id": client_id });
                match send_and_read_frame(&mut stream, OP_HANDSHAKE, &handshake) {
                    Ok(_) => {
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(2500)));
                        return Ok(ActiveConn {
                            stream,
                            client_id: client_id.to_string(),
                            socket_path: path.to_string_lossy().into_owned(),
                        });
                    }
                    Err(IpcReadError::Timeout) => {
                        last_err = "Discord не ответил на подключение за 5 сек. Убедитесь, что Discord полностью загрузился, выполнен вход в аккаунт и включён показ игровой активности (Настройки → Игровая активность).".into();
                    }
                    Err(e) => {
                        last_err = format!("Discord отклонил подключение: {e}");
                    }
                }
            }
            Err(_) => continue,
        }
    }
    Err(last_err)
}

#[cfg(windows)]
fn connect_and_handshake(client_id: &str) -> Result<ActiveConn, String> {
    use std::fs::OpenOptions;

    let mut last_err = String::from(
        "Discord не запущен на ПК (pipe discord-ipc-0..9 не найден). Откройте Discord и попробуйте снова.",
    );

    for i in 0..10 {
        let pipe = format!(r"\\.\pipe\discord-ipc-{i}");
        match OpenOptions::new().read(true).write(true).open(&pipe) {
            Ok(mut stream) => {
                let handshake = json!({ "v": 1, "client_id": client_id });
                match send_and_read_frame(&mut stream, OP_HANDSHAKE, &handshake) {
                    Ok(_) => {
                        return Ok(ActiveConn {
                            stream,
                            client_id: client_id.to_string(),
                            socket_path: pipe,
                        });
                    }
                    Err(e) => {
                        last_err = format!("Discord отклонил подключение: {e}");
                    }
                }
            }
            Err(_) => continue,
        }
    }
    Err(last_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_discord_snowflake_client_id() {
        assert!(is_valid_client_id("1234567890123456789"));
        assert!(!is_valid_client_id(""));
        assert!(!is_valid_client_id("12345"));
        assert!(!is_valid_client_id("abc1234567890123456"));
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn encodes_and_decodes_ipc_binary_frames() {
        let payload = build_set_activity_frame(
            4242,
            &DiscordPresenceInput {
                details: "Создатель Akari".into(),
                state: Some("В сети · Канеки Кен".into()),
                large_image: Some("https://akari-anime-cloud.web.app/avatars/anime-kaneki.jpg".into()),
                large_text: Some("Канеки Кен".into()),
                small_image: Some("https://akari-anime-cloud.web.app/avatars/icon-kaneki.png".into()),
                small_text: Some("Akari v5.2.0".into()),
                activity_type: Some(3),
                start_timestamp: Some(1_700_000_000),
                button_label: Some("Скачать Akari".into()),
                button_url: Some("https://github.com/gandonio1234/akari".into()),
            },
        );
        let bytes = encode_ipc_packet(OP_FRAME, &payload).expect("encode");
        let mut cursor = std::io::Cursor::new(bytes);
        let (op, decoded) = read_ipc_frame(&mut cursor).expect("decode");
        assert_eq!(op, OP_FRAME);
        assert_eq!(decoded["cmd"], "SET_ACTIVITY");
        assert_eq!(decoded["args"]["pid"], 4242);
        assert_eq!(decoded["args"]["activity"]["details"], "Создатель Akari");
        assert_eq!(decoded["args"]["activity"]["type"], 3);
        assert_eq!(
            decoded["args"]["activity"]["assets"]["large_image"],
            "https://akari-anime-cloud.web.app/avatars/anime-kaneki.jpg"
        );
    }

    #[test]
    fn generates_unique_nonces_and_validates_image_schemes() {
        let input = DiscordPresenceInput {
            details: "Test".into(),
            state: None,
            large_image: Some("javascript:alert(1)".into()),
            large_text: None,
            small_image: Some("akari_icon".into()),
            small_text: None,
            activity_type: Some(3),
            start_timestamp: None,
            button_label: Some("Bad".into()),
            button_url: Some("data:text/html,hi".into()),
        };
        let f1 = build_set_activity_frame(100, &input);
        let f2 = build_set_activity_frame(100, &input);
        assert_ne!(f1["nonce"], f2["nonce"]);
        assert!(f1["args"]["activity"]["assets"]["large_image"].is_null());
        assert_eq!(f1["args"]["activity"]["assets"]["small_image"], "akari_icon");
        assert!(f1["args"]["activity"]["buttons"].is_null());

        assert!(is_valid_asset_image("https://akari-anime-cloud.web.app/avatars/a.png"));
        assert!(is_valid_asset_image("http://example.com/a.png"));
        assert!(is_valid_asset_image("kaneki_key-1"));
        assert!(!is_valid_asset_image("javascript:alert(1)"));
        assert!(!is_valid_asset_image("data:image/png;base64,abc"));
        assert!(!is_valid_asset_image("bad key with space"));
    }

    #[cfg(all(unix, not(target_os = "android")))]
    #[test]
    fn completes_handshake_and_activity_over_mock_unix_socket() {
        use std::os::unix::net::{UnixListener, UnixStream};
        let sock = std::env::temp_dir().join(format!("akari-mock-discord-{}.sock", std::process::id()));
        let _ = std::fs::remove_file(&sock);
        let listener = UnixListener::bind(&sock).expect("bind mock discord ipc");

        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().expect("accept");
            let (op0, hs) = read_ipc_frame(&mut conn).expect("read hs");
            assert_eq!(op0, OP_HANDSHAKE);
            assert_eq!(hs["client_id"], "1234567890123456789");
            send_ipc_frame(&mut conn, OP_FRAME, &json!({"cmd":"DISPATCH","evt":"READY"})).unwrap();

            let (op1, act) = read_ipc_frame(&mut conn).expect("read act");
            assert_eq!(op1, OP_FRAME);
            assert_eq!(act["args"]["activity"]["details"], "Tokyo Ghoul · Серия 1");
            // Unsolicited dispatch without matching nonce must be ignored
            send_ipc_frame(&mut conn, OP_FRAME, &json!({"cmd":"DISPATCH","evt":"SPEAKING_START"})).unwrap();
            send_ipc_frame(
                &mut conn,
                OP_FRAME,
                &json!({"cmd":"SET_ACTIVITY","evt":null,"nonce": act["nonce"]}),
            )
            .unwrap();
        });

        let mut client = UnixStream::connect(&sock).expect("connect");
        let hs_res = send_and_read_frame(
            &mut client,
            OP_HANDSHAKE,
            &json!({"v": 1, "client_id": "1234567890123456789"}),
        )
        .expect("handshake ok");
        assert_eq!(hs_res["evt"], "READY");

        let act_frame = build_set_activity_frame(
            999,
            &DiscordPresenceInput {
                details: "Tokyo Ghoul · Серия 1".into(),
                state: Some("AniLibria · 1080p".into()),
                large_image: None,
                large_text: None,
                small_image: None,
                small_text: None,
                activity_type: Some(3),
                start_timestamp: None,
                button_label: None,
                button_url: None,
            },
        );
        send_activity_frame(&mut client, &act_frame).expect("activity ok");
        server.join().expect("server thread");
        let _ = std::fs::remove_file(&sock);
    }

    #[cfg(all(unix, not(target_os = "android")))]
    #[test]
    fn handles_ping_and_silent_arrpc_activity_without_os_error_11() {
        use std::os::unix::net::{UnixListener, UnixStream};
        use std::time::Duration;
        let sock = std::env::temp_dir().join(format!("akari-mock-arrpc-{}.sock", std::process::id()));
        let _ = std::fs::remove_file(&sock);
        let listener = UnixListener::bind(&sock).expect("bind mock arrpc");

        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().expect("accept");
            let (_op0, _hs) = read_ipc_frame(&mut conn).expect("read hs");
            // Send OP_PING before READY to verify automatic OP_PONG handling
            send_ipc_frame(&mut conn, OP_PING, &json!({"ping": 1})).unwrap();
            let (pong_op, _) = read_ipc_frame(&mut conn).expect("read pong");
            assert_eq!(pong_op, OP_PONG);
            send_ipc_frame(&mut conn, OP_FRAME, &json!({"cmd":"DISPATCH","evt":"READY"})).unwrap();

            // Read SET_ACTIVITY and intentionally do NOT reply (like Vesktop arRPC)
            let (_op1, _act) = read_ipc_frame(&mut conn).expect("read act");
            std::thread::sleep(Duration::from_millis(250));
        });

        let mut client = UnixStream::connect(&sock).expect("connect");
        client.set_read_timeout(Some(Duration::from_millis(120))).unwrap();
        let hs_res = send_and_read_frame(
            &mut client,
            OP_HANDSHAKE,
            &json!({"v": 1, "client_id": "1234567890123456789"}),
        )
        .expect("handshake survives ping");
        assert_eq!(hs_res["evt"], "READY");

        let act_frame = build_set_activity_frame(
            1234,
            &DiscordPresenceInput {
                details: "Создатель Akari".into(),
                state: Some("Канеки Кен".into()),
                large_image: None,
                large_text: None,
                small_image: None,
                small_text: None,
                activity_type: Some(0),
                start_timestamp: None,
                button_label: None,
                button_url: None,
            },
        );
        // Must succeed cleanly without os error 11!
        send_activity_frame(&mut client, &act_frame).expect("silent arrpc activity ok");
        server.join().expect("server thread");
        let _ = std::fs::remove_file(&sock);
    }
}
