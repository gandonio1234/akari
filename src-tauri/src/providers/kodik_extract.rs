use crate::providers::ProviderError;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

const KODIK_ORIGIN: &str = "https://kodikplayer.com";

#[derive(Debug, Clone)]
pub struct KodikDirectStream {
    pub url: String,
    pub quality: String,
    pub headers: HashMap<String, String>,
    pub quality_urls: HashMap<String, String>,
}

#[derive(Deserialize)]
struct KodikFtorResponse {
    #[serde(default)]
    links: HashMap<String, Vec<KodikLinkItem>>,
}

#[derive(Deserialize)]
struct KodikLinkItem {
    src: String,
}

/// Extracts an ad-free direct HLS (`.m3u8`) video stream from any Kodik embed URL.
/// Zero iframe, zero casino pre-rolls, works natively in Akari's CinemaPlayer with AniSkip OP/ED.
pub async fn extract_kodik_direct_hls(
    http: &Client,
    raw_embed_url: &str,
    preferred_quality: Option<&str>,
) -> Result<KodikDirectStream, ProviderError> {
    let mut page_url = raw_embed_url.trim().to_string();
    if page_url.starts_with("//") {
        page_url = format!("https:{page_url}");
    }
    for blocked in ["kodik.info", "kodik.cc", "aniqit.com", "kodik.biz", "kodik.online"] {
        if page_url.contains(blocked) {
            page_url = page_url.replace(blocked, "kodikplayer.com");
        }
    }

    let html = http
        .get(&page_url)
        .header("Referer", "https://yummy-anime.ru/")
        .timeout(Duration::from_secs(7))
        .send()
        .await
        .map_err(|e| ProviderError::Network(format!("Kodik page fetch: {e}")))?
        .text()
        .await
        .map_err(|e| ProviderError::Network(format!("Kodik page read: {e}")))?;

    let params_json = extract_capture(re_url_params(), &html)
        .ok_or_else(|| ProviderError::Parse("Не удалось прочитать параметры Kodik".into()))?;
    let params: serde_json::Value = serde_json::from_str(&params_json)
        .map_err(|e| ProviderError::Parse(format!("Kodik urlParams JSON: {e}")))?;

    let v_type = extract_capture(re_vtype(), &html)
        .ok_or_else(|| ProviderError::Parse("Kodik vInfo.type отсутствует".into()))?;
    let v_hash = extract_capture(re_vhash(), &html)
        .ok_or_else(|| ProviderError::Parse("Kodik vInfo.hash отсутствует".into()))?;
    let v_id = extract_capture(re_vid(), &html)
        .ok_or_else(|| ProviderError::Parse("Kodik vInfo.id отсутствует".into()))?;

    let str_param = |key: &str| -> String {
        params
            .get(key)
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string()
    };

    let ref_decoded = urlencoding::decode(&str_param("ref"))
        .map(|cow| cow.into_owned())
        .unwrap_or_else(|_| str_param("ref"));

    let form = [
        ("d", str_param("d")),
        ("d_sign", str_param("d_sign")),
        ("pd", str_param("pd")),
        ("pd_sign", str_param("pd_sign")),
        ("ref", ref_decoded),
        ("ref_sign", str_param("ref_sign")),
        ("bad_user", "false".to_string()),
        ("cdn_is_working", "true".to_string()),
        ("type", v_type),
        ("hash", v_hash),
        ("id", v_id),
    ];

    let ftor_resp = http
        .post(format!("{KODIK_ORIGIN}/ftor"))
        .header("Referer", &page_url)
        .header("Origin", KODIK_ORIGIN)
        .header("X-Requested-With", "XMLHttpRequest")
        .form(&form)
        .timeout(Duration::from_secs(7))
        .send()
        .await
        .map_err(|e| ProviderError::Network(format!("Kodik /ftor error: {e}")))?;

    if !ftor_resp.status().is_success() {
        return Err(ProviderError::StreamUnavailable(format!(
            "Kodik CDN вернул HTTP {}",
            ftor_resp.status().as_u16()
        )));
    }

    let parsed: KodikFtorResponse = ftor_resp
        .json()
        .await
        .map_err(|e| ProviderError::Parse(format!("Kodik /ftor JSON: {e}")))?;

    // Decode ALL available qualities (`360p`, `480p`, `720p`, `1080p`) so hls.js can do
    // true YouTube-style Adaptive Bitrate (ABR) and instant low-res jump on slow connections!
    let mut all_variants: HashMap<String, String> = HashMap::new();
    for (q, items) in &parsed.links {
        if let Some(first) = items.first() {
            if let Some(decoded) = decode_kodik_src(&first.src) {
                let q_key = if q.ends_with('p') {
                    q.clone()
                } else {
                    format!("{q}p")
                };
                all_variants.insert(q_key, decoded);
            }
        }
    }

    let pref_num = preferred_quality
        .map(|q| q.trim_end_matches('p').trim().to_string())
        .filter(|q| !q.is_empty() && !q.eq_ignore_ascii_case("auto"))
        .unwrap_or_else(|| "1080".into());

    let mut order: Vec<&str> = Vec::new();
    match pref_num.as_str() {
        "360" => order.extend(["360p", "480p", "720p", "1080p"]),
        "480" => order.extend(["480p", "720p", "360p", "1080p"]),
        "720" => order.extend(["720p", "1080p", "480p", "360p"]),
        _ => order.extend(["1080p", "720p", "480p", "360p"]),
    }

    for q_key in order {
        if let Some(url) = all_variants.get(q_key) {
            let mut headers = HashMap::new();
            headers.insert("Referer".into(), format!("{KODIK_ORIGIN}/"));
            return Ok(KodikDirectStream {
                url: url.clone(),
                quality: q_key.to_string(),
                headers,
                quality_urls: all_variants,
            });
        }
    }

    if let Some((q_key, url)) = all_variants.iter().next() {
        let mut headers = HashMap::new();
        headers.insert("Referer".into(), format!("{KODIK_ORIGIN}/"));
        return Ok(KodikDirectStream {
            url: url.clone(),
            quality: q_key.clone(),
            headers,
            quality_urls: all_variants,
        });
    }

    Err(ProviderError::StreamUnavailable(
        "Не удалось извлечь прямой HLS-поток без рекламы".into(),
    ))
}

