use std::cell::RefCell;

thread_local! {
    static RESULT_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_result(bytes: Vec<u8>) -> usize {
    let len = bytes.len();
    RESULT_BUF.with(|b| {
        *b.borrow_mut() = bytes;
    });
    len
}

fn read_str<'a>(ptr: *const u8, len: usize) -> &'a str {
    if ptr.is_null() || len == 0 {
        return "";
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(slice).unwrap_or("")
}

#[no_mangle]
pub extern "C" fn akari_wasm_version() -> u32 {
    60100
}

#[no_mangle]
pub extern "C" fn akari_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub extern "C" fn akari_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        let _ = Vec::from_raw_parts(ptr, 0, len.max(1));
    }
}

#[no_mangle]
pub extern "C" fn akari_result_ptr() -> *const u8 {
    RESULT_BUF.with(|b| b.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn akari_result_len() -> usize {
    RESULT_BUF.with(|b| b.borrow().len())
}

/// Converts SubRip (`.srt`) text to WebVTT (`.vtt`) inside WebAssembly.
#[no_mangle]
pub extern "C" fn akari_srt_to_vtt(ptr: *const u8, len: usize) -> usize {
    let raw = read_str(ptr, len);
    let cleaned = raw
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    if cleaned.trim_start().starts_with("WEBVTT") {
        return set_result(cleaned.into_bytes());
    }
    let mut out = String::with_capacity(cleaned.len() + 32);
    out.push_str("WEBVTT\n\n");
    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed.contains("-->") {
            let chars: Vec<char> = trimmed.chars().collect();
            let mut fixed = String::with_capacity(trimmed.len());
            for (i, &ch) in chars.iter().enumerate() {
                if ch == ','
                    && i > 0
                    && i + 3 < chars.len()
                    && chars[i - 1].is_ascii_digit()
                    && chars[i + 1].is_ascii_digit()
                {
                    fixed.push('.');
                } else {
                    fixed.push(ch);
                }
            }
            out.push_str(&fixed);
            out.push('\n');
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    set_result(out.into_bytes())
}

/// Returns packed code:
/// lower nibble (lang): 0 = RU, 1 = UA, 2 = EN, 3 = KK
/// upper nibble (kind): 0 = dub, 16 = sub, 32 = orig
#[no_mangle]
pub extern "C" fn akari_classify_track(ptr: *const u8, len: usize) -> u32 {
    let low = read_str(ptr, len).to_lowercase();
    let is_ua = low.contains("укр")
        || low.contains("ukr")
        || low.contains("[ua]")
        || low.contains("ledoyen")
        || low.contains("postmodern")
        || low.contains("ictv")
        || low.contains("1+1")
        || low.contains("новий канал")
        || low.contains("к1")
        || low.contains("цікава");
    let is_orig = low.contains("eng.orig")
        || low.contains("original")
        || low.contains("оригинал")
        || low.contains("оригінал")
        || low.contains("english")
        || low.contains("англ");
    let is_sub = low.contains("субт") || low.contains("sub");
    let is_kaz = low.contains("kaz");

    if is_sub {
        return 16 | if is_ua { 1 } else { 0 };
    }
    if is_orig {
        return 32 | 2;
    }
    if is_ua {
        return 1;
    }
    if is_kaz {
        return 3;
    }
    0
}

fn parse_semver(s: &str) -> (u32, u32, u32) {
    let clean = s.trim().trim_start_matches(['v', 'V']);
    let mut parts = clean.split('.').map(|p| {
        p.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u32>()
            .unwrap_or(0)
    });
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

#[no_mangle]
pub extern "C" fn akari_compare_semver(
    a_ptr: *const u8,
    a_len: usize,
    b_ptr: *const u8,
    b_len: usize,
) -> i32 {
    let a = parse_semver(read_str(a_ptr, a_len));
    let b = parse_semver(read_str(b_ptr, b_len));
    if a < b {
        -1
    } else if a > b {
        1
    } else {
        0
    }
}

fn replace_attr(line: &str, key: &str, value: &str, quoted: bool) -> String {
    let prefix = if quoted {
        format!("{key}=\"")
    } else {
        format!("{key}=")
    };
    let Some(idx) = line.find(&prefix) else {
        return line.to_string();
    };
    let val_start = idx + prefix.len();
    let rest = &line[val_start..];
    let val_end_rel = if quoted {
        rest.find('"').unwrap_or(rest.len())
    } else {
        rest.find(',').unwrap_or(rest.len())
    };
    let after = &rest[val_end_rel..];
    format!("{}{prefix}{value}{after}", &line[..idx])
}

fn resolve_uri(raw: &str, base_prefix: &str, origin: &str) -> String {
    if raw.starts_with("http://") || raw.starts_with("https://") {
        raw.to_string()
    } else if raw.starts_with("//") {
        format!("https:{raw}")
    } else if raw.starts_with('/') {
        format!("{origin}{raw}")
    } else {
        format!("{base_prefix}{}", raw.strip_prefix("./").unwrap_or(raw))
    }
}

/// Rewrites a Collaps `master.m3u8` playlist directly in WebAssembly for browser HLS playback:
/// - Strips `failover-audio-*` duplicates so hls.js shows clean tracks & qualities
/// - Renames `NAME="..."` to real studio names (passed `\n`-separated)
/// - Sets `DEFAULT=YES,AUTOSELECT=YES` on `chosen_idx`
/// - Resolves relative playlist URIs against `master_url`
#[no_mangle]
pub extern "C" fn akari_rewrite_collaps_m3u8(
    m3u8_ptr: *const u8,
    m3u8_len: usize,
    base_ptr: *const u8,
    base_len: usize,
    names_ptr: *const u8,
    names_len: usize,
    chosen_idx: i32,
) -> usize {
    let master_text = read_str(m3u8_ptr, m3u8_len);
    let master_url = read_str(base_ptr, base_len);
    let voice_names: Vec<&str> = read_str(names_ptr, names_len).lines().collect();

    let base_no_q = master_url.split('?').next().unwrap_or(master_url);
    let base_prefix = base_no_q
        .rsplit_once('/')
        .map(|(d, _)| format!("{d}/"))
        .unwrap_or_else(|| base_no_q.to_string());
    let origin = master_url
        .find("://")
        .map(|s| {
            let after = &master_url[s + 3..];
            let end = after.find('/').unwrap_or(after.len());
            &master_url[..s + 3 + end]
        })
        .unwrap_or("");

    let mut out = String::with_capacity(master_text.len() + 256);
    let mut audio_idx = 0usize;
    let mut skip_next_uri = false;

    for raw_line in master_text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if skip_next_uri && !line.starts_with('#') {
            skip_next_uri = false;
            continue;
        }
        if line.starts_with("#EXT-X-MEDIA:") && line.contains("TYPE=AUDIO") {
            if !line.contains("GROUP-ID=\"audio0\"") {
                continue;
            }
            let this_idx = audio_idx;
            audio_idx += 1;
            let raw_name = voice_names
                .get(this_idx)
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            if raw_name.is_some_and(|n| n.eq_ignore_ascii_case("delete"))
                && chosen_idx != this_idx as i32
            {
                continue;
            }
            let mut updated = line.to_string();
            if let Some(nm) = raw_name {
                updated = replace_attr(&updated, "NAME", &nm.replace('"', "'"), true);
            }
            let is_def = if chosen_idx >= 0 {
                chosen_idx as usize == this_idx
            } else {
                this_idx == 0
            };
            updated = replace_attr(&updated, "DEFAULT", if is_def { "YES" } else { "NO" }, false);
            updated =
                replace_attr(&updated, "AUTOSELECT", if is_def { "YES" } else { "NO" }, false);
            if let Some(uri_pos) = updated.find("URI=\"") {
                let start = uri_pos + 5;
                if let Some(end_rel) = updated[start..].find('"') {
                    let abs = resolve_uri(&updated[start..start + end_rel], &base_prefix, origin);
                    updated = format!(
                        "{}URI=\"{}\"{}",
                        &updated[..uri_pos],
                        abs,
                        &updated[start + end_rel + 1..]
                    );
                }
            }
            out.push_str(&updated);
            out.push('\n');
            continue;
        }
        if line.starts_with("#EXT-X-STREAM-INF:") {
            if line.contains("AUDIO=\"failover-audio-") {
                skip_next_uri = true;
                continue;
            }
            out.push_str(line);
            out.push('\n');
            continue;
        }
        if !line.starts_with('#') {
            out.push_str(&resolve_uri(line, &base_prefix, origin));
            out.push('\n');
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    set_result(out.into_bytes())
}
