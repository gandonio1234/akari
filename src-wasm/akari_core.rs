use std::cell::RefCell;
use std::cmp::Ordering;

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

fn fix_srt_timestamp_token(tok: &str) -> String {
    // Convert `HH:MM:SS,m[mm]` or `MM:SS,m[mm]` decimal comma to dot.
    let bytes = tok.as_bytes();
    let mut out = String::with_capacity(tok.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b',' && i > 0 && bytes[i - 1].is_ascii_digit() {
            let mut d_end = i + 1;
            while d_end < bytes.len() && bytes[d_end].is_ascii_digit() {
                d_end += 1;
            }
            let ms_len = d_end - (i + 1);
            let has_colon_before = tok[..i].contains(':');
            if has_colon_before && (1..=3).contains(&ms_len) {
                out.push('.');
                out.push_str(&tok[i + 1..d_end]);
                i = d_end;
                continue;
            }
        }
        let ch = tok[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn convert_srt_cue_line(trimmed: &str) -> String {
    let Some((left, rest)) = trimmed.split_once("-->") else {
        return trimmed.to_string();
    };
    let left_fixed = fix_srt_timestamp_token(left.trim_end());
    let rest_trim = rest.trim_start();
    let (end_tok, settings) = match rest_trim.find(char::is_whitespace) {
        Some(idx) => (&rest_trim[..idx], &rest_trim[idx..]),
        None => (rest_trim, ""),
    };
    let end_fixed = fix_srt_timestamp_token(end_tok);
    format!("{left_fixed} --> {end_fixed}{settings}")
}

/// Converts SubRip (`.srt`) text to WebVTT (`.vtt`) inside WebAssembly.
#[no_mangle]
pub extern "C" fn akari_srt_to_vtt(ptr: *const u8, len: usize) -> usize {
    let raw = read_str(ptr, len);
    let cleaned = raw
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let lead_trimmed = cleaned.trim_start();
    if lead_trimmed.starts_with("WEBVTT") {
        return set_result(lead_trimmed.as_bytes().to_vec());
    }
    let mut out = String::with_capacity(cleaned.len() + 32);
    out.push_str("WEBVTT\n\n");
    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed.contains("-->") {
            out.push_str(&convert_srt_cue_line(trimmed));
            out.push('\n');
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    set_result(out.into_bytes())
}

fn contains_word_prefix(haystack: &str, needle: &str, require_end_boundary: bool) -> bool {
    let mut offset = 0usize;
    while let Some(rel) = haystack[offset..].find(needle) {
        let start = offset + rel;
        let end = start + needle.len();
        let before_ok = haystack[..start]
            .chars()
            .next_back()
            .map(|c| !c.is_alphanumeric())
            .unwrap_or(true);
        let after_ok = if require_end_boundary {
            haystack[end..]
                .chars()
                .next()
                .map(|c| !c.is_alphanumeric())
                .unwrap_or(true)
        } else {
            true
        };
        if before_ok && after_ok {
            return true;
        }
        let step = haystack[start..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        offset = start + step;
    }
    false
}

/// Returns packed code:
/// lower nibble (lang): 0 = RU, 1 = UA, 2 = EN, 3 = KK
/// upper nibble (kind): 0 = dub, 16 = sub, 32 = orig
#[no_mangle]
pub extern "C" fn akari_classify_track(ptr: *const u8, len: usize) -> u32 {
    let low = read_str(ptr, len).to_lowercase();
    let is_ua = low.contains("укр")
        || low.contains("ukr")
        || contains_word_prefix(&low, "ua", true)
        || low.contains("ledoyen")
        || low.contains("postmodern")
        || contains_word_prefix(&low, "ictv", true)
        || low.contains("1+1")
        || low.contains("новий канал")
        || contains_word_prefix(&low, "к1", true)
        || low.contains("цікава");
    let is_orig = low.contains("eng.orig")
        || contains_word_prefix(&low, "original", true)
        || low.contains("оригинал")
        || low.contains("оригінал")
        || low.contains("english")
        || contains_word_prefix(&low, "англ", false);
    let is_sub = low.contains("субт")
        || contains_word_prefix(&low, "sub", true)
        || contains_word_prefix(&low, "subs", true)
        || contains_word_prefix(&low, "subtitles", true)
        || contains_word_prefix(&low, "subtitle", true)
        || contains_word_prefix(&low, "subbed", true)
        || low.contains("фсаб");
    let is_kaz = contains_word_prefix(&low, "kaz", true)
        || low.contains("казах")
        || low.contains("қазақ");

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

#[derive(Debug, Eq, PartialEq)]
struct Semver<'a> {
    major: u32,
    minor: u32,
    patch: u32,
    pre: Option<&'a str>,
}

fn parse_semver(s: &str) -> Semver<'_> {
    let clean = s.trim().trim_start_matches(['v', 'V']);
    let no_build = clean.split('+').next().unwrap_or(clean);
    let (core, pre) = match no_build.split_once('-') {
        Some((c, p)) if !p.is_empty() => (c, Some(p)),
        Some((c, _)) => (c, None),
        None => (no_build, None),
    };
    let mut parts = core.split('.').map(|p| {
        p.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u32>()
            .unwrap_or(0)
    });
    Semver {
        major: parts.next().unwrap_or(0),
        minor: parts.next().unwrap_or(0),
        patch: parts.next().unwrap_or(0),
        pre,
    }
}

fn cmp_prerelease(a: &str, b: &str) -> Ordering {
    let mut ai = a.split('.');
    let mut bi = b.split('.');
    loop {
        match (ai.next(), bi.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) => {
                if x == y {
                    continue;
                }
                let xn = x.parse::<u64>().ok();
                let yn = y.parse::<u64>().ok();
                let ord = match (xn, yn) {
                    (Some(nx), Some(ny)) => nx.cmp(&ny),
                    (Some(_), None) => Ordering::Less,
                    (None, Some(_)) => Ordering::Greater,
                    (None, None) => x.cmp(y),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

fn compare_semver_str(a: &str, b: &str) -> i32 {
    let sa = parse_semver(a);
    let sb = parse_semver(b);
    let core_ord = (sa.major, sa.minor, sa.patch).cmp(&(sb.major, sb.minor, sb.patch));
    let ord = if core_ord != Ordering::Equal {
        core_ord
    } else {
        match (sa.pre, sb.pre) {
            (None, None) => Ordering::Equal,
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (Some(pa), Some(pb)) => cmp_prerelease(pa, pb),
        }
    };
    match ord {
        Ordering::Less => -1,
        Ordering::Equal => 0,
        Ordering::Greater => 1,
    }
}

#[no_mangle]
pub extern "C" fn akari_compare_semver(
    a_ptr: *const u8,
    a_len: usize,
    b_ptr: *const u8,
    b_len: usize,
) -> i32 {
    compare_semver_str(read_str(a_ptr, a_len), read_str(b_ptr, b_len))
}

fn find_attr_span(line: &str, key: &str, quoted: bool) -> Option<(usize, usize)> {
    let prefix = if quoted {
        format!("{key}=\"")
    } else {
        format!("{key}=")
    };
    let mut offset = 0usize;
    while let Some(rel) = line[offset..].find(&prefix) {
        let start = offset + rel;
        let prev_ok = line[..start]
            .chars()
            .next_back()
            .map(|c| c == ':' || c == ',' || c.is_ascii_whitespace())
            .unwrap_or(true);
        if prev_ok {
            let val_start = start + prefix.len();
            let rest = &line[val_start..];
            let val_end_rel = if quoted {
                rest.find('"').unwrap_or(rest.len())
            } else {
                rest.find(',').unwrap_or(rest.len())
            };
            return Some((val_start, val_start + val_end_rel));
        }
        offset = start + key.len();
    }
    None
}

fn get_attr_value<'a>(line: &'a str, key: &str, quoted: bool) -> Option<&'a str> {
    let (s, e) = find_attr_span(line, key, quoted)?;
    Some(&line[s..e])
}

fn set_attr(line: &str, key: &str, value: &str, quoted: bool) -> String {
    if let Some((val_start, val_end)) = find_attr_span(line, key, quoted) {
        return format!("{}{value}{}", &line[..val_start], &line[val_end..]);
    }
    if quoted {
        format!("{line},{key}=\"{value}\"")
    } else {
        format!("{line},{key}={value}")
    }
}

fn resolve_uri(raw: &str, base_prefix: &str, origin: &str) -> String {
    let clean = raw.trim().replace(['\r', '\n'], "");
    if clean.is_empty() {
        return String::new();
    }
    let low = clean.to_ascii_lowercase();
    if low.starts_with("http://") || low.starts_with("https://") {
        clean
    } else if clean.starts_with("//") {
        format!("https:{clean}")
    } else if low.starts_with("javascript:")
        || low.starts_with("data:")
        || low.starts_with("vbscript:")
        || low.starts_with("file:")
    {
        String::new()
    } else if clean.starts_with('/') {
        format!("{origin}{clean}")
    } else {
        format!("{base_prefix}{}", clean.strip_prefix("./").unwrap_or(&clean))
    }
}

fn rewrite_collaps_m3u8_impl(master_text: &str, master_url: &str, voice_names_raw: &str, chosen_idx: i32) -> String {
    let voice_names: Vec<&str> = voice_names_raw.lines().collect();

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

    // Determine primary audio GROUP-ID: prefer "audio0", else first non-failover group.
    let mut has_audio0 = false;
    let mut fallback_group: Option<String> = None;
    let mut candidate_indices: Vec<usize> = Vec::new();

    for raw_line in master_text.lines() {
        let line = raw_line.trim();
        if line.starts_with("#EXT-X-MEDIA:") && line.contains("TYPE=AUDIO") {
            let gid = get_attr_value(line, "GROUP-ID", true);
            if gid == Some("audio0") {
                has_audio0 = true;
                break;
            }
            if fallback_group.is_none() {
                if let Some(g) = gid {
                    if !g.to_ascii_lowercase().starts_with("failover-") {
                        fallback_group = Some(g.to_string());
                    }
                }
            }
        }
    }

    let is_primary_audio = |line: &str| -> bool {
        let gid = get_attr_value(line, "GROUP-ID", true);
        if has_audio0 {
            gid == Some("audio0")
        } else if let Some(ref fg) = fallback_group {
            gid == Some(fg.as_str())
        } else {
            gid.map(|g| !g.to_ascii_lowercase().starts_with("failover-"))
                .unwrap_or(true)
        }
    };

    // First pass over primary audio lines to pick live (non-"delete") default track.
    let mut total_primary = 0usize;
    for raw_line in master_text.lines() {
        let line = raw_line.trim();
        if line.starts_with("#EXT-X-MEDIA:") && line.contains("TYPE=AUDIO") && is_primary_audio(line) {
            let this_idx = total_primary;
            total_primary += 1;
            let is_del = voice_names
                .get(this_idx)
                .map(|s| s.trim().eq_ignore_ascii_case("delete"))
                .unwrap_or(false);
            if !is_del {
                candidate_indices.push(this_idx);
            }
        }
    }

    let keep_deleted_fallback = candidate_indices.is_empty() && total_primary > 0;
    let default_idx = if chosen_idx >= 0 && candidate_indices.contains(&(chosen_idx as usize)) {
        chosen_idx as usize
    } else if let Some(&first_live) = candidate_indices.first() {
        first_live
    } else if chosen_idx >= 0 && (chosen_idx as usize) < total_primary {
        chosen_idx as usize
    } else {
        0
    };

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
            if !is_primary_audio(line) {
                continue;
            }
            let this_idx = audio_idx;
            audio_idx += 1;
            let raw_name = voice_names
                .get(this_idx)
                .map(|s| s.trim())
                .filter(|s| !s.is_empty());
            let is_del = raw_name.is_some_and(|n| n.eq_ignore_ascii_case("delete"));
            if is_del && !keep_deleted_fallback {
                continue;
            }
            let mut updated = line.to_string();
            if let Some(nm) = raw_name {
                if !is_del {
                    updated = set_attr(&updated, "NAME", &nm.replace(['"', '\r', '\n'], "'"), true);
                }
            }
            let is_def = this_idx == default_idx;
            updated = set_attr(&updated, "DEFAULT", if is_def { "YES" } else { "NO" }, false);
            updated = set_attr(&updated, "AUTOSELECT", if is_def { "YES" } else { "NO" }, false);
            if let Some((val_start, val_end)) = find_attr_span(&updated, "URI", true) {
                let abs = resolve_uri(&updated[val_start..val_end], &base_prefix, origin);
                if abs.is_empty() {
                    continue;
                }
                updated = format!("{}{abs}{}", &updated[..val_start], &updated[val_end..]);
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
            let resolved = resolve_uri(line, &base_prefix, origin);
            if !resolved.is_empty() {
                out.push_str(&resolved);
                out.push('\n');
            }
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// Rewrites a Collaps `master.m3u8` playlist directly in WebAssembly for browser HLS playback:
/// - Strips failover audio duplicates so hls.js shows clean tracks & qualities
/// - Renames `NAME="..."` to real studio names (passed `\n`-separated)
/// - Ensures `DEFAULT=YES,AUTOSELECT=YES` lands on a live track (adds attrs if absent)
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
    let out = rewrite_collaps_m3u8_impl(
        read_str(m3u8_ptr, m3u8_len),
        read_str(base_ptr, base_len),
        read_str(names_ptr, names_len),
        chosen_idx,
    );
    set_result(out.into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_srt(raw: &str) -> String {
        let len = akari_srt_to_vtt(raw.as_ptr(), raw.len());
        let s = unsafe { std::slice::from_raw_parts(akari_result_ptr(), len) };
        String::from_utf8(s.to_vec()).unwrap()
    }

    fn run_classify(s: &str) -> u32 {
        akari_classify_track(s.as_ptr(), s.len())
    }

    #[test]
    fn srt_to_vtt_handles_leading_newlines_and_short_ms() {
        let already = "\n\nWEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n";
        assert!(run_srt(already).starts_with("WEBVTT\n"));

        let srt = "\u{feff}1\r\n00:00:01,50 --> 00:00:04,5\r\nПривет, 1,234 мир!\r\n";
        let vtt = run_srt(srt);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.50 --> 00:00:04.5"));
        assert!(vtt.contains("Привет, 1,234 мир!"));
    }

    #[test]
    fn classify_track_uses_word_boundaries() {
        assert_eq!(run_classify("Submarine"), 0);
        assert_eq!(run_classify("Блок1"), 0);
        assert_eq!(run_classify("К1"), 1);
        assert_eq!(run_classify("LeDoyen [UA]"), 1);
        assert_eq!(run_classify("English Sub"), 16);
        assert_eq!(run_classify("AniLibria_Sub"), 16);
        assert_eq!(run_classify("Українські субтитри"), 17);
        assert_eq!(run_classify("Eng.Original"), 34);
        assert_eq!(run_classify("Англ. оригинал"), 34);
        assert_eq!(run_classify("KazDub"), 0);
        assert_eq!(run_classify("KAZ"), 3);
    }

    #[test]
    fn semver_handles_prerelease_and_build_metadata() {
        assert_eq!(compare_semver_str("6.1.0-beta", "6.1.0"), -1);
        assert_eq!(compare_semver_str("6.1.0", "6.1.0-beta"), 1);
        assert_eq!(compare_semver_str("6.1.0-alpha.2", "6.1.0-alpha.10"), -1);
        assert_eq!(compare_semver_str("v6.1.0+build.1", "6.1.0"), 0);
        assert_eq!(compare_semver_str("6.0.9", "6.1.0"), -1);
    }

    #[test]
    fn set_attr_avoids_suffix_collisions_and_appends_missing() {
        let line = "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio0\",GROUP-NAME=\"orig\",NAME=\"a1\",URI=\"a.m3u8\"";
        let renamed = set_attr(line, "NAME", "LostFilm", true);
        assert!(renamed.contains("GROUP-NAME=\"orig\""));
        assert!(renamed.contains(",NAME=\"LostFilm\""));
        let with_def = set_attr(&renamed, "DEFAULT", "YES", false);
        assert!(with_def.ends_with(",DEFAULT=YES"));
        assert!(set_attr(&with_def, "DEFAULT", "NO", false).contains("DEFAULT=NO"));
    }

    #[test]
    fn rewrite_m3u8_handles_audio1_and_deleted_default_and_unsafe_uri() {
        let m3u8 = "\
#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio1\",NAME=\"trk0\",URI=\"a0.m3u8\"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio1\",NAME=\"trk1\",DEFAULT=NO,AUTOSELECT=NO,URI=\"/a1.m3u8\"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"audio1\",NAME=\"bad\",URI=\"javascript:alert(1)\"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"failover-audio-1\",NAME=\"dup\",URI=\"dup.m3u8\"
#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO=\"audio1\"
720/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1000,AUDIO=\"failover-audio-1\"
720_fail/index.m3u8
";
        let out = rewrite_collaps_m3u8_impl(
            m3u8,
            "https://cdn.example/hls/master.m3u8?token=1",
            "delete\nHDRezka Studio\nEvil",
            0,
        );
        assert!(!out.contains("trk0"));
        assert!(!out.contains("javascript:"));
        assert!(!out.contains("failover-audio-1"));
        assert!(!out.contains("720_fail"));
        assert!(out.contains("NAME=\"HDRezka Studio\""));
        assert!(out.contains("DEFAULT=YES"));
        assert!(out.contains("AUTOSELECT=YES"));
        assert!(out.contains("URI=\"https://cdn.example/a1.m3u8\""));
        assert!(out.contains("https://cdn.example/hls/720/index.m3u8"));
    }
}
