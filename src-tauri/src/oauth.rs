//! Loopback OAuth helper for Desktop Google Sign-In (Linux / Windows / macOS).
//! Opens the user's real system browser (showing all already-signed-in Google accounts)
//! on our first-party Firebase Hosting page `https://akari-anime-cloud.web.app/auth-desktop.html`,
//! and receives the Google ID token back over a one-time `127.0.0.1:<ephemeral>` POST callback
//! protected by a 256-bit cryptographic CSRF `state`.

use serde::{Deserialize, Serialize};
#[cfg(not(target_os = "android"))]
use sha2::{Digest, Sha256};
#[cfg(not(target_os = "android"))]
use std::collections::hash_map::RandomState;
#[cfg(not(target_os = "android"))]
use std::hash::{BuildHasher, Hasher};
#[cfg(not(target_os = "android"))]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(not(target_os = "android"))]
use std::sync::Arc;
use std::sync::Mutex;
#[cfg(not(target_os = "android"))]
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopGoogleAuthResult {
    pub id_token: String,
    pub email: Option<String>,
}

#[derive(Default)]
pub struct DesktopOAuthState {
    cancel_tx: Mutex<Option<(u64, tokio::sync::oneshot::Sender<()>)>>,
}

impl DesktopOAuthState {
    pub fn cancel_active(&self) {
        if let Ok(mut g) = self.cancel_tx.lock() {
            if let Some((_, tx)) = g.take() {
                let _ = tx.send(());
            }
        }
    }

    #[cfg(not(target_os = "android"))]
    fn replace_cancel(&self, attempt_id: u64, next: tokio::sync::oneshot::Sender<()>) {
        if let Ok(mut g) = self.cancel_tx.lock() {
            if let Some((_, prev)) = g.replace((attempt_id, next)) {
                let _ = prev.send(());
            }
        }
    }

    #[cfg(not(target_os = "android"))]
    fn clear_cancel(&self, attempt_id: u64) {
        if let Ok(mut g) = self.cancel_tx.lock() {
            if g.as_ref().is_some_and(|(id, _)| *id == attempt_id) {
                *g = None;
            }
        }
    }
}

#[cfg(not(target_os = "android"))]
static STATE_COUNTER: AtomicU64 = AtomicU64::new(1);

#[cfg(not(target_os = "android"))]
fn generate_csrf_state() -> String {
    let mut hasher = Sha256::new();
    // Mix OS CSPRNG-seeded RandomState samples + process entropy + optional /dev/urandom
    for _ in 0..4 {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(STATE_COUNTER.fetch_add(1, Ordering::Relaxed));
        hasher.update(h.finish().to_le_bytes());
    }
    if let Ok(dur) = SystemTime::now().duration_since(UNIX_EPOCH) {
        hasher.update(dur.as_nanos().to_le_bytes());
    }
    hasher.update(std::process::id().to_le_bytes());

    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            let mut buf = [0u8; 32];
            if f.read_exact(&mut buf).is_ok() {
                hasher.update(buf);
            }
        }
    }

    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

#[cfg(not(target_os = "android"))]
fn open_in_system_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("Не удалось открыть системный браузер (xdg-open): {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // Invoke rundll32 directly instead of `cmd /C start` so unescaped `&` query params
        // in the OAuth URL are never interpreted as command separators.
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", url])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("Не удалось открыть системный браузер: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| format!("Не удалось открыть системный браузер (open): {e}"))?;
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub async fn start_google_browser_auth(
    _mode: &str,
    _oauth_state: &DesktopOAuthState,
) -> Result<DesktopGoogleAuthResult, String> {
    Err("На Android используется встроенный выбор Google-аккаунта.".into())
}

