import { initializeApp, type FirebaseApp, getApps } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";
import { loadActiveFirebaseConfig, type AkariFirebaseConfig } from "./firebaseConfig";

export interface AkariCloudHandle {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  config: AkariFirebaseConfig;
}

let cachedHandle: AkariCloudHandle | null = null;

export function isCloudConfigured(): boolean {
  return loadActiveFirebaseConfig() !== null;
}

export function getCloudHandle(): AkariCloudHandle | null {
  if (cachedHandle) return cachedHandle;
  const config = loadActiveFirebaseConfig();
  if (!config) return null;

  const app = getApps().length > 0 ? getApps()[0] : initializeApp(config);
  const auth = getAuth(app);
  let db: Firestore;
  try {
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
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
