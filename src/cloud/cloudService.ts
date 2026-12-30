import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  deleteUser,
  getAdditionalUserInfo,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type Auth,
  type User,
} from "firebase/auth";
import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  type Firestore,
  type Unsubscribe,
} from "firebase/firestore";
import type { MangaProgress, UserListItem, WatchProgress } from "../types/anime";
import {
  clearCachedProfile,
  detectPlatform,
  getCloudHandle,
  getOrCreateDeviceId,
  loadCachedProfile,
  saveCachedProfile,
  setAuthFlowActive,
} from "./firebase";
import { CREATOR_UID } from "./firebaseConfig";
import type {
  AkariAnnouncement,
  AkariAuditLog,
  AkariFriend,
  AkariGlobalConfig,
  AkariInstallRecord,
  AkariReport,
  AkariReview,
  AkariRoomInvite,
  AkariStaffNote,
  AkariUserProfile,
  AuditTargetType,
  ReportKind,
  ReportStatus,
  ReportTargetType,
  RoomMember,
  RoomMessage,
  SyncPreferences,
  UserRole,
  WatchRoom,
} from "./types";

export function isUserActivelyBanned(
  profile: Pick<AkariUserProfile, "banned" | "bannedUntil"> | null | undefined,
  now = Date.now()
): boolean {
  if (!profile) return false;
  if (profile.banned) return true;
  return typeof profile.bannedUntil === "number" && profile.bannedUntil > now;
}

export function isUserActivelyMuted(
  profile: Pick<AkariUserProfile, "muted" | "mutedUntil"> | null | undefined,
  now = Date.now()
): boolean {
  if (!profile) return false;
  if (profile.muted) return true;
  return typeof profile.mutedUntil === "number" && profile.mutedUntil > now;
}

function withTimeout<T>(promise: Promise<T>, ms: number, msg: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(msg)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function recordInstallTelemetry(
  db: Firestore,
  user: User,
  profile: AkariUserProfile,
  platform: "android" | "windows" | "linux" | "web",
  appVersion: string,
  now: number,
  isNewProfile = false
): void {
  const deviceId = getOrCreateDeviceId();
  const instRef = doc(db, "installs", deviceId);
  // installs has `allow read: if isModerator()`, so never call getDoc(instRef).
  const writeCreate = () =>
    setDoc(
      instRef,
      {
        deviceId,
        uid: user.uid,
        username: profile.username,
        displayName: profile.displayName,
        platform,
        appVersion,
        firstSeenAt: now,
        lastSeenAt: now,
      },
      { merge: true }
    );
  const writeUpdate = () =>
    updateDoc(instRef, {
      username: profile.username,
      displayName: profile.displayName,
      platform,
      appVersion,
      lastSeenAt: now,
    });

  if (isNewProfile) {
    void writeCreate().catch(() => {
      void writeUpdate().catch(() => {});
    });
    return;
  }

  void writeUpdate().catch((err: unknown) => {
    const code = (err as { code?: string } | null)?.code || "";
    const raw = err instanceof Error ? err.message : String(err);
    if (code === "not-found" || raw.includes("not-found") || raw.includes("No document to update")) {
      void writeCreate().catch(() => {});
    }
  });
}

function mapAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("auth/invalid-credential") || raw.includes("auth/wrong-password")) {
    return "Неверный логин, почта или пароль.";
  }
  if (raw.includes("auth/user-not-found")) {
    return "Аккаунт с такими данными не найден.";
  }
  if (raw.includes("auth/email-already-in-use")) {
    return "Эта почта уже зарегистрирована — повторная регистрация запрещена. Перейдите во вкладку «Вход».";
  }
  if (raw.includes("auth/account-exists-with-different-credential")) {
    return "Аккаунт с этой почтой уже зарегистрирован другим способом. Войдите во вкладку «Вход».";
  }
  if (raw.includes("auth/weak-password")) {
    return "Пароль должен быть не короче 6 символов.";
  }
  if (raw.includes("auth/invalid-email")) {
    return "Введите корректный адрес электронной почты.";
  }
  if (raw.includes("auth/too-many-requests")) {
    return "Слишком много попыток. Подождите пару минут.";
  }
  if (raw.includes("auth/popup-closed-by-user")) {
    return "Окно входа Google было закрыто.";
  }
  if (raw.includes("auth/unauthorized-domain")) {
    return "Домен не добавлен в Firebase Authorized Domains.";
  }
  return raw;
}

/**
 * Normalizes an email address into a canonical form for strict 1-email = 1-account enforcement.
 * For Gmail / Googlemail, strips dots and `+alias` tags in the local part so
 * `u.s.e.r+test@googlemail.com` maps to the exact same canonical key as `user@gmail.com`.
 */
export function canonicalizeEmail(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  const at = cleaned.indexOf("@");
  if (at <= 0 || at !== cleaned.lastIndexOf("@")) return cleaned;
  let local = cleaned.slice(0, at);
  let domain = cleaned.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") {
    const plus = local.indexOf("+");
    if (plus >= 0) local = local.slice(0, plus);
    local = local.replace(/\./g, "");
  }
  return `${local}@${domain}`;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Pure-JS SHA-256 fallback for WebViews without WebCrypto subtle
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  const W = new Uint32Array(64);
  const ror = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let i = 0; i < paddedLen; i += 64) {
    for (let t = 0; t < 16; t++) W[t] = view.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const s0 = ror(W[t - 15], 7) ^ ror(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = ror(W[t - 2], 17) ^ ror(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
      const S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H).map((x) => x.toString(16).padStart(8, "0")).join("");
}

/**
 * Atomically claims the SHA-256 hash of the user's canonical email in `emailRegistry/{emailHash}`.
 * Firestore Rules forbid updating an existing registry doc, so two accounts can NEVER register
 * under the same email or Gmail dot/+alias trick. If a brand-new signup hits a collision,
 * the duplicate Firebase Auth user is deleted immediately.
 */
async function claimCanonicalEmail(
  db: Firestore,
  auth: Auth,
  user: User,
  isBrandNewAccount: boolean,
  intent: "login" | "register" = "register"
): Promise<void> {
  if (!user.email) return;
  const canonical = canonicalizeEmail(user.email);
  const hash = await sha256Hex(canonical);
  try {
    await withTimeout(
      setDoc(doc(db, "emailRegistry", hash), {
        uid: user.uid,
        createdAt: Date.now(),
      }),
      12_000,
      "Превышено время ожидания проверки почты. Проверьте соединение и попробуйте ещё раз."
    );
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const isCollision = raw.includes("permission-denied") || raw.includes("PERMISSION_DENIED");
    if (isCollision) {
      if (intent === "register" && isBrandNewAccount) {
        // Remove the brand-new duplicate auth user so it can never be reused
        await deleteUser(user).catch(async () => {
          await signOut(auth).catch(() => {});
        });
        throw new Error(
          "Эта почта (или её Gmail-псевдоним) уже зарегистрирована — второй аккаунт создать нельзя. Перейдите во вкладку «Вход»."
        );
      }
      // For existing returning users or login intent whose hash is already locked in emailRegistry, ignore safely.
      return;
    }
    if (intent === "register" && isBrandNewAccount) {
      throw new Error(
        raw.includes("Превышено время ожидания")
          ? raw
          : `Не удалось завершить проверку почты. Проверьте соединение и попробуйте ещё раз. (${raw})`
      );
    }
    // For existing returning users / login intent, ignore transient backfill errors safely.
  }
}

export function normalizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "");
}

function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function isCreatorUser(user: User | null): boolean {
  return Boolean(user && user.uid === CREATOR_UID);
}

// ================= AUTH & PROFILE =================