#[cfg(not(target_os = "android"))]
pub async fn start_google_browser_auth(
    mode: &str,
    oauth_state: &DesktopOAuthState,
) -> Result<DesktopGoogleAuthResult, String> {
    use axum::{
        extract::{DefaultBodyLimit, State as AxumState},
        http::{header, StatusCode},
        response::{Html, IntoResponse},
        routing::post,
        Router,
    };
    use tokio::net::TcpListener;
    use tokio::sync::oneshot;

    let clean_mode = if mode == "register" { "register" } else { "login" };
    let attempt_id = STATE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let expected_state = generate_csrf_state();

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Не удалось открыть локальный порт входа: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();

    let (result_tx, result_rx) = oneshot::channel::<Result<DesktopGoogleAuthResult, String>>();
    let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
    oauth_state.replace_cancel(attempt_id, cancel_tx);

    #[derive(Clone)]
    struct CallbackCtx {
        expected_state: String,
        tx: Arc<Mutex<Option<oneshot::Sender<Result<DesktopGoogleAuthResult, String>>>>>,
    }

    async fn handle_callback(
        AxumState(ctx): AxumState<CallbackCtx>,
        body: String,
    ) -> impl IntoResponse {
        let mut state_val = String::new();
        let mut id_token = String::new();
        let mut email = String::new();
        let mut err_val = String::new();

        for pair in body.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                let decoded = urlencoding::decode(&v.replace('+', " "))
                    .map(|c| c.into_owned())
                    .unwrap_or_else(|_| v.to_string());
                match k {
                    "state" => state_val = decoded,
                    "id_token" => id_token = decoded,
                    "email" => email = decoded,
                    "error" => err_val = decoded,
                    _ => {}
                }
            }
        }

        if state_val.is_empty() || state_val != ctx.expected_state {
            return (
                StatusCode::FORBIDDEN,
                [(header::CONNECTION, "close")],
                Html(render_result_html(
                    false,
                    "Ошибка безопасности",
                    "Неверный токен проверки state. Попробуйте войти снова из Akari.",
                )),
            );
        }

        let tx_opt = ctx.tx.lock().ok().and_then(|mut g| g.take());
        let Some(tx) = tx_opt else {
            return (
                StatusCode::CONFLICT,
                [(header::CONNECTION, "close")],
                Html(render_result_html(
                    false,
                    "Сессия входа уже завершена",
                    "Эту вкладку можно закрыть и вернуться в приложение Akari.",
                )),
            );
        };

        if !err_val.is_empty() {
            let msg = if err_val == "cancelled" {
                "Вход через Google отменён.".to_string()
            } else {
                format!("Ошибка входа через Google: {err_val}")
            };
            let _ = tx.send(Err(msg));
            return (
                StatusCode::OK,
                [(header::CONNECTION, "close")],
                Html(render_result_html(
                    false,
                    "Вход отменён",
                    "Эту вкладку можно закрыть и вернуться в приложение Akari.",
                )),
            );
        }

        if id_token.trim().is_empty() {
            let _ = tx.send(Err("Google не передал токен входа.".into()));
            return (
                StatusCode::BAD_REQUEST,
                [(header::CONNECTION, "close")],
                Html(render_result_html(
                    false,
                    "Токен не получен",
                    "Попробуйте выбрать аккаунт Google ещё раз в Akari.",
                )),
            );
        }

        let _ = tx.send(Ok(DesktopGoogleAuthResult {
            id_token,
            email: (!email.trim().is_empty()).then_some(email.trim().to_string()),
        }));

        (
            StatusCode::OK,
            [(header::CONNECTION, "close")],
            Html(render_result_html(
                true,
                "Аккаунт выбран!",
                "Вход передан в Akari. Эту вкладку браузера можно закрыть.",
            )),
        )
    }

    let ctx = CallbackCtx {
        expected_state: expected_state.clone(),
        tx: Arc::new(Mutex::new(Some(result_tx))),
    };

    let app = Router::new()
        .route("/callback", post(handle_callback))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .with_state(ctx);

    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
    let server_handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await;
    });
    let server_abort = server_handle.abort_handle();

    let auth_url = format!(
        "https://akari-anime-cloud.web.app/auth-desktop.html?port={port}&state={expected_state}&mode={clean_mode}"
    );

    if let Err(e) = open_in_system_browser(&auth_url) {
        let _ = shutdown_tx.send(());
        if tokio::time::timeout(Duration::from_millis(500), server_handle)
            .await
            .is_err()
        {
            server_abort.abort();
        }
        oauth_state.clear_cancel(attempt_id);
        return Err(e);
    }

    let (outcome, should_flush) = tokio::select! {
        res = result_rx => {
            let inner = match res {
                Ok(inner) => inner,
                Err(_) => Err("Вход через браузер был прерван.".into()),
            };
            (inner, true)
        }
        _ = cancel_rx => {
            (Err("Вход через Google отменён.".into()), false)
        }
        _ = tokio::time::sleep(Duration::from_secs(180)) => {
            (Err("Время ожидания выбора аккаунта в браузере истекло (3 мин). Попробуйте снова.".into()), false)
        }
    };

    if should_flush {
        // Give the HTTP response 250ms to flush to the browser before stopping the listener
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let _ = shutdown_tx.send(());
    if tokio::time::timeout(Duration::from_millis(500), server_handle)
        .await
        .is_err()
    {
        server_abort.abort();
    }
    oauth_state.clear_cancel(attempt_id);

    outcome
}

#[cfg(not(target_os = "android"))]
fn render_result_html(ok: bool, heading: &str, subtitle: &str) -> String {
    let accent = if ok { "#4ade80" } else { "#fb7185" };
    format!(
        r#"<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Akari — {heading}</title>
<style>
body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0d14;color:#f3f4f8;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:20px}}
.box{{max-width:400px;width:100%;background:#131622;border:1px solid #262b40;border-radius:16px;padding:28px 24px;text-align:center}}
.dot{{width:44px;height:44px;border-radius:50%;margin:0 auto 14px;background:{accent}22;border:2px solid {accent};display:flex;align-items:center;justify-content:center;color:{accent};font-size:22px;font-weight:700}}
h1{{margin:0 0 8px;font-size:20px}}p{{margin:0;font-size:13px;color:#a6aec4;line-height:1.5}}
</style></head><body><div class="box"><div class="dot">{icon}</div><h1>{heading}</h1><p>{subtitle}</p></div>
<script>setTimeout(()=>{{try{{window.close()}}catch{{}}}}, 1800);</script></body></html>"#,
        icon = if ok { "✓" } else { "!" }
    )
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    #[test]
    fn generates_unique_64_hex_csrf_states() {
        let a = generate_csrf_state();
        let b = generate_csrf_state();
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));
    }
}
