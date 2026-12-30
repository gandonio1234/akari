import { invoke } from "@tauri-apps/api/core";

export type PerfModeSetting = "auto" | "lite" | "full";

const PERF_STORAGE_KEY = "akari_perf_mode";

let renderEnvLiteHint: boolean | null = null;

interface NetworkInfoLike {
  saveData?: boolean;
  effectiveType?: string;
  downlink?: number;
}

function getConnection(): NetworkInfoLike | undefined {
  if (typeof navigator === "undefined") return undefined;
  return (navigator as unknown as { connection?: NetworkInfoLike }).connection;
}

export function detectLowEndDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  if (renderEnvLiteHint === true) return true;
  const cores = navigator.hardwareConcurrency ?? 8;
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8;
  const isAndroid = /Android/i.test(navigator.userAgent);
  return cores <= 4 || mem <= 4 || (isAndroid && cores <= 6);
}

export async function probeRenderEnvLiteHint(): Promise<boolean> {
  if (renderEnvLiteHint !== null) return renderEnvLiteHint;
  try {
    renderEnvLiteHint = await invoke<boolean>("get_render_env_lite_hint");
  } catch {
    renderEnvLiteHint = false;
  }
  return renderEnvLiteHint;
}

export function detectSlowNetwork(): boolean {
  const conn = getConnection();
  if (!conn) return false;
  if (conn.saveData) return true;
  if (
    conn.effectiveType === "slow-2g" ||
    conn.effectiveType === "2g" ||
    conn.effectiveType === "3g"
  ) {
    return true;
  }
  if (typeof conn.downlink === "number" && conn.downlink > 0 && conn.downlink < 2.2) {
    return true;
  }
  return false;
}

export function loadPerfMode(): PerfModeSetting {
  try {
    const raw = localStorage.getItem(PERF_STORAGE_KEY);
    if (raw === "lite" || raw === "full" || raw === "auto") return raw;
  } catch {
    // ignore storage errors
  }
  return "auto";
}

export function isPerfLiteActive(setting: PerfModeSetting): boolean {
  if (setting === "lite") return true;
  if (setting === "full") return false;
  return detectLowEndDevice() || detectSlowNetwork();
}

export function applyPerfModeClass(setting: PerfModeSetting): boolean {
  const lite = isPerfLiteActive(setting);
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("perf-lite", lite);
  }
  try {
    localStorage.setItem(PERF_STORAGE_KEY, setting);
  } catch {
    // ignore
  }
  return lite;
}