export function subscribeAuth(
  onChange: (user: User | null, profile: AkariUserProfile | null) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) {
    onChange(null, null);
    return () => {};
  }

  let profileUnsub: Unsubscribe | null = null;
  let fallbackTimer: number | null = null;

  const clearFallbackTimer = () => {
    if (fallbackTimer !== null) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const authUnsub = onAuthStateChanged(handle.auth, (user) => {
    clearFallbackTimer();
    if (profileUnsub) {
      profileUnsub();
      profileUnsub = null;
    }
    if (!user) {
      clearCachedProfile();
      onChange(null, null);
      return;
    }

    // Immediately deliver cached profile (if present) so startup never blocks on Firestore WebChannel!
    const cached = loadCachedProfile();
    if (cached && cached.uid === user.uid) {
      onChange(user, cached);
    }

    let emitted = Boolean(cached && cached.uid === user.uid);
    fallbackTimer = window.setTimeout(() => {
      fallbackTimer = null;
      if (!emitted) {
        emitted = true;
        onChange(user, null);
      }
    }, 2500);

    const profileRef = doc(handle.db, "users", user.uid);
    profileUnsub = onSnapshot(
      profileRef,
      (snap) => {
        clearFallbackTimer();
        emitted = true;
        if (snap.exists()) {
          const data = snap.data() as AkariUserProfile;
          saveCachedProfile(data);
          onChange(user, data);
        } else {
          onChange(user, null);
        }
      },
      () => {
        clearFallbackTimer();
        if (!emitted) {
          emitted = true;
          onChange(user, null);
        }
      }
    );
  });

  return () => {
    clearFallbackTimer();
    authUnsub();
    if (profileUnsub) profileUnsub();
  };
}

export async function ensureUserProfile(
  user: User,
  appVersion: string,
  preferredUsername?: string,
  preferredDisplayName?: string,
  avatarId = "akari-moon",
  existingData?: AkariUserProfile | null
): Promise<AkariUserProfile> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");

  const now = Date.now();
  const platform = detectPlatform();
  const ref = doc(handle.db, "users", user.uid);
  let prev: AkariUserProfile | null;
  if (existingData !== undefined) {
    prev = existingData;
  } else {
    const existing = await withTimeout(
      getDoc(ref),
      12_000,
      "Превышено время ожидания загрузки профиля. Проверьте соединение."
    );
    prev = existing.exists() ? (existing.data() as AkariUserProfile) : null;
  }

  const creatorVerified = isCreatorUser(user) && user.emailVerified;
  const isNewProfile = prev === null;
  let profile: AkariUserProfile;

  if (prev !== null) {
    const role: UserRole = creatorVerified ? "creator" : prev.role;
    const patch: Partial<AkariUserProfile> = {
      platform,
      appVersion,
      lastSeenAt: now,
    };
    if (creatorVerified && prev.role !== "creator") {
      patch.role = "creator";
      await withTimeout(
        updateDoc(ref, patch),
        12_000,
        "Превышено время ожидания обновления профиля."
      ).catch(() => {});
    } else {
      // Fire-and-forget lastSeenAt update so login never stalls on Firestore writes
      void updateDoc(ref, patch).catch(() => {});
    }
    profile = { ...prev, ...patch, role };
  } else {
    const fallbackBase =
      normalizeUsername(
        preferredUsername ||
          (user.email ? user.email.split("@")[0] : "") ||
          `akari${user.uid.slice(0, 6)}`
      ) || `akari${user.uid.slice(0, 6)}`;
    let usernameLower = fallbackBase.slice(0, 24);
    if (usernameLower.length < 3) usernameLower = `${usernameLower}123`;

    // Reserve username safely if not already taken
    if (user.email) {
      try {
        const uRef = doc(handle.db, "usernames", usernameLower);
        const uSnap = await withTimeout(
          getDoc(uRef),
          12_000,
          "Превышено время ожидания проверки ника."
        );
        if (uSnap.exists() && uSnap.data()?.uid !== user.uid) {
          usernameLower = `${usernameLower.slice(0, 19)}${Math.floor(1000 + Math.random() * 9000)}`;
        }
        await withTimeout(
          setDoc(doc(handle.db, "usernames", usernameLower), {
            uid: user.uid,
            email: user.email.toLowerCase(),
          }),
          12_000,
          "Превышено время ожидания резервирования ника."
        );
      } catch {
        // Non-fatal if username reservation conflicted
      }
    }

    const displayName = (
      preferredDisplayName?.trim() ||
      user.displayName?.trim() ||
      preferredUsername?.trim() ||
      usernameLower
    ).slice(0, 40);

    const rawPref = preferredUsername?.trim() || "";
    const safeUsername =
      rawPref && rawPref.toLowerCase() === usernameLower
        ? rawPref
        : usernameLower;

    profile = {
      uid: user.uid,
      username: safeUsername,
      usernameLower,
      displayName,
      avatarId: creatorVerified ? "crown-gold" : avatarId,
      avatarDataUrl: null,
      bio: creatorVerified ? "Создатель Akari" : "",
      role: creatorVerified ? "creator" : "user",
      banned: false,
      muted: false,
      platform,
      appVersion,
      createdAt: now,
      lastSeenAt: now,
    };

    await withTimeout(
      setDoc(ref, profile),
      12_000,
      "Превышено время ожидания сохранения профиля. Попробуйте ещё раз."
    );
  }

  saveCachedProfile(profile);

  // Fire-and-forget private email + install telemetry (never blocks login/register!)
  if (user.email) {
    void setDoc(
      doc(handle.db, "userPrivate", user.uid),
      {
        uid: user.uid,
        email: user.email.toLowerCase(),
        lastPlatform: platform,
        lastVersion: appVersion,
        updatedAt: now,
      },
      { merge: true }
    ).catch(() => {});
  }

  recordInstallTelemetry(handle.db, user, profile, platform, appVersion, now, isNewProfile);

  return profile;
}

export async function registerWithEmail(params: {
  email: string;
  password: string;
  username: string;
  displayName: string;
  avatarId: string;
  appVersion: string;
}): Promise<AkariUserProfile> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");

  const email = params.email.trim().toLowerCase();
  const cleanUser = normalizeUsername(params.username);
  if (cleanUser.length < 3 || cleanUser.length > 24) {
    throw new Error("Ник должен быть от 3 до 24 символов (латиница, цифры, ., _, -).");
  }
  if (params.password.length < 6) {
    throw new Error("Пароль должен быть не короче 6 символов.");
  }

  setAuthFlowActive(true);
  try {
    // Check if username is already taken
    const existingU = await withTimeout(
      getDoc(doc(handle.db, "usernames", cleanUser)),
      12_000,
      "Превышено время ожидания проверки ника. Проверьте соединение."
    );
    if (existingU.exists()) {
      throw new Error("Этот ник уже занят — выберите другой.");
    }

    const cred = await withTimeout(
      createUserWithEmailAndPassword(handle.auth, email, params.password),
      15_000,
      "Превышено время ожидания регистрации. Проверьте соединение с интернетом."
    );
    const isBrandNewAccount = getAdditionalUserInfo(cred)?.isNewUser ?? true;
    // Server-enforced canonical email lock (blocks Gmail dot/+tag duplicate accounts!)
    await claimCanonicalEmail(handle.db, handle.auth, cred.user, isBrandNewAccount, "register");
    await withTimeout(
      updateProfile(cred.user, {
        displayName: params.displayName.trim() || params.username.trim(),
      }),
      12_000,
      "Превышено время ожидания обновления имени профиля."
    ).catch(() => {});
    void sendEmailVerification(cred.user).catch(() => {});
    return await ensureUserProfile(
      cred.user,
      params.appVersion,
      params.username.trim(),
      params.displayName.trim() || params.username.trim(),
      params.avatarId,
      null
    );
  } catch (err) {
    throw new Error(mapAuthError(err));
  } finally {
    setAuthFlowActive(false);
  }
}

export interface GoogleAuthOptions {
  intent?: "login" | "register";
  username?: string;
  displayName?: string;
  avatarId?: string;
}

async function finalizeGoogleSignIn(
  handle: NonNullable<ReturnType<typeof getCloudHandle>>,
  user: User,
  appVersion: string,
  isBrandNewAccount: boolean,
  options?: GoogleAuthOptions
): Promise<AkariUserProfile> {
  const intent = options?.intent ?? "login";
  const existingSnap = await withTimeout(
    getDoc(doc(handle.db, "users", user.uid)),
    12_000,
    "Превышено время ожидания загрузки профиля. Проверьте соединение."
  );
  const alreadyRegistered = existingSnap.exists();
  const existingData = alreadyRegistered
    ? (existingSnap.data() as AkariUserProfile)
    : null;

  if (intent === "register" && alreadyRegistered) {
    const emailLabel = user.email || "";
    clearCachedProfile();
    await signOut(handle.auth).catch(() => {});
    throw new Error(`ALREADY_REGISTERED_GOOGLE:${emailLabel}`);
  }

  if (!alreadyRegistered) {
    if (intent === "register") {
      // Brand-new Google signup: atomically lock canonical email hash in Firestore.
      // Only deletes the auth user if BOTH isBrandNewAccount===true AND collision is confirmed.
      await claimCanonicalEmail(handle.db, handle.auth, user, isBrandNewAccount, "register");
    } else {
      // On login intent, NEVER delete the auth user. Backfill registry non-blockingly.
      void claimCanonicalEmail(handle.db, handle.auth, user, false, "login").catch(() => {});
    }
    return ensureUserProfile(
      user,
      appVersion,
      options?.username,
      options?.displayName,
      options?.avatarId || "anime-gojo",
      null
    );
  }

  // Existing user signing in on "Вход" tab: backfill legacy emailRegistry silently
  void claimCanonicalEmail(handle.db, handle.auth, user, false, "login").catch(() => {});
  return ensureUserProfile(user, appVersion, undefined, undefined, "akari-moon", existingData);
}

