use crate::models::sanitize_description;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const SHIKIMORI_API: &str = "https://shikimori.io/api/animes";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShikimoriLocalized {
    pub russian_title: Option<String>,
    pub russian_description: Option<String>,
}

pub struct ShikimoriClient {
    http: Client,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShikimoriRateEntry {
    pub mal_id: i64,
    pub status: String,
    pub episodes_watched: i32,
    pub russian_title: Option<String>,
    pub name: String,
}

impl ShikimoriClient {
    pub fn new(http: Client) -> Self {
        Self { http }
    }

    pub async fn fetch_russian_info(&self, mal_id: i64) -> Option<ShikimoriLocalized> {
        let url = format!("{SHIKIMORI_API}/{mal_id}");
        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }

        let raw: RawShikimoriAnime = resp.json().await.ok()?;
        let russian_title = raw.russian.filter(|s| !s.trim().is_empty());
        let cleaned = sanitize_description(raw.description.as_deref());
        let russian_description = (!cleaned.is_empty()).then_some(cleaned);

        Some(ShikimoriLocalized {
            russian_title,
            russian_description,
        })
    }

    pub async fn fetch_user_anime_rates(&self, username: &str) -> Result<Vec<ShikimoriRateEntry>, String> {
        let clean = username.trim();
        if clean.is_empty() {
            return Err("Введите никнейм пользователя Shikimori.".into());
        }
        let encoded = urlencoding::encode(clean);
        let user_url = format!("https://shikimori.one/api/users/{encoded}");
        let u_resp = self
            .http
            .get(&user_url)
            .header("User-Agent", "Akari/5.2.0")
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("Не удалось связаться с Shikimori: {e}"))?;

        if u_resp.status().as_u16() == 404 {
            return Err(format!("Пользователь Shikimori «{clean}» не найден."));
        }
        if !u_resp.status().is_success() {
            return Err(format!("Shikimori вернул HTTP {}", u_resp.status().as_u16()));
        }

        let u_val: serde_json::Value = u_resp.json().await.map_err(|e| e.to_string())?;
        let user_id = u_val
            .get("id")
            .and_then(|v| v.as_i64())
            .ok_or_else(|| "Не удалось определить ID пользователя Shikimori.".to_string())?;

        let rates_url = format!(
            "https://shikimori.one/api/users/{user_id}/anime_rates?limit=150&censored=true"
        );
        let r_resp = self
            .http
            .get(&rates_url)
            .header("User-Agent", "Akari/5.2.0")
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .map_err(|e| format!("Ошибка загрузки списка Shikimori: {e}"))?;

        if !r_resp.status().is_success() {
            return Err(format!(
                "Список Shikimori закрыт или недоступен (HTTP {}).",
                r_resp.status().as_u16()
            ));
        }

        let raw_list: Vec<serde_json::Value> = r_resp.json().await.map_err(|e| e.to_string())?;
        let mut entries = Vec::new();
        for row in raw_list {
            let Some(anime) = row.get("anime") else { continue };
            let Some(mal_id) = anime.get("id").and_then(|v| v.as_i64()) else { continue };
            let raw_status = row.get("status").and_then(|v| v.as_str()).unwrap_or("planned");
            let status = match raw_status {
                "watching" | "rewatching" => "watching",
                "planned" => "planned",
                "completed" => "completed",
                "dropped" | "on_hold" => "dropped",
                _ => "planned",
            }
            .to_string();
            let episodes_watched = row.get("episodes").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let russian_title = anime
                .get("russian")
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let name = anime
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Anime")
                .to_string();
            entries.push(ShikimoriRateEntry {
                mal_id,
                status,
                episodes_watched,
                russian_title,
                name,
            });
        }
        Ok(entries)
    }
}

#[derive(Deserialize)]
struct RawShikimoriAnime {
    russian: Option<String>,
    description: Option<String>,
}
