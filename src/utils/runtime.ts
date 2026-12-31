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
const API_FAIL_COOLDOWN_MS = 60_000;
const failedApiBases = new Map<string, number>();
let sessionApiBase: string | null = null;

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

export function isAllowedApiBase(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (typeof window !== "undefined" && window.location.protocol === "https:") {
      if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isTrustedQueryApiBase(raw: string): boolean {
  if (!isAllowedApiBase(raw) || typeof window === "undefined") return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.origin === window.location.origin || isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isInFailCooldown(base: string): boolean {
  const failedAt = failedApiBases.get(base);
  if (!failedAt) return false;
  if (Date.now() - failedAt < API_FAIL_COOLDOWN_MS) return true;
  failedApiBases.delete(base);
  return false;
}

export function markWebApiBaseFailed(base: string): void {
  const clean = base.replace(/\/+$/, "");
  if (clean) failedApiBases.set(clean, Date.now());
}

export function getSavedWebApiBase(): string | null {
  try {
    const injected = (window as unknown as { __AKARI_API_BASE__?: string }).__AKARI_API_BASE__;
    if (injected && isAllowedApiBase(injected)) {
      return injected.replace(/\/+$/, "");
    }
    // Security: never persist arbitrary ?api= query parameters into localStorage.
    // Only allow same-origin or loopback for the current session to prevent persistent RPC hijacking.
    if (sessionApiBase && isTrustedQueryApiBase(sessionApiBase)) {
      return sessionApiBase;
    }
    const qs = new URLSearchParams(window.location.search).get("api");
    if (qs && isTrustedQueryApiBase(qs)) {
      sessionApiBase = new URL(qs.trim()).origin;
      return sessionApiBase;
    }
    const saved = localStorage.getItem(API_BASE_KEY);
    if (saved && isAllowedApiBase(saved)) {
      return new URL(saved.trim()).origin;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveWebApiBase(url: string | null): void {
  try {
    sessionApiBase = null;
    if (!url || !url.trim()) {
      localStorage.removeItem(API_BASE_KEY);
    } else if (isAllowedApiBase(url.trim())) {
      const clean = new URL(url.trim()).origin;
      failedApiBases.delete(clean);
      localStorage.setItem(API_BASE_KEY, clean);
    }
  } catch {
    // ignore
  }
}

let probedSameOrigin: string | null | undefined = undefined;
let probeInFlight: Promise<string | null> | null = null;

export function resetWebApiProbeCache(): void {
  probedSameOrigin = undefined;
  probeInFlight = null;
  failedApiBases.clear();
}

/**
 * Probes once whether the site is served directly by our Rust `akari-web` Axum server.
 * Skips probing on static Firebase Hosting (`*.web.app` / `*.firebaseapp.com`) to save latency.
 */
export async function resolveActiveWebApiBase(): Promise<string | null> {
  const explicit = getSavedWebApiBase();
  if (explicit) {
    return isInFailCooldown(explicit) ? null : explicit;
  }
  if (probedSameOrigin !== undefined) {
    if (probedSameOrigin && isInFailCooldown(probedSameOrigin)) return null;
    return probedSameOrigin;
  }
  if (typeof window === "undefined") {
    probedSameOrigin = null;
    return null;
  }
  const host = window.location.hostname.toLowerCase();
  if (host.endsWith(".web.app") || host.endsWith(".firebaseapp.com") || host.endsWith("github.io")) {
    probedSameOrigin = null;
    return null;
  }
  if (probeInFlight) return probeInFlight;

  probeInFlight = (async () => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 900);
    try {
      const resp = await fetch("/api/health", { signal: ctrl.signal });
      if (resp.ok) {
        const j = (await resp.json()) as { engine?: string };
        if (j && j.engine === "akari-web-rust") {
          probedSameOrigin = window.location.origin;
          return probedSameOrigin;
        }
      }
    } catch {
      // Static host or offline
    } finally {
      window.clearTimeout(timer);
      probeInFlight = null;
    }
    probedSameOrigin = null;
    return null;
  })();

  return probeInFlight;
}