export async function loginWithEmailOrUsername(
  identifier: string,
  password: string,
  appVersion: string
): Promise<AkariUserProfile> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");

  const raw = identifier.trim();
  if (!raw || !password) {
    throw new Error("Введите почту или ник и пароль.");
  }

  setAuthFlowActive(true);
  try {
    let email = raw.toLowerCase();
    if (!raw.includes("@")) {
      const clean = normalizeUsername(raw);
      const snap = await withTimeout(
        getDoc(doc(handle.db, "usernames", clean)),
        12_000,
        "Превышено время ожидания поиска аккаунта. Проверьте соединение."
      );
      if (!snap.exists() || !snap.data()?.email) {
        throw new Error("Пользователь с таким ником не найден.");
      }
      email = String(snap.data().email);
    }

    const cred = await withTimeout(
      signInWithEmailAndPassword(handle.auth, email, password),
      15_000,
      "Превышено время ожидания входа. Проверьте соединение с интернетом."
    );
    void claimCanonicalEmail(handle.db, handle.auth, cred.user, false, "login").catch(() => {});
    return await ensureUserProfile(cred.user, appVersion);
  } catch (err) {
    throw new Error(mapAuthError(err));
  } finally {
    setAuthFlowActive(false);
  }
}

export async function loginWithGooglePopup(
  appVersion: string,
  options?: GoogleAuthOptions
): Promise<AkariUserProfile> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");
  setAuthFlowActive(true);
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const cred = await withTimeout(
      signInWithPopup(handle.auth, provider),
      90_000,
      "Превышено время ожидания окна входа Google."
    );
    const isBrandNewAccount = getAdditionalUserInfo(cred)?.isNewUser === true;
    return await finalizeGoogleSignIn(handle, cred.user, appVersion, isBrandNewAccount, options);
  } catch (err) {
    throw new Error(mapAuthError(err));
  } finally {
    setAuthFlowActive(false);
  }
}

export async function loginWithGoogleIdToken(
  idToken: string,
  appVersion: string,
  options?: GoogleAuthOptions
): Promise<AkariUserProfile> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");
  setAuthFlowActive(true);
  try {
    const credential = GoogleAuthProvider.credential(idToken);
    const cred = await withTimeout(
      signInWithCredential(handle.auth, credential),
      15_000,
      "Превышено время ожидания входа через Google. Проверьте соединение с интернетом."
    );
    const isBrandNewAccount = getAdditionalUserInfo(cred)?.isNewUser === true;
    return await finalizeGoogleSignIn(handle, cred.user, appVersion, isBrandNewAccount, options);
  } catch (err) {
    throw new Error(mapAuthError(err));
  } finally {
    setAuthFlowActive(false);
  }
}

export async function requestPasswordReset(emailOrUsername: string): Promise<string> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");
  let email = emailOrUsername.trim().toLowerCase();
  if (!email.includes("@")) {
    const snap = await withTimeout(
      getDoc(doc(handle.db, "usernames", normalizeUsername(email))),
      12_000,
      "Превышено время ожидания поиска аккаунта. Проверьте соединение."
    );
    if (!snap.exists() || !snap.data()?.email) {
      throw new Error("Аккаунт не найден.");
    }
    email = String(snap.data().email);
  }
  await withTimeout(
    sendPasswordResetEmail(handle.auth, email),
    15_000,
    "Превышено время ожидания отправки письма. Проверьте соединение."
  );
  return email;
}

export async function resendVerificationEmail(): Promise<void> {
  const handle = getCloudHandle();
  if (!handle?.auth.currentUser) return;
  await sendEmailVerification(handle.auth.currentUser);
}

export async function reloadCurrentUserAndPromote(
  appVersion: string
): Promise<AkariUserProfile | null> {
  const handle = getCloudHandle();
  const user = handle?.auth.currentUser;
  if (!handle || !user) return null;
  await user.reload();
  return ensureUserProfile(user, appVersion);
}

export async function logoutCloud(): Promise<void> {
  clearCachedProfile();
  const handle = getCloudHandle();
  if (!handle) return;
  await signOut(handle.auth);
}

export async function updateMyProfile(
  uid: string,
  patch: {
    displayName?: string;
    avatarId?: string;
    avatarDataUrl?: string | null;
    avatarGifUrl?: string | null;
    avatarDecoration?: string | null;
    profileEffect?: string | null;
    bannerUrl?: string | null;
    bio?: string;
  }
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const clean: Record<string, unknown> = { lastSeenAt: Date.now() };
  if (patch.displayName !== undefined) clean.displayName = patch.displayName.trim().slice(0, 40);
  if (patch.avatarId !== undefined) clean.avatarId = patch.avatarId;
  if (patch.avatarDataUrl !== undefined) clean.avatarDataUrl = patch.avatarDataUrl;
  if (patch.avatarGifUrl !== undefined) clean.avatarGifUrl = patch.avatarGifUrl;
  if (patch.avatarDecoration !== undefined) clean.avatarDecoration = patch.avatarDecoration || "none";
  if (patch.profileEffect !== undefined) clean.profileEffect = patch.profileEffect || "none";
  if (patch.bannerUrl !== undefined) clean.bannerUrl = patch.bannerUrl;
  if (patch.bio !== undefined) clean.bio = patch.bio.trim().slice(0, 200);
  await updateDoc(doc(handle.db, "users", uid), clean);
}

export async function touchUserSession(
  user: User,
  profile: AkariUserProfile,
  appVersion: string
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const platform = detectPlatform();
  const needsUpdate =
    profile.appVersion !== appVersion ||
    profile.platform !== platform ||
    Date.now() - Number(profile.lastSeenAt || 0) > 10 * 60_000;
  if (!needsUpdate) return;
  const now = Date.now();
  void updateDoc(doc(handle.db, "users", user.uid), {
    platform,
    appVersion,
    lastSeenAt: now,
  }).catch(() => {});
  recordInstallTelemetry(handle.db, user, profile, platform, appVersion, now, false);
}

// ================= CROSS-DEVICE PROGRESS SYNC =================

function toEpochMs(ts?: number): number {
  if (!ts || !Number.isFinite(ts)) return Date.now();
  return ts < 1e12 ? Math.round(ts * 1000) : Math.round(ts);
}

function toEpochSec(ts?: number): number {
  if (!ts || !Number.isFinite(ts)) return Math.floor(Date.now() / 1000);
  return ts >= 1e12 ? Math.floor(ts / 1000) : Math.round(ts);
}

export async function pushWatchProgressToCloud(
  uid: string,
  progress: WatchProgress
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const normalized = {
    anilistId: Math.round(progress.anilistId),
    titleRomaji: (progress.titleRomaji || "Anime").slice(0, 200),
    titleRussian: progress.titleRussian ? progress.titleRussian.slice(0, 200) : null,
    coverImage: progress.coverImage || null,
    episode: Math.max(0, Math.round(progress.episode)),
    positionSec: Math.max(0, progress.positionSec),
    durationSec: Math.max(0, progress.durationSec),
    providerId: (progress.providerId || "anilibria").slice(0, 64),
    voiceoverId: (progress.voiceoverId || "default").slice(0, 128),
    voiceoverName: (progress.voiceoverName || "AniLibria").slice(0, 120),
    updatedAt: toEpochMs(progress.updatedAt),
  };
  await setDoc(
    doc(handle.db, "users", uid, "sync_progress", String(normalized.anilistId)),
    normalized,
    { merge: true }
  ).catch(() => {});
}

