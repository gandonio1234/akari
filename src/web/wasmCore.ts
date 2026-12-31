/**
 * Real compiled Rust -> WebAssembly core (`akari_core.wasm`).
 * Runs SRT->VTT conversion, track classification, semver comparison, and Collaps `master.m3u8`
 * rewriting directly inside any browser, with safe JS fallbacks if WASM is disabled.
 */

interface AkariWasmExports {
  memory: WebAssembly.Memory;
  akari_wasm_version: () => number;
  akari_alloc: (len: number) => number;
  akari_dealloc: (ptr: number, len: number) => void;
  akari_result_ptr: () => number;
  akari_result_len: () => number;
  akari_srt_to_vtt: (ptr: number, len: number) => number;
  akari_classify_track: (ptr: number, len: number) => number;
  akari_compare_semver: (aPtr: number, aLen: number, bPtr: number, bLen: number) => number;
  akari_rewrite_collaps_m3u8: (
    mPtr: number,
    mLen: number,
    bPtr: number,
    bLen: number,
    nPtr: number,
    nLen: number,
    chosenIdx: number
  ) => number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

let wasmExports: AkariWasmExports | null = null;
let loadPromise: Promise<boolean> | null = null;
let lastFailAt = 0;
let wasmVersion = 0;
const WASM_RETRY_COOLDOWN_MS = 15_000;
const WASM_FETCH_TIMEOUT_MS = 8_000;

export function isWasmActive(): boolean {
  return wasmExports !== null;
}

export function getWasmVersion(): number {
  return wasmVersion;
}

export async function ensureAkariWasm(): Promise<boolean> {
  if (wasmExports) return true;
  if (typeof WebAssembly === "undefined") return false;
  if (loadPromise) return loadPromise;
  if (lastFailAt > 0 && Date.now() - lastFailAt < WASM_RETRY_COOLDOWN_MS) return false;

  loadPromise = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), WASM_FETCH_TIMEOUT_MS);
    try {
      const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || "/";
      const url = `${base.replace(/\/+$/, "")}/akari_core.wasm`;
      const resp = await fetch(url, { signal: ctrl.signal });
      if (!resp.ok) {
        lastFailAt = Date.now();
        return false;
      }
      const bytes = await resp.arrayBuffer();
      const instantiated = await WebAssembly.instantiate(bytes, {});
      const ex = instantiated.instance.exports as unknown as AkariWasmExports;
      if (typeof ex.akari_wasm_version !== "function") {
        lastFailAt = Date.now();
        return false;
      }
      wasmExports = ex;
      wasmVersion = ex.akari_wasm_version();
      lastFailAt = 0;
      return true;
    } catch {
      lastFailAt = Date.now();
      return false;
    } finally {
      clearTimeout(timer);
      loadPromise = null;
    }
  })();

  return loadPromise;
}

function writeUtf8(ex: AkariWasmExports, text: string): [number, number] {
  const bytes = enc.encode(text);
  const len = Math.max(1, bytes.length);
  const ptr = ex.akari_alloc(len);
  if (bytes.length > 0) {
    new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  }
  return [ptr, bytes.length];
}

function readResult(ex: AkariWasmExports): string {
  const ptr = ex.akari_result_ptr();
  const len = ex.akari_result_len();
  if (len === 0) return "";
  return dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
}

function isWordBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  return !/[\p{L}\p{N}]/u.test(ch);
}

function hasWordToken(low: string, token: string): boolean {
  let pos = 0;
  while (true) {
    const idx = low.indexOf(token, pos);
    if (idx === -1) return false;
    const before = idx > 0 ? low[idx - 1] : undefined;
    const after = idx + token.length < low.length ? low[idx + token.length] : undefined;
    if (isWordBoundaryChar(before) && isWordBoundaryChar(after)) return true;
    pos = idx + 1;
  }
}

function replaceAttrExact(line: string, key: string, value: string, quoted: boolean): string {
  const prefix = quoted ? `${key}="` : `${key}=`;
  let searchFrom = 0;
  while (true) {
    const idx = line.indexOf(prefix, searchFrom);
    if (idx === -1) {
      const sep = line.endsWith(":") || line.endsWith(",") ? "" : ",";
      return quoted ? `${line}${sep}${key}="${value}"` : `${line}${sep}${key}=${value}`;
    }
    const prev = idx > 0 ? line[idx - 1] : "";
    if (prev === "," || prev === ":" || idx === 0) {
      const valStart = idx + prefix.length;
      const rest = line.slice(valStart);
      const endRel = quoted ? rest.indexOf('"') : rest.indexOf(",");
      const after = endRel === -1 ? "" : rest.slice(endRel);
      return `${line.slice(0, idx)}${prefix}${value}${after}`;
    }
    searchFrom = idx + 1;
  }
}

