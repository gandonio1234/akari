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
let wasmVersion = 0;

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

  loadPromise = (async () => {
    try {
      const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || "/";
      const url = `${base.replace(/\/+$/, "")}/akari_core.wasm`;
      const resp = await fetch(url);
      if (!resp.ok) return false;
      const bytes = await resp.arrayBuffer();
      const instantiated = await WebAssembly.instantiate(bytes, {});
      const ex = instantiated.instance.exports as unknown as AkariWasmExports;
      if (typeof ex.akari_wasm_version !== "function") return false;
      wasmExports = ex;
      wasmVersion = ex.akari_wasm_version();
      return true;
    } catch {
      return false;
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

export function classifyTrackWasm(name: string): {
  language: "RU" | "UA" | "EN" | "KK";
  kind: "dub" | "sub" | "orig";
  tag: string;
} {
  let code = -1;
  if (wasmExports) {
    const [ptr, len] = writeUtf8(wasmExports, name);
    code = wasmExports.akari_classify_track(ptr, len);
    wasmExports.akari_dealloc(ptr, Math.max(1, len));
  } else {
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
      low.includes("к1");
    const isOrig =
      low.includes("eng.orig") ||
      low.includes("original") ||
      low.includes("оригинал") ||
      low.includes("оригінал") ||
      low.includes("english");
    const isSub = low.includes("субт") || low.includes("sub");
    const isKaz = low.includes("kaz");
    code = isSub ? 16 | (isUa ? 1 : 0) : isOrig ? 34 : isUa ? 1 : isKaz ? 3 : 0;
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

export function srtToVttWasm(raw: string): string {
  if (wasmExports) {
    const [ptr, len] = writeUtf8(wasmExports, raw);
    wasmExports.akari_srt_to_vtt(ptr, len);
    const out = readResult(wasmExports);
    wasmExports.akari_dealloc(ptr, Math.max(1, len));
    return out;
  }
  const cleaned = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (cleaned.trimStart().startsWith("WEBVTT")) return cleaned;
  return "WEBVTT\n\n" + cleaned.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
}

export function rewriteCollapsM3u8Wasm(
  masterText: string,
  masterUrl: string,
  voiceNames: string[],
  chosenIdx: number
): string {
  if (wasmExports) {
    const [mPtr, mLen] = writeUtf8(wasmExports, masterText);
    const [bPtr, bLen] = writeUtf8(wasmExports, masterUrl);
    const [nPtr, nLen] = writeUtf8(wasmExports, voiceNames.join("\n"));
    wasmExports.akari_rewrite_collaps_m3u8(mPtr, mLen, bPtr, bLen, nPtr, nLen, chosenIdx);
    const out = readResult(wasmExports);
    wasmExports.akari_dealloc(mPtr, Math.max(1, mLen));
    wasmExports.akari_dealloc(bPtr, Math.max(1, bLen));
    wasmExports.akari_dealloc(nPtr, Math.max(1, nLen));
    return out;
  }
  // Safe JS fallback mirroring akari_core.rs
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
  let audioIdx = 0;
  let skipNext = false;
  const out: string[] = [];
  for (const rawLine of masterText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (skipNext && !line.startsWith("#")) {
      skipNext = false;
      continue;
    }
    if (line.startsWith("#EXT-X-MEDIA:") && line.includes("TYPE=AUDIO")) {
      if (!line.includes('GROUP-ID="audio0"')) continue;
      const i = audioIdx++;
      const nm = (voiceNames[i] ?? "").trim();
      if (nm.toLowerCase() === "delete" && i !== chosenIdx) continue;
      let u = line;
      if (nm) u = u.replace(/NAME="[^"]*"/, `NAME="${nm.replace(/"/g, "'")}"`);
      const isDef = i === (chosenIdx >= 0 ? chosenIdx : 0);
      u = u.replace(/DEFAULT=(?:YES|NO)/, `DEFAULT=${isDef ? "YES" : "NO"}`);
      u = u.replace(/AUTOSELECT=(?:YES|NO)/, `AUTOSELECT=${isDef ? "YES" : "NO"}`);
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

export function compareSemverWasm(a: string, b: string): number {
  if (wasmExports) {
    const [aPtr, aLen] = writeUtf8(wasmExports, a);
    const [bPtr, bLen] = writeUtf8(wasmExports, b);
    const r = wasmExports.akari_compare_semver(aPtr, aLen, bPtr, bLen);
    wasmExports.akari_dealloc(aPtr, Math.max(1, aLen));
    wasmExports.akari_dealloc(bPtr, Math.max(1, bLen));
    return r;
  }
  const p = (s: string) => s.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const [a0, a1, a2] = p(a);
  const [b0, b1, b2] = p(b);
  return a0 !== b0 ? (a0 < b0 ? -1 : 1) : a1 !== b1 ? (a1 < b1 ? -1 : 1) : a2 !== b2 ? (a2 < b2 ? -1 : 1) : 0;
}