export async function mergeProgressWithCloud(
  uid: string,
  localItems: WatchProgress[],
  saveLocalFn: (item: WatchProgress) => Promise<void>
): Promise<WatchProgress[]> {
  const handle = getCloudHandle();
  if (!handle) return localItems;

  const snap = await getDocs(collection(handle.db, "users", uid, "sync_progress"));
  const merged = new Map<number, WatchProgress>();
  const cloudMap = new Map<number, WatchProgress>();

  for (const item of localItems) {
    merged.set(item.anilistId, item);
  }

  for (const d of snap.docs) {
    const raw = d.data() as WatchProgress;
    cloudMap.set(Number(d.id), raw);
    const cloud: WatchProgress = { ...raw, updatedAt: toEpochSec(raw.updatedAt) };
    const local = merged.get(cloud.anilistId);
    if (!local || toEpochMs(cloud.updatedAt) > toEpochMs(local.updatedAt)) {
      merged.set(cloud.anilistId, cloud);
      await saveLocalFn(cloud).catch(() => {});
    }
  }

  // Push any newer local progress (like Demon Slayer / Tokyo Ghoul) up to the cloud!
  for (const item of localItems) {
    const cloudData = cloudMap.get(item.anilistId);
    if (!cloudData || toEpochMs(item.updatedAt) > toEpochMs(cloudData.updatedAt)) {
      await pushWatchProgressToCloud(uid, item);
    }
  }

  return Array.from(merged.values()).sort(
    (a, b) => toEpochMs(b.updatedAt) - toEpochMs(a.updatedAt)
  );
}

export function subscribeCloudProgress(
  uid: string,
  onUpdate: (items: WatchProgress[]) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "users", uid, "sync_progress"),
    orderBy("updatedAt", "desc"),
    limit(40)
  );
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs.map((d) => {
          const raw = d.data() as WatchProgress;
          return { ...raw, updatedAt: toEpochSec(raw.updatedAt) };
        })
      );
    },
    () => {}
  );
}

export async function pushMangaProgressToCloud(
  uid: string,
  p: MangaProgress
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const mangaId = String(p.mangaId || "").trim().slice(0, 128);
  const chapterId = String(p.chapterId || "").trim().slice(0, 128);
  if (!mangaId || !chapterId) return;
  const normalized = {
    mangaId,
    title: (p.title || "Manga").slice(0, 200),
    coverUrl: p.coverUrl || null,
    chapterId,
    chapterNumber: String(p.chapterNumber || "1").slice(0, 40),
    pageIndex: Math.max(0, Math.min(10000, Math.round(p.pageIndex || 0))),
    totalPages: Math.max(0, Math.min(10000, Math.round(p.totalPages || 0))),
    updatedAt: toEpochMs(p.updatedAt),
  };
  await setDoc(doc(handle.db, "users", uid, "sync_manga", mangaId), normalized, {
    merge: true,
  }).catch(() => {});
}

export async function saveCloudPreferences(
  uid: string,
  prefs: SyncPreferences
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await setDoc(doc(handle.db, "users", uid, "sync_state", "preferences"), prefs, {
    merge: true,
  }).catch(() => {});
}

export async function loadCloudPreferences(
  uid: string
): Promise<SyncPreferences | null> {
  const handle = getCloudHandle();
  if (!handle) return null;
  const snap = await getDoc(doc(handle.db, "users", uid, "sync_state", "preferences"));
  return snap.exists() ? (snap.data() as SyncPreferences) : null;
}

// ================= WATCH TOGETHER ROOMS =================

async function cleanupRoomSubcollections(roomId: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  for (const sub of ["members", "messages", "voice_peers", "voice_signals"] as const) {
    try {
      const snap = await getDocs(query(collection(handle.db, "rooms", roomId, sub), limit(100)));
      await Promise.all(snap.docs.map((d) => deleteDoc(d.ref).catch(() => {})));
    } catch {
      // ignore if empty or already gone
    }
  }
}

function mapRoomError(err: unknown, kind: "room" | "stream"): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("permission-denied") || raw.includes("Missing or insufficient permissions")) {
    if (kind === "stream") {
      return `Сервер отклонил запуск стрима: нужен аккаунт старше ${STREAM_MIN_ACCOUNT_AGE_DAYS} дней с подтверждённой почтой (или роль создателя/модератора).`;
    }
    return "Недостаточно прав для этого действия. Проверьте вход в аккаунт и подключение к сети.";
  }
  if (raw.includes("unavailable") || raw.includes("network") || raw.includes("offline")) {
    return "Нет связи с сервером Akari. Проверьте интернет и попробуйте снова.";
  }
  return raw;
}

export async function createWatchRoom(params: {
  host: AkariUserProfile;
  title: string;
  description: string;
  isPublic: boolean;
  controlMode: "host_only" | "everyone";
  anilistId: number;
  malId: number | null;
  seasonYear: number | null;
  animeTitle: string;
  animeRomaji: string;
  animeCover: string | null;
  providerId: string;
  voiceoverId: string;
  voiceoverName: string;
  episode: number;
  quality: string;
  kind?: "room" | "stream";
  voiceEnabled?: boolean;
}): Promise<WatchRoom> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако не подключено.");
  if (!handle.auth.currentUser) {
    throw new Error("Сессия истекла — войдите в аккаунт заново.");
  }

  const now = Date.now();
  const code = generateRoomCode();
  const kind = params.kind === "stream" ? "stream" : "room";
  // One stream per user: deterministic doc id enforced by firestore.rules
  const roomRef =
    kind === "stream"
      ? doc(handle.db, "rooms", `stream_${params.host.uid}`)
      : doc(collection(handle.db, "rooms"));
  if (kind === "stream") {
    const prev = await getDoc(roomRef).catch(() => null);
    if (prev?.exists()) {
      if (prev.data()?.status === "active") {
        throw new Error("У вас уже есть активный стрим. Вернитесь в него или завершите, чтобы начать новый.");
      }
      await cleanupRoomSubcollections(roomRef.id);
      await deleteDoc(roomRef).catch(() => {});
    } else {
      await cleanupRoomSubcollections(roomRef.id);
    }
  }
  const safeTitle = (params.title.trim() || params.animeTitle || "Просмотр").slice(0, 80);
  const safeAnimeTitle = (params.animeTitle || params.animeRomaji || "Anime").slice(0, 200);
  const safeRomaji = (params.animeRomaji || safeAnimeTitle).slice(0, 200);
  const safeHostName = (params.host.displayName || params.host.username || "Гость").slice(0, 40);
  const room: WatchRoom = {
    kind,
    voiceEnabled: params.voiceEnabled ?? true,
    chatLocked: false,
    id: roomRef.id,
    code,
    title: safeTitle,
    description: params.description.trim().slice(0, 240),
    isPublic: params.isPublic,
    locked: false,
    hostUid: params.host.uid,
    hostName: safeHostName,
    hostAvatarId: (params.host.avatarId || "akari-moon").slice(0, 64),
    hostRole: params.host.role,
    controlMode: params.controlMode,
    anilistId: Math.max(0, Math.round(params.anilistId || 0)),
    malId: params.malId != null && Number.isFinite(params.malId) ? Math.max(0, Math.round(params.malId)) : null,
    seasonYear:
      params.seasonYear != null && params.seasonYear >= 1900 && params.seasonYear <= 2100
        ? Math.round(params.seasonYear)
        : null,
    animeTitle: safeAnimeTitle,
    animeRomaji: safeRomaji,
    animeCover: params.animeCover || null,
    providerId: (params.providerId || "anilibria").slice(0, 64),
    voiceoverId: (params.voiceoverId || "default").slice(0, 128),
    voiceoverName: (params.voiceoverName || "Озвучка").slice(0, 128),
    episode: Math.max(1, Math.min(10000, Math.round(params.episode || 1))),
    quality: (params.quality || "720p").slice(0, 32),
    isPlaying: false,
    positionSec: 0,
    playbackRate: 1,
    syncSeq: 1,
    updatedByUid: params.host.uid,
    updatedAt: now,
    kickedUids: [],
    mutedUids: [],
    memberCount: 1,
    status: "active",
    createdAt: now,
  };

  try {
    await setDoc(roomRef, room);
  } catch (err) {
    throw new Error(mapRoomError(err, kind));
  }
  const hostMemberDoc: Record<string, unknown> = {
    uid: params.host.uid,
    displayName: safeHostName,
    username: (params.host.username || "").slice(0, 24),
    avatarId: (params.host.avatarId || "akari-moon").slice(0, 64),
    avatarDataUrl: params.host.avatarDataUrl ?? null,
    role: params.host.role,
    isHost: true,
    joinedAt: now,
    lastPingAt: now,
    currentSec: 0,
  };
  if (params.host.avatarGifUrl) hostMemberDoc.avatarGifUrl = params.host.avatarGifUrl;
  if (params.host.avatarDecoration && params.host.avatarDecoration !== "none") {
    hostMemberDoc.avatarDecoration = params.host.avatarDecoration;
  }
  await setDoc(doc(handle.db, "rooms", room.id, "members", params.host.uid), hostMemberDoc).catch(() => {});
  await sendRoomMessage(
    room.id,
    params.host,
    `${kind === "stream" ? "Стрим начался" : "Комната создана"}! Код приглашения: ${code}`,
    "system"
  ).catch(() => {});
  return room;
}

