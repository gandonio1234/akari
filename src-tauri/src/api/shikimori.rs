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
}

#[derive(Deserialize)]
struct RawShikimoriAnime {
    russian: Option<String>,
    description: Option<String>,
}
