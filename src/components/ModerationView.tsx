import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Award,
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
  FileText,
  Flag,
  Globe,
  History,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  Megaphone,
  MessageSquare,
  MicOff,
  Monitor,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Shield,
  Smartphone,
  Sparkles,
  Trash2,
  Unlock,
  Users,
  Video,
  Wrench,
  X,
} from "lucide-react";
import { clearApiCache, exportUserBackup } from "../api/tauri";
import { RoleBadge, UserAvatar } from "../cloud/avatars";
import { SelectMenu } from "./SelectMenu";
import {
  closeAndDeleteStream,
  deleteInstallRecord,
  deleteReport,
  deleteReview,
  deleteRoomDoc,
  deleteRoomMessage,
  deleteStaffNote,
  deleteUserProfileAsCreator,
  getUserPrivateEmail,
  hostKickMember,
  hostToggleMuteMember,
  hostUpdateRoom,
  isUserActivelyBanned,
  isUserActivelyMuted,
  lookupEmailRegistryOwner,
  moderateReview,
  moderateUser,
  releaseEmailRegistryHash,
  saveAnnouncement,
  saveGlobalConfig,
  saveStaffNote,
  sendRoomMessage,
  subscribeAllReviewsForAdmin,
  subscribeAllRoomsForAdmin,
  subscribeAllUsersForAdmin,
  subscribeAnnouncement,
  subscribeAuditLogs,
  subscribeGlobalConfig,
  subscribeInstallsForAdmin,
  subscribeReportsForAdmin,
  subscribeRoomMembers,
  subscribeRoomMessages,
  subscribeStaffNotes,
  updateReportStatus,
  writeAuditLog,
} from "../cloud/cloudService";
import type {
  AkariAnnouncement,
  AkariAuditLog,
  AkariInstallRecord,
  AkariReport,
  AkariReview,
  AkariStaffNote,
  AkariUserProfile,
  ReportStatus,
  RoomMember,
  RoomMessage,
  WatchRoom,
} from "../cloud/types";

interface ModerationViewProps {
  profile: AkariUserProfile;
  appVersion?: string;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

type AdminTab =
  | "overview"
  | "reports"
  | "installs"
  | "users"
  | "reviews"
  | "rooms"
  | "announcement"
  | "notes"
  | "audit"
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

const PAGE_SIZE = 30;

const DURATION_OPTIONS = [
  { value: "perm", label: "Навсегда" },
  { value: "1h", label: "1 час" },
  { value: "24h", label: "24 часа" },
  { value: "7d", label: "7 дней" },
  { value: "30d", label: "30 дней" },
];

const REPORT_KIND_LABELS: Record<AkariReport["kind"], string> = {
  broken_stream: "Не работает поток",
  review_abuse: "Нарушение в отзыве",
  room_abuse: "Нарушение в комнате",
  user_abuse: "Жалоба на игрока",
  bug: "Баг приложения",
  other: "Другое",
};

function durationToUntilMs(key: string): number | null {
  const now = Date.now();
  if (key === "1h") return now + 3_600_000;
  if (key === "24h") return now + 86_400_000;
  if (key === "7d") return now + 7 * 86_400_000;
  if (key === "30d") return now + 30 * 86_400_000;
  return null;
}

function formatUntil(ts?: number | null): string {
  if (!ts || ts <= 0) return "навсегда";
  if (ts <= Date.now()) return "истёк";
  return `до ${new Date(ts).toLocaleString("ru-RU")}`;
}

function platformIcon(platform: string) {
  if (platform === "android") return <Smartphone size={13} className="text-emerald-400" />;
  if (platform === "windows") return <Monitor size={13} className="text-sky-400" />;
  if (platform === "linux") return <Monitor size={13} className="text-accent" />;
  if (platform === "web") return <Globe size={13} className="text-amber-300" />;
  return <Globe size={13} className="text-muted" />;
}

function platformLabel(platform: string): string {
  if (platform === "android") return "Android";
  if (platform === "windows") return "Windows";
  if (platform === "linux") return "Linux";
  if (platform === "web") return "Через браузер";
  return platform || "Неизвестно";
}

function formatRelTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "только что";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} мин назад`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} ч назад`;
  return `${Math.floor(diffSec / 86400)} дн назад`;
}

function downloadBlobFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadJsonFile(filename: string, data: unknown) {
  downloadBlobFile(filename, JSON.stringify(data, null, 2), "application/json;charset=utf-8");
}

function csvEscape(v: unknown): string {
  const s = String(v ?? "");
  return `"${s.replace(/"/g, '""')}"`;
}