export const STREAM_MIN_ACCOUNT_AGE_DAYS = 10;

/** Mirrors the server-side gate in firestore.rules (the rules are the real enforcement). */
export function streamEligibility(
  profile: AkariUserProfile,
  emailVerified: boolean
): { ok: boolean; daysLeft: number; reason: string | null } {
  if (profile.role === "creator" || profile.role === "moderator") {
    return { ok: true, daysLeft: 0, reason: null };
  }
  if (isUserActivelyBanned(profile) || isUserActivelyMuted(profile)) {
    return { ok: false, daysLeft: 0, reason: "Аккаунт ограничен модерацией." };
  }
  if (!emailVerified) {
    return { ok: false, daysLeft: 0, reason: "Подтвердите почту, чтобы вести стримы." };
  }
  const ageMs = Date.now() - Number(profile.createdAt || Date.now());
  const need = STREAM_MIN_ACCOUNT_AGE_DAYS * 86_400_000;
  if (ageMs < need) {
    const daysLeft = Math.max(1, Math.ceil((need - ageMs) / 86_400_000));
    return {
      ok: false,
      daysLeft,
      reason: `Стримы откроются через ${daysLeft} дн. (нужно ${STREAM_MIN_ACCOUNT_AGE_DAYS} дней в Akari).`,
    };
  }
  return { ok: true, daysLeft: 0, reason: null };
}

export async function closeAndDeleteStream(roomId: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await cleanupRoomSubcollections(roomId);
  await deleteDoc(doc(handle.db, "rooms", roomId));
}

export function subscribePublicRooms(
  onUpdate: (rooms: WatchRoom[]) => void,
  onError?: (msg: string) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "rooms"),
    where("isPublic", "==", true),
    where("status", "==", "active"),
    orderBy("createdAt", "desc"),
    limit(40)
  );
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(snap.docs.map((d) => ({ ...(d.data() as WatchRoom), id: d.id })));
    },
    (err) => {
      onUpdate([]);
      onError?.(err.message);
    }
  );
}

export async function findRoomByCode(code: string): Promise<WatchRoom | null> {
  const handle = getCloudHandle();
  if (!handle) return null;
  const clean = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (!clean) return null;
  const q = query(
    collection(handle.db, "rooms"),
    where("code", "==", clean),
    limit(5)
  );
  const snap = await getDocs(q);
  const active = snap.docs.find((d) => d.data()?.status === "active");
  if (!active) return null;
  return { ...(active.data() as WatchRoom), id: active.id };
}

export function subscribeRoom(
  roomId: string,
  onUpdate: (room: WatchRoom | null) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  return onSnapshot(
    doc(handle.db, "rooms", roomId),
    (snap) => {
      onUpdate(snap.exists() ? { ...(snap.data() as WatchRoom), id: snap.id } : null);
    },
    () => onUpdate(null)
  );
}

export function subscribeRoomMembers(
  roomId: string,
  onUpdate: (members: RoomMember[]) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  return onSnapshot(
    collection(handle.db, "rooms", roomId, "members"),
    (snap) => {
      onUpdate(snap.docs.map((d) => d.data() as RoomMember));
    },
    () => {}
  );
}

export function subscribeRoomMessages(
  roomId: string,
  onUpdate: (msgs: RoomMessage[]) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "rooms", roomId, "messages"),
    orderBy("createdAt", "desc"),
    limit(80)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ ...(d.data() as RoomMessage), id: d.id }))
        .reverse();
      onUpdate(list);
    },
    () => {}
  );
}

export async function joinWatchRoom(
  room: WatchRoom,
  profile: AkariUserProfile
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  if (room.kickedUids?.includes(profile.uid)) {
    throw new Error("Хост удалил вас из этой комнаты.");
  }
  if (
    room.locked &&
    room.hostUid !== profile.uid &&
    profile.role !== "creator" &&
    profile.role !== "moderator"
  ) {
    throw new Error("Комната закрыта для новых зрителей.");
  }
  const now = Date.now();
  const roomRef = doc(handle.db, "rooms", room.id);
  const memberRef = doc(handle.db, "rooms", room.id, "members", profile.uid);
  const isNewMember = await runTransaction(handle.db, async (tx) => {
    const [roomSnap, memberSnap] = await Promise.all([tx.get(roomRef), tx.get(memberRef)]);
    if (!roomSnap.exists() || roomSnap.data()?.status !== "active") {
      throw new Error("Эта комната уже закрыта.");
    }
    const rData = roomSnap.data() as WatchRoom;
    if (rData.kickedUids?.includes(profile.uid)) {
      throw new Error("Хост удалил вас из этой комнаты.");
    }
    if (
      rData.locked &&
      rData.hostUid !== profile.uid &&
      profile.role !== "creator" &&
      profile.role !== "moderator"
    ) {
      throw new Error("Комната закрыта для новых зрителей.");
    }
    const existed = memberSnap.exists();
    const memberDoc: Record<string, unknown> = {
      uid: profile.uid,
      displayName: (profile.displayName || profile.username || "Гость").slice(0, 40),
      username: (profile.username || "").slice(0, 24),
      avatarId: (profile.avatarId || "akari-moon").slice(0, 64),
      avatarDataUrl: profile.avatarDataUrl ?? null,
      role: profile.role,
      isHost: rData.hostUid === profile.uid,
      joinedAt: existed ? memberSnap.data()?.joinedAt || now : now,
      lastPingAt: now,
      currentSec: rData.positionSec || 0,
    };
    if (profile.avatarGifUrl) memberDoc.avatarGifUrl = profile.avatarGifUrl;
    if (profile.avatarDecoration && profile.avatarDecoration !== "none") {
      memberDoc.avatarDecoration = profile.avatarDecoration;
    }
    tx.set(memberRef, memberDoc);
    if (!existed) {
      const curCount = Math.max(0, Number(rData.memberCount ?? 0));
      tx.update(roomRef, { memberCount: curCount + 1 });
    }
    return !existed;
  });
  if (isNewMember) {
    await sendRoomMessage(
      room.id,
      profile,
      `${profile.displayName} вошёл(а) в комнату`,
      "system"
    ).catch(() => {});
  }
}

export async function leaveWatchRoom(
  roomId: string,
  uid: string
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const memberRef = doc(handle.db, "rooms", roomId, "members", uid);
  const roomRef = doc(handle.db, "rooms", roomId);
  await runTransaction(handle.db, async (tx) => {
    const memberSnap = await tx.get(memberRef);
    const roomSnap = await tx.get(roomRef);
    if (!memberSnap.exists()) return;
    tx.delete(memberRef);
    if (roomSnap.exists()) {
      const cur = Number(roomSnap.data()?.memberCount ?? 0);
      if (cur > 0) {
        tx.update(roomRef, { memberCount: cur - 1 });
      }
    }
  }).catch(() => {});
}

export async function pingRoomMember(
  roomId: string,
  uid: string,
  currentSec: number
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await updateDoc(doc(handle.db, "rooms", roomId, "members", uid), {
    lastPingAt: Date.now(),
    currentSec,
  }).catch(() => {});
}

export async function updateRoomPlayback(
  roomId: string,
  uid: string,
  patch: {
    isPlaying: boolean;
    positionSec: number;
    playbackRate?: number;
    syncSeq: number;
  }
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await updateDoc(doc(handle.db, "rooms", roomId), {
    isPlaying: patch.isPlaying,
    positionSec: Math.max(0, patch.positionSec),
    playbackRate: patch.playbackRate ?? 1,
    syncSeq: patch.syncSeq,
    updatedByUid: uid,
    updatedAt: Date.now(),
  });
}

