import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Gamepad2,
  Loader2,
  LogOut,
  MailCheck,
  Save,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { APP_ICONS, type AppIconId } from "../types/anime";
import {
  PRESET_AVATARS,
  RoleBadge,
  UserAvatar,
  compressAvatarFile,
  type AvatarCategory,
} from "../cloud/avatars";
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
  onSelectAppIcon: (iconId: AppIconId) => void;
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
  onSelectAppIcon,
  onOpenDiscordStudio,
  onClose,
  onUpdated,
  onEmailVerified,
  onNotify,
}: ProfileModalProps) {
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [bio, setBio] = useState(profile.bio || "");
  const [avatarId, setAvatarId] = useState(profile.avatarId || "anime-gojo");
  const [avatarTab, setAvatarTab] = useState<AvatarCategory>(() => {
    const found = PRESET_AVATARS.find((p) => p.id === profile.avatarId);
    return found?.category ?? "anime";
  });
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(
    profile.avatarDataUrl || null
  );
  const [saving, setSaving] = useState(false);
  const [checkingVerify, setCheckingVerify] = useState(false);
  const [resendingVerify, setResendingVerify] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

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
      setAvatarDataUrl(compressed);
      onNotify("Аватарка подготовлена — нажмите «Сохранить».");
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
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
      });
      onUpdated({
        ...profile,
        displayName: displayName.trim().slice(0, 40) || profile.displayName,
        bio: bio.trim().slice(0, 200),
        avatarId,
        avatarDataUrl,
      });
      onNotify("Профиль и аватарка синхронизированы с облаком!");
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
      <div className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3.5">
          <div className="flex items-center gap-3">
            <UserAvatar
              avatarId={avatarId}
              avatarDataUrl={avatarDataUrl}
              displayName={displayName}
              size="md"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="truncate text-sm font-bold text-ink">
                  {profile.displayName}
                </h2>
                <RoleBadge role={profile.role} compact />
              </div>
              <p className="truncate text-[11px] text-muted">
                @{profile.username}
                {userEmail ? ` · ${userEmail}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-ink"
          >
            <X size={18} />
          </button>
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
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-muted">
                  Аватарка профиля
                </span>
                <div className="flex items-center gap-2">
                  {avatarDataUrl && (
                    <button
                      type="button"
                      onClick={() => setAvatarDataUrl(null)}
                      className="text-[11px] text-muted hover:text-ink"
                    >
                      Сбросить фото
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2.5 py-1 text-[11px] font-medium text-ink hover:border-accent"
                  >
                    <Upload size={12} className="text-accent" />
                    <span>Своё фото</span>
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => void handleFilePick(e.target.files?.[0])}
                  />
                </div>
              </div>

              <div className="flex gap-1 rounded-lg border border-line bg-canvas p-1">
                {(
                  [
                    { id: "anime", label: "Аниме" },
                    { id: "tv", label: "Сериалы" },
                    { id: "symbol", label: "Символы" },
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

              <div className="grid max-h-44 grid-cols-5 gap-2 overflow-y-auto pr-1 sm:grid-cols-6">
                {PRESET_AVATARS.filter((av) => av.category === avatarTab).map((av) => (
                  <button
                    key={av.id}
                    type="button"
                    title={av.label}
                    onClick={() => {
                      setAvatarId(av.id);
                      setAvatarDataUrl(null);
                    }}
                    className={`flex flex-col items-center gap-1 rounded-lg p-1 transition-all ${
                      !avatarDataUrl && avatarId === av.id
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
            </div>

            {/* Custom App Icon Switcher (Desktop taskbar + Android launcher + in-app logo) */}
            <div className="space-y-2 border-t border-line pt-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted">
                  <Sparkles size={12} className="text-accent" />
                  <span>Иконка приложения Akari</span>
                </span>
                <span className="text-[10px] text-muted">ПК и Android</span>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {APP_ICONS.map((ic) => (
                  <button
                    key={ic.id}
                    type="button"
                    onClick={() => onSelectAppIcon(ic.id)}
                    className={`flex flex-col items-center gap-1 rounded-lg border p-1.5 transition-colors ${
                      appIcon === ic.id
                        ? "border-accent bg-accent/15"
                        : "border-line bg-canvas/70 opacity-80 hover:border-accent/50 hover:opacity-100"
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

            {/* Shortcut to Discord Rich Presence Studio */}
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
    </div>
  );
}
