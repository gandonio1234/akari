import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { isWebRuntime } from "../utils/runtime";
import {
  Award,
  CheckCircle2,
  Flame,
  Gamepad2,
  ImagePlus,
  Loader2,
  LogOut,
  MailCheck,
  MonitorDown,
  Save,
  Share2,
  SmilePlus,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { computeStreakAndWrapped, pluralDaysRu } from "../utils/watchStreak";

const WrappedCardModal = lazy(() =>
  import("./WrappedCardModal").then((m) => ({ default: m.WrappedCardModal }))
);
import { getMinimizeToTray, setMinimizeToTray } from "../api/tauri";
import { APP_ICONS, type AppIconId, type UserListItem, type WatchProgress } from "../types/anime";
import {
  AVATAR_DECORATIONS,
  PRESET_BANNERS,
  PROFILE_EFFECTS,
  ProfileBannerBackdrop,
  ProfileEffectOverlay,
  compressBannerFile,
  type AvatarDecorationId,
  type ProfileEffectId,
} from "../cloud/cosmetics";
import { GifPickerPopover } from "./GifPickerPopover";
import {
  PRESET_AVATARS,
  RoleBadge,
  UserAvatar,
  compressAvatarFile,
  type AvatarCategory,
} from "../cloud/avatars";
import {
  addCustomAvatar,
  compressCustomIconFile,
  deleteCustomAvatar,
  loadCustomAvatars,
  type CustomAppIconItem,
  type CustomAvatarItem,
} from "../cloud/customMedia";
import {
  logoutCloud,
  reloadCurrentUserAndPromote,
  resendVerificationEmail,
  updateMyProfile,
} from "../cloud/cloudService";
import { getCloudHandle } from "../cloud/firebase";
import { CREATOR_UID } from "../cloud/firebaseConfig";
import type { AkariUserProfile } from "../cloud/types";

interface ProfileModalProps {
  profile: AkariUserProfile;
  userEmail: string | null;
  emailVerified: boolean;
  appVersion: string;
  appIcon: AppIconId;
  customIcons: CustomAppIconItem[];
  watchHistory?: WatchProgress[];
  userLists?: UserListItem[];
  onSelectAppIcon: (iconId: AppIconId) => void;
  onUploadCustomIcon: (slug: string, label: string, dataUrl: string, pngBytes: number[]) => Promise<void>;
  onDeleteCustomIcon: (iconId: string) => Promise<void>;
  onOpenDiscordStudio: () => void;
  onClose: () => void;
  onUpdated: (profile: AkariUserProfile) => void;
  onEmailVerified?: (verified: boolean) => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

export function ProfileModal({
  profile,
  userEmail,
  emailVerified,
  appVersion,
  appIcon,
  customIcons,
  watchHistory = [],
  userLists = [],
  onSelectAppIcon,
  onUploadCustomIcon,
  onDeleteCustomIcon,
  onOpenDiscordStudio,
  onClose,
  onUpdated,
  onEmailVerified,
  onNotify,
}: ProfileModalProps) {
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [bio, setBio] = useState(profile.bio || "");
  const [avatarId, setAvatarId] = useState(profile.avatarId || "anime-gojo");
  const [avatarTab, setAvatarTab] = useState<AvatarCategory | "custom">(() => {
    if (profile.avatarDataUrl) return "custom";
    const found = PRESET_AVATARS.find((p) => p.id === profile.avatarId);
    return found?.category ?? "anime";
  });
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(
    profile.avatarDataUrl || null
  );
  const [avatarGifUrl, setAvatarGifUrl] = useState<string | null>(
    profile.avatarGifUrl || null
  );
  const [avatarDecoration, setAvatarDecoration] = useState<AvatarDecorationId>(
    (profile.avatarDecoration as AvatarDecorationId) || "none"
  );
  const [profileEffect, setProfileEffect] = useState<ProfileEffectId>(
    (profile.profileEffect as ProfileEffectId) || "none"
  );
  const [bannerUrl, setBannerUrl] = useState<string | null>(
    profile.bannerUrl || "preset:akari-night"
  );
  const [gifTarget, setGifTarget] = useState<"avatar" | "banner" | null>(null);
  const [wrappedOpen, setWrappedOpen] = useState(false);
  const wrappedStats = useMemo(
    () => computeStreakAndWrapped(watchHistory, userLists),
    [watchHistory, userLists]
  );
  const [minimizeToTray, setMinimizeToTrayState] = useState<boolean>(true);
  const isWeb = isWebRuntime();
  const isDesktop =
    !isWeb &&
    typeof navigator !== "undefined" &&
    !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const bannerFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isDesktop) return;
    void getMinimizeToTray().then(setMinimizeToTrayState).catch(() => {});
  }, [isDesktop]);
  const [customAvatars, setCustomAvatars] = useState<CustomAvatarItem[]>(() => {
    const existing = loadCustomAvatars();
    if (
      profile.avatarDataUrl &&
      profile.avatarDataUrl.startsWith("data:image/") &&
      !existing.some((x) => x.dataUrl === profile.avatarDataUrl)
    ) {
      return addCustomAvatar(profile.avatarDataUrl, "Текущее фото");
    }
    return existing;
  });
  const [uploadingIcon, setUploadingIcon] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingVerify, setCheckingVerify] = useState(false);
  const [resendingVerify, setResendingVerify] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const iconFileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  async function handleFilePick(file: File | undefined) {
    if (!file) return;
    try {
      const compressed = await compressAvatarFile(file);
      const label = file.name.replace(/\.[^.]+$/, "").trim().slice(0, 20) || undefined;
      const nextList = addCustomAvatar(compressed, label);
      setCustomAvatars(nextList);
      setAvatarDataUrl(compressed);
      setAvatarGifUrl(null);
      setAvatarTab("custom");
      onNotify("Аватарка сохранена в «Мои фото» — нажмите «Сохранить» для профиля.");
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function handleDeleteSavedAvatar(item: CustomAvatarItem) {
    const nextList = deleteCustomAvatar(item.id);
    setCustomAvatars(nextList);
    if (avatarDataUrl === item.dataUrl) {
      setAvatarDataUrl(null);
    }
    onNotify("Аватарка удалена из сохранённых.");
  }

  async function handleCustomIconPick(file: File | undefined) {
    if (!file) return;
    setUploadingIcon(true);
    try {
      const { slug, label, dataUrl, pngBytes } = await compressCustomIconFile(file);
      await onUploadCustomIcon(slug, label, dataUrl, pngBytes);
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setUploadingIcon(false);
      if (iconFileRef.current) iconFileRef.current.value = "";
    }
  }

  async function handleBannerFilePick(file: File | undefined) {
    if (!file) return;
    try {
      const encoded = await compressBannerFile(file);
      setBannerUrl(encoded);
      onNotify("Баннер профиля загружен — нажмите «Сохранить».");
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      if (bannerFileRef.current) bannerFileRef.current.value = "";
    }
  }

  async function handleSave() {
    setSaving(true);
    try {
      await updateMyProfile(profile.uid, {
        displayName,
        bio,
        avatarId,
        avatarDataUrl,
        avatarGifUrl,
        avatarDecoration,
        profileEffect,
        bannerUrl,
      });
      onUpdated({
        ...profile,
        displayName: displayName.trim().slice(0, 40) || profile.displayName,
        bio: bio.trim().slice(0, 200),
        avatarId,
        avatarDataUrl,
        avatarGifUrl,
        avatarDecoration,
        profileEffect,
        bannerUrl,
      });
      onNotify("Профиль, баннер и эффекты синхронизированы с облаком!");
      onClose();
    } catch (e) {
      onNotify(`Не удалось сохранить: ${String(e)}`, "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleResendVerify() {
    if (resendingVerify || resendCooldown > 0) return;
    setResendingVerify(true);
    try {
      await resendVerificationEmail();
      setResendCooldown(60);
      onNotify("Письмо отправлено повторно.");
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setResendingVerify(false);
    }
  }

  async function handleVerifyCheck() {
    setCheckingVerify(true);
    try {
      const next = await reloadCurrentUserAndPromote(appVersion);
      const verified = Boolean(getCloudHandle()?.auth.currentUser?.emailVerified);
      if (verified) {
        onEmailVerified?.(true);
      }
      if (next) {
        onUpdated(next);
        onNotify(
          next.role === "creator"
            ? "Почта подтверждена! Права Создателя активированы."
            : verified
              ? "Почта подтверждена!"
              : "Почта ещё не подтверждена. Проверьте письмо и перейдите по ссылке."
        );
      }
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setCheckingVerify(false);
    }
  }

  const isPendingCreator =
    profile.uid === CREATOR_UID &&
    profile.role !== "creator";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-3.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Профиль пользователя"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl">
        {/* Discord-style Live Profile Banner + Effect + 3D Avatar Decoration Header */}
        <div className="akari-animate-active relative shrink-0 overflow-hidden border-b border-line">
          <div className="relative h-24 w-full overflow-hidden bg-canvas">
            <ProfileBannerBackdrop bannerUrl={bannerUrl} />
            <ProfileEffectOverlay effect={profileEffect} />
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-surface via-surface/30 to-transparent" />
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть"
              className="absolute right-3 top-3 rounded-md bg-black/55 p-1.5 text-white/85 hover:bg-black/80 hover:text-white"
            >
              <X size={16} />
            </button>
          </div>
          <div className="-mt-9 flex items-end gap-3 px-4 pb-3.5">
            <div className="rounded-full bg-surface p-1 shadow-lg">
              <UserAvatar
                avatarId={avatarId}
                avatarDataUrl={avatarDataUrl}
                avatarGifUrl={avatarGifUrl}
                decoration={avatarDecoration}
                displayName={displayName}
                size="lg"
              />
            </div>
            <div className="min-w-0 pb-0.5">
              <div className="flex items-center gap-1.5">
                <h2 className="truncate text-sm font-bold text-ink">
                  {displayName || profile.displayName}
                </h2>
                <RoleBadge role={profile.role} compact />
              </div>
              <p className="truncate text-[11px] text-muted">
                @{profile.username}
                {userEmail ? ` · ${userEmail}` : ""}
              </p>
            </div>
          </div>
        </div>

        <div className="space-y-4 overflow-y-auto p-4 sm:p-5">
          {!emailVerified && (
            <div className="space-y-2 rounded-lg border border-accent/40 bg-accent/10 p-3 text-xs text-ink">
              <div className="flex items-center gap-2 font-semibold text-accent">
                <MailCheck size={15} />
                <span>
                  {isPendingCreator
                    ? "Подтвердите почту, чтобы включить панель Создателя"
                    : "Подтвердите вашу почту"}
                </span>
              </div>
              <p className="text-[11px] text-muted">
                {userEmail
                  ? `Мы отправили ссылку подтверждения на ${userEmail}.`
                  : "Мы отправили ссылку подтверждения на вашу почту."}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={resendingVerify || resendCooldown > 0}
                  onClick={() => void handleResendVerify()}
                  className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2.5 py-1 text-[11px] text-ink disabled:opacity-50"
                >
                  {resendingVerify && <Loader2 size={11} className="animate-spin" />}
                  <span>
                    {resendCooldown > 0
                      ? `Отправить снова (${resendCooldown}с)`
                      : "Отправить снова"}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={checkingVerify}
                  onClick={() => void handleVerifyCheck()}
                  className="inline-flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-[11px] font-semibold text-accent-ink"
                >
                  {checkingVerify && <Loader2 size={11} className="animate-spin" />}
                  <span>Я подтвердил</span>
                </button>
              </div>
            </div>
          )}

          {emailVerified && (
            <div className="flex items-center gap-1.5 text-[11px] text-accent">
              <CheckCircle2 size={14} />
              <span>Почта подтверждена · синхронизация ПК и телефона активна</span>
            </div>
          )}

          {/* Real Watch Streak, Stats, Level, Achievements & PNG Wrapped Card */}
          {(() => {
            const {
              currentStreak,
              bestStreak,
              watchedToday,
              last7Days,
              totalEpisodes,
              estHours,
              watchedTitles,
              completedCount,
              xp,
              level,
              levelPct,
              rankTitle,
              topVoiceover,
              topGenre,
            } = wrappedStats;
            const badges: string[] = [];
            if (currentStreak >= 3) badges.push(`Стрик ${pluralDaysRu(currentStreak)}`);
            if (totalEpisodes >= 1) badges.push("Первая серия");
            if (totalEpisodes >= 12) badges.push("Марафонец");
            if (totalEpisodes >= 50) badges.push("50+ серий");
            if (completedCount >= 1) badges.push("Финалист");
            if (userLists.length >= 5) badges.push("Коллекционер");
            if (customIcons.length > 0 || customAvatars.length > 0) badges.push("Свой стиль");

            return (
              <div className="space-y-3 rounded-lg border border-line bg-canvas/60 p-3">
                {/* Streak Banner */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent/10 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <Flame size={18} className="shrink-0 text-accent" />
                    <div>
                      <div className="text-xs font-bold text-ink">
                        {currentStreak > 0
                          ? `Серия дней: ${pluralDaysRu(currentStreak)} подряд`
                          : "Стрик не запущен — посмотри 1 серию!"}
                      </div>
                      <div className="text-[10px] text-muted">
                        Рекорд: {pluralDaysRu(Math.max(bestStreak, currentStreak))} ·{" "}
                        {watchedToday ? "Сегодня засчитано" : "Посмотри сегодня, чтобы продлить"}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setWrappedOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent px-2.5 py-1.5 text-[11px] font-bold text-accent-ink hover:bg-accent-strong"
                  >
                    <Share2 size={12} />
                    <span>Карточка итогов (PNG)</span>
                  </button>
                </div>

                {/* 7-day flame strip */}
                <div className="grid grid-cols-7 gap-1">
                  {last7Days.map((day) => (
                    <div
                      key={day.key}
                      className={`flex flex-col items-center rounded-md border py-1 text-[10px] font-semibold ${
                        day.active
                          ? "border-accent/50 bg-accent/15 text-accent"
                          : day.isToday
                          ? "border-line bg-elevated/80 text-ink"
                          : "border-line/60 bg-surface/50 text-muted/70"
                      }`}
                    >
                      <span>{day.label}</span>
                      <span className="mt-0.5 flex h-3.5 items-center justify-center text-[10px]">
                        {day.active ? <Flame size={11} className="text-accent" /> : "·"}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Award size={15} className="text-accent" />
                    <span className="text-xs font-bold text-ink">
                      Ур. {level} · {rankTitle}
                    </span>
                  </div>
                  <span className="text-[11px] tabular-nums text-muted">
                    {xp} XP
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                  <div
                    className="h-full rounded-full bg-accent transition-all"
                    style={{ width: `${levelPct}%` }}
                  />
                </div>
                <div className="grid grid-cols-3 gap-2 pt-0.5 text-center">
                  <div className="rounded-md bg-elevated/70 px-2 py-1.5">
                    <div className="text-sm font-bold tabular-nums text-ink">{totalEpisodes}</div>
                    <div className="text-[10px] text-muted">Серии</div>
                  </div>
                  <div className="rounded-md bg-elevated/70 px-2 py-1.5">
                    <div className="text-sm font-bold tabular-nums text-ink">{estHours} ч</div>
                    <div className="text-[10px] text-muted">Просмотра</div>
                  </div>
                  <div className="rounded-md bg-elevated/70 px-2 py-1.5">
                    <div className="text-sm font-bold tabular-nums text-ink">{watchedTitles}</div>
                    <div className="text-[10px] text-muted">Тайтлов</div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="truncate rounded-md border border-line/70 bg-surface/60 px-2.5 py-1.5">
                    <span className="text-[10px] text-muted">Топ озвучка: </span>
                    <strong className="text-ink">{topVoiceover}</strong>
                  </div>
                  <div className="truncate rounded-md border border-line/70 bg-surface/60 px-2.5 py-1.5">
                    <span className="text-[10px] text-muted">Топ жанр: </span>
                    <strong className="text-ink">{topGenre}</strong>
                  </div>
                </div>
                {badges.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {badges.map((b) => (
                      <span
                        key={b}
                        className="rounded border border-accent/30 bg-accent/10 px-2 py-0.5 text-[10px] font-medium text-accent"
                      >
                        {b}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted">
                Отображаемое имя
              </label>
              <input
                type="text"
                maxLength={40}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-medium text-muted">
                О себе
              </label>
              <textarea
                rows={2}
                maxLength={200}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Любимые аниме, озвучки..."
                className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-muted">
                  Аватарка профиля (статичная или живая GIF)
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(avatarDataUrl || avatarGifUrl) && (
                    <button
                      type="button"
                      onClick={() => {
                        setAvatarDataUrl(null);
                        setAvatarGifUrl(null);
                      }}
                      className="text-[11px] text-muted hover:text-ink"
                    >
                      Сбросить
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setGifTarget(gifTarget === "avatar" ? null : "avatar")}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                      gifTarget === "avatar" || avatarGifUrl
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-line bg-elevated text-ink hover:border-accent"
                    }`}
                  >
                    <SmilePlus size={12} className="text-accent" />
                    <span>Живая GIF-ава</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2 py-1 text-[11px] font-medium text-ink hover:border-accent"
                  >
                    <Upload size={12} className="text-accent" />
                    <span>Своё фото/GIF</span>
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={(e) => void handleFilePick(e.target.files?.[0])}
                  />
                </div>
              </div>

              {gifTarget === "avatar" && (
                <GifPickerPopover
                  title="Выбрать живую SFW GIF-аватарку"
                  onSelect={(url) => {
                    setAvatarGifUrl(url);
                    setAvatarDataUrl(null);
                    setGifTarget(null);
                    onNotify("Живая GIF-аватарка выбрана — нажмите «Сохранить».");
                  }}
                  onClose={() => setGifTarget(null)}
                />
              )}

              <div className="flex gap-1 rounded-lg border border-line bg-canvas p-1">
                {(
                  [
                    { id: "anime", label: "Аниме" },
                    { id: "tv", label: "Сериалы" },
                    { id: "symbol", label: "Символы" },
                    {
                      id: "custom",
                      label:
                        customAvatars.length > 0
                          ? `Мои (${customAvatars.length})`
                          : "Мои фото",
                    },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAvatarTab(tab.id)}
                    className={`flex-1 rounded-md py-1.5 text-[11px] font-semibold transition-colors ${
                      avatarTab === tab.id
                        ? "bg-accent text-accent-ink"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {avatarTab === "custom" ? (
                <div className="space-y-2">
                  {customAvatars.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      className="flex w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-line bg-canvas/60 py-6 text-center text-xs text-muted transition-colors hover:border-accent hover:text-ink"
                    >
                      <ImagePlus size={20} className="text-accent" />
                      <span>Загрузите свою аватарку — она останется здесь, пока не удалите</span>
                    </button>
                  ) : (
                    <div className="grid max-h-44 grid-cols-4 gap-2 overflow-y-auto pr-1 sm:grid-cols-5">
                      {customAvatars.map((item) => {
                        const active = avatarDataUrl === item.dataUrl;
                        return (
                          <div
                            key={item.id}
                            className={`group relative flex flex-col items-center gap-1 rounded-lg p-1.5 transition-colors ${
                              active
                                ? "bg-accent/15 ring-2 ring-accent"
                                : "bg-canvas/60 hover:bg-elevated"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setAvatarDataUrl(item.dataUrl);
                                setAvatarGifUrl(null);
                              }}
                              className="flex flex-col items-center gap-1"
                              title={item.label}
                            >
                              <img
                                src={item.dataUrl}
                                alt={item.label}
                                className="h-10 w-10 rounded-full border border-line object-cover"
                              />
                              <span className="max-w-[58px] truncate text-[9px] text-muted">
                                {item.label}
                              </span>
                            </button>
                            <button
                              type="button"
                              title="Удалить аватарку"
                              aria-label="Удалить аватарку"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteSavedAvatar(item);
                              }}
                              className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-line bg-surface text-muted opacity-90 hover:border-rosewarn hover:text-rosewarn"
                            >
                              <Trash2 size={9} />
                            </button>
                          </div>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line bg-canvas/50 p-1.5 text-muted hover:border-accent hover:text-accent"
                        title="Добавить ещё фото"
                      >
                        <ImagePlus size={18} />
                        <span className="text-[9px]">Ещё</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid max-h-44 grid-cols-5 gap-2 overflow-y-auto pr-1 sm:grid-cols-6">
                  {PRESET_AVATARS.filter((av) => av.category === avatarTab).map((av) => (
                    <button
                      key={av.id}
                      type="button"
                      title={av.label}
                      onClick={() => {
                        setAvatarId(av.id);
                        setAvatarDataUrl(null);
                        setAvatarGifUrl(null);
                      }}
                      className={`flex flex-col items-center gap-1 rounded-lg p-1 transition-all ${
                        !avatarDataUrl && !avatarGifUrl && avatarId === av.id
                          ? "bg-accent/15 ring-2 ring-accent"
                          : "opacity-80 hover:bg-elevated hover:opacity-100"
                      }`}
                    >
                      <UserAvatar avatarId={av.id} size="sm" />
                      <span className="max-w-full truncate text-[9px] text-muted">
                        {av.label}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 3D Avatar Decorations, Profile Effects & Animated GIF Banners (Discord-style) */}
            <div className="space-y-3 border-t border-line pt-3">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted">
                <Wand2 size={12} className="text-accent" />
                <span>Рамки и эффекты профиля</span>
              </div>
              <div className="grid grid-cols-5 gap-1.5">
                {AVATAR_DECORATIONS.map((dec) => {
                  const active = avatarDecoration === dec.id;
                  return (
                    <button
                      key={dec.id}
                      type="button"
                      onClick={() => setAvatarDecoration(dec.id)}
                      className={`flex flex-col items-center gap-1.5 rounded-lg border p-2 transition-colors ${
                        active
                          ? "border-accent bg-accent/15 text-accent"
                          : "border-line bg-canvas/70 text-muted hover:border-accent/50 hover:text-ink"
                      }`}
                    >
                      <UserAvatar
                        avatarId={avatarId}
                        avatarDataUrl={avatarDataUrl}
                        avatarGifUrl={avatarGifUrl}
                        decoration={dec.id}
                        size="sm"
                      />
                      <span className="max-w-full truncate text-[9px] font-medium">
                        {dec.label}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-muted">
                  Анимированный эффект профиля
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {PROFILE_EFFECTS.map((ef) => (
                    <button
                      key={ef.id}
                      type="button"
                      onClick={() => setProfileEffect(ef.id)}
                      className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                        profileEffect === ef.id
                          ? "border-accent bg-accent/15 text-accent"
                          : "border-line bg-canvas/70 text-muted hover:border-accent/50 hover:text-ink"
                      }`}
                    >
                      {ef.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-muted">
                    Баннер профиля (градиент, фото или живая GIF)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setGifTarget(gifTarget === "banner" ? null : "banner")}
                      className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                        gifTarget === "banner"
                          ? "border-accent bg-accent/15 text-accent"
                          : "border-line bg-elevated text-ink hover:border-accent"
                      }`}
                    >
                      <SmilePlus size={12} className="text-accent" />
                      <span>GIF-баннер</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => bannerFileRef.current?.click()}
                      className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2 py-1 text-[11px] font-medium text-ink hover:border-accent"
                    >
                      <Upload size={12} className="text-accent" />
                      <span>Свой баннер</span>
                    </button>
                    <input
                      ref={bannerFileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => void handleBannerFilePick(e.target.files?.[0])}
                    />
                  </div>
                </div>

                {gifTarget === "banner" && (
                  <GifPickerPopover
                    title="Выбрать живой SFW GIF-баннер профиля"
                    onSelect={(url) => {
                      setBannerUrl(url);
                      setGifTarget(null);
                      onNotify("Живой GIF-баннер выбран — нажмите «Сохранить».");
                    }}
                    onClose={() => setGifTarget(null)}
                  />
                )}

                <div className="grid grid-cols-4 gap-1.5">
                  {PRESET_BANNERS.map((pb) => (
                    <button
                      key={pb.id}
                      type="button"
                      onClick={() => setBannerUrl(pb.id)}
                      className={`overflow-hidden rounded-lg border text-left transition-colors ${
                        bannerUrl === pb.id
                          ? "border-accent ring-1 ring-accent"
                          : "border-line hover:border-accent/50"
                      }`}
                    >
                      <div style={pb.style} className="h-8 w-full" />
                      <div className="truncate bg-canvas px-1.5 py-0.5 text-[9px] text-muted">
                        {pb.label}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Custom App Icon Switcher (Desktop & Android only — hidden in web browser) */}
            {!isWeb && (
            <div className="space-y-2.5 border-t border-line pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted">
                  <Sparkles size={12} className="text-accent" />
                  <span>Иконка приложения Akari</span>
                </span>
                <button
                  type="button"
                  disabled={uploadingIcon}
                  onClick={() => iconFileRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2.5 py-1 text-[11px] font-medium text-ink hover:border-accent disabled:opacity-50"
                >
                  {uploadingIcon ? (
                    <Loader2 size={11} className="animate-spin text-accent" />
                  ) : (
                    <Upload size={11} className="text-accent" />
                  )}
                  <span>Своя иконка</span>
                </button>
                <input
                  ref={iconFileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handleCustomIconPick(e.target.files?.[0])}
                />
              </div>

              {customIcons.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[10px] text-muted">
                    Мои загруженные иконки (хранятся пока не удалите)
                  </p>
                  <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                    {customIcons.map((ci) => {
                      const active = appIcon === ci.id;
                      return (
                        <div
                          key={ci.id}
                          className={`relative flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-colors ${
                            active
                              ? "border-accent bg-accent/15"
                              : "border-line bg-canvas/70 hover:border-accent/50"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectAppIcon(ci.id as AppIconId)}
                            className="flex flex-col items-center gap-1"
                            title={ci.label}
                          >
                            <img
                              src={ci.dataUrl}
                              alt={ci.label}
                              className="h-8 w-8 rounded-md object-cover"
                            />
                            <span className="max-w-[52px] truncate text-[9px] text-ink">
                              {ci.label}
                            </span>
                          </button>
                          <button
                            type="button"
                            title="Удалить иконку"
                            aria-label="Удалить иконку"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onDeleteCustomIcon(ci.id);
                            }}
                            className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full border border-line bg-surface text-muted hover:border-rosewarn hover:text-rosewarn"
                          >
                            <Trash2 size={9} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <p className="text-[10px] text-muted">С персонажами (ПК и Android)</p>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                  {APP_ICONS.filter((ic) => ic.group === "character").map((ic) => (
                    <button
                      key={ic.id}
                      type="button"
                      onClick={() => onSelectAppIcon(ic.id)}
                      className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-colors ${
                        appIcon === ic.id
                          ? "border-accent bg-accent/15"
                          : "border-line bg-canvas/70 opacity-85 hover:border-accent/50 hover:opacity-100"
                      }`}
                    >
                      <img src={ic.src} alt={ic.label} className="h-8 w-8 rounded-md object-cover" />
                      <span className="max-w-full truncate text-[9px] text-ink">
                        {ic.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="text-[10px] text-muted">Минимализм (ПК и Android)</p>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                  {APP_ICONS.filter((ic) => ic.group === "symbol").map((ic) => (
                    <button
                      key={ic.id}
                      type="button"
                      onClick={() => onSelectAppIcon(ic.id)}
                      className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-colors ${
                        appIcon === ic.id
                          ? "border-accent bg-accent/15"
                          : "border-line bg-canvas/70 opacity-85 hover:border-accent/50 hover:opacity-100"
                      }`}
                    >
                      <img src={ic.src} alt={ic.label} className="h-8 w-8 rounded-md" />
                      <span className="max-w-full truncate text-[9px] text-ink">
                        {ic.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
            )}

            {/* Desktop System Tray / Background Mode Toggle */}
            {isDesktop && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-3 py-2.5 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <MonitorDown size={15} className="shrink-0 text-accent" />
                  <div className="min-w-0">
                    <div className="font-medium text-ink">Работа в фоне (иконка в трее)</div>
                    <div className="text-[10px] text-muted">
                      При закрытии окна сворачивать в трей, сохраняя статус Discord
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const next = !minimizeToTray;
                    setMinimizeToTrayState(next);
                    void setMinimizeToTray(next)
                      .then(() =>
                        onNotify(
                          next
                            ? "Akari будет сворачиваться в системный трей при закрытии."
                            : "Окно Akari будет закрываться полностью."
                        )
                      )
                      .catch((e) => onNotify(String(e), "error"));
                  }}
                  className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    minimizeToTray
                      ? "bg-accent text-accent-ink"
                      : "border border-line bg-elevated text-muted"
                  }`}
                >
                  {minimizeToTray ? "Вкл" : "Выкл"}
                </button>
              </div>
            )}

            {/* Shortcut to Discord Rich Presence Studio (Native app only) */}
            {!isWeb && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenDiscordStudio();
              }}
              className="flex w-full items-center justify-between rounded-lg border border-line bg-canvas px-3 py-2.5 text-xs font-medium text-ink transition-colors hover:border-accent"
            >
              <span className="inline-flex items-center gap-2">
                <Gamepad2 size={15} className="text-accent" />
                <span>Discord Статус (Канеки / Свой статус)</span>
              </span>
              <span className="text-[11px] text-accent">Настроить</span>
            </button>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-4 py-3">
          <button
            type="button"
            onClick={() =>
              void logoutCloud()
                .then(onClose)
                .catch((e) => onNotify(String(e), "error"))
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-rosewarn/40 bg-rosewarn/10 px-3 py-2 text-xs font-medium text-rosewarn hover:bg-rosewarn/20"
          >
            <LogOut size={14} />
            <span>Выйти</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-50"
          >
            {saving ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Save size={14} />
            )}
            <span>Сохранить</span>
          </button>
        </div>
      </div>

      {wrappedOpen && (
        <Suspense fallback={null}>
          <WrappedCardModal
            profile={{
              ...profile,
              displayName: displayName || profile.displayName,
              avatarId,
              avatarDataUrl,
              avatarGifUrl,
              avatarDecoration,
              profileEffect,
            }}
            stats={wrappedStats}
            onClose={() => setWrappedOpen(false)}
            onNotify={onNotify}
          />
        </Suspense>
      )}
    </div>
  );
}
