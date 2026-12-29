import { initializeApp, type FirebaseApp, getApps } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentSingleTabManager,
  type Firestore,
} from "firebase/firestore";
import { loadActiveFirebaseConfig, type AkariFirebaseConfig } from "./firebaseConfig";
import type { AkariUserProfile } from "./types";

export interface AkariCloudHandle {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  config: AkariFirebaseConfig;
}

const CACHED_PROFILE_KEY = "akari_cached_profile_v1";

let cachedHandle: AkariCloudHandle | null = null;

export function isCloudConfigured(): boolean {
  return loadActiveFirebaseConfig() !== null;
}

export function loadCachedProfile(): AkariUserProfile | null {
  try {
    const raw = localStorage.getItem(CACHED_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AkariUserProfile;
    if (parsed && typeof parsed.uid === "string" && parsed.uid.length > 0) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCachedProfile(profile: AkariUserProfile): void {
  try {
    localStorage.setItem(CACHED_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // ignore quota errors
  }
}

export function clearCachedProfile(): void {
  try {
    localStorage.removeItem(CACHED_PROFILE_KEY);
  } catch {
    // ignore
  }
}

export function getCloudHandle(): AkariCloudHandle | null {
  if (cachedHandle) return cachedHandle;
  const config = loadActiveFirebaseConfig();
  if (!config) return null;

  const app = getApps().length > 0 ? getApps()[0] : initializeApp(config);
  const auth = getAuth(app);
  const platform = detectPlatform();
  let db: Firestore;
  try {
    // On Linux WebKitGTK (tauri://localhost), IndexedDB multi-tab leases and raw WebChannel
    // frequently deadlock on startup. SQLite already persists all local progress/lists on disk,
    // so memoryLocalCache + autoDetectLongPolling gives instant (<100ms) startup with zero hangs!
    db = initializeFirestore(app, {
      experimentalAutoDetectLongPolling: true,
      localCache:
        platform === "linux"
          ? memoryLocalCache()
          : persistentLocalCache({
              tabManager: persistentSingleTabManager({ forceOwnership: true }),
            }),
    });
  } catch {
    db = getFirestore(app);
  }

  cachedHandle = { app, auth, db, config };
  return cachedHandle;
}

export function detectPlatform(): "android" | "windows" | "linux" | "web" {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent.toLowerCase() : "";
  if (
    ua.includes("android") ||
    (typeof window !== "undefined" &&
      Boolean((window as unknown as { AkariAndroid?: unknown }).AkariAndroid))
  ) {
    return "android";
  }
  if (ua.includes("windows") || ua.includes("win64")) return "windows";
  if (ua.includes("linux") || ua.includes("x11")) return "linux";
  return "web";
}

export function getOrCreateDeviceId(): string {
  const key = "akari_device_id";
  let existing = localStorage.getItem(key);
  if (existing && existing.length >= 12) return existing;
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  existing = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  localStorage.setItem(key, existing);
  return existing;
}
