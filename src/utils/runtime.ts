/**
 * Runtime detection helpers separating Tauri native builds (Windows / Linux / Android)
 * from the browser-hosted Akari Web app (`akari-anime-cloud.web.app/app/` or self-hosted `akari-web`).
 */

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

export function isWebRuntime(): boolean {
  return !isTauriRuntime();
}

export type VisitorOs = "android" | "windows" | "linux" | "ios" | "macos" | "unknown";

export function detectVisitorOs(): VisitorOs {
  if (typeof navigator === "undefined") return "unknown";
  const ua = navigator.userAgent.toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return "ios";
  if (ua.includes("android")) return "android";
  if (ua.includes("windows") || ua.includes("win64")) return "windows";
  if (ua.includes("mac os") || ua.includes("macintosh")) return "macos";
  if (ua.includes("linux") || ua.includes("x11")) return "linux";
  return "unknown";
}

const API_BASE_KEY = "akari_web_api_url";

export function getSavedWebApiBase(): string | null {
  try {
    const injected = (window as unknown as { __AKARI_API_BASE__?: string }).__AKARI_API_BASE__;
    if (injected && /^https?:\/\//i.test(injected)) {
      return injected.replace(/\/+$/, "");
    }
    const qs = new URLSearchParams(window.location.search).get("api");
    if (qs && /^https?:\/\//i.test(qs)) {
      const clean = qs.replace(/\/+$/, "");
      localStorage.setItem(API_BASE_KEY, clean);
      return clean;
    }
    const saved = localStorage.getItem(API_BASE_KEY);
    if (saved && /^https?:\/\//i.test(saved)) {
      return saved.replace(/\/+$/, "");
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveWebApiBase(url: string | null): void {
  try {
    if (!url || !url.trim()) {
      localStorage.removeItem(API_BASE_KEY);
    } else if (/^https?:\/\//i.test(url.trim())) {
      localStorage.setItem(API_BASE_KEY, url.trim().replace(/\/+$/, ""));
    }
  } catch {
    // ignore
  }
}

let probedSameOrigin: string | null | undefined = undefined;

/**
 * Probes once whether the site is served directly by our Rust `akari-web` Axum server.
 * Skips probing on static Firebase Hosting (`*.web.app` / `*.firebaseapp.com`) to save latency.
 */
export async function resolveActiveWebApiBase(): Promise<string | null> {
  const explicit = getSavedWebApiBase();
  if (explicit) return explicit;
  if (probedSameOrigin !== undefined) return probedSameOrigin;
  if (typeof window === "undefined") {
    probedSameOrigin = null;
    return null;
  }
  const host = window.location.hostname.toLowerCase();
  if (host.endsWith(".web.app") || host.endsWith(".firebaseapp.com") || host.endsWith("github.io")) {
    probedSameOrigin = null;
    return null;
  }
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 900);
    const resp = await fetch("/api/health", { signal: ctrl.signal });
    window.clearTimeout(timer);
    if (resp.ok) {
      const j = (await resp.json()) as { engine?: string };
      if (j && j.engine === "akari-web-rust") {
        probedSameOrigin = window.location.origin;
        return probedSameOrigin;
      }
    }
  } catch {
    // Static host or offline
  }
  probedSameOrigin = null;
  return null;
}