/// Decodes Kodik's obfuscated `src` link (Caesar ROT + Base64).
/// Tries ROT18 first (current Kodik standard), then auto-scans all 0..26 shifts
/// so minor Kodik JS shift rotations keep working automatically!
pub fn decode_kodik_src(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return Some(trimmed.to_string());
    }
    if trimmed.starts_with("//") {
        return Some(format!("https:{trimmed}"));
    }

    // Try shift 18 first, then scan all remaining shifts
    let mut shifts: Vec<u8> = Vec::with_capacity(26);
    shifts.push(18);
    for s in 0..26u8 {
        if s != 18 {
            shifts.push(s);
        }
    }

    for shift in shifts {
        let rotated: String = trimmed
            .bytes()
            .map(|b| match b {
                b'a'..=b'z' => b'a' + ((b - b'a' + shift) % 26),
                b'A'..=b'Z' => b'A' + ((b - b'A' + shift) % 26),
                _ => b,
            } as char)
            .collect();
        if let Some(bytes) = decode_base64_standard(&rotated) {
            if let Ok(s) = String::from_utf8(bytes) {
                if s.contains(".m3u8") || s.contains("://") || s.starts_with("//") {
                    if s.starts_with("//") {
                        return Some(format!("https:{s}"));
                    }
                    if s.starts_with("http://") || s.starts_with("https://") {
                        return Some(s);
                    }
                }
            }
        }
    }
    None
}

fn decode_base64_standard(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;

    for b in input.bytes() {
        if b == b'=' || b.is_ascii_whitespace() {
            continue;
        }
        let val: u32 = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

fn extract_capture(re: &Regex, hay: &str) -> Option<String> {
    re.captures(hay)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

fn re_url_params() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"urlParams\s*=\s*'(\{[^']+\})'").expect("valid regex"))
}

fn re_vtype() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:vInfo|videoInfo)\.type\s*=\s*'([^']+)'").expect("valid regex"))
}

fn re_vhash() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:vInfo|videoInfo)\.hash\s*=\s*'([^']+)'").expect("valid regex"))
}

fn re_vid() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:vInfo|videoInfo)\.id\s*=\s*'([^']+)'").expect("valid regex"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_rot18_base64_kodik_url() {
        // "//cdn.example.com/720.mp4:hls:manifest.m3u8" -> base64 -> ROT8 (inverse of ROT18)
        let plain = "//cdn.example.com/720.mp4:hls:manifest.m3u8";
        let b64 = "Ly9jZG4uZXhhbXBsZS5jb20vNzIwLm1wNDpobHM6bWFuaWZlc3QubTN1OA==";
        let encoded: String = b64
            .bytes()
            .map(|b| match b {
                b'a'..=b'z' => b'a' + ((b - b'a' + 8) % 26),
                b'A'..=b'Z' => b'A' + ((b - b'A' + 8) % 26),
                _ => b,
            } as char)
            .collect();
        let decoded = decode_kodik_src(&encoded).expect("must decode");
        assert_eq!(decoded, format!("https:{plain}"));
    }
}
