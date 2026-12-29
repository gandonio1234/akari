import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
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
} from "./firebase";
import { CREATOR_UID } from "./firebaseConfig";
import type {
  AkariAnnouncement,
  AkariFriend,
  AkariInstallRecord,
  AkariReview,
  AkariRoomInvite,
  AkariUserProfile,
  RoomMember,
  RoomMessage,
  SyncPreferences,
  UserRole,
  WatchRoom,
} from "./types";

function mapAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("auth/invalid-credential") || raw.includes("auth/wrong-password")) {
    return "Неверный логин, почта или пароль.";
  }
  if (raw.includes("auth/user-not-found")) {
    return "Аккаунт с такими данными не найден.";
  }
  if (raw.includes("auth/email-already-in-use")) {
    return "Эта почта уже зарегистрирована — войдите в аккаунт.";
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

  const authUnsub = onAuthStateChanged(handle.auth, async (user) => {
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
    const fallbackTimer = window.setTimeout(() => {
      if (!emitted) {
        emitted = true;
        onChange(user, null);
      }
    }, 2500);

    const profileRef = doc(handle.db, "users", user.uid);
    profileUnsub = onSnapshot(
      profileRef,
      (snap) => {
        window.clearTimeout(fallbackTimer);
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
        window.clearTimeout(fallbackTimer);
        if (!emitted) {
          emitted = true;
          onChange(user, null);
        }
      }
    );
  });

  return () => {
    authUnsub();
    if (profileUnsub) profileUnsub();
  };
}

export async function ensureUserProfile(
  user: User,
  appVersion: string,
  preferredUsername?: string,
  preferredDisplayName?: string,
  avatarId = "akari-moon"
): Promise<AkariUserProfile> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");

  const now = Date.now();
  const platform = detectPlatform();
  const ref = doc(handle.db, "users", user.uid);
  const existing = await getDoc(ref);

  const creatorVerified = isCreatorUser(user) && user.emailVerified;
  let profile: AkariUserProfile;

  if (existing.exists()) {
    const prev = existing.data() as AkariUserProfile;
    const role: UserRole = creatorVerified ? "creator" : prev.role;
    const patch: Partial<AkariUserProfile> = {
      platform,
      appVersion,
      lastSeenAt: now,
    };
    if (creatorVerified && prev.role !== "creator") {
      patch.role = "creator";
    }
    await updateDoc(ref, patch).catch(() => {});
    profile = { ...prev, ...patch, role };
  } else {
    const fallbackBase =
      normalizeUsername(
        preferredUsername ||
          (user.email ? user.email.split("@")[0] : "") ||
          `akari${user.uid.slice(0, 6)}`
      ) || `akari${user.uid.slice(0, 6)}`;
    let usernameLower = fallbackBase.slice(0, 20);
    if (usernameLower.length < 3) usernameLower = `${usernameLower}123`;

    // Reserve username safely if not already taken
    if (user.email) {
      try {
        const uRef = doc(handle.db, "usernames", usernameLower);
        const uSnap = await getDoc(uRef);
        if (uSnap.exists() && uSnap.data()?.uid !== user.uid) {
          usernameLower = `${usernameLower.slice(0, 15)}${Math.floor(1000 + Math.random() * 9000)}`;
        }
        await setDoc(doc(handle.db, "usernames", usernameLower), {
          uid: user.uid,
          email: user.email.toLowerCase(),
        });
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

    await setDoc(ref, profile);
  }

  // Save private email + telemetry metadata separately (never exposed in public user profile!)
  await setDoc(
    doc(handle.db, "userPrivate", user.uid),
    {
      uid: user.uid,
      email: user.email?.toLowerCase() || "",
      lastPlatform: platform,
      lastVersion: appVersion,
      updatedAt: now,
    },
    { merge: true }
  ).catch(() => {});

  // Record install / device telemetry for Creator moderation mini-app
  const deviceId = getOrCreateDeviceId();
  const instRef = doc(handle.db, "installs", deviceId);
  const instSnap = await getDoc(instRef).catch(() => null);
  await setDoc(
    instRef,
    {
      deviceId,
      uid: user.uid,
      username: profile.username,
      displayName: profile.displayName,
      platform,
      appVersion,
      firstSeenAt: instSnap?.exists() ? instSnap.data()?.firstSeenAt || now : now,
      lastSeenAt: now,
    },
    { merge: true }
  ).catch(() => {});

  saveCachedProfile(profile);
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

  // Check if username is already taken
  const existingU = await getDoc(doc(handle.db, "usernames", cleanUser));
  if (existingU.exists()) {
    throw new Error("Этот ник уже занят — выберите другой.");
  }

  try {
    const cred = await createUserWithEmailAndPassword(handle.auth, email, params.password);
    await updateProfile(cred.user, {
      displayName: params.displayName.trim() || params.username.trim(),
    });
    void sendEmailVerification(cred.user).catch(() => {});
    return await ensureUserProfile(
      cred.user,
      params.appVersion,
      params.username.trim(),
      params.displayName.trim() || params.username.trim(),
      params.avatarId
    );
  } catch (err) {
    throw new Error(mapAuthError(err));
  }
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

  let email = raw.toLowerCase();
  if (!raw.includes("@")) {
    const clean = normalizeUsername(raw);
    const snap = await getDoc(doc(handle.db, "usernames", clean));
    if (!snap.exists() || !snap.data()?.email) {
      throw new Error("Пользователь с таким ником не найден.");
    }
    email = String(snap.data().email);
  }

  try {
    const cred = await signInWithEmailAndPassword(handle.auth, email, password);
    return await ensureUserProfile(cred.user, appVersion);
  } catch (err) {
    throw new Error(mapAuthError(err));
  }
}

export async function loginWithGooglePopup(appVersion: string): Promise<AkariUserProfile> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");
  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const cred = await signInWithPopup(handle.auth, provider);
    return await ensureUserProfile(cred.user, appVersion);
  } catch (err) {
    throw new Error(mapAuthError(err));
  }
}