export async function updateRoomMedia(
  roomId: string,
  uid: string,
  syncSeq: number,
  media: {
    anilistId: number;
    malId: number | null;
    seasonYear: number | null;
    animeTitle: string;
    animeRomaji: string;
    animeCover: string | null;
    providerId: string;
    voiceoverId: string;
    voiceoverName: string;
    episode: number;
    quality: string;
  }
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await updateDoc(doc(handle.db, "rooms", roomId), {
    ...media,
    isPlaying: false,
    positionSec: 0,
    syncSeq,
    updatedByUid: uid,
    updatedAt: Date.now(),
  });
}

export async function hostUpdateRoom(
  roomId: string,
  patch: Partial<
    Pick<
      WatchRoom,
      | "title"
      | "description"
      | "isPublic"
      | "locked"
      | "controlMode"
      | "hostUid"
      | "hostName"
      | "hostRole"
      | "hostAvatarId"
      | "status"
      | "voiceEnabled"
      | "chatLocked"
      | "slowModeSec"
      | "kickedUids"
      | "mutedUids"
    >
  >
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const clean: Record<string, unknown> = { ...patch, updatedAt: Date.now() };
  if (typeof patch.title === "string") clean.title = patch.title.trim().slice(0, 80);
  if (typeof patch.description === "string") {
    clean.description = patch.description.trim().slice(0, 240);
  }
  if (typeof patch.slowModeSec === "number") {
    clean.slowModeSec = Math.max(0, Math.min(120, Math.round(patch.slowModeSec)));
  }
  await updateDoc(doc(handle.db, "rooms", roomId), clean);
}

export async function hostKickMember(roomId: string, targetUid: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const roomRef = doc(handle.db, "rooms", roomId);
  const memberRef = doc(handle.db, "rooms", roomId, "members", targetUid);
  await runTransaction(handle.db, async (tx) => {
    const roomSnap = await tx.get(roomRef);
    const memberSnap = await tx.get(memberRef);
    if (!roomSnap.exists()) return;
    const data = roomSnap.data();
    const curCount = Number(data?.memberCount ?? 0);
    const nextCount = memberSnap.exists() && curCount > 0 ? curCount - 1 : curCount;
    tx.update(roomRef, {
      kickedUids: arrayUnion(targetUid),
      memberCount: nextCount,
    });
    if (memberSnap.exists()) {
      tx.delete(memberRef);
    }
  });
}

export async function hostToggleMuteMember(
  roomId: string,
  targetUid: string,
  mute: boolean
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await updateDoc(doc(handle.db, "rooms", roomId), {
    mutedUids: mute ? arrayUnion(targetUid) : arrayRemove(targetUid),
  });
}

export async function sendRoomMessage(
  roomId: string,
  profile: AkariUserProfile,
  text: string,
  kind: "chat" | "system" | "reaction" | "gif" = "chat",
  gifUrl?: string | null
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const clean = text.trim().slice(0, kind === "gif" ? 200 : 500);
  if (kind !== "gif" && !clean) return;
  if (kind === "gif" && !gifUrl) return;
  const payload: Record<string, unknown> = {
    uid: profile.uid,
    displayName: profile.displayName,
    avatarId: profile.avatarId,
    avatarDataUrl: profile.avatarDataUrl,
    role: profile.role,
    text: clean,
    kind,
    createdAt: Date.now(),
  };
  if (profile.avatarGifUrl) payload.avatarGifUrl = profile.avatarGifUrl;
  if (profile.avatarDecoration && profile.avatarDecoration !== "none") {
    payload.avatarDecoration = profile.avatarDecoration;
  }
  if (gifUrl) payload.gifUrl = gifUrl;
  await addDoc(collection(handle.db, "rooms", roomId, "messages"), payload);
}

// ================= REVIEWS (ANIME / CINEMA / MANGA) =================

export function subscribeTargetReviews(
  targetType: "anime" | "cinema" | "manga",
  targetId: string,
  onUpdate: (reviews: AkariReview[]) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "reviews"),
    where("targetType", "==", targetType),
    where("targetId", "==", targetId),
    where("hidden", "==", false),
    orderBy("createdAt", "desc"),
    limit(60)
  );
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(
        snap.docs
          .map((d) => ({ ...(d.data() as AkariReview), id: d.id }))
          .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt)
      );
    },
    () => onUpdate([])
  );
}

export async function submitReview(params: {
  author: AkariUserProfile;
  targetType: "anime" | "cinema" | "manga";
  targetId: string;
  targetTitle: string;
  targetCover: string | null;
  rating: number;
  text: string;
  hasSpoiler: boolean;
  gifUrl?: string | null;
}): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако не подключено.");
  if (isUserActivelyMuted(params.author) || isUserActivelyBanned(params.author)) {
    throw new Error("Ваш аккаунт временно ограничен в публикации отзывов.");
  }
  const clean = params.text.trim();
  if (clean.length < 3) {
    throw new Error("Напишите хотя бы пару слов в отзыве.");
  }
  const now = Date.now();
  const docData: Record<string, unknown> = {
    targetType: params.targetType,
    targetId: params.targetId,
    targetTitle: params.targetTitle.slice(0, 120),
    targetCover: params.targetCover,
    uid: params.author.uid,
    username: params.author.username,
    displayName: params.author.displayName,
    avatarId: params.author.avatarId,
    avatarDataUrl: params.author.avatarDataUrl,
    authorRole: params.author.role,
    rating: Math.max(1, Math.min(5, Math.round(params.rating))),
    text: clean.slice(0, 2000),
    hasSpoiler: params.hasSpoiler,
    likes: 0,
    likedBy: [],
    hidden: false,
    pinned: false,
    createdAt: now,
    updatedAt: now,
  };
  if (params.author.avatarGifUrl) docData.avatarGifUrl = params.author.avatarGifUrl;
  if (params.author.avatarDecoration && params.author.avatarDecoration !== "none") {
    docData.avatarDecoration = params.author.avatarDecoration;
  }
  if (params.gifUrl) docData.gifUrl = params.gifUrl;
  await addDoc(collection(handle.db, "reviews"), docData);
}

export async function toggleReviewLike(
  review: AkariReview,
  uid: string
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const ref = doc(handle.db, "reviews", review.id);
  await runTransaction(handle.db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const raw = snap.data() as AkariReview;
    const list = Array.isArray(raw.likedBy) ? raw.likedBy.slice() : [];
    const idx = list.indexOf(uid);
    if (idx >= 0) {
      list.splice(idx, 1);
    } else {
      list.push(uid);
    }
    tx.update(ref, {
      likedBy: list,
      likes: list.length,
    });
  });
}

export async function deleteReview(reviewId: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "reviews", reviewId));
}

// ================= CREATOR / MODERATION MINI-APP =================

export function subscribeAllUsersForAdmin(
  onUpdate: (users: AkariUserProfile[]) => void,
  onError?: (err: string) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "users"),
    orderBy("lastSeenAt", "desc"),
    limit(200)
  );
  return onSnapshot(
    q,
    (snap) => onUpdate(snap.docs.map((d) => d.data() as AkariUserProfile)),
    (err) => onError?.(err.message)
  );
}

export function subscribeInstallsForAdmin(
  onUpdate: (installs: AkariInstallRecord[]) => void,
  onError?: (err: string) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "installs"),
    orderBy("lastSeenAt", "desc"),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => onUpdate(snap.docs.map((d) => d.data() as AkariInstallRecord)),
    (err) => onError?.(err.message)
  );
}

export function subscribeAllReviewsForAdmin(
  onUpdate: (reviews: AkariReview[]) => void,
  onError?: (err: string) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "reviews"),
    orderBy("createdAt", "desc"),
    limit(200)
  );
  return onSnapshot(
    q,
    (snap) =>
      onUpdate(snap.docs.map((d) => ({ ...(d.data() as AkariReview), id: d.id }))),
    (err) => onError?.(err.message)
  );
}

export function subscribeAllRoomsForAdmin(
  onUpdate: (rooms: WatchRoom[]) => void,
  onError?: (err: string) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "rooms"),
    orderBy("createdAt", "desc"),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => onUpdate(snap.docs.map((d) => ({ ...(d.data() as WatchRoom), id: d.id }))),
    (err) => onError?.(err.message)
  );
}

