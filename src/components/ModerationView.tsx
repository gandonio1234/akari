import { useEffect, useState } from "react";
import {
  Ban,
  Crown,
  Eye,
  EyeOff,
  Globe,
  Megaphone,
  MessageSquare,
  MicOff,
  Monitor,
  Pin,
  Shield,
  Smartphone,
  Trash2,
  Users,
  Video,
} from "lucide-react";
import { RoleBadge, UserAvatar } from "../cloud/avatars";
import { SelectMenu } from "./SelectMenu";
import {
  closeAndDeleteStream,
  deleteReview,
  hostUpdateRoom,
  moderateReview,
  moderateUser,
  saveAnnouncement,
  subscribeAllReviewsForAdmin,
  subscribeAllRoomsForAdmin,
  subscribeAllUsersForAdmin,
  subscribeAnnouncement,
  subscribeInstallsForAdmin,
} from "../cloud/cloudService";
import type {
  AkariAnnouncement,
  AkariInstallRecord,
  AkariReview,
  AkariUserProfile,
  WatchRoom,
} from "../cloud/types";

interface ModerationViewProps {
  profile: AkariUserProfile;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

type AdminTab = "installs" | "users" | "reviews" | "rooms" | "announcement";

function platformIcon(platform: string) {
  if (platform === "android") return <Smartphone size={13} className="text-emerald-400" />;
  if (platform === "windows") return <Monitor size={13} className="text-sky-400" />;
  if (platform === "linux") return <Monitor size={13} className="text-accent" />;
  return <Globe size={13} className="text-muted" />;
}

export function ModerationView({ profile, onNotify }: ModerationViewProps) {
  const [tab, setTab] = useState<AdminTab>("installs");
  const [users, setUsers] = useState<AkariUserProfile[]>([]);
  const [installs, setInstalls] = useState<AkariInstallRecord[]>([]);
  const [reviews, setReviews] = useState<AkariReview[]>([]);
  const [rooms, setRooms] = useState<WatchRoom[]>([]);
  const [annText, setAnnText] = useState("");
  const [annActive, setAnnActive] = useState(false);
  const [annKind, setAnnKind] = useState<AkariAnnouncement["kind"]>("info");

  const isCreator = profile.role === "creator";

  useEffect(() => {
    const u1 = subscribeAllUsersForAdmin(setUsers);
    const u2 = subscribeInstallsForAdmin(setInstalls);
    const u3 = subscribeAllReviewsForAdmin(setReviews);
    const u4 = subscribeAllRoomsForAdmin(setRooms);
    const u5 = subscribeAnnouncement((a) => {
      if (a) {
        setAnnText(a.text);
        setAnnActive(a.active);
        setAnnKind(a.kind);
      }
    });
    return () => {
      u1();
      u2();
      u3();
      u4();
      u5();
    };
  }, []);

  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const activeToday = installs.filter((i) => i.lastSeenAt >= dayAgo).length;
  const androidCount = installs.filter((i) => i.platform === "android").length;
  const desktopCount = installs.filter(
    (i) => i.platform === "windows" || i.platform === "linux"
  ).length;
  const activeRooms = rooms.filter((r) => r.status === "active");

  return (
    <main className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/15 text-accent">
              {isCreator ? <Crown size={20} /> : <Shield size={20} />}
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-ink">
                Панель модерации Akari
              </h1>
              <p className="text-xs text-muted">
                Установки, пользователи, отзывы, активные комнаты и объявления
              </p>
            </div>
          </div>
          <RoleBadge role={profile.role} />
        </header>

        {/* Live Telemetry Cards */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Установок / устройств</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {installs.length}
            </p>
            <p className="mt-0.5 text-[10px] text-accent">
              Android: {androidCount} · ПК: {desktopCount}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Аккаунтов всего</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {users.length}
            </p>
            <p className="mt-0.5 text-[10px] text-muted">
              За 24ч онлайн: {activeToday}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Отзывов</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {reviews.length}
            </p>
            <p className="mt-0.5 text-[10px] text-muted">
              Скрыто: {reviews.filter((r) => r.hidden).length}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Активных комнат</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {activeRooms.length}
            </p>
            <p className="mt-0.5 text-[10px] text-muted">
              Зрителей: {activeRooms.reduce((s, r) => s + (r.memberCount || 0), 0)}
            </p>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {(
            [
              { id: "installs", label: "Устройства", icon: Smartphone },
              { id: "users", label: "Пользователи", icon: Users },
              { id: "reviews", label: "Отзывы", icon: MessageSquare },
              { id: "rooms", label: "Комнаты", icon: Video },
              { id: "announcement", label: "Объявление", icon: Megaphone },
            ] as { id: AdminTab; label: string; icon: typeof Users }[]
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                  tab === item.id
                    ? "border-accent bg-accent text-accent-ink"
                    : "border-line bg-surface text-muted hover:text-ink"
                }`}
              >
                <Icon size={14} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Installs */}
        {tab === "installs" && (
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            {installs.length === 0 ? (
              <p className="p-6 text-center text-xs text-muted">Записей пока нет.</p>
            ) : (
              installs.map((inst) => (
                <div
                  key={inst.deviceId}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    {platformIcon(inst.platform)}
                    <div>
                      <p className="font-semibold text-ink">
                        {inst.displayName || inst.username || "Гость"}{" "}
                        <span className="font-normal text-muted">
                          @{inst.username || "—"}
                        </span>
                      </p>
                      <p className="text-[11px] text-muted">
                        {inst.platform.toUpperCase()} · v{inst.appVersion} · ID{" "}
                        {inst.deviceId.slice(0, 8)}
                      </p>
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-muted">
                    <p>Вход: {new Date(inst.lastSeenAt).toLocaleString("ru-RU")}</p>
                    <p>
                      Установлено:{" "}
                      {new Date(inst.firstSeenAt).toLocaleDateString("ru-RU")}
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Users */}
        {tab === "users" && (
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            {users.map((u) => (
              <div
                key={u.uid}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="flex items-center gap-2.5">
                  <UserAvatar
                    avatarId={u.avatarId}
                    avatarDataUrl={u.avatarDataUrl}
                    displayName={u.displayName}
                    size="sm"
                  />
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-ink">{u.displayName}</span>
                      <RoleBadge role={u.role} compact />
                      {u.banned && (
                        <span className="rounded bg-rosewarn/20 px-1.5 py-0.5 text-[9px] font-bold text-rosewarn">
                          БАН
                        </span>
                      )}
                      {u.muted && (
                        <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-bold text-muted">
                          МУТ
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted">
                      @{u.username} · {u.platform} · v{u.appVersion}
                    </p>
                  </div>
                </div>

                {u.role !== "creator" && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {isCreator && (
                      <button
                        type="button"
                        onClick={() =>
                          void moderateUser(u.uid, {
                            role: u.role === "moderator" ? "user" : "moderator",
                          }).then(() => onNotify("Роль обновлена"))
                        }
                        className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink hover:border-accent"
                      >
                        <Shield size={12} />
                        <span>{u.role === "moderator" ? "Снять мод." : "Модератор"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void moderateUser(u.uid, { muted: !u.muted }).then(() =>
                          onNotify("Статус чата/отзывов изменён")
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink hover:border-accent"
                    >
                      <MicOff size={12} />
                      <span>{u.muted ? "Размутить" : "Мут"}</span>
                    </button>
                    {isCreator && (
                      <button
                        type="button"
                        onClick={() =>
                          void moderateUser(u.uid, { banned: !u.banned }).then(() =>
                            onNotify(u.banned ? "Пользователь разбанен" : "Пользователь забанен")
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-rosewarn/40 bg-rosewarn/10 px-2 py-1 text-[11px] text-rosewarn"
                      >
                        <Ban size={12} />
                        <span>{u.banned ? "Разбан" : "Бан"}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Reviews */}
        {tab === "reviews" && (
          <div className="space-y-2.5">
            {reviews.length === 0 ? (
              <div className="rounded-xl border border-line bg-surface p-6 text-center text-xs text-muted">
                Отзывов пока нет.
              </div>
            ) : (
              reviews.map((rev) => (
                <div
                  key={rev.id}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line bg-surface p-3.5 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink">{rev.displayName}</span>
                      <span className="text-muted">→ {rev.targetTitle}</span>
                      <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-bold text-accent">
                        ★ {rev.rating}/5
                      </span>
                      {rev.hidden && (
                        <span className="rounded bg-rosewarn/20 px-1.5 py-0.5 text-[9px] text-rosewarn">
                          СКРЫТ
                        </span>
                      )}
                    </div>
                    <p className="text-ink/90">{rev.text}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        void moderateReview(rev.id, { pinned: !rev.pinned })
                      }
                      className="rounded border border-line p-1.5 text-muted hover:text-accent"
                      title="Закрепить"
                    >
                      <Pin size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void moderateReview(rev.id, { hidden: !rev.hidden })
                      }
                      className="rounded border border-line p-1.5 text-muted hover:text-accent"
                      title="Скрыть/показать"
                    >
                      {rev.hidden ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteReview(rev.id)}
                      className="rounded border border-rosewarn/40 p-1.5 text-rosewarn hover:bg-rosewarn/15"
                      title="Удалить"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Rooms */}
        {tab === "rooms" && (
          <div className="divide-y divide-line rounded-xl border border-line bg-surface">
            {activeRooms.length === 0 ? (
              <p className="p-6 text-center text-xs text-muted">
                Активных комнат нет.
              </p>
            ) : (
              activeRooms.map((rm) => (
                <div
                  key={rm.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                >
                  <div>
                    <p className="font-semibold text-ink">
                      {rm.kind === "stream" && (
                        <span className="mr-1.5 rounded bg-rosewarn/20 px-1.5 py-0.5 text-[9px] font-bold text-rosewarn">
                          СТРИМ
                        </span>
                      )}
                      {rm.title} <span className="font-mono text-accent">#{rm.code}</span>
                    </p>
                    <p className="text-[11px] text-muted">
                      {rm.animeTitle} · Хост: {rm.hostName} · Зрителей: {rm.memberCount}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void (rm.kind === "stream"
                        ? closeAndDeleteStream(rm.id)
                        : hostUpdateRoom(rm.id, { status: "closed" })
                      ).then(() => onNotify(rm.kind === "stream" ? "Стрим завершён" : "Комната закрыта"))
                    }
                    className="rounded border border-rosewarn/50 bg-rosewarn/15 px-3 py-1.5 text-xs font-semibold text-rosewarn"
                  >
                    Закрыть
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {/* Global Announcement Banner */}
        {tab === "announcement" && (
          <div className="space-y-3 rounded-xl border border-line bg-surface p-4 text-xs">
            <label className="flex items-center gap-2 font-semibold text-ink">
              <input
                type="checkbox"
                checked={annActive}
                onChange={(e) => setAnnActive(e.target.checked)}
                className="accent-accent"
              />
              <span>Показывать баннер всем пользователям в шапке Akari</span>
            </label>
            <div className="max-w-xs">
              <SelectMenu
                label="Тип объявления"
                value={annKind}
                onChange={(v) => setAnnKind(v as AkariAnnouncement["kind"])}
                options={[
                  { value: "info", label: "Информация" },
                  { value: "update", label: "Вышло обновление" },
                  { value: "event", label: "Совместный просмотр" },
                ]}
              />
            </div>
            <textarea
              rows={3}
              maxLength={300}
              value={annText}
              onChange={(e) => setAnnText(e.target.value)}
              placeholder="Например: Вечерний просмотр Клинка в 20:00 — заходите во вкладку «Вместе»!"
              className="w-full rounded-lg border border-line bg-canvas p-3 text-xs text-ink focus:border-accent focus:outline-none"
            />
            <button
              type="button"
              onClick={() =>
                void saveAnnouncement({
                  active: annActive,
                  text: annText.trim(),
                  kind: annKind,
                  updatedAt: Date.now(),
                  updatedBy: profile.displayName,
                }).then(() => onNotify("Объявление опубликовано для всех!"))
              }
              className="rounded-lg bg-accent px-4 py-2 font-semibold text-accent-ink hover:bg-accent-strong"
            >
              Сохранить объявление
            </button>
          </div>
        )}
      </div>
    </main>
  );
}