function classifyTrackJs(name: string): number {
  const low = name.toLowerCase();
  const isUa =
    low.includes("укр") ||
    low.includes("ukr") ||
    low.includes("[ua]") ||
    low.includes("ledoyen") ||
    low.includes("postmodern") ||
    low.includes("ictv") ||
    low.includes("1+1") ||
    low.includes("новий канал") ||
    hasWordToken(low, "к1") ||
    low.includes("цікава");
  const isOrig =
    low.includes("eng.orig") ||
    low.includes("original") ||
    low.includes("оригинал") ||
    low.includes("оригінал") ||
    low.includes("english") ||
    low.includes("англ");
  const isSub =
    low.includes("субт") ||
    hasWordToken(low, "sub") ||
    hasWordToken(low, "subs") ||
    low.includes("subtitle") ||
    low.includes("subtitles");
  const isKaz = hasWordToken(low, "kaz") || low.includes("казах") || low.includes("қазақ");
  return isSub ? 16 | (isUa ? 1 : 0) : isOrig ? 34 : isUa ? 1 : isKaz ? 3 : 0;
}

export function classifyTrackWasm(name: string): {
  language: "RU" | "UA" | "EN" | "KK";
  kind: "dub" | "sub" | "orig";
  tag: string;
} {
  let code = -1;
  if (wasmExports) {
    let ptr = 0;
    let len = 0;
    try {
      [ptr, len] = writeUtf8(wasmExports, name);
      code = wasmExports.akari_classify_track(ptr, len);
    } catch {
      code = -1;
    } finally {
      if (ptr) {
        try {
          wasmExports.akari_dealloc(ptr, Math.max(1, len));
        } catch {
          // ignore
        }
      }
    }
  }
  if (code < 0) {
    code = classifyTrackJs(name);
  }

  const langCode = code & 0x0f;
  const kindCode = code & 0xf0;
  const language: "RU" | "UA" | "EN" | "KK" =
    langCode === 1 ? "UA" : langCode === 2 ? "EN" : langCode === 3 ? "KK" : "RU";
  const kind: "dub" | "sub" | "orig" =
    kindCode === 16 ? "sub" : kindCode === 32 ? "orig" : "dub";
  const tag =
    kind === "sub"
      ? language === "UA"
        ? "[Суб UA]"
        : "[Суб RU]"
      : kind === "orig"
        ? "[Оригинал]"
        : language === "UA"
          ? "[UA]"
          : language === "KK"
            ? "[KZ]"
            : "[RU]";
  return { language, kind, tag };
}

function srtToVttJs(raw: string): string {
  const cleaned = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trimmedStart = cleaned.trimStart();
  if (trimmedStart.startsWith("WEBVTT")) return trimmedStart;
  const lines = cleaned.split("\n").map((line) =>
    line.includes("-->") ? line.replace(/(\d{2}:\d{2}:\d{2}),(\d{2,3})/g, "$1.$2") : line
  );
  return "WEBVTT\n\n" + lines.join("\n");
}

export function srtToVttWasm(raw: string): string {
  if (wasmExports) {
    let ptr = 0;
    let len = 0;
    try {
      [ptr, len] = writeUtf8(wasmExports, raw);
      wasmExports.akari_srt_to_vtt(ptr, len);
      const out = readResult(wasmExports);
      if (out.startsWith("WEBVTT")) return out;
    } catch {
      // fall through to JS fallback
    } finally {
      if (ptr) {
        try {
          wasmExports.akari_dealloc(ptr, Math.max(1, len));
        } catch {
          // ignore
        }
      }
    }
  }
  return srtToVttJs(raw);
}

