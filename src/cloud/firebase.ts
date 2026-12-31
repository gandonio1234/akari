import { initializeApp, type FirebaseApp, getApps } from "firebase/app";
import {
  browserLocalPersistence,
  getAuth,
  initializeAuth,
  type Auth,
} from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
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
let authFlowDepth = 0;

export function setAuthFlowActive(active: boolean): void {
  if (active) {
    authFlowDepth += 1;
  } else {
    authFlowDepth = Math.max(0, authFlowDepth - 1);
  }
}

export function isAuthFlowActive(): boolean {
  return authFlowDepth > 0;
}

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
  const platform = detectPlatform();
  let auth: Auth;
  if (platform === "linux") {
    // Default getAuth() uses indexedDBLocalPersistence, which deadlocks WebKitGTK on tauri://localhost.
    try {
      auth = initializeAuth(app, { persistence: browserLocalPersistence });
    } catch (err) {
      console.warn("[firebase] initializeAuth failed on linux, falling back to getAuth:", err);
      auth = getAuth(app);
    }
  } else {
    auth = getAuth(app);
  }
  let db: Firestore;
  try {
    // On Linux WebKitGTK (tauri://localhost), IndexedDB multi-tab leases and auto-detect WebChannel
    // frequently deadlock on startup. SQLite already persists all local progress/lists on disk,
    // so memoryLocalCache + experimentalForceLongPolling gives fast startup with zero hangs.
    db =
      platform === "linux"
        ? initializeFirestore(app, {
            experimentalForceLongPolling: true,
            localCache: memoryLocalCache(),
          })
        : platform === "web"
          ? initializeFirestore(app, {
              experimentalAutoDetectLongPolling: true,
              localCache: persistentLocalCache({
                tabManager: persistentMultipleTabManager(),
              }),
            })
          : initializeFirestore(app, {
              experimentalAutoDetectLongPolling: true,
              localCache: persistentLocalCache({
                tabManager: persistentSingleTabManager({ forceOwnership: true }),
              }),
            });
  } catch (err) {
    console.warn("[firebase] initializeFirestore failed, falling back to getFirestore:", err);
    db = getFirestore(app);
  }

  cachedHandle = { app, auth, db, config };
  return cachedHandle;
}

export function detectPlatform(): "android" | "windows" | "linux" | "web" {
  // Always report "web" when running in a browser (outside native Tauri shell)
  // so ModerationView clearly labels browser users as "Через браузер".
  if (
    typeof window !== "undefined" &&
    !(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  ) {
    return "web";
  }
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

let memoryDeviceId: string | null = null;

export function getOrCreateDeviceId(): string {
  const key = "akari_device_id";
  try {
    const existing = localStorage.getItem(key);
    if (existing && existing.length >= 12) return existing;
  } catch {
    if (memoryDeviceId) return memoryDeviceId;
  }
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const generated = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  memoryDeviceId = generated;
  try {
    localStorage.setItem(key, generated);
  } catch {
    // ignore storage errors in private mode
  }
  return generated;
}