export async function moderateUser(
  uid: string,
  patch: Partial<
    Pick<
      AkariUserProfile,
      | "role"
      | "banned"
      | "bannedUntil"
      | "muted"
      | "mutedUntil"
      | "modReason"
      | "customBadge"
    >
  >
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const clean: Record<string, unknown> = {};
  if (patch.role !== undefined) clean.role = patch.role;
  if (patch.banned !== undefined) clean.banned = patch.banned;
  if (patch.bannedUntil !== undefined) clean.bannedUntil = patch.bannedUntil;
  if (patch.muted !== undefined) clean.muted = patch.muted;
  if (patch.mutedUntil !== undefined) clean.mutedUntil = patch.mutedUntil;
  if (patch.modReason !== undefined) {
    clean.modReason = patch.modReason ? patch.modReason.trim().slice(0, 200) : null;
  }
  if (patch.customBadge !== undefined) {
    clean.customBadge = patch.customBadge ? patch.customBadge.trim().slice(0, 28) : null;
  }
  await updateDoc(doc(handle.db, "users", uid), clean);
}

export async function deleteUserProfileAsCreator(
  uid: string,
  usernameLower?: string
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "users", uid));
  await deleteDoc(doc(handle.db, "userPrivate", uid)).catch(() => {});
  if (usernameLower && /^[a-z0-9._-]{3,24}$/.test(usernameLower)) {
    await deleteDoc(doc(handle.db, "usernames", usernameLower)).catch(() => {});
  }
}

export async function getUserPrivateEmail(uid: string): Promise<string | null> {
  const handle = getCloudHandle();
  if (!handle) return null;
  const snap = await getDoc(doc(handle.db, "userPrivate", uid));
  if (!snap.exists()) return null;
  const email = snap.data()?.email;
  return typeof email === "string" ? email : null;
}

export async function deleteInstallRecord(deviceId: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "installs", deviceId));
}

export async function deleteRoomDoc(roomId: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await cleanupRoomSubcollections(roomId);
  await deleteDoc(doc(handle.db, "rooms", roomId));
}

export async function deleteRoomMessage(roomId: string, msgId: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "rooms", roomId, "messages", msgId));
}

export async function lookupEmailRegistryOwner(
  rawEmail: string
): Promise<{ hash: string; uid: string; createdAt: number } | null> {
  const handle = getCloudHandle();
  if (!handle) return null;
  const canonical = canonicalizeEmail(rawEmail);
  const hash = await sha256Hex(canonical);
  const snap = await getDoc(doc(handle.db, "emailRegistry", hash));
  if (!snap.exists()) return null;
  const d = snap.data();
  return { hash, uid: String(d.uid || ""), createdAt: Number(d.createdAt || 0) };
}

export async function releaseEmailRegistryHash(hash: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  if (!/^[a-f0-9]{64}$/.test(hash)) {
    throw new Error("Некорректный SHA-256 хеш.");
  }
  await deleteDoc(doc(handle.db, "emailRegistry", hash));
}

export async function moderateReview(
  reviewId: string,
  patch: Partial<Pick<AkariReview, "hidden" | "pinned">>
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await updateDoc(doc(handle.db, "reviews", reviewId), patch);
}

export function subscribeAnnouncement(
  onUpdate: (ann: AkariAnnouncement | null) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  return onSnapshot(
    doc(handle.db, "meta", "announcement"),
    (snap) => onUpdate(snap.exists() ? (snap.data() as AkariAnnouncement) : null),
    () => {}
  );
}

export async function saveAnnouncement(ann: AkariAnnouncement): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await setDoc(doc(handle.db, "meta", "announcement"), {
    active: Boolean(ann.active),
    text: ann.text.trim().slice(0, 500),
    kind: ann.kind,
    updatedAt: Date.now(),
    updatedBy: (ann.updatedBy || "Staff").slice(0, 128),
  });
}

export function subscribeGlobalConfig(
  onUpdate: (cfg: AkariGlobalConfig | null) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  return onSnapshot(
    doc(handle.db, "meta", "config"),
    (snap) => onUpdate(snap.exists() ? (snap.data() as AkariGlobalConfig) : null),
    () => {}
  );
}

export async function saveGlobalConfig(cfg: AkariGlobalConfig): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await setDoc(doc(handle.db, "meta", "config"), {
    maintenanceMode: Boolean(cfg.maintenanceMode),
    maintenanceText: (cfg.maintenanceText || "").trim().slice(0, 300),
    minVersion: (cfg.minVersion || "").trim().slice(0, 20),
    latestCtaText: (cfg.latestCtaText || "").trim().slice(0, 80),
    latestCtaUrl: (cfg.latestCtaUrl || "").trim().slice(0, 300),
    updatedAt: Date.now(),
    updatedBy: (cfg.updatedBy || "Staff").slice(0, 128),
  });
}

export async function writeAuditLog(params: {
  actor: AkariUserProfile;
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  summary: string;
  reason?: string | null;
}): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  if (params.actor.role !== "creator" && params.actor.role !== "moderator") return;
  const payload: Record<string, unknown> = {
    actorUid: params.actor.uid,
    actorName: (params.actor.displayName || params.actor.username || "Staff").slice(0, 40),
    actorRole: params.actor.role,
    action: params.action.slice(0, 48),
    targetType: params.targetType,
    targetId: (params.targetId || "").slice(0, 128),
    summary: params.summary.slice(0, 240),
    createdAt: Date.now(),
  };
  if (params.reason && params.reason.trim()) {
    payload.reason = params.reason.trim().slice(0, 200);
  }
  await addDoc(collection(handle.db, "audit_logs"), payload).catch(() => {});
}

export function subscribeAuditLogs(
  onUpdate: (logs: AkariAuditLog[]) => void,
  onError?: (err: string) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "audit_logs"),
    orderBy("createdAt", "desc"),
    limit(150)
  );
  return onSnapshot(
    q,
    (snap) => onUpdate(snap.docs.map((d) => ({ ...(d.data() as Omit<AkariAuditLog, "id">), id: d.id }))),
    (err) => onError?.(err.message)
  );
}

export async function submitReport(params: {
  reporter: AkariUserProfile;
  kind: ReportKind;
  targetType: ReportTargetType;
  targetId: string;
  targetTitle: string;
  details: string;
}): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако не подключено.");
  if (isUserActivelyBanned(params.reporter)) {
    throw new Error("Ваш аккаунт заблокирован.");
  }
  const cleanDetails = params.details.trim();
  if (cleanDetails.length < 3) {
    throw new Error("Опишите проблему хотя бы в нескольких словах.");
  }
  await addDoc(collection(handle.db, "reports"), {
    reporterUid: params.reporter.uid,
    reporterName: (params.reporter.displayName || params.reporter.username || "User").slice(0, 40),
    kind: params.kind,
    targetType: params.targetType,
    targetId: params.targetId.slice(0, 128),
    targetTitle: params.targetTitle.slice(0, 160),
    details: cleanDetails.slice(0, 600),
    status: "open" as ReportStatus,
    createdAt: Date.now(),
  });
}

export function subscribeReportsForAdmin(
  onUpdate: (reports: AkariReport[]) => void,
  onError?: (err: string) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "reports"),
    orderBy("createdAt", "desc"),
    limit(150)
  );
  return onSnapshot(
    q,
    (snap) => onUpdate(snap.docs.map((d) => ({ ...(d.data() as Omit<AkariReport, "id">), id: d.id }))),
    (err) => onError?.(err.message)
  );
}

export async function updateReportStatus(
  reportId: string,
  staffUid: string,
  status: ReportStatus,
  staffNote?: string | null
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await updateDoc(doc(handle.db, "reports", reportId), {
    status,
    staffNote: staffNote ? staffNote.trim().slice(0, 300) : null,
    resolvedByUid: status === "open" ? null : staffUid,
    resolvedAt: status === "open" ? null : Date.now(),
  });
}

export async function deleteReport(reportId: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "reports", reportId));
}

export function subscribeStaffNotes(
  onUpdate: (notes: AkariStaffNote[]) => void,
  onError?: (err: string) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(collection(handle.db, "staff_notes"), limit(40));
  return onSnapshot(
    q,
    (snap) =>
      onUpdate(
        snap.docs
          .map((d) => ({ ...(d.data() as Omit<AkariStaffNote, "id">), id: d.id }))
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      ),
    (err) => onError?.(err.message)
  );
}

export async function saveStaffNote(
  id: string,
  actor: AkariUserProfile,
  data: { title?: string; text?: string; items?: string[]; kind?: string }
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const safeId = id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || `note_${Date.now()}`;
  const payload: Record<string, unknown> = {
    title: (data.title || "").trim().slice(0, 80) || null,
    text: (data.text || "").trim().slice(0, 2000) || null,
    items: data.items ? data.items.slice(0, 30).map((s) => s.slice(0, 200)) : null,
    kind: (data.kind || "note").slice(0, 32),
    updatedAt: Date.now(),
    updatedByUid: actor.uid,
    updatedByName: (actor.displayName || actor.username || "Staff").slice(0, 40),
  };
  await setDoc(doc(handle.db, "staff_notes", safeId), payload);
}