function rewriteCollapsM3u8Js(
  masterText: string,
  masterUrl: string,
  voiceNames: string[],
  chosenIdx: number
): string {
  const baseNoQ = masterUrl.split("?")[0];
  const basePrefix = baseNoQ.slice(0, baseNoQ.lastIndexOf("/") + 1);
  const originMatch = masterUrl.match(/^https?:\/\/[^/]+/);
  const origin = originMatch ? originMatch[0] : "";
  const resolve = (u: string) => {
    if (u.startsWith("http://") || u.startsWith("https://")) return u;
    if (u.startsWith("//")) return `https:${u}`;
    if (u.startsWith("/")) return `${origin}${u}`;
    return `${basePrefix}${u.replace(/^\.\//, "")}`;
  };

  const rawLines = masterText.split(/\r?\n/);
  let targetGroup = "audio0";
  const hasAudio0 = rawLines.some(
    (l) => l.includes("#EXT-X-MEDIA:") && l.includes("TYPE=AUDIO") && l.includes('GROUP-ID="audio0"')
  );
  if (!hasAudio0) {
    const firstAudio = rawLines.find((l) => l.includes("#EXT-X-MEDIA:") && l.includes("TYPE=AUDIO"));
    const grpMatch = firstAudio?.match(/GROUP-ID="([^"]+)"/);
    if (grpMatch) targetGroup = grpMatch[1];
  }

  const survivingIndices: number[] = [];
  let scanIdx = 0;
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (line.startsWith("#EXT-X-MEDIA:") && line.includes("TYPE=AUDIO") && line.includes(`GROUP-ID="${targetGroup}"`)) {
      const i = scanIdx++;
      const nm = (voiceNames[i] ?? "").trim().toLowerCase();
      if (nm !== "delete") survivingIndices.push(i);
    }
  }
  const effectiveDefaultIdx =
    survivingIndices.includes(chosenIdx)
      ? chosenIdx
      : survivingIndices.length > 0
        ? survivingIndices[0]
        : chosenIdx >= 0
          ? chosenIdx
          : 0;

  let audioIdx = 0;
  let skipNext = false;
  const out: string[] = [];
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (skipNext && !line.startsWith("#")) {
      skipNext = false;
      continue;
    }
    if (line.startsWith("#EXT-X-MEDIA:") && line.includes("TYPE=AUDIO")) {
      if (!line.includes(`GROUP-ID="${targetGroup}"`)) continue;
      const i = audioIdx++;
      const nm = (voiceNames[i] ?? "").trim();
      if (nm.toLowerCase() === "delete" && i !== effectiveDefaultIdx) continue;
      let u = line;
      if (nm) u = replaceAttrExact(u, "NAME", nm.replace(/"/g, "'"), true);
      const isDef = i === effectiveDefaultIdx;
      u = replaceAttrExact(u, "DEFAULT", isDef ? "YES" : "NO", false);
      u = replaceAttrExact(u, "AUTOSELECT", isDef ? "YES" : "NO", false);
      u = u.replace(/URI="([^"]+)"/, (_, raw) => `URI="${resolve(raw)}"`);
      out.push(u);
      continue;
    }
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      if (line.includes('AUDIO="failover-audio-')) {
        skipNext = true;
        continue;
      }
      out.push(line);
      continue;
    }
    out.push(line.startsWith("#") ? line : resolve(line));
  }
  return out.join("\n") + "\n";
}

export function rewriteCollapsM3u8Wasm(
  masterText: string,
  masterUrl: string,
  voiceNames: string[],
  chosenIdx: number
): string {
  if (wasmExports) {
    let mPtr = 0, mLen = 0, bPtr = 0, bLen = 0, nPtr = 0, nLen = 0;
    try {
      [mPtr, mLen] = writeUtf8(wasmExports, masterText);
      [bPtr, bLen] = writeUtf8(wasmExports, masterUrl);
      [nPtr, nLen] = writeUtf8(wasmExports, voiceNames.join("\n"));
      wasmExports.akari_rewrite_collaps_m3u8(mPtr, mLen, bPtr, bLen, nPtr, nLen, chosenIdx);
      const out = readResult(wasmExports);
      if (out.includes("#EXTM3U")) return out;
    } catch {
      // fall through to JS fallback
    } finally {
      try {
        if (mPtr) wasmExports.akari_dealloc(mPtr, Math.max(1, mLen));
        if (bPtr) wasmExports.akari_dealloc(bPtr, Math.max(1, bLen));
        if (nPtr) wasmExports.akari_dealloc(nPtr, Math.max(1, nLen));
      } catch {
        // ignore
      }
    }
  }
  return rewriteCollapsM3u8Js(masterText, masterUrl, voiceNames, chosenIdx);
}

function parseSemverParts(s: string): { nums: [number, number, number]; pre: string } {
  const clean = s.trim().replace(/^v/i, "").split("+")[0];
  const dashIdx = clean.indexOf("-");
  const core = dashIdx === -1 ? clean : clean.slice(0, dashIdx);
  const pre = dashIdx === -1 ? "" : clean.slice(dashIdx + 1);
  const parts = core.split(".").map((n) => parseInt(n, 10) || 0);
  return { nums: [parts[0] || 0, parts[1] || 0, parts[2] || 0], pre };
}

function compareSemverJs(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] < pb.nums[i] ? -1 : 1;
  }
  if (!pa.pre && !pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : pa.pre > pb.pre ? 1 : 0;
}

export function compareSemverWasm(a: string, b: string): number {
  if (wasmExports) {
    let aPtr = 0, aLen = 0, bPtr = 0, bLen = 0;
    try {
      [aPtr, aLen] = writeUtf8(wasmExports, a);
      [bPtr, bLen] = writeUtf8(wasmExports, b);
      return wasmExports.akari_compare_semver(aPtr, aLen, bPtr, bLen);
    } catch {
      // fall through to JS
    } finally {
      try {
        if (aPtr) wasmExports.akari_dealloc(aPtr, Math.max(1, aLen));
        if (bPtr) wasmExports.akari_dealloc(bPtr, Math.max(1, bLen));
      } catch {
        // ignore
      }
    }
  }
  return compareSemverJs(a, b);
}