export async function loginWithGoogleIdToken(
  idToken: string,
  appVersion: string
): Promise<AkariUserProfile> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");
  try {
    const credential = GoogleAuthProvider.credential(idToken);
    const cred = await signInWithCredential(handle.auth, credential);
    return await ensureUserProfile(cred.user, appVersion);
  } catch (err) {
    throw new Error(mapAuthError(err));
  }
}

export async function requestPasswordReset(emailOrUsername: string): Promise<string> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако Firebase ещё не настроено.");
  let email = emailOrUsername.trim().toLowerCase();
  if (!email.includes("@")) {
    const snap = await getDoc(doc(handle.db, "usernames", normalizeUsername(email)));
    if (!snap.exists() || !snap.data()?.email) {
      throw new Error("Аккаунт не найден.");
    }
    email = String(snap.data().email);
  }
  await sendPasswordResetEmail(handle.auth, email);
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
    bio?: string;
  }
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const clean: Record<string, unknown> = { lastSeenAt: Date.now() };
  if (patch.displayName !== undefined) clean.displayName = patch.displayName.trim().slice(0, 40);
  if (patch.avatarId !== undefined) clean.avatarId = patch.avatarId;
  if (patch.avatarDataUrl !== undefined) clean.avatarDataUrl = patch.avatarDataUrl;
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
  await updateDoc(doc(handle.db, "users", user.uid), {
    platform,
    appVersion,
    lastSeenAt: now,
  }).catch(() => {});
  const deviceId = getOrCreateDeviceId();
  const instRef = doc(handle.db, "installs", deviceId);
  const instSnap = await getDoc(instRef).catch(() => null);
  await setDoc(
    instRef,
    {
      deviceId,
      uid: user.uid,
      username: profile.username,
      displayName: profile.displayName,
      platform,
      appVersion,
      firstSeenAt: instSnap?.exists() ? instSnap.data()?.firstSeenAt || now : now,
      lastSeenAt: now,
    },
    { merge: true }
  ).catch(() => {});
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

  for (const item of localItems) {
    merged.set(item.anilistId, item);
  }

  for (const d of snap.docs) {
    const raw = d.data() as WatchProgress;
    const cloud: WatchProgress = { ...raw, updatedAt: toEpochSec(raw.updatedAt) };
    const local = merged.get(cloud.anilistId);
    if (!local || toEpochMs(cloud.updatedAt) > toEpochMs(local.updatedAt)) {
      merged.set(cloud.anilistId, cloud);
      await saveLocalFn(cloud).catch(() => {});
    }
  }

  // Push any newer local progress (like Demon Slayer / Tokyo Ghoul) up to the cloud!
  for (const item of localItems) {
    const cloudDoc = snap.docs.find((d) => Number(d.id) === item.anilistId);
    const cloudData = cloudDoc?.data() as WatchProgress | undefined;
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
  await setDoc(doc(handle.db, "rooms", room.id, "members", params.host.uid), {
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
  }).catch(() => {});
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
  if (profile.banned || profile.muted) {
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
    tx.set(memberRef, {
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
    });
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
    >
  >
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await updateDoc(doc(handle.db, "rooms", roomId), {
    ...patch,
    updatedAt: Date.now(),
  });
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
  kind: "chat" | "system" | "reaction" = "chat"
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  const clean = text.trim().slice(0, 500);
  if (!clean) return;
  await addDoc(collection(handle.db, "rooms", roomId, "messages"), {
    uid: profile.uid,
    displayName: profile.displayName,
    avatarId: profile.avatarId,
    avatarDataUrl: profile.avatarDataUrl,
    role: profile.role,
    text: clean,
    kind,
    createdAt: Date.now(),
  });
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
}): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) throw new Error("Облако не подключено.");
  if (params.author.muted || params.author.banned) {
    throw new Error("Ваш аккаунт временно ограничен в публикации отзывов.");
  }
  const clean = params.text.trim();
  if (clean.length < 3) {
    throw new Error("Напишите хотя бы пару слов в отзыве.");
  }
  const now = Date.now();
  await addDoc(collection(handle.db, "reviews"), {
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
  });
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
  onUpdate: (users: AkariUserProfile[]) => void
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
    () => {}
  );
}