export async function deleteStaffNote(id: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "staff_notes", id));
}

// ================= BOOKMARKS / LISTS CLOUD SYNC =================

export async function pushUserListToCloud(
  uid: string,
  item: UserListItem
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const anilistId = Math.round(item.anilistId);
  if (!Number.isFinite(anilistId) || anilistId < 1) return;
  // Strictly matches the 11 allowed keys in firestore.rules (isValidSyncListItem)
  const docPayload = {
    anilistId,
    status: (["watching", "planned", "completed", "dropped"].includes(item.status)
      ? item.status
      : "planned"),
    favorite: Boolean(item.favorite),
    trackEpisodes: Boolean(item.trackEpisodes),
    lastKnownEpisode: Math.max(0, Math.min(10000, Math.round(item.lastKnownEpisode || 0))),
    titleRomaji: (item.titleRomaji || "Anime").slice(0, 200),
    titleRussian: item.titleRussian ? item.titleRussian.slice(0, 200) : null,
    coverImage: item.coverImage && /^https?:\/\//i.test(item.coverImage) ? item.coverImage.slice(0, 2048) : null,
    averageScore:
      item.averageScore != null && Number.isFinite(item.averageScore)
        ? Math.max(0, Math.min(100, Math.round(item.averageScore)))
        : null,
    totalEpisodes:
      item.totalEpisodes != null && Number.isFinite(item.totalEpisodes)
        ? Math.max(0, Math.min(10000, Math.round(item.totalEpisodes)))
        : null,
    updatedAt: toEpochMs(item.updatedAt),
  };
  await setDoc(
    doc(handle.db, "users", uid, "sync_lists", String(anilistId)),
    docPayload,
    { merge: true }
  ).catch(() => {});
}

export async function removeUserListFromCloud(
  uid: string,
  anilistId: number
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "users", uid, "sync_lists", String(Math.round(anilistId)))).catch(
    () => {}
  );
}

export async function mergeUserListsWithCloud(
  uid: string,
  localItems: UserListItem[],
  saveLocalFn: (item: UserListItem) => Promise<void>
): Promise<UserListItem[]> {
  const handle = getCloudHandle();
  if (!handle) return localItems;

  const snap = await getDocs(collection(handle.db, "users", uid, "sync_lists")).catch(() => null);
  if (!snap) return localItems;

  const merged = new Map<number, UserListItem>();
  const cloudMap = new Map<number, UserListItem>();
  for (const item of localItems) {
    merged.set(item.anilistId, item);
  }

  for (const d of snap.docs) {
    const raw = d.data() as UserListItem;
    cloudMap.set(Number(d.id), raw);
    const cloud: UserListItem = {
      ...raw,
      malId: null,
      updatedAt: toEpochSec(raw.updatedAt),
    };
    const local = merged.get(cloud.anilistId);
    if (!local || toEpochMs(cloud.updatedAt) > toEpochMs(local.updatedAt)) {
      merged.set(cloud.anilistId, cloud);
      await saveLocalFn(cloud).catch(() => {});
    }
  }

  for (const item of localItems) {
    const cloudData = cloudMap.get(item.anilistId);
    if (!cloudData || toEpochMs(item.updatedAt) > toEpochMs(cloudData.updatedAt)) {
      await pushUserListToCloud(uid, item);
    }
  }

  return Array.from(merged.values()).sort(
    (a, b) => toEpochMs(b.updatedAt) - toEpochMs(a.updatedAt)
  );
}

// ================= FRIENDS & 1-CLICK ROOM INVITES =================

export function subscribeFriends(
  uid: string,
  onUpdate: (friends: AkariFriend[]) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "users", uid, "friends"),
    orderBy("addedAt", "desc"),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      onUpdate(snap.docs.map((d) => d.data() as AkariFriend));
    },
    () => onUpdate([])
  );
}

export async function addFriendByUsername(
  myUid: string,
  rawUsername: string
): Promise<AkariFriend> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако не подключено.");
  const clean = normalizeUsername(rawUsername.replace(/^@+/, ""));
  if (clean.length < 3 || clean.length > 24) {
    throw new Error("Введите корректный ник друга (от 3 символов, без @).");
  }
  const uSnap = await getDoc(doc(handle.db, "usernames", clean));
  if (!uSnap.exists() || !uSnap.data()?.uid) {
    throw new Error(`Пользователь @${clean} не найден.`);
  }
  const targetUid = String(uSnap.data().uid);
  if (targetUid === myUid) {
    throw new Error("Нельзя добавить самого себя в друзья.");
  }
  const profSnap = await getDoc(doc(handle.db, "users", targetUid));
  if (!profSnap.exists()) {
    throw new Error(`Профиль @${clean} ещё не создан.`);
  }
  const prof = profSnap.data() as AkariUserProfile;
  const friend: AkariFriend = {
    uid: targetUid,
    username: (prof.username || clean).slice(0, 24),
    displayName: (prof.displayName || prof.username || clean).slice(0, 40),
    avatarId: (prof.avatarId || "anime-gojo").slice(0, 64),
    avatarDataUrl: prof.avatarDataUrl ?? null,
    role: prof.role || "user",
    addedAt: Date.now(),
  };
  await setDoc(doc(handle.db, "users", myUid, "friends", targetUid), friend);
  return friend;
}

export async function removeFriend(myUid: string, friendUid: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "users", myUid, "friends", friendUid));
}

export async function fetchFriendsOnlineMap(
  uids: string[]
): Promise<Record<string, { online: boolean; lastSeenAt: number }>> {
  const handle = getCloudHandle();
  if (!handle || uids.length === 0) return {};
  const now = Date.now();
  const entries = await Promise.all(
    uids.slice(0, 40).map(async (uid) => {
      try {
        const snap = await getDoc(doc(handle.db, "users", uid));
        const seen = Number(snap.data()?.lastSeenAt || 0);
        return [uid, { online: now - seen < 12 * 60_000, lastSeenAt: seen }] as const;
      } catch {
        return [uid, { online: false, lastSeenAt: 0 }] as const;
      }
    })
  );
  return Object.fromEntries(entries);
}

export async function sendRoomInvite(
  targetUid: string,
  room: WatchRoom,
  sender: AkariUserProfile
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако не подключено.");
  if (targetUid === sender.uid) return;
  // Strictly matches the 9 allowed/required fields in firestore.rules (isValidRoomInvite)
  await setDoc(doc(handle.db, "users", targetUid, "room_invites", room.id), {
    roomId: room.id,
    roomCode: room.code,
    roomTitle: (room.title || "Комната").slice(0, 80),
    animeTitle: (room.animeTitle || room.animeRomaji || "").slice(0, 200),
    kind: room.kind === "stream" ? "stream" : "room",
    fromUid: sender.uid,
    fromName: (sender.displayName || sender.username || "Друг").slice(0, 40),
    fromAvatarId: (sender.avatarId || "anime-gojo").slice(0, 64),
    createdAt: Date.now(),
  });
}

export function subscribeRoomInvites(
  myUid: string,
  onUpdate: (invites: AkariRoomInvite[]) => void
): Unsubscribe {
  const handle = getCloudHandle();
  if (!handle) return () => {};
  const q = query(
    collection(handle.db, "users", myUid, "room_invites"),
    orderBy("createdAt", "desc"),
    limit(10)
  );
  return onSnapshot(
    q,
    (snap) => {
      const cutoff = Date.now() - 2 * 60 * 60 * 1000;
      const fresh = snap.docs
        .map((d) => ({ ...(d.data() as Omit<AkariRoomInvite, "id">), id: d.id }))
        .filter((inv) => inv.createdAt >= cutoff);
      onUpdate(fresh);
    },
    () => onUpdate([])
  );
}

export async function dismissRoomInvite(myUid: string, inviteId: string): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await deleteDoc(doc(handle.db, "users", myUid, "room_invites", inviteId)).catch(() => {});
}

export async function getRoomById(roomId: string): Promise<WatchRoom | null> {
  const handle = getCloudHandle();
  if (!handle) return null;
  const snap = await getDoc(doc(handle.db, "rooms", roomId));
  if (!snap.exists() || snap.data()?.status !== "active") return null;
  return { ...(snap.data() as WatchRoom), id: snap.id };
}
