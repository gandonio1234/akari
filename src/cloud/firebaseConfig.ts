export interface AkariFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

/**
 * Firebase Spark (Free Forever) public client configuration.
 * Security is enforced server-side by `firestore.rules` (NOT by hiding these IDs).
 * This gets populated automatically once the Firebase project is created & linked.
 */
export const DEFAULT_FIREBASE_CONFIG: AkariFirebaseConfig = {
  apiKey: "AIzaSyByd80PkzkYx1bX4mKTdNhMsiXI6mf_pF8",
  authDomain: "akari-anime-cloud.firebaseapp.com",
  projectId: "akari-anime-cloud",
  storageBucket: "akari-anime-cloud.firebasestorage.app",
  messagingSenderId: "308813042225",
  appId: "1:308813042225:web:2663b1caafddbede4a3b10",
};

const STORAGE_KEY = "akari_firebase_config";

export function loadActiveFirebaseConfig(): AkariFirebaseConfig | null {
  if (
    DEFAULT_FIREBASE_CONFIG.apiKey &&
    DEFAULT_FIREBASE_CONFIG.projectId &&
    DEFAULT_FIREBASE_CONFIG.appId
  ) {
    return DEFAULT_FIREBASE_CONFIG;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AkariFirebaseConfig>;
      if (parsed.apiKey && parsed.projectId && parsed.appId) {
        return {
          apiKey: parsed.apiKey.trim(),
          authDomain: (parsed.authDomain || `${parsed.projectId}.firebaseapp.com`).trim(),
          projectId: parsed.projectId.trim(),
          storageBucket: (parsed.storageBucket || `${parsed.projectId}.firebasestorage.app`).trim(),
          messagingSenderId: (parsed.messagingSenderId || "").trim(),
          appId: parsed.appId.trim(),
        };
      }
    }
  } catch {
    // ignore malformed override
  }
  return null;
}

export function saveFirebaseConfigOverride(cfg: AkariFirebaseConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

export function clearFirebaseConfigOverride(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export const CREATOR_EMAIL = "gandonio1234@users.noreply.github.com";
export const GOOGLE_WEB_CLIENT_ID =
  "308813042225-36opvlbvbm100ivk7u5dbqocpobq003d.apps.googleusercontent.com";
