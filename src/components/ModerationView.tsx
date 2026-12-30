import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Ban,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Crown,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Megaphone,
  MessageSquare,
  MicOff,
  Monitor,
  Pin,
  Radio,
  RefreshCw,
  Search,
  Shield,
  Smartphone,
  Sparkles,
  Trash2,
  Users,
  Video,
  Wrench,
} from "lucide-react";
import { clearApiCache, exportUserBackup } from "../api/tauri";
import { RoleBadge, UserAvatar } from "../cloud/avatars";
import { SelectMenu } from "./SelectMenu";
import {
  closeAndDeleteStream,
  deleteReview,
  deleteUserProfileAsCreator,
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
  appVersion?: string;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

type AdminTab =
  | "overview"
  | "installs"
  | "users"
  | "reviews"
  | "rooms"
  | "announcement"
  | "tools";

interface ServiceCheckResult {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  ms: number;
}

interface LiveVersionSnapshot {
  version: string;
  tag: string;
  publishedAt?: string;
  assets?: Record<string, { name: string; size: number; url: string }>;
}

function platformIcon(platform: string) {
  if (platform === "android") return <Smartphone size={13} className="text-emerald-400" />;
  if (platform === "windows") return <Monitor size={13} className="text-sky-400" />;
  if (platform === "linux") return <Monitor size={13} className="text-accent" />;
  return <Globe size={13} className="text-muted" />;
}

function formatRelTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "только что";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} мин назад`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} ч назад`;
  return `${Math.floor(diffSec / 86400)} дн назад`;
}