export function subscribeInstallsForAdmin(
  onUpdate: (installs: AkariInstallRecord[]) => void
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
    () => {}
  );
}

export function subscribeAllReviewsForAdmin(
  onUpdate: (reviews: AkariReview[]) => void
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
    () => {}
  );
}

export function subscribeAllRoomsForAdmin(
  onUpdate: (rooms: WatchRoom[]) => void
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
    () => {}
  );
}

export async function moderateUser(
  uid: string,
  patch: Partial<Pick<AkariUserProfile, "role" | "banned" | "muted">>
): Promise<void> {
  const handle = getCloudHandle();
  if (!handle) return;
  await updateDoc(doc(handle.db, "users", uid), patch);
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
  await setDoc(doc(handle.db, "meta", "announcement"), ann);
}

// ================= BOOKMARKS / LISTS CLOUD SYNC (v5.2.0) =================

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
  for (const item of localItems) {
    merged.set(item.anilistId, item);
  }

  for (const d of snap.docs) {
    const raw = d.data() as UserListItem;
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
    const cloudDoc = snap.docs.find((d) => Number(d.id) === item.anilistId);
    const cloudData = cloudDoc?.data() as UserListItem | undefined;
    if (!cloudData || toEpochMs(item.updatedAt) > toEpochMs(cloudData.updatedAt)) {
      await pushUserListToCloud(uid, item);
    }
  }

  return Array.from(merged.values()).sort(
    (a, b) => toEpochMs(b.updatedAt) - toEpochMs(a.updatedAt)
  );
}

// ================= FRIENDS & 1-CLICK ROOM INVITES (v5.2.0) =================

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