export function ModerationView({
  profile,
  appVersion = "6.0.0",
  onNotify,
}: ModerationViewProps) {
  const isCreator = profile.role === "creator";
  const [tab, setTab] = useState<AdminTab>("overview");
  const [users, setUsers] = useState<AkariUserProfile[]>([]);
  const [installs, setInstalls] = useState<AkariInstallRecord[]>([]);
  const [reviews, setReviews] = useState<AkariReview[]>([]);
  const [rooms, setRooms] = useState<WatchRoom[]>([]);
  const [reports, setReports] = useState<AkariReport[]>([]);
  const [auditLogs, setAuditLogs] = useState<AkariAuditLog[]>([]);
  const [staffNotes, setStaffNotes] = useState<AkariStaffNote[]>([]);
  const [subError, setSubError] = useState<string | null>(null);

  // Announcement editor state (dirty-draft guarded!)
  const [annText, setAnnText] = useState("");
  const [annActive, setAnnActive] = useState(false);
  const [annKind, setAnnKind] = useState<AkariAnnouncement["kind"]>("info");
  const [annMeta, setAnnMeta] = useState<{ updatedAt?: number; updatedBy?: string }>({});
  const annDirtyRef = useRef(false);

  // Global config state (meta/config)
  const [cfgMaintMode, setCfgMaintMode] = useState(false);
  const [cfgMaintText, setCfgMaintText] = useState("");
  const [cfgMinVersion, setCfgMinVersion] = useState("");
  const [cfgCtaText, setCfgCtaText] = useState("");
  const [cfgCtaUrl, setCfgCtaUrl] = useState("");
  const cfgDirtyRef = useRef(false);

  // Search, filter & pagination states
  const [installQuery, setInstallQuery] = useState("");
  const [installPlatform, setInstallPlatform] = useState<"all" | "android" | "windows" | "linux" | "web">("all");
  const [onlyOutdated, setOnlyOutdated] = useState(false);
  const [groupInstallsByUser, setGroupInstallsByUser] = useState(false);
  const [installsLimit, setInstallsLimit] = useState(PAGE_SIZE);

  const [userQuery, setUserQuery] = useState("");
  const [userFilter, setUserFilter] = useState<"all" | "staff" | "regular" | "restricted">("all");
  const [usersLimit, setUsersLimit] = useState(PAGE_SIZE);
  const [expandedUid, setExpandedUid] = useState<string | null>(null);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);
  const [revealedEmails, setRevealedEmails] = useState<Record<string, string>>({});
  const [loadingEmailUid, setLoadingEmailUid] = useState<string | null>(null);
  const [modDuration, setModDuration] = useState<string>("24h");
  const [modReasonInput, setModReasonInput] = useState<string>("");
  const [badgeInput, setBadgeInput] = useState<string>("");

  const [reviewQuery, setReviewQuery] = useState("");
  const [reviewFilter, setReviewFilter] = useState<"all" | "pinned" | "hidden" | "low">("all");
  const [reviewsLimit, setReviewsLimit] = useState(PAGE_SIZE);
  const [selectedReviewIds, setSelectedReviewIds] = useState<Set<string>>(new Set());
  const [confirmDeleteReviewId, setConfirmDeleteReviewId] = useState<string | null>(null);

  const [reportFilter, setReportFilter] = useState<"all" | ReportStatus>("open");
  const [reportNotes, setReportNotes] = useState<Record<string, string>>({});

  const [roomFilter, setRoomFilter] = useState<"active" | "streams" | "closed">("active");
  const [confirmCloseAll, setConfirmCloseAll] = useState(false);
  const [confirmDeleteRoomId, setConfirmDeleteRoomId] = useState<string | null>(null);
  const [drawerRoomId, setDrawerRoomId] = useState<string | null>(null);
  const [drawerMembers, setDrawerMembers] = useState<RoomMember[]>([]);
  const [drawerMessages, setDrawerMessages] = useState<RoomMessage[]>([]);
  const [drawerBroadcast, setDrawerBroadcast] = useState("");

  // Staff notes state
  const [noteTitle, setNoteTitle] = useState("");
  const [noteText, setNoteText] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);

  // Email registry creator lookup
  const [lookupEmail, setLookupEmail] = useState("");
  const [lookupResult, setLookupResult] = useState<{
    hash: string;
    uid: string;
    createdAt: number;
  } | null>(null);
  const [lookupNotFound, setLookupNotFound] = useState(false);
  const [lookupBusy, setLookupBusy] = useState(false);

  const [busyAction, setBusyAction] = useState(false);

  // Creator Tools diagnostics
  const [healthResults, setHealthResults] = useState<ServiceCheckResult[]>([]);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [liveVersion, setLiveVersion] = useState<LiveVersionSnapshot | null>(null);

  useEffect(() => {
    const onSubErr = (err: string) => setSubError(err);
    const u1 = subscribeAllUsersForAdmin(setUsers, onSubErr);
    const u2 = subscribeInstallsForAdmin(setInstalls, onSubErr);
    const u3 = subscribeAllReviewsForAdmin(setReviews, onSubErr);
    const u4 = subscribeAllRoomsForAdmin(setRooms, onSubErr);
    const u5 = subscribeAnnouncement((a) => {
      if (a && !annDirtyRef.current) {
        setAnnText(a.text);
        setAnnActive(a.active);
        setAnnKind(a.kind);
        setAnnMeta({ updatedAt: a.updatedAt, updatedBy: a.updatedBy });
      }
    });
    const u6 = subscribeReportsForAdmin(setReports, onSubErr);
    const u7 = subscribeAuditLogs(setAuditLogs, onSubErr);
    const u8 = subscribeStaffNotes(setStaffNotes, onSubErr);
    const u9 = subscribeGlobalConfig((cfg) => {
      if (cfg && !cfgDirtyRef.current) {
        setCfgMaintMode(Boolean(cfg.maintenanceMode));
        setCfgMaintText(cfg.maintenanceText || "");
        setCfgMinVersion(cfg.minVersion || "");
        setCfgCtaText(cfg.latestCtaText || "");
        setCfgCtaUrl(cfg.latestCtaUrl || "");
      }
    });
    return () => {
      u1();
      u2();
      u3();
      u4();
      u5();
      u6();
      u7();
      u8();
      u9();
    };
  }, []);

  // Live drawer subscriptions when inspecting a room
  useEffect(() => {
    if (!drawerRoomId) {
      setDrawerMembers([]);
      setDrawerMessages([]);
      return;
    }
    const u1 = subscribeRoomMembers(drawerRoomId, setDrawerMembers);
    const u2 = subscribeRoomMessages(drawerRoomId, setDrawerMessages);
    return () => {
      u1();
      u2();
    };
  }, [drawerRoomId]);

  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNowTick(Date.now());
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  const now = nowTick;
  const min15Ago = now - 15 * 60 * 1000;
  const hourAgo = now - 60 * 60 * 1000;
  const dayAgo = now - 24 * 60 * 60 * 1000;
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;

  const stats = useMemo(() => {
    const onlineNow = installs.filter((i) => i.lastSeenAt >= min15Ago).length;
    const activeHour = installs.filter((i) => i.lastSeenAt >= hourAgo).length;
    const activeToday = installs.filter((i) => i.lastSeenAt >= dayAgo).length;
    const activeWeek = installs.filter((i) => i.lastSeenAt >= weekAgo).length;
    const newToday = installs.filter((i) => i.firstSeenAt >= dayAgo).length;
    const androidCount = installs.filter((i) => i.platform === "android").length;
    const windowsCount = installs.filter((i) => i.platform === "windows").length;
    const linuxCount = installs.filter((i) => i.platform === "linux").length;
    const webCount = installs.filter((i) => i.platform === "web").length;
    const staleCount = installs.filter((i) => i.lastSeenAt < now - 30 * 86_400_000).length;
    const openReports = reports.filter((r) => r.status === "open").length;
    const hiddenReviews = reviews.filter((r) => r.hidden).length;
    const modCount = users.filter((u) => u.role === "moderator").length;
    const restrictedCount = users.filter(
      (u) => isUserActivelyBanned(u, now) || isUserActivelyMuted(u, now)
    ).length;

    // 7-day rolling activity & new installs series
    const days: { label: string; active: number; created: number }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now - i * 86_400_000);
      d.setHours(0, 0, 0, 0);
      const start = d.getTime();
      const end = start + 86_400_000;
      days.push({
        label: d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" }),
        active: installs.filter((x) => x.lastSeenAt >= start && x.lastSeenAt < end).length,
        created: installs.filter((x) => x.firstSeenAt >= start && x.firstSeenAt < end).length,
      });
    }

    return {
      onlineNow,
      activeHour,
      activeToday,
      activeWeek,
      newToday,
      androidCount,
      windowsCount,
      linuxCount,
      webCount,
      desktopCount: windowsCount + linuxCount,
      staleCount,
      openReports,
      hiddenReviews,
      modCount,
      restrictedCount,
      days,
    };
  }, [installs, reports, reviews, users, min15Ago, hourAgo, dayAgo, weekAgo, now]);

  const activeRooms = useMemo(() => rooms.filter((r) => r.status === "active"), [rooms]);
  const activeStreams = useMemo(() => activeRooms.filter((r) => r.kind === "stream"), [activeRooms]);
  const closedRooms = useMemo(() => rooms.filter((r) => r.status !== "active"), [rooms]);
  const drawerRoom = useMemo(
    () => rooms.find((r) => r.id === drawerRoomId) ?? null,
    [rooms, drawerRoomId]
  );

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

  const groupedInstalls = useMemo(() => {
    if (!groupInstallsByUser) return [];
    const map = new Map<string, { key: string; name: string; username: string; items: AkariInstallRecord[] }>();
    for (const inst of filteredInstalls) {
      const key = inst.uid || inst.username || inst.deviceId;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(inst);
      } else {
        map.set(key, {
          key,
          name: inst.displayName || inst.username || "Гость",
          username: inst.username || "—",
          items: [inst],
        });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => Math.max(...b.items.map((x) => x.lastSeenAt)) - Math.max(...a.items.map((x) => x.lastSeenAt))
    );
  }, [filteredInstalls, groupInstallsByUser]);

  const filteredUsers = useMemo(() => {
    const q = userQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (userFilter === "staff" && u.role !== "creator" && u.role !== "moderator") return false;
      if (userFilter === "regular" && u.role !== "user") return false;
      if (
        userFilter === "restricted" &&
        !isUserActivelyBanned(u) &&
        !isUserActivelyMuted(u)
      ) {
        return false;
      }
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

  const filteredReports = useMemo(
    () => (reportFilter === "all" ? reports : reports.filter((r) => r.status === reportFilter)),
    [reports, reportFilter]
  );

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

  async function handleRevealEmail(uid: string) {
    if (revealedEmails[uid]) {
      setRevealedEmails((prev) => {
        const next = { ...prev };
        delete next[uid];
        return next;
      });
      return;
    }
    setLoadingEmailUid(uid);
    try {
      const email = await getUserPrivateEmail(uid);
      setRevealedEmails((prev) => ({ ...prev, [uid]: email || "(не найдено)" }));
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setLoadingEmailUid(null);
    }
  }

  async function handleApplyMute(u: AkariUserProfile, mute: boolean) {
    const until = mute ? durationToUntilMs(modDuration) : null;
    const reason = modReasonInput.trim() || null;
    try {
      await moderateUser(u.uid, {
        muted: mute && until === null,
        mutedUntil: until,
        modReason: mute ? reason : null,
      });
      await writeAuditLog({
        actor: profile,
        action: mute ? "user_mute" : "user_unmute",
        targetType: "user",
        targetId: u.uid,
        summary: mute
          ? `Мут @${u.username} (${until ? formatUntil(until) : "навсегда"})`
          : `Снят мут @${u.username}`,
        reason,
      });
      onNotify(mute ? `Мут выдан @${u.username}` : `Мут снят с @${u.username}`);
    } catch (e) {
      onNotify(String(e), "error");
    }
  }

  async function handleApplyBan(u: AkariUserProfile, ban: boolean) {
    const until = ban ? durationToUntilMs(modDuration) : null;
    const reason = modReasonInput.trim() || null;
    try {
      await moderateUser(u.uid, {
        banned: ban && until === null,
        bannedUntil: until,
        modReason: ban ? reason : null,
      });
      await writeAuditLog({
        actor: profile,
        action: ban ? "user_ban" : "user_unban",
        targetType: "user",
        targetId: u.uid,
        summary: ban
          ? `Бан @${u.username} (${until ? formatUntil(until) : "навсегда"})`
          : `Снят бан @${u.username}`,
        reason,
      });
      onNotify(ban ? `Пользователь @${u.username} забанен` : `Разбанен @${u.username}`);
    } catch (e) {
      onNotify(String(e), "error");
    }
  }

  async function handleSaveCustomBadge(u: AkariUserProfile) {
    try {
      const next = badgeInput.trim() || null;
      await moderateUser(u.uid, { customBadge: next });
      await writeAuditLog({
        actor: profile,
        action: "user_badge",
        targetType: "user",
        targetId: u.uid,
        summary: next ? `Бейдж «${next}» для @${u.username}` : `Снят бейдж у @${u.username}`,
      });
      onNotify(next ? "Бейдж сохранён!" : "Бейдж снят.");
    } catch (e) {
      onNotify(String(e), "error");
    }
  }

  async function handleSpamWipeUserReviews(u: AkariUserProfile) {
    const targets = reviews.filter((r) => r.uid === u.uid && !r.hidden);
    if (targets.length === 0) {
      onNotify("Активных отзывов у этого пользователя не найдено.");
      return;
    }
    setBusyAction(true);
    try {
      await Promise.all(targets.map((r) => moderateReview(r.id, { hidden: true })));
      await writeAuditLog({
        actor: profile,
        action: "user_spam_wipe",
        targetType: "user",
        targetId: u.uid,
        summary: `Скрыто спам-отзывов @${u.username}: ${targets.length}`,
      });
      onNotify(`Скрыто отзывов: ${targets.length}`);
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setBusyAction(false);
    }
  }

  async function handleBulkReviewAction(action: "hide" | "show" | "delete") {
    const ids = Array.from(selectedReviewIds);
    if (ids.length === 0) return;
    setBusyAction(true);
    try {
      if (action === "delete") {
        await Promise.all(ids.map((id) => deleteReview(id)));
      } else {
        await Promise.all(
          ids.map((id) => moderateReview(id, { hidden: action === "hide" }))
        );
      }
      await writeAuditLog({
        actor: profile,
        action: `reviews_bulk_${action}`,
        targetType: "review",
        targetId: "batch",
        summary: `Массово (${action}) отзывов: ${ids.length}`,
      });
      setSelectedReviewIds(new Set());
      onNotify(`Обработано отзывов: ${ids.length}`);
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setBusyAction(false);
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
      await writeAuditLog({
        actor: profile,
        action: "rooms_cleanup",
        targetType: "room",
        targetId: "batch",
        summary: `Закрыто пустых комнат: ${targets.length}`,
      });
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
      await writeAuditLog({
        actor: profile,
        action: "rooms_close_all",
        targetType: "room",
        targetId: "batch",
        summary: `Закрыты все активные комнаты: ${activeRooms.length}`,
      });
      setConfirmCloseAll(false);
      onNotify(`Закрыты все активные комнаты (${activeRooms.length})`);
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCleanupStaleInstalls() {
    const stale = installs.filter((i) => i.lastSeenAt < Date.now() - 30 * 86_400_000);
    if (stale.length === 0) {
      onNotify("Записей старше 30 дней не найдено.");
      return;
    }
    setBusyAction(true);
    try {
      await Promise.all(stale.slice(0, 50).map((i) => deleteInstallRecord(i.deviceId)));
      await writeAuditLog({
        actor: profile,
        action: "installs_cleanup",
        targetType: "install",
        targetId: "batch",
        summary: `Удалено устаревших записей устройств: ${Math.min(stale.length, 50)}`,
      });
      onNotify(`Удалено старых записей: ${Math.min(stale.length, 50)}`);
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
    ): Promise<{ res: Response | null; item: ServiceCheckResult }> {
      const t0 = performance.now();
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch(url, { ...init, cache: "no-store", signal: ctrl.signal });
        const ms = Math.round(performance.now() - t0);
        const item: ServiceCheckResult = expect404
          ? {
              id,
              label,
              ok: res.status === 404,
              detail:
                res.status === 404
                  ? "HTTP 404 (защищено и скрыто)"
                  : `ВНИМАНИЕ: HTTP ${res.status}!`,
              ms,
            }
          : {
              id,
              label,
              ok: res.ok,
              detail: `HTTP ${res.status}`,
              ms,
            };
        return { res, item };
      } catch (e) {
        const ms = Math.round(performance.now() - t0);
        return {
          res: null,
          item: {
            id,
            label,
            ok: false,
            detail:
              e instanceof Error && e.name === "AbortError"
                ? "Таймаут (8с)"
                : String(e).slice(0, 60),
            ms,
          },
        };
      } finally {
        window.clearTimeout(timer);
      }
    }

    const verProbe = await probe(
      "cdn-version",
      "Firebase CDN (version.json)",
      `https://akari-anime-cloud.web.app/version.json?t=${Date.now()}`
    );
    checks.push(verProbe.item);
    if (verProbe.res && verProbe.res.ok) {
      try {
        setLiveVersion((await verProbe.res.json()) as LiveVersionSnapshot);
      } catch {
        // ignore parse error
      }
    }

    const rest = await Promise.all([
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
        "pwa-app",
        "iOS Safari PWA (/app/)",
        "https://akari-anime-cloud.web.app/app/",
        { method: "HEAD" }
      ),
      probe(
        "anilibria",
        "AniLibria v1 API (1080p потоки)",
        "https://anilibria.top/api/v1/anime/releases/latest?limit=1"
      ),
      probe(
        "cinemeta",
        "Cinemeta Catalogs API (Фильмы/Сериалы)",
        "https://cinemeta-catalogs.strem.io/top/catalog/movie/top.json"
      ),
      probe(
        "github",
        "GitHub Releases API (gandonio1234/akari)",
        "https://api.github.com/repos/gandonio1234/akari/releases/latest"
      ),
    ]);
    for (const r of rest) checks.push(r.item);

    setHealthResults(checks);
    setCheckingHealth(false);
    const failed = checks.filter((c) => !c.ok).length;
    onNotify(
      failed === 0
        ? `Все ${checks.length} сервисов Akari работают штатно!`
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
        online15m: stats.onlineNow,
        active24h: stats.activeToday,
        active7d: stats.activeWeek,
        newInstalls24h: stats.newToday,
        platforms: {
          android: stats.androidCount,
          windows: stats.windowsCount,
          linux: stats.linuxCount,
          web: stats.webCount,
        },
        versions: Object.fromEntries(versionBreakdown),
        totalReviews: reviews.length,
        averageReviewRating: Number(avgRating.toFixed(2)),
        openReports: stats.openReports,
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

  function handleExportInstallsCsv() {
    const header = ["deviceId", "uid", "username", "displayName", "platform", "appVersion", "firstSeenAt", "lastSeenAt"];
    const rows = filteredInstalls.map((i) =>
      [
        i.deviceId,
        i.uid ?? "",
        i.username,
        i.displayName,
        i.platform,
        i.appVersion,
        new Date(i.firstSeenAt).toISOString(),
        new Date(i.lastSeenAt).toISOString(),
      ]
        .map(csvEscape)
        .join(",")
    );
    downloadBlobFile(
      `akari-installs-${new Date().toISOString().slice(0, 10)}.csv`,
      [header.join(","), ...rows].join("\n"),
      "text/csv;charset=utf-8"
    );
    onNotify(`Экспортировано устройств в CSV: ${filteredInstalls.length}`);
  }

  function handleCopyTelegramSummary() {
    const outdatedCount = installs.filter((i) => i.appVersion !== appVersion).length;
    const text = [
      `Сводка Akari v${appVersion}`,
      `• Установок: ${installs.length} (Android: ${stats.androidCount}, Windows: ${stats.windowsCount}, Linux: ${stats.linuxCount}, Браузер: ${stats.webCount})`,
      `• Аккаунтов: ${users.length} | За 24ч онлайн: ${stats.activeToday} | За 7д: ${stats.activeWeek}`,
      `• Активных комнат: ${activeRooms.length} | Отзывов: ${reviews.length} | Открытых жалоб: ${stats.openReports}`,
      outdatedCount > 0
        ? `• На старых версиях: ${outdatedCount} — можно напомнить об обновлении`
        : "• Все активные устройства уже на последней версии",
      `• Сайт: https://akari-anime-cloud.web.app`,
    ].join("\n");
    void copyText(text, "Сводка для Telegram");
  }

  const tabsList: { id: AdminTab; label: string; icon: typeof Users; badge?: number }[] = [
    { id: "overview", label: "Обзор", icon: BarChart3 },
    { id: "reports", label: "Жалобы", icon: Flag, badge: stats.openReports || undefined },
    { id: "installs", label: "Устройства", icon: Smartphone, badge: installs.length },
    { id: "users", label: "Люди", icon: Users, badge: users.length },
    { id: "reviews", label: "Отзывы", icon: MessageSquare, badge: reviews.length },
    { id: "rooms", label: "Комнаты", icon: Video, badge: activeRooms.length },
    { id: "announcement", label: "Баннер", icon: Megaphone },
    { id: "notes", label: "Заметки", icon: FileText, badge: staffNotes.length || undefined },
    { id: "audit", label: "Журнал", icon: History, badge: auditLogs.length || undefined },
    ...(isCreator
      ? [{ id: "tools" as AdminTab, label: "Система", icon: Wrench }]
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
      text: `Вышла Akari v${appVersion}! Исправлены лаги на ПК, добавлен каталог 100 000+ фильмов и сериалов, свой поиск в каждой вкладке и улучшенная панель модерации.`,
    },
    {
      label: "Вечерний просмотр",
      kind: "event",
      active: true,
      text: "Сегодня в 20:00 запускаем общий просмотр в 1080p HD — заходите во вкладку «Вместе»!",
    },
    {
      label: "Опрос комьюнити",
      kind: "info",
      active: true,
      text: "Какое аниме, фильм или функцию добавить в следующем обновлении? Пишите идеи в отзывы!",
    },
    {
      label: "Техработы",
      kind: "info",
      active: true,
      text: "Обновляем источники и озвучки — если поток не открылся сразу, переключите студию или нажмите «Обновить».",
    },
    {
      label: "Скрыть баннер",
      kind: "info",
      active: false,
      text: annText,
    },
  ];

  const maxDayVal = Math.max(1, ...stats.days.map((d) => Math.max(d.active, d.created)));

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
                Аналитика, жалобы, пользователи, комнаты, баннеры, заметки и журнал действий · v{appVersion}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {stats.onlineNow > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span>Онлайн: {stats.onlineNow}</span>
              </span>
            )}
            <RoleBadge role={profile.role} />
          </div>
        </header>

        {subError && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-rosewarn/40 bg-rosewarn/10 px-4 py-2.5 text-xs text-rosewarn">
            <span>Ошибка синхронизации панели: {subError}</span>
            <button type="button" onClick={() => setSubError(null)} className="hover:opacity-80">
              <X size={14} />
            </button>
          </div>
        )}

        {/* Live Telemetry Cards */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Устройств</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{installs.length}</p>
            <p className="mt-0.5 text-[10px] text-accent">
              Android: {stats.androidCount} · Win: {stats.windowsCount} · Linux: {stats.linuxCount} · Браузер: {stats.webCount}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Аккаунтов</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{users.length}</p>
            <p className="mt-0.5 text-[10px] text-muted">
              24ч: {stats.activeToday} · 7д: {stats.activeWeek} · +{stats.newToday}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Отзывы / Жалобы</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">
              {reviews.length}
              {stats.openReports > 0 && (
                <span className="ml-2 rounded bg-rosewarn/20 px-1.5 py-0.5 align-middle text-xs font-semibold text-rosewarn">
                  {stats.openReports} жал.
                </span>
              )}
            </p>
            <p className="mt-0.5 text-[10px] text-muted">
              Средняя: {reviews.length > 0 ? `★ ${avgRating.toFixed(1)}` : "—"} · Скрыто: {stats.hiddenReviews}
            </p>
          </div>
          <div className="rounded-xl border border-line bg-surface p-3.5">
            <p className="text-[11px] text-muted">Комнаты и стримы</p>
            <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{activeRooms.length}</p>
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
                    className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
                      tab === item.id
                        ? "bg-black/20 text-accent-ink"
                        : item.id === "reports"
                          ? "bg-rosewarn/20 text-rosewarn"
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

        {/* TAB: OVERVIEW */}
        {tab === "overview" && (
          <div className="space-y-4">
            <div className="rounded-xl border border-line bg-surface p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
                  <Sparkles size={15} className="text-accent" />
                  <span>Быстрые действия</span>
                </h2>
                <span className="text-[11px] text-muted">
                  За час: {stats.activeHour} · Модераторов: {stats.modCount} · Ограничено: {stats.restrictedCount}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    annDirtyRef.current = true;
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
                  <span>Сайт</span>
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

            {/* 7-day rolling chart + online funnel */}
            <div className="rounded-xl border border-line bg-surface p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-ink">Активность за 7 дней (устройства)</h3>
                <div className="flex items-center gap-3 text-[11px] text-muted">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-sm bg-accent" /> Активные
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-sm bg-emerald-400" /> Новые
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-7 gap-2 pt-2">
                {stats.days.map((d) => (
                  <div key={d.label} className="flex flex-col items-center gap-1">
                    <div className="flex h-24 w-full items-end justify-center gap-1">
                      <div
                        title={`Активных: ${d.active}`}
                        className="w-3 rounded-t bg-accent/85 transition-all"
                        style={{ height: `${Math.max(4, Math.round((d.active / maxDayVal) * 100))}%` }}
                      />
                      <div
                        title={`Новых: ${d.created}`}
                        className="w-3 rounded-t bg-emerald-400/85 transition-all"
                        style={{ height: `${Math.max(4, Math.round((d.created / maxDayVal) * 100))}%` }}
                      />
                    </div>
                    <span className="text-[10px] tabular-nums text-muted">{d.label}</span>
                    <span className="text-[10px] font-semibold tabular-nums text-ink">
                      {d.active}/{d.created}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
                <h3 className="text-xs font-bold text-ink">Платформы</h3>
                {[
                  { label: "Android", count: stats.androidCount, color: "bg-emerald-400" },
                  { label: "Windows x64", count: stats.windowsCount, color: "bg-sky-400" },
                  { label: "Linux x86_64", count: stats.linuxCount, color: "bg-accent" },
                  { label: "Через браузер (Web)", count: stats.webCount, color: "bg-amber-300" },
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
                        <div className={`h-full rounded-full ${row.color}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
                <p className="pt-1 text-[11px] text-muted">
                  Всего ПК: {stats.desktopCount} · Воронка: {stats.onlineNow} сейчас → {stats.activeHour} ч → {stats.activeToday} д → {stats.activeWeek} нед
                </p>
              </div>

              <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
                <h3 className="text-xs font-bold text-ink">Версии у пользователей</h3>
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

        {/* TAB: REPORTS QUEUE */}
        {tab === "reports" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {(["open", "resolved", "dismissed", "all"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setReportFilter(st)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                    reportFilter === st
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-line bg-surface text-muted hover:text-ink"
                  }`}
                >
                  {st === "open"
                    ? `Открытые (${stats.openReports})`
                    : st === "resolved"
                      ? "Решённые"
                      : st === "dismissed"
                        ? "Отклонённые"
                        : `Все (${reports.length})`}
                </button>
              ))}
            </div>

            {filteredReports.length === 0 ? (
              <div className="rounded-xl border border-line bg-surface p-8 text-center text-xs text-muted">
                В этой категории жалоб пока нет.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredReports.map((rep) => (
                  <div
                    key={rep.id}
                    className="space-y-2 rounded-xl border border-line bg-surface p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-bold text-accent">
                          {REPORT_KIND_LABELS[rep.kind]}
                        </span>
                        <span className="font-semibold text-ink">
                          {rep.targetTitle || rep.targetId || rep.targetType}
                        </span>
                        <span className="text-muted">от {rep.reporterName}</span>
                        <span className="text-[11px] text-muted">
                          · {formatRelTime(rep.createdAt)}
                        </span>
                      </div>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          rep.status === "open"
                            ? "bg-rosewarn/20 text-rosewarn"
                            : rep.status === "resolved"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-white/10 text-muted"
                        }`}
                      >
                        {rep.status === "open"
                          ? "ОТКРЫТА"
                          : rep.status === "resolved"
                            ? "РЕШЕНА"
                            : "ОТКЛОНЕНА"}
                      </span>
                    </div>
                    <p className="text-ink/90">{rep.details}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        maxLength={300}
                        value={reportNotes[rep.id] ?? rep.staffNote ?? ""}
                        onChange={(e) =>
                          setReportNotes((prev) => ({ ...prev, [rep.id]: e.target.value }))
                        }
                        placeholder="Заметка модератора..."
                        className="min-w-[180px] flex-1 rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[11px] text-ink focus:border-accent focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void updateReportStatus(
                            rep.id,
                            profile.uid,
                            "resolved",
                            reportNotes[rep.id] ?? rep.staffNote ?? ""
                          )
                            .then(() =>
                              writeAuditLog({
                                actor: profile,
                                action: "report_resolve",
                                targetType: "report",
                                targetId: rep.id,
                                summary: `Жалоба решена: ${rep.targetTitle || rep.kind}`,
                              })
                            )
                            .then(() => onNotify("Жалоба отмечена как решённая"))
                            .catch((e) => onNotify(String(e), "error"))
                        }
                        className="rounded-md bg-emerald-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/30"
                      >
                        Решено
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void updateReportStatus(
                            rep.id,
                            profile.uid,
                            "dismissed",
                            reportNotes[rep.id] ?? rep.staffNote ?? ""
                          )
                            .then(() =>
                              writeAuditLog({
                                actor: profile,
                                action: "report_dismiss",
                                targetType: "report",
                                targetId: rep.id,
                                summary: `Жалоба отклонена: ${rep.targetTitle || rep.kind}`,
                              })
                            )
                            .then(() => onNotify("Жалоба отклонена"))
                            .catch((e) => onNotify(String(e), "error"))
                        }
                        className="rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[11px] text-muted hover:text-ink"
                      >
                        Отклонить
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void deleteReport(rep.id)
                            .then(() => onNotify("Жалоба удалена"))
                            .catch((e) => onNotify(String(e), "error"))
                        }
                        className="rounded-md border border-rosewarn/40 p-1.5 text-rosewarn hover:bg-rosewarn/15"
                        title="Удалить жалобу"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB: INSTALLS */}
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
                  onChange={(e) => {
                    setInstallQuery(e.target.value);
                    setInstallsLimit(PAGE_SIZE);
                  }}
                  placeholder="Поиск по нику, имени, версии или ID..."
                  className="w-full rounded-lg border border-line bg-surface py-2 pl-8 pr-3 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              {(["all", "android", "windows", "linux", "web"] as const).map((pl) => (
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
                        : pl === "linux"
                          ? "Linux"
                          : "Браузер"}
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
              <button
                type="button"
                onClick={() => setGroupInstallsByUser((v) => !v)}
                className={`rounded-lg border px-2.5 py-2 text-xs font-medium ${
                  groupInstallsByUser
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-line bg-surface text-muted hover:text-ink"
                }`}
              >
                По аккаунтам
              </button>
              <button
                type="button"
                onClick={handleExportInstallsCsv}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-2 text-xs font-medium text-ink hover:border-accent"
              >
                <Download size={12} /> CSV
              </button>
              {isCreator && stats.staleCount > 0 && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleCleanupStaleInstalls()}
                  className="rounded-lg border border-rosewarn/40 bg-rosewarn/10 px-2.5 py-2 text-xs font-medium text-rosewarn hover:bg-rosewarn/20 disabled:opacity-50"
                >
                  Удалить старые ({stats.staleCount})
                </button>
              )}
            </div>

            {groupInstallsByUser ? (
              <div className="divide-y divide-line rounded-xl border border-line bg-surface">
                {groupedInstalls.length === 0 ? (
                  <p className="p-6 text-center text-xs text-muted">Нет записей.</p>
                ) : (
                  groupedInstalls.slice(0, installsLimit).map((g) => (
                    <div key={g.key} className="space-y-1.5 px-4 py-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-ink">
                          {g.name} <span className="font-normal text-muted">@{g.username}</span>
                        </span>
                        <span className="rounded bg-canvas px-2 py-0.5 text-[10px] text-muted">
                          {g.items.length} устр.
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {g.items.map((inst) => (
                          <span
                            key={inst.deviceId}
                            className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-1 text-[10px] text-muted"
                          >
                            {platformIcon(inst.platform)}
                            <span className="font-mono text-ink">v{inst.appVersion}</span>
                            <span>{formatRelTime(inst.lastSeenAt)}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div className="divide-y divide-line rounded-xl border border-line bg-surface">
                {filteredInstalls.length === 0 ? (
                  <p className="p-6 text-center text-xs text-muted">
                    Подходящих устройств не найдено.
                  </p>
                ) : (
                  filteredInstalls.slice(0, installsLimit).map((inst) => {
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
                              <span className="inline-flex items-center gap-1">
                                {platformIcon(inst.platform)}
                                <span
                                  className={
                                    inst.platform === "web"
                                      ? "rounded bg-amber-400/15 px-1.5 py-0.5 font-medium text-amber-200"
                                      : ""
                                  }
                                >
                                  {platformLabel(inst.platform)}
                                </span>
                              </span>
                              <span>· ID {inst.deviceId.slice(0, 12)}</span>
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
                        <div className="flex items-center gap-2 text-right text-[11px] text-muted">
                          <div>
                            <p className={isLive ? "font-semibold text-emerald-300" : ""}>
                              {formatRelTime(inst.lastSeenAt)} ·{" "}
                              {new Date(inst.lastSeenAt).toLocaleString("ru-RU")}
                            </p>
                            <p>
                              Первый вход: {new Date(inst.firstSeenAt).toLocaleDateString("ru-RU")}
                            </p>
                          </div>
                          {isCreator && (
                            <button
                              type="button"
                              title="Удалить запись устройства"
                              onClick={() =>
                                void deleteInstallRecord(inst.deviceId)
                                  .then(() => onNotify("Запись устройства удалена"))
                                  .catch((e) => onNotify(String(e), "error"))
                              }
                              className="rounded border border-rosewarn/30 p-1.5 text-rosewarn hover:bg-rosewarn/15"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {filteredInstalls.length > installsLimit && (
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => setInstallsLimit((n) => n + PAGE_SIZE)}
                  className="rounded-lg border border-line bg-surface px-4 py-2 text-xs font-medium text-ink hover:border-accent"
                >
                  Показать ещё ({filteredInstalls.length - installsLimit})
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB: USERS */}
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
                  onChange={(e) => {
                    setUserQuery(e.target.value);
                    setUsersLimit(PAGE_SIZE);
                  }}
                  placeholder="Поиск по @нику, имени или UID..."
                  className="w-full rounded-lg border border-line bg-surface py-2 pl-8 pr-3 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              {(
                [
                  { id: "all", label: "Все" },
                  { id: "staff", label: "Команда" },
                  { id: "regular", label: "Игроки" },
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
                <p className="p-6 text-center text-xs text-muted">Пользователи не найдены.</p>
              ) : (
                filteredUsers.slice(0, usersLimit).map((u) => {
                  const isExpanded = expandedUid === u.uid;
                  const activelyBanned = isUserActivelyBanned(u);
                  const activelyMuted = isUserActivelyMuted(u);
                  return (
                    <div key={u.uid} className="px-4 py-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => {
                            if (isExpanded) {
                              setExpandedUid(null);
                            } else {
                              setExpandedUid(u.uid);
                              setModReasonInput(u.modReason || "");
                              setBadgeInput(u.customBadge || "");
                            }
                          }}
                          className="flex items-center gap-2.5 text-left"
                        >
                          <UserAvatar
                            avatarId={u.avatarId}
                            avatarDataUrl={u.avatarDataUrl}
                            avatarGifUrl={u.avatarGifUrl}
                            decoration={u.avatarDecoration}
                            displayName={u.displayName}
                            size="sm"
                          />
                          <div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-ink">{u.displayName}</span>
                              <RoleBadge role={u.role} compact />
                              {u.customBadge && (
                                <span className="rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[9px] font-semibold text-accent">
                                  {u.customBadge}
                                </span>
                              )}
                              {activelyBanned && (
                                <span className="rounded bg-rosewarn/20 px-1.5 py-0.5 text-[9px] font-bold text-rosewarn">
                                  БАН {u.bannedUntil ? formatUntil(u.bannedUntil) : ""}
                                </span>
                              )}
                              {activelyMuted && (
                                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-bold text-muted">
                                  МУТ {u.mutedUntil ? formatUntil(u.mutedUntil) : ""}
                                </span>
                              )}
                              {isExpanded ? (
                                <ChevronUp size={13} className="text-muted" />
                              ) : (
                                <ChevronDown size={13} className="text-muted" />
                              )}
                            </div>
                            <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                              <span>@{u.username}</span>
                              <span>·</span>
                              <span
                                className={`inline-flex items-center gap-1 ${
                                  u.platform === "web"
                                    ? "rounded bg-amber-400/15 px-1.5 py-0.5 font-medium text-amber-200"
                                    : ""
                                }`}
                              >
                                {platformIcon(u.platform)}
                                {platformLabel(u.platform)}
                              </span>
                              <span>· v{u.appVersion} · {formatRelTime(u.lastSeenAt)}</span>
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
                                    .then(() =>
                                      writeAuditLog({
                                        actor: profile,
                                        action: "user_role",
                                        targetType: "user",
                                        targetId: u.uid,
                                        summary:
                                          u.role === "moderator"
                                            ? `Снят модератор с @${u.username}`
                                            : `Выдан модератор @${u.username}`,
                                      })
                                    )
                                    .then(() => onNotify("Роль обновлена"))
                                    .catch((e) => onNotify(String(e), "error"))
                                }
                                className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink hover:border-accent"
                              >
                                <Shield size={12} />
                                <span>{u.role === "moderator" ? "Снять мод." : "Модератор"}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleApplyMute(u, !activelyMuted)}
                              className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink hover:border-accent"
                            >
                              <MicOff size={12} />
                              <span>{activelyMuted ? "Размутить" : "Мут"}</span>
                            </button>
                            {isCreator && (
                              <button
                                type="button"
                                onClick={() => void handleApplyBan(u, !activelyBanned)}
                                className="inline-flex items-center gap-1 rounded border border-rosewarn/40 bg-rosewarn/10 px-2 py-1 text-[11px] text-rosewarn"
                              >
                                <Ban size={12} />
                                <span>{activelyBanned ? "Разбан" : "Бан"}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {isExpanded && (
                        <div className="mt-3 space-y-3 rounded-lg border border-line bg-canvas/80 p-3 text-[11px]">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <p className="text-muted">
                              UID: <span className="font-mono text-ink">{u.uid}</span>{" "}
                              <button
                                type="button"
                                onClick={() => void copyText(u.uid, "UID")}
                                className="ml-1 text-accent hover:underline"
                              >
                                копировать
                              </button>
                            </p>
                            <p className="text-muted">
                              Создан: <span className="text-ink">{new Date(u.createdAt).toLocaleString("ru-RU")}</span>
                            </p>
                            <p className="text-muted">
                              Последняя активность:{" "}
                              <span className="text-ink">{new Date(u.lastSeenAt).toLocaleString("ru-RU")}</span>
                            </p>
                            <p className="flex items-center gap-2 text-muted">
                              <Mail size={12} />
                              {revealedEmails[u.uid] ? (
                                <span className="font-mono text-ink">{revealedEmails[u.uid]}</span>
                              ) : (
                                <span>Почта скрыта</span>
                              )}
                              <button
                                type="button"
                                disabled={loadingEmailUid === u.uid}
                                onClick={() => void handleRevealEmail(u.uid)}
                                className="text-accent hover:underline disabled:opacity-50"
                              >
                                {loadingEmailUid === u.uid
                                  ? "..."
                                  : revealedEmails[u.uid]
                                    ? "скрыть"
                                    : "показать"}
                              </button>
                            </p>
                          </div>

                          {u.bio && (
                            <p className="rounded border border-line/70 bg-surface px-2.5 py-1.5 text-ink/90">
                              «{u.bio}»
                            </p>
                          )}

                          {u.modReason && (
                            <p className="rounded border border-rosewarn/30 bg-rosewarn/10 px-2.5 py-1.5 text-rosewarn">
                              Причина ограничения: {u.modReason}
                            </p>
                          )}

                          {u.role !== "creator" && (
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                              <SelectMenu
                                label="Срок ограничения"
                                value={modDuration}
                                onChange={setModDuration}
                                options={DURATION_OPTIONS}
                              />
                              <div className="sm:col-span-2">
                                <label className="mb-1 block text-[10px] text-muted">
                                  Причина (видна пользователю)
                                </label>
                                <input
                                  type="text"
                                  maxLength={200}
                                  value={modReasonInput}
                                  onChange={(e) => setModReasonInput(e.target.value)}
                                  placeholder="Например: спам в отзывах"
                                  className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                                />
                              </div>
                            </div>
                          )}

                          {isCreator && (
                            <div className="flex flex-wrap items-end gap-2 border-t border-line/70 pt-2.5">
                              <div className="min-w-[180px] flex-1">
                                <label className="mb-1 flex items-center gap-1 text-[10px] text-muted">
                                  <Award size={11} /> Личный бейдж (до 28 симв.)
                                </label>
                                <input
                                  type="text"
                                  maxLength={28}
                                  value={badgeInput}
                                  onChange={(e) => setBadgeInput(e.target.value)}
                                  placeholder="Например: Тестер v1"
                                  className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleSaveCustomBadge(u)}
                                className="rounded-lg bg-accent px-3 py-1.5 font-semibold text-accent-ink hover:bg-accent-strong"
                              >
                                Сохранить бейдж
                              </button>
                            </div>
                          )}

                          {u.role !== "creator" && (
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                              <button
                                type="button"
                                disabled={busyAction}
                                onClick={() => void handleSpamWipeUserReviews(u)}
                                className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2.5 py-1 text-ink hover:border-accent disabled:opacity-50"
                              >
                                <EyeOff size={11} />
                                <span>Скрыть все отзывы автора</span>
                              </button>

                              {isCreator && u.uid !== profile.uid && (
                                <div className="flex items-center gap-2">
                                  {confirmDeleteUid === u.uid ? (
                                    <>
                                      <span className="text-rosewarn">Удалить профиль?</span>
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
                                          void deleteUserProfileAsCreator(u.uid, u.usernameLower)
                                            .then(() =>
                                              writeAuditLog({
                                                actor: profile,
                                                action: "user_delete",
                                                targetType: "user",
                                                targetId: u.uid,
                                                summary: `Удалён профиль @${u.username}`,
                                              })
                                            )
                                            .then(() => {
                                              setConfirmDeleteUid(null);
                                              onNotify("Профиль, private и username удалены.");
                                            })
                                            .catch((e) => onNotify(String(e), "error"))
                                        }
                                        className="rounded bg-rosewarn px-2.5 py-1 font-semibold text-white"
                                      >
                                        Подтвердить
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteUid(u.uid)}
                                      className="inline-flex items-center gap-1 rounded border border-rosewarn/40 bg-rosewarn/10 px-2.5 py-1 text-rosewarn hover:bg-rosewarn/20"
                                    >
                                      <Trash2 size={11} />
                                      <span>Удалить профиль</span>
                                    </button>
                                  )}
                                </div>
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

            {filteredUsers.length > usersLimit && (
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => setUsersLimit((n) => n + PAGE_SIZE)}
                  className="rounded-lg border border-line bg-surface px-4 py-2 text-xs font-medium text-ink hover:border-accent"
                >
                  Показать ещё ({filteredUsers.length - usersLimit})
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB: REVIEWS */}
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
                  onChange={(e) => {
                    setReviewQuery(e.target.value);
                    setReviewsLimit(PAGE_SIZE);
                  }}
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

            {selectedReviewIds.size > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/40 bg-accent/10 px-3.5 py-2 text-xs">
                <span className="font-semibold text-ink">
                  Выбрано: {selectedReviewIds.size}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleBulkReviewAction("hide")}
                    className="rounded border border-line bg-surface px-2.5 py-1 text-ink hover:border-accent"
                  >
                    Скрыть
                  </button>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleBulkReviewAction("show")}
                    className="rounded border border-line bg-surface px-2.5 py-1 text-ink hover:border-accent"
                  >
                    Показать
                  </button>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleBulkReviewAction("delete")}
                    className="rounded border border-rosewarn/40 bg-rosewarn/15 px-2.5 py-1 text-rosewarn"
                  >
                    Удалить
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedReviewIds(new Set())}
                    className="rounded px-2 py-1 text-muted hover:text-ink"
                  >
                    Сброс
                  </button>
                </div>
              </div>
            )}

            {filteredReviews.length === 0 ? (
              <div className="rounded-xl border border-line bg-surface p-6 text-center text-xs text-muted">
                Подходящих отзывов нет.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredReviews.slice(0, reviewsLimit).map((rev) => {
                  const checked = selectedReviewIds.has(rev.id);
                  return (
                    <div
                      key={rev.id}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-line bg-surface p-3.5 text-xs"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            setSelectedReviewIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(rev.id);
                              else next.delete(rev.id);
                              return next;
                            });
                          }}
                          className="mt-1 accent-accent"
                        />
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
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void moderateReview(rev.id, { pinned: !rev.pinned })
                              .then(() =>
                                onNotify(rev.pinned ? "Отзыв откреплён" : "Отзыв закреплён")
                              )
                              .catch((e) => onNotify(String(e), "error"))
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
                            void moderateReview(rev.id, { hidden: !rev.hidden })
                              .then(() =>
                                onNotify(rev.hidden ? "Отзыв показан" : "Отзыв скрыт")
                              )
                              .catch((e) => onNotify(String(e), "error"))
                          }
                          className="rounded border border-line p-1.5 text-muted hover:text-accent"
                          title="Скрыть/показать"
                        >
                          {rev.hidden ? <Eye size={13} /> : <EyeOff size={13} />}
                        </button>
                        {confirmDeleteReviewId === rev.id ? (
                          <button
                            type="button"
                            onClick={() =>
                              void deleteReview(rev.id)
                                .then(() => {
                                  setConfirmDeleteReviewId(null);
                                  onNotify("Отзыв удалён");
                                })
                                .catch((e) => onNotify(String(e), "error"))
                            }
                            className="rounded bg-rosewarn px-2 py-1 text-[10px] font-semibold text-white"
                          >
                            Точно?
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteReviewId(rev.id)}
                            className="rounded border border-rosewarn/40 p-1.5 text-rosewarn hover:bg-rosewarn/15"
                            title="Удалить"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {filteredReviews.length > reviewsLimit && (
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => setReviewsLimit((n) => n + PAGE_SIZE)}
                  className="rounded-lg border border-line bg-surface px-4 py-2 text-xs font-medium text-ink hover:border-accent"
                >
                  Показать ещё ({filteredReviews.length - reviewsLimit})
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB: ROOMS & STREAMS */}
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
                      <span>Закрыть все</span>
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
                  <div key={rm.id} className="space-y-2.5 px-4 py-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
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
                          >
                            #{rm.code}
                          </button>
                        </p>
                        <p className="text-[11px] text-muted">
                          {rm.animeTitle} · сер. {rm.episode} · {rm.quality || "1080p"} · Хост:{" "}
                          {rm.hostName} · Зрителей: {rm.memberCount}
                          {rm.slowModeSec ? ` · Слоумод: ${rm.slowModeSec}с` : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setDrawerRoomId((prev) => (prev === rm.id ? null : rm.id))
                          }
                          className="rounded border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink hover:border-accent"
                        >
                          {drawerRoomId === rm.id ? "Скрыть" : "Управление"}
                        </button>
                        {rm.status === "active" ? (
                          <button
                            type="button"
                            onClick={() =>
                              void (rm.kind === "stream"
                                ? closeAndDeleteStream(rm.id)
                                : hostUpdateRoom(rm.id, { status: "closed" })
                              )
                                .then(() =>
                                  writeAuditLog({
                                    actor: profile,
                                    action: "room_close",
                                    targetType: rm.kind === "stream" ? "stream" : "room",
                                    targetId: rm.id,
                                    summary: `Закрыта комната #${rm.code} (${rm.title})`,
                                  })
                                )
                                .then(() =>
                                  onNotify(
                                    rm.kind === "stream" ? "Стрим завершён" : "Комната закрыта"
                                  )
                                )
                                .catch((e) => onNotify(String(e), "error"))
                            }
                            className="rounded border border-rosewarn/50 bg-rosewarn/15 px-3 py-1.5 text-xs font-semibold text-rosewarn"
                          >
                            Закрыть
                          </button>
                        ) : confirmDeleteRoomId === rm.id ? (
                          <button
                            type="button"
                            onClick={() =>
                              void deleteRoomDoc(rm.id)
                                .then(() => {
                                  setConfirmDeleteRoomId(null);
                                  onNotify("Комната удалена навсегда");
                                })
                                .catch((e) => onNotify(String(e), "error"))
                            }
                            className="rounded bg-rosewarn px-2.5 py-1.5 font-semibold text-white"
                          >
                            Удалить?
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteRoomId(rm.id)}
                            className="rounded border border-rosewarn/40 p-1.5 text-rosewarn hover:bg-rosewarn/15"
                            title="Удалить из истории"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Live Room Control Drawer */}
                    {drawerRoomId === rm.id && drawerRoom && (
                      <div className="space-y-3 rounded-lg border border-line bg-canvas/80 p-3">
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void hostUpdateRoom(rm.id, { locked: !drawerRoom.locked }).catch((e) =>
                                onNotify(String(e), "error")
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-1 text-[11px] hover:border-accent"
                          >
                            {drawerRoom.locked ? <Lock size={11} /> : <Unlock size={11} />}
                            <span>{drawerRoom.locked ? "Открыть вход" : "Закрыть вход"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void hostUpdateRoom(rm.id, {
                                chatLocked: !drawerRoom.chatLocked,
                              }).catch((e) => onNotify(String(e), "error"))
                            }
                            className="rounded border border-line bg-surface px-2 py-1 text-[11px] hover:border-accent"
                          >
                            {drawerRoom.chatLocked ? "Открыть чат" : "Закрыть чат"}
                          </button>
                          {drawerRoom.kind !== "stream" && (
                            <button
                              type="button"
                              onClick={() =>
                                void hostUpdateRoom(rm.id, {
                                  hostUid: profile.uid,
                                  hostName: profile.displayName,
                                  hostRole: profile.role,
                                  hostAvatarId: profile.avatarId,
                                })
                                  .then(() => onNotify("Вы забрали права хоста"))
                                  .catch((e) => onNotify(String(e), "error"))
                              }
                              className="rounded border border-accent/40 bg-accent/10 px-2 py-1 text-[11px] text-accent"
                            >
                              Забрать хоста
                            </button>
                          )}
                          {[0, 5, 10, 30].map((sec) => (
                            <button
                              key={sec}
                              type="button"
                              onClick={() =>
                                void hostUpdateRoom(rm.id, { slowModeSec: sec }).catch((e) =>
                                  onNotify(String(e), "error")
                                )
                              }
                              className={`rounded border px-2 py-1 text-[10px] ${
                                (drawerRoom.slowModeSec || 0) === sec
                                  ? "border-accent bg-accent/15 text-accent"
                                  : "border-line bg-surface text-muted"
                              }`}
                            >
                              {sec === 0 ? "Без слоумода" : `${sec}с`}
                            </button>
                          ))}
                        </div>

                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            maxLength={240}
                            value={drawerBroadcast}
                            onChange={(e) => setDrawerBroadcast(e.target.value)}
                            placeholder="Системное сообщение в комнату..."
                            className="min-w-0 flex-1 rounded border border-line bg-surface px-2.5 py-1.5 text-[11px] text-ink focus:border-accent focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={!drawerBroadcast.trim()}
                            onClick={() =>
                              void sendRoomMessage(rm.id, profile, drawerBroadcast, "system")
                                .then(() => {
                                  setDrawerBroadcast("");
                                  onNotify("Сообщение отправлено в комнату");
                                })
                                .catch((e) => onNotify(String(e), "error"))
                            }
                            className="inline-flex items-center gap-1 rounded bg-accent px-2.5 py-1.5 text-[11px] font-semibold text-accent-ink disabled:opacity-50"
                          >
                            <Send size={11} /> Отправить
                          </button>
                        </div>

                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          <div className="space-y-1.5">
                            <p className="text-[11px] font-semibold text-ink">
                              Участники ({drawerMembers.length})
                            </p>
                            <div className="max-h-40 space-y-1 overflow-y-auto">
                              {drawerMembers.map((m) => (
                                <div
                                  key={m.uid}
                                  className="flex items-center justify-between gap-2 rounded border border-line bg-surface px-2 py-1"
                                >
                                  <span className="truncate text-[11px] text-ink">
                                    {m.displayName} @{m.username}
                                  </span>
                                  {m.uid !== profile.uid && m.role !== "creator" && (
                                    <div className="flex gap-1">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void hostToggleMuteMember(
                                            rm.id,
                                            m.uid,
                                            !(drawerRoom.mutedUids || []).includes(m.uid)
                                          ).catch((e) => onNotify(String(e), "error"))
                                        }
                                        className="rounded border border-line px-1.5 py-0.5 text-[10px] hover:border-accent"
                                      >
                                        Мут
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void hostKickMember(rm.id, m.uid).catch((e) =>
                                            onNotify(String(e), "error")
                                          )
                                        }
                                        className="rounded border border-rosewarn/40 px-1.5 py-0.5 text-[10px] text-rosewarn"
                                      >
                                        Кик
                                      </button>
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <p className="text-[11px] font-semibold text-ink">
                              Последние сообщения ({drawerMessages.length})
                            </p>
                            <div className="max-h-40 space-y-1 overflow-y-auto">
                              {drawerMessages.slice(-20).map((msg) => (
                                <div
                                  key={msg.id}
                                  className="flex items-start justify-between gap-2 rounded border border-line bg-surface px-2 py-1"
                                >
                                  <div className="min-w-0 text-[10px]">
                                    <span className="font-semibold text-ink">{msg.displayName}: </span>
                                    <span className="break-words text-muted">{msg.text}</span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void deleteRoomMessage(rm.id, msg.id).catch((e) =>
                                        onNotify(String(e), "error")
                                      )
                                    }
                                    className="shrink-0 text-rosewarn hover:opacity-80"
                                    title="Удалить сообщение"
                                  >
                                    <Trash2 size={10} />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB: ANNOUNCEMENT */}
        {tab === "announcement" && (
          <div className="space-y-4 rounded-xl border border-line bg-surface p-4 text-xs">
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
                    (выключен)
                  </span>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-muted">Шаблоны</p>
              <div className="flex flex-wrap gap-1.5">
                {announcementTemplates.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => {
                      annDirtyRef.current = true;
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
                onChange={(e) => {
                  annDirtyRef.current = true;
                  setAnnActive(e.target.checked);
                }}
                className="accent-accent"
              />
              <span>Показывать баннер всем пользователям</span>
            </label>

            <div className="max-w-xs">
              <SelectMenu
                label="Тип объявления"
                value={annKind}
                onChange={(v) => {
                  annDirtyRef.current = true;
                  setAnnKind(v as AkariAnnouncement["kind"]);
                }}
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
                maxLength={500}
                value={annText}
                onChange={(e) => {
                  annDirtyRef.current = true;
                  setAnnText(e.target.value);
                }}
                placeholder="Например: Вышла Akari v5.9.0 — обновляйтесь!"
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
                <span className="tabular-nums">{annText.length} / 500</span>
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
                  .then(() => {
                    annDirtyRef.current = false;
                    return writeAuditLog({
                      actor: profile,
                      action: "announcement_save",
                      targetType: "announcement",
                      targetId: "announcement",
                      summary: annActive
                        ? `Опубликован баннер (${annKind})`
                        : "Баннер выключен",
                    });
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

        {/* TAB: STAFF NOTES */}
        {tab === "notes" && (
          <div className="space-y-4">
            <div className="space-y-2.5 rounded-xl border border-line bg-surface p-4 text-xs">
              <p className="font-bold text-ink">
                {editingNoteId ? "Редактировать заметку команды" : "Новая заметка или шаблон ответа"}
              </p>
              <input
                type="text"
                maxLength={80}
                value={noteTitle}
                onChange={(e) => setNoteTitle(e.target.value)}
                placeholder="Заголовок (например: Ответ про чёрный экран)"
                className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
              />
              <textarea
                rows={3}
                maxLength={2000}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="Текст внутренней заметки (видно только создателю и модераторам)..."
                className="w-full rounded-lg border border-line bg-canvas p-3 text-xs text-ink focus:border-accent focus:outline-none"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!noteTitle.trim() && !noteText.trim()}
                  onClick={() =>
                    void saveStaffNote(editingNoteId || `note_${Date.now()}`, profile, {
                      title: noteTitle,
                      text: noteText,
                      kind: "note",
                    })
                      .then(() => {
                        setEditingNoteId(null);
                        setNoteTitle("");
                        setNoteText("");
                        onNotify("Заметка сохранена");
                      })
                      .catch((e) => onNotify(String(e), "error"))
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-accent px-3.5 py-2 font-semibold text-accent-ink disabled:opacity-50"
                >
                  <Plus size={13} />
                  <span>{editingNoteId ? "Обновить" : "Сохранить"}</span>
                </button>
                {editingNoteId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingNoteId(null);
                      setNoteTitle("");
                      setNoteText("");
                    }}
                    className="rounded-lg border border-line bg-canvas px-3 py-2 text-muted hover:text-ink"
                  >
                    Отмена
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {staffNotes.length === 0 ? (
                <p className="col-span-full rounded-xl border border-line bg-surface p-6 text-center text-xs text-muted">
                  Заметок пока нет.
                </p>
              ) : (
                staffNotes.map((n) => (
                  <div
                    key={n.id}
                    className="space-y-2 rounded-xl border border-line bg-surface p-3.5 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-bold text-ink">{n.title || "Без заголовка"}</p>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => void copyText(n.text || n.title || "", "Текст заметки")}
                          className="rounded border border-line p-1 text-muted hover:text-accent"
                          title="Копировать"
                        >
                          <Copy size={11} />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteId(n.id);
                            setNoteTitle(n.title || "");
                            setNoteText(n.text || "");
                          }}
                          className="rounded border border-line px-1.5 py-0.5 text-[10px] text-muted hover:text-ink"
                        >
                          Изм.
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void deleteStaffNote(n.id)
                              .then(() => onNotify("Заметка удалена"))
                              .catch((e) => onNotify(String(e), "error"))
                          }
                          className="rounded border border-rosewarn/40 p-1 text-rosewarn"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                    {n.text && <p className="whitespace-pre-wrap text-ink/90">{n.text}</p>}
                    <p className="text-[10px] text-muted">
                      {n.updatedByName || "Staff"} · {n.updatedAt ? formatRelTime(n.updatedAt) : "—"}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* TAB: AUDIT LOGS */}
        {tab === "audit" && (
          <div className="divide-y divide-line rounded-xl border border-line bg-surface text-xs">
            {auditLogs.length === 0 ? (
              <p className="p-6 text-center text-muted">Журнал действий пока пуст.</p>
            ) : (
              auditLogs.map((log) => (
                <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-ink">{log.actorName}</span>
                      <RoleBadge role={log.actorRole} compact />
                      <span className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-accent">
                        {log.action}
                      </span>
                      <span className="text-ink/90">{log.summary}</span>
                    </div>
                    {log.reason && (
                      <p className="text-[11px] text-muted">Причина: {log.reason}</p>
                    )}
                  </div>
                  <span className="shrink-0 text-[10px] text-muted">
                    {formatRelTime(log.createdAt)}
                  </span>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB: SYSTEM / CREATOR TOOLS */}
        {tab === "tools" && isCreator && (
          <div className="space-y-4">
            {/* Global Config (meta/config) */}
            <div className="space-y-3 rounded-xl border border-line bg-surface p-4 text-xs">
              <h2 className="text-sm font-bold text-ink">Глобальные настройки приложения (meta/config)</h2>
              <label className="flex items-center gap-2 font-semibold text-ink">
                <input
                  type="checkbox"
                  checked={cfgMaintMode}
                  onChange={(e) => {
                    cfgDirtyRef.current = true;
                    setCfgMaintMode(e.target.checked);
                  }}
                  className="accent-accent"
                />
                <span>Режим техработ (показывает предупреждение всем пользователям)</span>
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  maxLength={300}
                  value={cfgMaintText}
                  onChange={(e) => {
                    cfgDirtyRef.current = true;
                    setCfgMaintText(e.target.value);
                  }}
                  placeholder="Текст техработ..."
                  className="rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
                <input
                  type="text"
                  maxLength={20}
                  value={cfgMinVersion}
                  onChange={(e) => {
                    cfgDirtyRef.current = true;
                    setCfgMinVersion(e.target.value);
                  }}
                  placeholder="Мин. рекомендуемая версия (напр. 5.9.0)"
                  className="rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
                <input
                  type="text"
                  maxLength={80}
                  value={cfgCtaText}
                  onChange={(e) => {
                    cfgDirtyRef.current = true;
                    setCfgCtaText(e.target.value);
                  }}
                  placeholder="Текст кнопки обновления (необязательно)"
                  className="rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
                <input
                  type="url"
                  maxLength={300}
                  value={cfgCtaUrl}
                  onChange={(e) => {
                    cfgDirtyRef.current = true;
                    setCfgCtaUrl(e.target.value);
                  }}
                  placeholder="https://akari-anime-cloud.web.app"
                  className="rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  void saveGlobalConfig({
                    maintenanceMode: cfgMaintMode,
                    maintenanceText: cfgMaintText,
                    minVersion: cfgMinVersion,
                    latestCtaText: cfgCtaText,
                    latestCtaUrl: cfgCtaUrl,
                    updatedAt: Date.now(),
                    updatedBy: profile.displayName,
                  })
                    .then(() => {
                      cfgDirtyRef.current = false;
                      return writeAuditLog({
                        actor: profile,
                        action: "config_save",
                        targetType: "config",
                        targetId: "config",
                        summary: `Сохранены настройки (maint=${cfgMaintMode}, min=${cfgMinVersion || "—"})`,
                      });
                    })
                    .then(() => onNotify("Глобальная конфигурация сохранена!"))
                    .catch((e) => onNotify(String(e), "error"))
                }
                className="rounded-lg bg-accent px-4 py-2 font-semibold text-accent-ink hover:bg-accent-strong"
              >
                Сохранить конфигурацию
              </button>
            </div>

            {/* Email Registry lookup & release (creator only) */}
            <div className="space-y-2.5 rounded-xl border border-line bg-surface p-4 text-xs">
              <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
                <KeyRound size={15} className="text-accent" />
                <span>Проверка emailRegistry (1 почта = 1 аккаунт)</span>
              </h2>
              <div className="flex flex-wrap gap-2">
                <input
                  type="email"
                  value={lookupEmail}
                  onChange={(e) => setLookupEmail(e.target.value)}
                  placeholder="email@gmail.com"
                  className="min-w-[220px] flex-1 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  disabled={lookupBusy || !lookupEmail.includes("@")}
                  onClick={async () => {
                    setLookupBusy(true);
                    setLookupNotFound(false);
                    setLookupResult(null);
                    try {
                      const found = await lookupEmailRegistryOwner(lookupEmail);
                      if (found) setLookupResult(found);
                      else setLookupNotFound(true);
                    } catch (e) {
                      onNotify(String(e), "error");
                    } finally {
                      setLookupBusy(false);
                    }
                  }}
                  className="rounded-lg bg-accent px-3.5 py-2 font-semibold text-accent-ink disabled:opacity-50"
                >
                  {lookupBusy ? "Поиск..." : "Найти"}
                </button>
              </div>
              {lookupNotFound && (
                <p className="text-[11px] text-muted">Эта почта свободна в emailRegistry.</p>
              )}
              {lookupResult && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas p-3 text-[11px]">
                  <div className="space-y-0.5">
                    <p className="font-mono text-ink">UID: {lookupResult.uid}</p>
                    <p className="font-mono text-[10px] text-muted">
                      SHA-256: {lookupResult.hash.slice(0, 20)}… ·{" "}
                      {new Date(lookupResult.createdAt).toLocaleString("ru-RU")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void releaseEmailRegistryHash(lookupResult.hash)
                        .then(() => {
                          setLookupResult(null);
                          onNotify("Запись emailRegistry освобождена!");
                        })
                        .catch((e) => onNotify(String(e), "error"))
                    }
                    className="rounded border border-rosewarn/50 bg-rosewarn/15 px-3 py-1.5 font-semibold text-rosewarn"
                  >
                    Освободить
                  </button>
                </div>
              )}
            </div>

            {/* Live Service Health Check */}
            <div className="space-y-3 rounded-xl border border-line bg-surface p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="flex items-center gap-2 text-sm font-bold text-ink">
                    <Radio size={15} className="text-accent" />
                    <span>Диагностика сервисов Akari</span>
                  </h2>
                  <p className="mt-0.5 text-[11px] text-muted">
                    Проверяет CDN, Google OAuth, 404-блокировку админки, PWA, AniLibria, Cinemeta и GitHub Releases (таймаут 8с).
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
                  <span>Проверить</span>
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
                        <span className="font-mono text-[10px] text-muted">{res.ms} мс</span>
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
                      На сервере: <span className="text-accent">v{liveVersion.version}</span> (локально: v{appVersion})
                    </span>
                    {liveVersion.publishedAt && (
                      <span className="text-muted">
                        Опубликовано: {new Date(liveVersion.publishedAt).toLocaleString("ru-RU")}
                      </span>
                    )}
                  </div>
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
                <span className="text-xs font-bold text-ink">Очистить кэш SQLite</span>
                <span className="text-[11px] text-muted">
                  Сбросить кэш API (история и списки сохраняются)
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
                  Выгрузить локальную копию прогресса в JSON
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
                  Сохранить срез устройств, версий и комнат
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