function downloadJsonFile(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ModerationView({
  profile,
  appVersion = "5.4.0",
  onNotify,
}: ModerationViewProps) {
  const isCreator = profile.role === "creator";
  const [tab, setTab] = useState<AdminTab>("overview");
  const [users, setUsers] = useState<AkariUserProfile[]>([]);
  const [installs, setInstalls] = useState<AkariInstallRecord[]>([]);
  const [reviews, setReviews] = useState<AkariReview[]>([]);
  const [rooms, setRooms] = useState<WatchRoom[]>([]);

  // Announcement editor state
  const [annText, setAnnText] = useState("");
  const [annActive, setAnnActive] = useState(false);
  const [annKind, setAnnKind] = useState<AkariAnnouncement["kind"]>("info");
  const [annMeta, setAnnMeta] = useState<{ updatedAt?: number; updatedBy?: string }>({});

  // Search & filter states
  const [installQuery, setInstallQuery] = useState("");
  const [installPlatform, setInstallPlatform] = useState<"all" | "android" | "windows" | "linux">("all");
  const [onlyOutdated, setOnlyOutdated] = useState(false);

  const [userQuery, setUserQuery] = useState("");
  const [userFilter, setUserFilter] = useState<"all" | "staff" | "regular" | "restricted">("all");
  const [expandedUid, setExpandedUid] = useState<string | null>(null);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);

  const [reviewQuery, setReviewQuery] = useState("");
  const [reviewFilter, setReviewFilter] = useState<"all" | "pinned" | "hidden" | "low">("all");

  const [roomFilter, setRoomFilter] = useState<"active" | "streams" | "closed">("active");
  const [confirmCloseAll, setConfirmCloseAll] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  // Creator Tools diagnostics
  const [healthResults, setHealthResults] = useState<ServiceCheckResult[]>([]);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [liveVersion, setLiveVersion] = useState<LiveVersionSnapshot | null>(null);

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
        setAnnMeta({ updatedAt: a.updatedAt, updatedBy: a.updatedBy });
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

  const now = Date.now();
  const min15Ago = now - 15 * 60 * 1000;
  const hourAgo = now - 60 * 60 * 1000;
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;

  const onlineNow = installs.filter((i) => i.lastSeenAt >= min15Ago).length;
  const activeHour = installs.filter((i) => i.lastSeenAt >= hourAgo).length;
  const activeToday = installs.filter((i) => i.lastSeenAt >= dayAgo).length;
  const activeWeek = installs.filter((i) => i.lastSeenAt >= weekAgo).length;
  const newToday = installs.filter((i) => i.firstSeenAt >= dayAgo).length;

  const androidCount = installs.filter((i) => i.platform === "android").length;
  const windowsCount = installs.filter((i) => i.platform === "windows").length;
  const linuxCount = installs.filter((i) => i.platform === "linux").length;
  const desktopCount = windowsCount + linuxCount;

  const activeRooms = useMemo(() => rooms.filter((r) => r.status === "active"), [rooms]);
  const activeStreams = useMemo(() => activeRooms.filter((r) => r.kind === "stream"), [activeRooms]);
  const closedRooms = useMemo(() => rooms.filter((r) => r.status !== "active"), [rooms]);

  const versionBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const inst of installs) {
      const v = inst.appVersion || "unknown";
      map.set(v, (map.get(v) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [installs]);

  const filteredInstalls = useMemo(() => {
    const q = installQuery.trim().toLowerCase();
    return installs.filter((inst) => {
      if (installPlatform !== "all" && inst.platform !== installPlatform) return false;
      if (onlyOutdated && inst.appVersion === appVersion) return false;
      if (!q) return true;
      return (
        (inst.displayName || "").toLowerCase().includes(q) ||
        (inst.username || "").toLowerCase().includes(q) ||
        (inst.appVersion || "").toLowerCase().includes(q) ||
        inst.deviceId.toLowerCase().includes(q)
      );
    });
  }, [installs, installQuery, installPlatform, onlyOutdated, appVersion]);

  const filteredUsers = useMemo(() => {
    const q = userQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (userFilter === "staff" && u.role !== "creator" && u.role !== "moderator") return false;
      if (userFilter === "regular" && u.role !== "user") return false;
      if (userFilter === "restricted" && !u.banned && !u.muted) return false;
      if (!q) return true;
      return (
        u.displayName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.uid.toLowerCase().includes(q)
      );
    });
  }, [users, userQuery, userFilter]);

  const filteredReviews = useMemo(() => {
    const q = reviewQuery.trim().toLowerCase();
    return reviews.filter((r) => {
      if (reviewFilter === "pinned" && !r.pinned) return false;
      if (reviewFilter === "hidden" && !r.hidden) return false;
      if (reviewFilter === "low" && r.rating > 3) return false;
      if (!q) return true;
      return (
        r.displayName.toLowerCase().includes(q) ||
        r.targetTitle.toLowerCase().includes(q) ||
        r.text.toLowerCase().includes(q)
      );
    });
  }, [reviews, reviewQuery, reviewFilter]);

  const avgRating = useMemo(() => {
    if (reviews.length === 0) return 0;
    return reviews.reduce((s, r) => s + r.rating, 0) / reviews.length;
  }, [reviews]);

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`${label} скопировано!`);
    } catch {
      onNotify("Не удалось скопировать в буфер", "error");
    }
  }

  async function handleCleanupEmptyRooms() {
    const targets = activeRooms.filter((r) => (r.memberCount || 0) <= 0);
    if (targets.length === 0) {
      onNotify("Пустых активных комнат не найдено.");
      return;
    }
    setBusyAction(true);
    try {
      await Promise.all(
        targets.map((r) =>
          r.kind === "stream"
            ? closeAndDeleteStream(r.id)
            : hostUpdateRoom(r.id, { status: "closed" })
        )
      );
      onNotify(`Закрыто пустых комнат: ${targets.length}`);
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCloseAllActiveRooms() {
    if (activeRooms.length === 0) return;
    setBusyAction(true);
    try {
      await Promise.all(
        activeRooms.map((r) =>
          r.kind === "stream"
            ? closeAndDeleteStream(r.id)
            : hostUpdateRoom(r.id, { status: "closed" })
        )
      );
      setConfirmCloseAll(false);
      onNotify(`Закрыты все активные комнаты (${activeRooms.length})`);
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setBusyAction(false);
    }
  }

  async function runServiceDiagnostics() {
    setCheckingHealth(true);
    const checks: ServiceCheckResult[] = [];

    async function probe(
      id: string,
      label: string,
      url: string,
      init?: RequestInit,
      expect404 = false
    ) {
      const t0 = performance.now();
      try {
        const res = await fetch(url, { ...init, cache: "no-store" });
        const ms = Math.round(performance.now() - t0);
        if (expect404) {
          checks.push({
            id,
            label,
            ok: res.status === 404,
            detail:
              res.status === 404
                ? "HTTP 404 (защищено и скрыто)"
                : `ВНИМАНИЕ: HTTP ${res.status}!`,
            ms,
          });
          return null;
        }
        checks.push({
          id,
          label,
          ok: res.ok,
          detail: `HTTP ${res.status}`,
          ms,
        });
        return res;
      } catch (e) {
        const ms = Math.round(performance.now() - t0);
        checks.push({
          id,
          label,
          ok: false,
          detail: String(e).slice(0, 60),
          ms,
        });
        return null;
      }
    }

    const verRes = await probe(
      "cdn-version",
      "Firebase CDN (version.json)",
      `https://akari-anime-cloud.web.app/version.json?t=${Date.now()}`
    );
    if (verRes && verRes.ok) {
      try {
        const json = (await verRes.json()) as LiveVersionSnapshot;
        setLiveVersion(json);
      } catch {
        // ignore parse error
      }
    }

    await Promise.all([
      probe(
        "oauth-bridge",
        "Google OAuth мост (auth-desktop.html)",
        "https://akari-anime-cloud.web.app/auth-desktop.html",
        { method: "HEAD" }
      ),
      probe(
        "admin-lock",
        "Блокировка публичной админки (/admin.html)",
        "https://akari-anime-cloud.web.app/admin.html",
        { method: "HEAD" },
        true
      ),
      probe(
        "landing",
        "Официальный сайт Akari (index.html)",
        "https://akari-anime-cloud.web.app/",
        { method: "HEAD" }
      ),
      probe(
        "anilibria",
        "AniLibria v1 API (1080p потоки)",
        "https://anilibria.top/api/v1/anime/releases/latest?limit=1"
      ),
      probe(
        "github",
        "GitHub Releases API (gandonio1234/akari)",
        "https://api.github.com/repos/gandonio1234/akari/releases/latest"
      ),
    ]);

    setHealthResults(checks);
    setCheckingHealth(false);
    const failed = checks.filter((c) => !c.ok).length;
    onNotify(
      failed === 0
        ? "Все 6 сервисов Akari работают штатно!"
        : `Проверка завершена: проблемных сервисов — ${failed}`,
      failed === 0 ? "info" : "error"
    );
  }

  function handleExportAnalyticsReport() {
    downloadJsonFile(`akari-creator-report-${new Date().toISOString().slice(0, 10)}.json`, {
      exportedAt: new Date().toISOString(),
      appVersion,
      summary: {
        totalInstalls: installs.length,
        totalUsers: users.length,
        online15m: onlineNow,
        active24h: activeToday,
        active7d: activeWeek,
        newInstalls24h: newToday,
        platforms: { android: androidCount, windows: windowsCount, linux: linuxCount },
        versions: Object.fromEntries(versionBreakdown),
        totalReviews: reviews.length,
        averageReviewRating: Number(avgRating.toFixed(2)),
        activeRooms: activeRooms.length,
      },
      installs: installs.map((i) => ({
        platform: i.platform,
        appVersion: i.appVersion,
        username: i.username,
        firstSeenAt: i.firstSeenAt,
        lastSeenAt: i.lastSeenAt,
      })),
      rooms: activeRooms.map((r) => ({
        code: r.code,
        title: r.title,
        animeTitle: r.animeTitle,
        kind: r.kind,
        memberCount: r.memberCount,
      })),
    });
    onNotify("Отчёт Создателя выгружен в JSON!");
  }

  function handleCopyTelegramSummary() {
    const outdatedCount = installs.filter((i) => i.appVersion !== appVersion).length;
    const text = [
      `📊 Сводка Akari v${appVersion}`,
      `• Установок: ${installs.length} (Android: ${androidCount}, Windows: ${windowsCount}, Linux: ${linuxCount})`,
      `• Аккаунтов: ${users.length} | За 24ч онлайн: ${activeToday} | За 7д: ${activeWeek}`,
      `• Активных комнат: ${activeRooms.length} | Отзывов: ${reviews.length}`,
      outdatedCount > 0
        ? `• На старых версиях: ${outdatedCount} — пора напомнить об обнове!`
        : "• Все активные устройства уже на последней версии!",
      `• Сайт: https://akari-anime-cloud.web.app`,
    ].join("\n");
    void copyText(text, "Сводка для Telegram");
  }

  const tabsList: { id: AdminTab; label: string; icon: typeof Users; badge?: number }[] = [
    { id: "overview", label: "Обзор", icon: BarChart3 },
    { id: "installs", label: "Устройства", icon: Smartphone, badge: installs.length },
    { id: "users", label: "Пользователи", icon: Users, badge: users.length },
    { id: "reviews", label: "Отзывы", icon: MessageSquare, badge: reviews.length },
    { id: "rooms", label: "Комнаты", icon: Video, badge: activeRooms.length },
    { id: "announcement", label: "Объявление", icon: Megaphone },
    ...(isCreator
      ? [{ id: "tools" as AdminTab, label: "Инструменты Создателя", icon: Wrench }]
      : []),
  ];

  const announcementTemplates: {
    label: string;
    kind: AkariAnnouncement["kind"];
    text: string;
    active: boolean;
  }[] = [
    {
      label: `Релиз v${appVersion}`,
      kind: "update",
      active: true,
      text: `Вышла Akari v${appVersion}! Новые иконки с персонажами, загрузка своих иконок и аватарок, новые активности Discord и рулетка «Что посмотреть?».`,
    },
    {
      label: "Вечерний просмотр",
      kind: "event",
      active: true,
      text: "Сегодня в 20:00 запускаем общий просмотр в 1080p HD — залетай во вкладку «Вместе»!",
    },
    {
      label: "Опрос комьюнити",
      kind: "info",
      active: true,
      text: "Какое аниме или фичу добавить в следующем обновлении? Пишите идеи в комментарии и отзывы!",
    },
    {
      label: "Техработы",
      kind: "info",
      active: true,
      text: "Обновляем серверные списки и озвучки — если поток не открылся сразу, переключите студию или нажмите «Обновить».",
    },
    {
      label: "Скрыть баннер",
      kind: "info",
      active: false,
      text: annText,
    },
  ];

  return (
    <main className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto max-w-6xl space-y-5 pb-12">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent/15 text-accent">
              {isCreator ? <Crown size={20} /> : <Shield size={20} />}
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-ink">
                {isCreator ? "Центр управления Создателя Akari" : "Панель модерации Akari"}
              </h1>
              <p className="text-xs text-muted">
                Аналитика, управление пользователями, комнаты, объявления и диагностика сервисов · v{appVersion}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onlineNow > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span>Онлайн сейчас: {onlineNow}</span>
              </span>
            )}
            <RoleBadge role={profile.role} />
          </div>
        </header>

        {/* Live Telemetry Cards */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Установок / устройств</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {installs.length}
            </p>
            <p className="mt-0.5 text-[10px] text-accent">
              Android: {androidCount} · Win: {windowsCount} · Linux: {linuxCount}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Аккаунтов всего</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {users.length}
            </p>
            <p className="mt-0.5 text-[10px] text-muted">
              За 24ч: {activeToday} · За 7д: {activeWeek} · Новых: +{newToday}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Отзывы сообщества</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {reviews.length}
            </p>
            <p className="mt-0.5 text-[10px] text-muted">
              Средняя: {reviews.length > 0 ? `★ ${avgRating.toFixed(1)}` : "—"} · Скрыто:{" "}
              {reviews.filter((r) => r.hidden).length}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Комнаты и стримы</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {activeRooms.length}
            </p>
            <p className="mt-0.5 text-[10px] text-muted">
              Стримов: {activeStreams.length} · Зрителей:{" "}
              {activeRooms.reduce((s, r) => s + (r.memberCount || 0), 0)}
            </p>
          </div>
        </div>

        {/* Section Tabs */}
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {tabsList.map((item) => {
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
                {typeof item.badge === "number" && (
                  <span
                    className={`rounded px-1.5 py-0.2 text-[10px] tabular-nums ${
                      tab === item.id
                        ? "bg-black/20 text-accent-ink"
                        : "bg-canvas text-muted"
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* TAB 1: Overview & Analytics */}
        {tab === "overview" && (
          <div className="space-y-4">
            {/* Quick Creator Actions */}
            <div className="rounded-xl border border-line bg-surface p-4">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
                  <Sparkles size={15} className="text-accent" />
                  <span>Быстрые действия</span>
                </h2>
                <span className="text-[11px] text-muted">
                  За последний час активны: {activeHour}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAnnActive(true);
                    setAnnKind("update");
                    setAnnText(announcementTemplates[0].text);
                    setTab("announcement");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                >
                  <Megaphone size={13} />
                  <span>Объявить v{appVersion}</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleCleanupEmptyRooms()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-3 py-2 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
                >
                  <Video size={13} className="text-accent" />
                  <span>Очистить пустые комнаты</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyTelegramSummary}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-3 py-2 text-xs font-medium text-ink hover:border-accent"
                >
                  <Copy size={13} className="text-accent" />
                  <span>Сводка для Telegram</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportAnalyticsReport}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-3 py-2 text-xs font-medium text-ink hover:border-accent"
                >
                  <Download size={13} className="text-accent" />
                  <span>Отчёт JSON</span>
                </button>
                {isCreator && (
                  <button
                    type="button"
                    onClick={() => {
                      setTab("tools");
                      void runServiceDiagnostics();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <Activity size={13} />
                    <span>Пинг всех сервисов</span>
                  </button>
                )}
                <a
                  href="https://akari-anime-cloud.web.app"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-3 py-2 text-xs font-medium text-muted hover:border-accent hover:text-ink"
                >
                  <Globe size={13} />
                  <span>Сайт Akari</span>
                  <ExternalLink size={11} />
                </a>
                <a
                  href="https://github.com/gandonio1234/akari/releases"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-3 py-2 text-xs font-medium text-muted hover:border-accent hover:text-ink"
                >
                  <span>GitHub Релизы</span>
                  <ExternalLink size={11} />
                </a>
              </div>
            </div>

            {/* Platform & Version Breakdown */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
                <h3 className="text-xs font-bold text-ink">Распределение по платформам</h3>
                {[
                  { label: "Android", count: androidCount, color: "bg-emerald-400" },
                  { label: "Windows x64", count: windowsCount, color: "bg-sky-400" },
                  { label: "Linux x86_64", count: linuxCount, color: "bg-accent" },
                ].map((row) => {
                  const pct =
                    installs.length > 0 ? Math.round((row.count / installs.length) * 100) : 0;
                  return (
                    <div key={row.label} className="space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-ink">{row.label}</span>
                        <span className="tabular-nums text-muted">
                          {row.count} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-canvas">
                        <div
                          className={`h-full rounded-full ${row.color}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
                <p className="pt-1 text-[11px] text-muted">
                  Всего ПК: {desktopCount} · Модераторов:{" "}
                  {users.filter((u) => u.role === "moderator").length} · В муте/бане:{" "}
                  {users.filter((u) => u.banned || u.muted).length}
                </p>
              </div>

              <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
                <h3 className="text-xs font-bold text-ink">Версии Akari у пользователей</h3>
                {versionBreakdown.length === 0 ? (
                  <p className="text-xs text-muted">Данных пока нет.</p>
                ) : (
                  <div className="space-y-2">
                    {versionBreakdown.slice(0, 6).map(([ver, cnt]) => {
                      const pct =
                        installs.length > 0 ? Math.round((cnt / installs.length) * 100) : 0;
                      const isLatest = ver === appVersion;
                      return (
                        <div key={ver} className="space-y-1 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-1.5 font-mono text-ink">
                              <span>v{ver}</span>
                              {isLatest && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-sans text-[9px] font-bold text-emerald-300">
                                  АКТУАЛЬНАЯ
                                </span>
                              )}
                            </span>
                            <span className="tabular-nums text-muted">
                              {cnt} ({pct}%)
                            </span>
                          </div>
                          <div className="h-2 overflow-hidden rounded-full bg-canvas">
                            <div
                              className={`h-full rounded-full ${
                                isLatest ? "bg-emerald-400" : "bg-accent/70"
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Installs */}
        {tab === "installs" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
                />
                <input
                  type="text"
                  value={installQuery}
                  onChange={(e) => setInstallQuery(e.target.value)}
                  placeholder="Поиск по нику, имени, версии или ID..."
                  className="w-full rounded-lg border border-line bg-surface py-2 pl-8 pr-3 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              {(["all", "android", "windows", "linux"] as const).map((pl) => (
                <button
                  key={pl}
                  type="button"
                  onClick={() => setInstallPlatform(pl)}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-medium ${
                    installPlatform === pl
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-line bg-surface text-muted hover:text-ink"
                  }`}
                >
                  {pl === "all"
                    ? "Все"
                    : pl === "android"
                      ? "Android"
                      : pl === "windows"
                        ? "Windows"
                        : "Linux"}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setOnlyOutdated((v) => !v)}
                className={`rounded-lg border px-2.5 py-2 text-xs font-medium ${
                  onlyOutdated
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-line bg-surface text-muted hover:text-ink"
                }`}
              >
                Устаревшие
              </button>
            </div>

            <div className="divide-y divide-line rounded-xl border border-line bg-surface">
              {filteredInstalls.length === 0 ? (
                <p className="p-6 text-center text-xs text-muted">
                  Подходящих устройств не найдено.
                </p>
              ) : (
                filteredInstalls.map((inst) => {
                  const isLive = inst.lastSeenAt >= min15Ago;
                  const outdated = inst.appVersion !== appVersion;
                  return (
                    <div
                      key={inst.deviceId}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                    >
                      <div className="flex items-center gap-2.5">
                        <div className="relative">
                          {platformIcon(inst.platform)}
                          {isLive && (
                            <span
                              title="Онлайн за последние 15 мин"
                              className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-emerald-400"
                            />
                          )}
                        </div>
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-ink">
                              {inst.displayName || inst.username || "Гость"}
                            </span>
                            <span className="text-muted">@{inst.username || "—"}</span>
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                outdated
                                  ? "bg-accent/15 text-accent"
                                  : "bg-emerald-500/15 text-emerald-300"
                              }`}
                            >
                              v{inst.appVersion}
                            </span>
                          </div>
                          <p className="text-[11px] text-muted">
                            {inst.platform.toUpperCase()} · ID {inst.deviceId.slice(0, 12)}
                            <button
                              type="button"
                              onClick={() => void copyText(inst.deviceId, "Device ID")}
                              className="ml-1.5 text-accent hover:underline"
                            >
                              копировать
                            </button>
                          </p>
                        </div>
                      </div>
                      <div className="text-right text-[11px] text-muted">
                        <p className={isLive ? "font-semibold text-emerald-300" : ""}>
                          {formatRelTime(inst.lastSeenAt)} ·{" "}
                          {new Date(inst.lastSeenAt).toLocaleString("ru-RU")}
                        </p>
                        <p>
                          Установлено:{" "}
                          {new Date(inst.firstSeenAt).toLocaleDateString("ru-RU")}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 3: Users */}
        {tab === "users" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
                />
                <input
                  type="text"
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                  placeholder="Поиск по @нику, имени или UID..."
                  className="w-full rounded-lg border border-line bg-surface py-2 pl-8 pr-3 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              {(
                [
                  { id: "all", label: "Все" },
                  { id: "staff", label: "Команда" },
                  { id: "regular", label: "Пользователи" },
                  { id: "restricted", label: "Бан / Мут" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setUserFilter(f.id)}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-medium ${
                    userFilter === f.id
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-line bg-surface text-muted hover:text-ink"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="divide-y divide-line rounded-xl border border-line bg-surface">
              {filteredUsers.length === 0 ? (
                <p className="p-6 text-center text-xs text-muted">
                  Пользователи не найдены.
                </p>
              ) : (
                filteredUsers.map((u) => {
                  const isExpanded = expandedUid === u.uid;
                  return (
                    <div key={u.uid} className="px-4 py-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedUid((prev) => (prev === u.uid ? null : u.uid))
                          }
                          className="flex items-center gap-2.5 text-left"
                        >
                          <UserAvatar
                            avatarId={u.avatarId}
                            avatarDataUrl={u.avatarDataUrl}
                            displayName={u.displayName}
                            size="sm"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-ink">
                                {u.displayName}
                              </span>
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
                              {isExpanded ? (
                                <ChevronUp size={13} className="text-muted" />
                              ) : (
                                <ChevronDown size={13} className="text-muted" />
                              )}
                            </div>
                            <p className="text-[11px] text-muted">
                              @{u.username} · {u.platform} · v{u.appVersion} ·{" "}
                              {formatRelTime(u.lastSeenAt)}
                            </p>
                          </div>
                        </button>

                        {u.role !== "creator" && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isCreator && (
                              <button
                                type="button"
                                onClick={() =>
                                  void moderateUser(u.uid, {
                                    role: u.role === "moderator" ? "user" : "moderator",
                                  })
                                    .then(() => onNotify("Роль обновлена"))
                                    .catch((e) => onNotify(String(e), "error"))
                                }
                                className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink hover:border-accent"
                              >
                                <Shield size={12} />
                                <span>
                                  {u.role === "moderator" ? "Снять мод." : "Модератор"}
                                </span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                void moderateUser(u.uid, { muted: !u.muted })
                                  .then(() => onNotify("Статус чата/отзывов изменён"))
                                  .catch((e) => onNotify(String(e), "error"))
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
                                  void moderateUser(u.uid, { banned: !u.banned })
                                    .then(() =>
                                      onNotify(
                                        u.banned
                                          ? "Пользователь разбанен"
                                          : "Пользователь забанен"
                                      )
                                    )
                                    .catch((e) => onNotify(String(e), "error"))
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

                      {isExpanded && (
                        <div className="mt-3 space-y-2 rounded-lg border border-line bg-canvas/80 p-3 text-[11px]">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <p className="text-muted">
                              UID:{" "}
                              <span className="font-mono text-ink">{u.uid}</span>{" "}
                              <button
                                type="button"
                                onClick={() => void copyText(u.uid, "UID")}
                                className="ml-1 text-accent hover:underline"
                              >
                                копировать
                              </button>
                            </p>
                            <p className="text-muted">
                              Создан:{" "}
                              <span className="text-ink">
                                {new Date(u.createdAt).toLocaleString("ru-RU")}
                              </span>
                            </p>
                            <p className="text-muted">
                              Последняя активность:{" "}
                              <span className="text-ink">
                                {new Date(u.lastSeenAt).toLocaleString("ru-RU")}
                              </span>
                            </p>
                            <p className="text-muted">
                              Аватар: <span className="text-ink">{u.avatarId}</span>
                              {u.avatarDataUrl ? " (своё фото)" : ""}
                            </p>
                          </div>
                          {u.bio && (
                            <p className="rounded border border-line/70 bg-surface px-2.5 py-1.5 text-ink/90">
                              «{u.bio}»
                            </p>
                          )}
                          {isCreator && u.role !== "creator" && u.uid !== profile.uid && (
                            <div className="flex items-center justify-end gap-2 pt-1">
                              {confirmDeleteUid === u.uid ? (
                                <>
                                  <span className="text-rosewarn">
                                    Удалить профиль навсегда?
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteUid(null)}
                                    className="rounded border border-line bg-surface px-2 py-1 text-muted hover:text-ink"
                                  >
                                    Отмена
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void deleteUserProfileAsCreator(u.uid)
                                        .then(() => {
                                          setConfirmDeleteUid(null);
                                          onNotify("Профиль пользователя удалён.");
                                        })
                                        .catch((e) => onNotify(String(e), "error"))
                                    }
                                    className="rounded bg-rosewarn px-2.5 py-1 font-semibold text-white"
                                  >
                                    Подтвердить удаление
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteUid(u.uid)}
                                  className="inline-flex items-center gap-1 rounded border border-rosewarn/40 bg-rosewarn/10 px-2.5 py-1 text-rosewarn hover:bg-rosewarn/20"
                                >
                                  <Trash2 size={11} />
                                  <span>Удалить спам-профиль</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 4: Reviews */}
        {tab === "reviews" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
                />
                <input
                  type="text"
                  value={reviewQuery}
                  onChange={(e) => setReviewQuery(e.target.value)}
                  placeholder="Поиск по тайтлу, автору или тексту..."
                  className="w-full rounded-lg border border-line bg-surface py-2 pl-8 pr-3 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              {(
                [
                  { id: "all", label: "Все" },
                  { id: "pinned", label: "Закреплённые" },
                  { id: "hidden", label: "Скрытые" },
                  { id: "low", label: "≤ 3★" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setReviewFilter(f.id)}
                  className={`rounded-lg border px-2.5 py-2 text-xs font-medium ${
                    reviewFilter === f.id
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-line bg-surface text-muted hover:text-ink"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {filteredReviews.length === 0 ? (
              <div className="rounded-xl border border-line bg-surface p-6 text-center text-xs text-muted">
                Подходящих отзывов нет.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredReviews.map((rev) => (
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
                        {rev.pinned && (
                          <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[9px] font-bold text-sky-300">
                            ЗАКРЕП
                          </span>
                        )}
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
                          void moderateReview(rev.id, { pinned: !rev.pinned }).then(() =>
                            onNotify(rev.pinned ? "Отзыв откреплён" : "Отзыв закреплён")
                          )
                        }
                        className={`rounded border p-1.5 ${
                          rev.pinned
                            ? "border-accent text-accent"
                            : "border-line text-muted hover:text-accent"
                        }`}
                        title="Закрепить"
                      >
                        <Pin size={13} />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void moderateReview(rev.id, { hidden: !rev.hidden }).then(() =>
                            onNotify(rev.hidden ? "Отзыв показан" : "Отзыв скрыт")
                          )
                        }
                        className="rounded border border-line p-1.5 text-muted hover:text-accent"
                        title="Скрыть/показать"
                      >
                        {rev.hidden ? <Eye size={13} /> : <EyeOff size={13} />}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void deleteReview(rev.id).then(() => onNotify("Отзыв удалён"))
                        }
                        className="rounded border border-rosewarn/40 p-1.5 text-rosewarn hover:bg-rosewarn/15"
                        title="Удалить"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 5: Rooms & Streams */}
        {tab === "rooms" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1.5">
                {(
                  [
                    { id: "active", label: `Активные (${activeRooms.length})` },
                    { id: "streams", label: `Стримы (${activeStreams.length})` },
                    { id: "closed", label: `История (${closedRooms.length})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setRoomFilter(f.id)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                      roomFilter === f.id
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-line bg-surface text-muted hover:text-ink"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {isCreator && activeRooms.length > 0 && (
                <div className="flex items-center gap-1.5 text-xs">
                  {confirmCloseAll ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setConfirmCloseAll(false)}
                        className="rounded-lg border border-line bg-surface px-2.5 py-1.5 text-muted"
                      >
                        Отмена
                      </button>
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => void handleCloseAllActiveRooms()}
                        className="rounded-lg bg-rosewarn px-3 py-1.5 font-semibold text-white"
                      >
                        Закрыть все ({activeRooms.length})
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmCloseAll(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rosewarn/40 bg-rosewarn/10 px-2.5 py-1.5 text-rosewarn hover:bg-rosewarn/20"
                    >
                      <AlertTriangle size={12} />
                      <span>Закрыть все активные</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="divide-y divide-line rounded-xl border border-line bg-surface">
              {(roomFilter === "active"
                ? activeRooms
                : roomFilter === "streams"
                  ? activeStreams
                  : closedRooms
              ).length === 0 ? (
                <p className="p-6 text-center text-xs text-muted">
                  Комнат в этой категории нет.
                </p>
              ) : (
                (roomFilter === "active"
                  ? activeRooms
                  : roomFilter === "streams"
                    ? activeStreams
                    : closedRooms
                ).map((rm) => (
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
                        {rm.title}{" "}
                        <button
                          type="button"
                          onClick={() => void copyText(rm.code, "Код комнаты")}
                          className="font-mono text-accent hover:underline"
                          title="Скопировать код"
                        >
                          #{rm.code}
                        </button>
                      </p>
                      <p className="text-[11px] text-muted">
                        {rm.animeTitle} · сер. {rm.episode} · {rm.quality || "1080p"} ·
                        Хост: {rm.hostName} · Зрителей: {rm.memberCount}
                      </p>
                    </div>
                    {rm.status === "active" && (
                      <button
                        type="button"
                        onClick={() =>
                          void (rm.kind === "stream"
                            ? closeAndDeleteStream(rm.id)
                            : hostUpdateRoom(rm.id, { status: "closed" })
                          ).then(() =>
                            onNotify(
                              rm.kind === "stream" ? "Стрим завершён" : "Комната закрыта"
                            )
                          )
                        }
                        className="rounded border border-rosewarn/50 bg-rosewarn/15 px-3 py-1.5 text-xs font-semibold text-rosewarn"
                      >
                        Закрыть
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB 6: Global Announcement Studio */}
        {tab === "announcement" && (
          <div className="space-y-4 rounded-xl border border-line bg-surface p-4 text-xs">
            {/* Live Preview */}
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-muted">
                Предпросмотр баннера в шапке Akari
              </p>
              <div
                className={`flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs ${
                  !annActive
                    ? "border-dashed border-line bg-canvas/50 text-muted opacity-60"
                    : annKind === "update"
                      ? "border-accent/40 bg-accent/15 text-ink"
                      : annKind === "event"
                        ? "border-emerald-500/40 bg-emerald-500/10 text-ink"
                        : "border-sky-400/40 bg-sky-500/10 text-ink"
                }`}
              >
                <Megaphone size={14} className="shrink-0 text-accent" />
                <span className="truncate">
                  {annText.trim() || "Введите текст объявления ниже..."}
                </span>
                {!annActive && (
                  <span className="ml-auto shrink-0 text-[10px] text-muted">
                    (баннер выключен)
                  </span>
                )}
              </div>
            </div>

            {/* 1-Click Templates */}
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-muted">Готовые шаблоны</p>
              <div className="flex flex-wrap gap-1.5">
                {announcementTemplates.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => {
                      setAnnKind(tpl.kind);
                      setAnnActive(tpl.active);
                      if (tpl.text) setAnnText(tpl.text);
                    }}
                    className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-[11px] font-medium text-ink hover:border-accent hover:text-accent"
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </div>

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

            <div className="space-y-1">
              <textarea
                rows={3}
                maxLength={300}
                value={annText}
                onChange={(e) => setAnnText(e.target.value)}
                placeholder="Например: Вечерний просмотр в 20:00 — заходите во вкладку «Вместе»!"
                className="w-full rounded-lg border border-line bg-canvas p-3 text-xs text-ink focus:border-accent focus:outline-none"
              />
              <div className="flex items-center justify-between text-[10px] text-muted">
                <span>
                  {annMeta.updatedAt
                    ? `Обновлено: ${new Date(annMeta.updatedAt).toLocaleString("ru-RU")}${
                        annMeta.updatedBy ? ` (${annMeta.updatedBy})` : ""
                      }`
                    : "Ещё не публиковалось"}
                </span>
                <span className="tabular-nums">{annText.length} / 300</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                void saveAnnouncement({
                  active: annActive,
                  text: annText.trim(),
                  kind: annKind,
                  updatedAt: Date.now(),
                  updatedBy: profile.displayName,
                })
                  .then(() => onNotify("Объявление опубликовано для всех!"))
                  .catch((e) => onNotify(String(e), "error"))
              }
              className="rounded-lg bg-accent px-4 py-2 font-semibold text-accent-ink hover:bg-accent-strong"
            >
              Сохранить объявление
            </button>
          </div>
        )}

        {/* TAB 7: Creator-Only Diagnostics & System Tools */}
        {tab === "tools" && isCreator && (
          <div className="space-y-4">
            {/* Live Service Health Check */}
            <div className="space-y-3 rounded-xl border border-line bg-surface p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
                    <Radio size={15} className="text-accent" />
                    <span>Диагностика сервисов и безопасности Akari</span>
                  </h2>
                  <p className="mt-0.5 text-[11px] text-muted">
                    Проверяет доступность сайта, CDN обновлений, моста Google-входа, 404-блокировку админки и API озвучек.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={checkingHealth}
                  onClick={() => void runServiceDiagnostics()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-50"
                >
                  {checkingHealth ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <RefreshCw size={13} />
                  )}
                  <span>Проверить все сервисы</span>
                </button>
              </div>

              {healthResults.length > 0 && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {healthResults.map((res) => (
                    <div
                      key={res.id}
                      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 ${
                        res.ok
                          ? "border-emerald-500/35 bg-emerald-500/10"
                          : "border-rosewarn/40 bg-rosewarn/10"
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink">{res.label}</p>
                        <p className="text-[11px] text-muted">{res.detail}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="font-mono text-[10px] text-muted">
                          {res.ms} мс
                        </span>
                        {res.ok ? (
                          <CheckCircle2 size={15} className="text-emerald-400" />
                        ) : (
                          <AlertTriangle size={15} className="text-rosewarn" />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {liveVersion && (
                <div className="rounded-lg border border-line bg-canvas p-3 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-ink">
                      На сервере сейчас: <span className="text-accent">v{liveVersion.version}</span>{" "}
                      (локально: v{appVersion})
                    </span>
                    {liveVersion.publishedAt && (
                      <span className="text-muted">
                        Опубликовано:{" "}
                        {new Date(liveVersion.publishedAt).toLocaleString("ru-RU")}
                      </span>
                    )}
                  </div>
                  {liveVersion.assets && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {Object.entries(liveVersion.assets).map(([k, a]) => (
                        <span
                          key={k}
                          className="rounded border border-line bg-surface px-2 py-1 font-mono text-[10px] text-muted"
                        >
                          {a.name}: {(a.size / (1024 * 1024)).toFixed(1)} МБ
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Maintenance & Backup Utilities */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <button
                type="button"
                onClick={() =>
                  void clearApiCache()
                    .then(() => onNotify("Локальный кэш каталога SQLite очищен!"))
                    .catch((e) => onNotify(String(e), "error"))
                }
                className="flex flex-col items-start gap-1.5 rounded-xl border border-line bg-surface p-4 text-left transition-colors hover:border-accent"
              >
                <Database size={18} className="text-accent" />
                <span className="text-xs font-bold text-ink">Очистить кэш каталога</span>
                <span className="text-[11px] text-muted">
                  Сбросить локальный SQLite-кэш API (история и списки не удаляются)
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void exportUserBackup()
                    .then((jsonStr) => {
                      downloadJsonFile(
                        `akari-backup-${new Date().toISOString().slice(0, 10)}.json`,
                        JSON.parse(jsonStr)
                      );
                      onNotify("Резервная копия Akari сохранена!");
                    })
                    .catch((e) => onNotify(String(e), "error"))
                }
                className="flex flex-col items-start gap-1.5 rounded-xl border border-line bg-surface p-4 text-left transition-colors hover:border-accent"
              >
                <Download size={18} className="text-accent" />
                <span className="text-xs font-bold text-ink">Бэкап списков и истории</span>
                <span className="text-[11px] text-muted">
                  Выгрузить полную локальную копию прогресса и закладок в JSON
                </span>
              </button>

              <button
                type="button"
                onClick={handleExportAnalyticsReport}
                className="flex flex-col items-start gap-1.5 rounded-xl border border-line bg-surface p-4 text-left transition-colors hover:border-accent"
              >
                <BarChart3 size={18} className="text-accent" />
                <span className="text-xs font-bold text-ink">Экспорт аналитики JSON</span>
                <span className="text-[11px] text-muted">
                  Сохранить срез установок, версий, платформ и активных комнат
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
