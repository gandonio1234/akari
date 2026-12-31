import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { MotionConfig } from "framer-motion";
import {
  AlertCircle,
  ArrowDownToLine,
  Bell,
  Bookmark,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Compass,
  Crown,
  Flame,
  Gamepad2,
  Globe,
  HardDrive,
  Home,
  Loader2,
  LogIn,
  LogOut,
  Megaphone,
  Minus,
  MoreVertical,
  Palette,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  Users,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import {
  checkForUpdate,
  checkTrackedUpdates,
  clearApiCache,
  deleteCustomAppIconNative,
  fetchCatalog,
  fetchHomeShowcase,
  getAppIcon,
  getAppVersion,
  getDiscordRpcConfig,
  launchEpisodePlayer,
  loadUserLists,
  loadWatchProgress,
  markTrackedEpisodeSeen,
  removeUserListItem,
  removeWatchProgress,
  saveWatchProgress,
  setAppIconNative,
  setCustomAppIconNative,
  setDiscordPresence,
  toggleWindowFullscreen,
  upsertUserListItem,
} from "./api/tauri";
import { UserAvatar } from "./cloud/avatars";
import { computeStreakAndWrapped, pluralDaysRu } from "./utils/watchStreak";
import {
  addCustomAppIcon,
  dataUrlToPngBytes,
  deleteCustomAppIconFromStore,
  loadCustomAppIcons,
  type CustomAppIconItem,
} from "./cloud/customMedia";
import { isAuthFlowActive, loadCachedProfile } from "./cloud/firebase";
import {
  dismissRoomInvite,
  ensureUserProfile,
  isUserActivelyBanned,
  loadCloudPreferences,
  logoutCloud,
  mergeProgressWithCloud,
  mergeUserListsWithCloud,
  pushUserListToCloud,
  removeUserListFromCloud,
  saveCloudPreferences,
  subscribeAnnouncement,
  subscribeAuth,
  subscribeCloudProgress,
  subscribeFriends,
  subscribeGlobalConfig,
  subscribeRoomInvites,
  touchUserSession,
} from "./cloud/cloudService";
import type {
  AkariAnnouncement,
  AkariFriend,
  AkariGlobalConfig,
  AkariRoomInvite,
  AkariUserProfile,
} from "./cloud/types";
import { AnimeCard } from "./components/AnimeCard";
import { FilterPanel } from "./components/FilterPanel";
import { HomeView } from "./components/HomeView";
import { SearchBar } from "./components/SearchBar";
import {
  applyPerfModeClass,
  loadPerfMode,
  probeRenderEnvLiteHint,
  type PerfModeSetting,
} from "./utils/perfMode";
import { isTauriRuntime } from "./utils/runtime";
import { loadChibiHidden, saveChibiHidden } from "./utils/chibiBrain";
import { WebDownloadModal } from "./components/WebDownloadModal";
import { useDebounce } from "./hooks/useDebounce";
import {
  DICTIONARIES,
  LANGUAGES,
  THEMES,
  type LangCode,
  type ThemeId,
} from "./i18n/translations";
import {
  APP_ICONS,
  type AppIconId,
  type CatalogFilter,
  CatalogResponse,
  DiscordRpcConfig,
  HomeShowcase,
  StreamResult,
  TrackedEpisodeAlert,
  UpdateInfo,
  UserListItem,
  WatchProgress,
  WatchQueueItem,
} from "./types/anime";

const CinemaPlayer = lazy(() =>
  import("./components/CinemaPlayer").then((m) => ({ default: m.CinemaPlayer }))
);
const AnimePage = lazy(() =>
  import("./components/AnimePage").then((m) => ({ default: m.AnimePage }))
);
const AuthGateScreen = lazy(() =>
  import("./components/AuthGateScreen").then((m) => ({ default: m.AuthGateScreen }))
);
const DiscordRpcModal = lazy(() =>
  import("./components/DiscordRpcModal").then((m) => ({ default: m.DiscordRpcModal }))
);
const ListsView = lazy(() =>
  import("./components/ListsView").then((m) => ({ default: m.ListsView }))
);
const OfflineQueueView = lazy(() =>
  import("./components/OfflineQueueView").then((m) => ({ default: m.OfflineQueueView }))
);
const ProfileModal = lazy(() =>
  import("./components/ProfileModal").then((m) => ({ default: m.ProfileModal }))
);
const SourcesModal = lazy(() =>
  import("./components/SourcesModal").then((m) => ({ default: m.SourcesModal }))
);
const UpdateModal = lazy(() =>
  import("./components/UpdateModal").then((m) => ({ default: m.UpdateModal }))
);
const MangaView = lazy(() =>
  import("./components/MangaView").then((m) => ({ default: m.MangaView }))
);
const CinemaView = lazy(() =>
  import("./components/CinemaView").then((m) => ({ default: m.CinemaView }))
);
const WatchTogetherView = lazy(() =>
  import("./components/WatchTogetherView").then((m) => ({
    default: m.WatchTogetherView,
  }))
);
const ModerationView = lazy(() =>
  import("./components/ModerationView").then((m) => ({
    default: m.ModerationView,
  }))
);
const ChibiCompanion = lazy(() =>
  import("./components/ChibiCompanion").then((m) => ({
    default: m.ChibiCompanion,
  }))
);
const ScheduleView = lazy(() =>
  import("./components/ScheduleView").then((m) => ({
    default: m.ScheduleView,
  }))
);
const FrameSearchModal = lazy(() =>
  import("./components/FrameSearchModal").then((m) => ({
    default: m.FrameSearchModal,
  }))
);

type NavTab =
  | "home"
  | "catalog"
  | "schedule"
  | "lists"
  | "rooms"
  | "manga"
  | "cinema"
  | "cartoons"
  | "genres"
  | "offline"
  | "moderation";

const INITIAL_FILTER: CatalogFilter = {
  search: "",
  genre: undefined,
  year: undefined,
  season: undefined,
  status: undefined,
  minScore: undefined,
  format: undefined,
  sort: "POPULARITY_DESC",
  includeAdult: false,
  offlineMode: false,
  page: 1,
  perPage: 24,
};

interface ToastState {
  message: string;
  kind: "info" | "error";
  undoLabel?: string;
  onUndo?: () => void;
}

const ANN_DISMISS_KEY = "akari_dismissed_ann_v1";

const SHOWCASE_SNAP_KEY = "akari_showcase_snap_v1";

function loadShowcaseSnapshot(): HomeShowcase | null {
  try {
    const raw = localStorage.getItem(SHOWCASE_SNAP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomeShowcase;
    return parsed && Array.isArray(parsed.hero) ? parsed : null;
  } catch {
    return null;
  }
}

function saveShowcaseSnapshot(data: HomeShowcase) {
  try {
    localStorage.setItem(SHOWCASE_SNAP_KEY, JSON.stringify(data));
  } catch {
    // ignore storage quota errors on tight devices
  }
}

export function App() {
  const [theme, setTheme] = useState<ThemeId>(
    () => (localStorage.getItem("akari_theme") as ThemeId) || "akari"
  );
  const [perfMode, setPerfMode] = useState<PerfModeSetting>(() => loadPerfMode());
  const [perfLiteOn, setPerfLiteOn] = useState<boolean>(() =>
    applyPerfModeClass(loadPerfMode())
  );
  const [lang, setLang] = useState<LangCode>(
    () => (localStorage.getItem("akari_lang") as LangCode) || "ru"
  );
  const [offlineMode, setOfflineMode] = useState<boolean>(
    () => isTauriRuntime() && localStorage.getItem("akari_offline") === "1"
  );
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    if (!isTauriRuntime() && typeof window !== "undefined") {
      const h = window.location.hash.replace(/^#\/?/, "").split("?")[0];
      const valid: NavTab[] = [
        "home",
        "catalog",
        "schedule",
        "lists",
        "rooms",
        "manga",
        "cinema",
        "cartoons",
        "genres",
        "moderation",
      ];
      if ((valid as string[]).includes(h)) return h as NavTab;
    }
    return "home";
  });
  const [filtersOpen, setFiltersOpen] = useState<boolean>(
    () => typeof window === "undefined" || window.innerWidth >= 900
  );
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [filter, setFilter] = useState<CatalogFilter>(INITIAL_FILTER);
  const initialShowcaseRef = useRef<HomeShowcase | null | undefined>(undefined);
  if (initialShowcaseRef.current === undefined) {
    initialShowcaseRef.current = loadShowcaseSnapshot();
  }
  const [showcase, setShowcase] = useState<HomeShowcase | null>(
    () => initialShowcaseRef.current ?? null
  );
  const [showcaseLoading, setShowcaseLoading] = useState<boolean>(
    () => !initialShowcaseRef.current
  );
  const [showcaseError, setShowcaseError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [catalogLoading, setCatalogLoading] = useState<boolean>(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [watchHistory, setWatchHistory] = useState<WatchProgress[]>([]);
  const [watchQueue, setWatchQueue] = useState<WatchQueueItem[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("akari_watch_queue") || "[]");
    } catch {
      return [];
    }
  });
  const [queuePlayIndex, setQueuePlayIndex] = useState<number | null>(null);
  const [standaloneStream, setStandaloneStream] = useState<StreamResult | null>(
    null
  );

  const [selectedAnime, setSelectedAnime] = useState<{
    id: number;
    autoWatch?: boolean;
  } | null>(() => {
    if (!isTauriRuntime() && typeof window !== "undefined") {
      const m = window.location.hash.match(/^#\/?anime\/(\d+)/);
      if (m) return { id: Number(m[1]) };
    }
    return null;
  });
  const [sourcesOpen, setSourcesOpen] = useState<boolean>(false);
  const [updateOpen, setUpdateOpen] = useState<boolean>(false);
  const [webDownloadOpen, setWebDownloadOpen] = useState<boolean>(false);
  const [chibiHidden, setChibiHidden] = useState<boolean>(() => loadChibiHidden());
  const [pwaInstallPrompt, setPwaInstallPrompt] = useState<{
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: string }>;
  } | null>(null);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState<boolean>(false);
  const isTauriApp = isTauriRuntime();
  const [profileOpen, setProfileOpen] = useState<boolean>(false);
  const [discordOpen, setDiscordOpen] = useState<boolean>(false);
  const [frameSearchOpen, setFrameSearchOpen] = useState<boolean>(false);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  // v5.2.0: Guest Mode, Lists, Ongoing Bell, Friends/Invites, Custom App Icon, Discord RPC
  const [guestMode, setGuestMode] = useState<boolean>(
    () => localStorage.getItem("akari_guest_mode") === "1"
  );
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [userLists, setUserLists] = useState<UserListItem[]>([]);
  const [trackedAlerts, setTrackedAlerts] = useState<TrackedEpisodeAlert[]>([]);
  const [bellOpen, setBellOpen] = useState<boolean>(false);
  const [checkingBell, setCheckingBell] = useState<boolean>(false);
  const [friends, setFriends] = useState<AkariFriend[]>([]);
  const [roomInvites, setRoomInvites] = useState<AkariRoomInvite[]>([]);
  const [pendingJoinRoomId, setPendingJoinRoomId] = useState<string | null>(null);
  const [appIcon, setAppIcon] = useState<AppIconId>(
    () => (localStorage.getItem("akari_app_icon") as AppIconId) || "classic"
  );
  const [customIcons, setCustomIcons] = useState<CustomAppIconItem[]>(() =>
    loadCustomAppIcons()
  );
  const [discordConfig, setDiscordConfig] = useState<DiscordRpcConfig | null>(null);

  // Cloud Auth, Profile, Sync & Announcement (instant boot from cached profile — never hangs on spinner!)
  const [appVersion, setAppVersion] = useState<string>("6.0.0");
  const appVersionRef = useRef<string>("6.0.0");
  const [userProfile, setUserProfile] = useState<AkariUserProfile | null>(() =>
    loadCachedProfile()
  );
  const [authReady, setAuthReady] = useState<boolean>(() =>
    Boolean(loadCachedProfile() || localStorage.getItem("akari_guest_mode") === "1")
  );
  const [authUserEmail, setAuthUserEmail] = useState<string | null>(null);
  const [authEmailVerified, setAuthEmailVerified] = useState<boolean>(false);
  const [announcement, setAnnouncement] = useState<AkariAnnouncement | null>(null);
  const [globalConfig, setGlobalConfig] = useState<AkariGlobalConfig | null>(null);
  const [dismissedAnnTs, setDismissedAnnTs] = useState<number>(() => {
    const raw = localStorage.getItem(ANN_DISMISS_KEY);
    return raw ? Number(raw) || 0 : 0;
  });
  const boundUidRef = useRef<string | null>(null);
  const prefsReadyRef = useRef<boolean>(false);
  const perfModeRef = useRef<PerfModeSetting>(perfMode);
  perfModeRef.current = perfMode;
  const [pendingPartyAnime, setPendingPartyAnime] = useState<{
    anilistId: number;
    malId: number | null;
    seasonYear: number | null;
    title: string;
    romaji: string;
    cover: string | null;
    providerId: string;
    voiceoverId: string;
    voiceoverName: string;
    episode: number;
    quality: string;
  } | null>(null);

  const headerMenusRef = useRef<HTMLDivElement>(null);
  const catalogReqIdRef = useRef<number>(0);
  const debouncedSearch = useDebounce(filter.search ?? "", 300);
  const t = DICTIONARIES[lang];
  const isMobileUa =
    typeof navigator !== "undefined" &&
    /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

  // Native OS window dragging for Hyprland/Wayland, X11, and Windows (safe on interactive controls)
  const handleWindowDragMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      if (!isTauriApp || isMobileUa || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          "button, a, input, textarea, select, [role='button'], [data-no-drag]"
        )
      ) {
        return;
      }
      if (e.detail === 2) {
        void getCurrentWindow().toggleMaximize().catch(() => {});
      } else {
        void getCurrentWindow().startDragging().catch(() => {});
      }
    },
    [isTauriApp, isMobileUa]
  );

  // Apply theme CSS token set immediately
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("akari_theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("akari_lang", lang);
  }, [lang]);

  useEffect(() => {
    if (isTauriApp) {
      localStorage.setItem("akari_offline", offlineMode ? "1" : "0");
    }
  }, [isTauriApp, offlineMode]);

  // Web-only: real URL hash routing, back/forward navigation, dynamic document.title & PWA install prompt
  useEffect(() => {
    if (isTauriApp || typeof window === "undefined") return;
    const targetHash = selectedAnime ? `#anime/${selectedAnime.id}` : `#${activeTab}`;
    if (window.location.hash !== targetHash) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${targetHash}`);
    }
    if (!selectedAnime) {
      const titles: Record<NavTab, string> = {
        home: "Akari — Аниме, манга, кино и мультфильмы",
        catalog: "Аниме — Akari",
        schedule: "Расписание онгоингов — Akari",
        lists: "Мои списки — Akari",
        rooms: "Смотреть вместе — Akari",
        manga: "Манга — Akari",
        cinema: "Фильмы и сериалы — Akari",
        cartoons: "Мультфильмы — Akari",
        genres: "Топ-1 жанров — Akari",
        offline: "Akari",
        moderation: "Модерация — Akari",
      };
      document.title = titles[activeTab] || "Akari";
    }
  }, [isTauriApp, activeTab, selectedAnime]);

  useEffect(() => {
    if (isTauriApp || typeof window === "undefined") return;
    const onHash = () => {
      const raw = window.location.hash.replace(/^#\/?/, "").split("?")[0];
      const m = raw.match(/^anime\/(\d+)/);
      if (m) {
        setWebDownloadOpen(false);
        setAuthModalOpen(false);
        setProfileOpen(false);
        setFrameSearchOpen(false);
        setBellOpen(false);
        setMobileMenuOpen(false);
        setThemeMenuOpen(false);
        setLangMenuOpen(false);
        setSelectedAnime({ id: Number(m[1]) });
        return;
      }
      const valid: NavTab[] = [
        "home",
        "catalog",
        "schedule",
        "lists",
        "rooms",
        "manga",
        "cinema",
        "cartoons",
        "genres",
        "moderation",
      ];
      if ((valid as string[]).includes(raw)) {
        setWebDownloadOpen(false);
        setAuthModalOpen(false);
        setProfileOpen(false);
        setFrameSearchOpen(false);
        setBellOpen(false);
        setMobileMenuOpen(false);
        setThemeMenuOpen(false);
        setLangMenuOpen(false);
        setSelectedAnime(null);
        setActiveTab(raw as NavTab);
      }
    };
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setPwaInstallPrompt(
        e as unknown as {
          prompt: () => Promise<void>;
          userChoice: Promise<{ outcome: string }>;
        }
      );
    };
    const onInstalled = () => setPwaInstallPrompt(null);
    window.addEventListener("hashchange", onHash);
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [isTauriApp]);

  useEffect(() => {
    localStorage.setItem("akari_watch_queue", JSON.stringify(watchQueue));
  }, [watchQueue]);

  useEffect(() => {
    function onOutside(e: MouseEvent) {
      if (
        headerMenusRef.current &&
        !headerMenusRef.current.contains(e.target as Node)
      ) {
        setThemeMenuOpen(false);
        setLangMenuOpen(false);
        setBellOpen(false);
        setMobileMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  const notify = useCallback(
    (
      message: string,
      kind: "info" | "error" = "info",
      undo?: { label: string; onUndo: () => void }
    ) => {
      setToast((prev) =>
        prev && prev.message === message && prev.kind === kind && !undo
          ? prev
          : {
              message,
              kind,
              undoLabel: undo?.label,
              onUndo: undo?.onUndo,
            }
      );
    },
    []
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const refreshHistory = useCallback(() => {
    void loadWatchProgress()
      .then(setWatchHistory)
      .catch(() => {});
  }, []);

  const refreshLists = useCallback(() => {
    void loadUserLists()
      .then(setUserLists)
      .catch(() => {});
  }, []);

  useEffect(() => {
    void getAppVersion()
      .then((v) => {
        appVersionRef.current = v;
        setAppVersion(v);
      })
      .catch(() => {});
    if (isTauriApp) {
      void getAppIcon()
        .then((ic) => {
          setAppIcon(ic);
          localStorage.setItem("akari_app_icon", ic);
        })
        .catch(() => {});
      void getDiscordRpcConfig()
        .then((cfg) => {
          setDiscordConfig(cfg);
          if (cfg.enabled) {
            void setDiscordPresence({
              details: cfg.mode === "custom" ? cfg.details : "Akari · Главная",
              state: cfg.mode === "custom" ? cfg.state : "Выбирает аниме",
              activityType: cfg.activityType,
            }).catch(() => {});
          }
        })
        .catch(() => {});
    }
    refreshLists();
  }, [isTauriApp, refreshLists]);

  const handlePresenceHint = useCallback(
    (hint: {
      details: string;
      state?: string;
      largeImage?: string | null;
      activityType?: number;
    }) => {
      if (!discordConfig?.enabled) return;
      void setDiscordPresence({
        details: hint.details,
        state: hint.state ?? null,
        largeImage: hint.largeImage ?? null,
        activityType: hint.activityType ?? discordConfig.activityType,
      }).catch(() => {});
    },
    [discordConfig?.enabled, discordConfig?.activityType]
  );

  const handleSelectAppIcon = useCallback(
    async (iconId: AppIconId) => {
      setAppIcon(iconId);
      localStorage.setItem("akari_app_icon", iconId);
      try {
        if (iconId.startsWith("custom:")) {
          const found = customIcons.find((x) => x.id === iconId);
          const bytes = found ? dataUrlToPngBytes(found.dataUrl) : null;
          if (found && bytes) {
            await setCustomAppIconNative(found.slug, bytes);
          } else {
            await setAppIconNative(iconId);
          }
        } else {
          await setAppIconNative(iconId);
        }
      } catch {
        // ignore on non-tauri web preview
      }
      if (!iconId.startsWith("custom:")) {
        const bridge = (
          window as unknown as {
            AkariAndroid?: { setAppIcon?: (id: string) => boolean };
          }
        ).AkariAndroid;
        if (bridge?.setAppIcon) {
          bridge.setAppIcon(iconId);
        }
      }
      notify("Иконка Akari обновлена!");
    },
    [notify, customIcons]
  );

  const handleUploadCustomIcon = useCallback(
    async (slug: string, label: string, dataUrl: string, pngBytes: number[]) => {
      const { item, all } = addCustomAppIcon(slug, dataUrl, label);
      setCustomIcons(all);
      const nextId = item.id as AppIconId;
      setAppIcon(nextId);
      localStorage.setItem("akari_app_icon", nextId);
      try {
        await setCustomAppIconNative(slug, pngBytes);
      } catch {
        // ignore on non-tauri web preview
      }
      notify("Своя иконка установлена и сохранена!");
    },
    [notify]
  );

  const handleDeleteCustomIcon = useCallback(
    async (iconId: string) => {
      const nextAll = deleteCustomAppIconFromStore(iconId);
      setCustomIcons(nextAll);
      const slug = iconId.replace(/^custom:/, "");
      try {
        const fallback = await deleteCustomAppIconNative(slug);
        if (appIcon === iconId) {
          setAppIcon(fallback);
          localStorage.setItem("akari_app_icon", fallback);
        }
      } catch {
        if (appIcon === iconId) {
          setAppIcon("classic");
          localStorage.setItem("akari_app_icon", "classic");
        }
      }
      notify("Пользовательская иконка удалена.");
    },
    [appIcon, notify]
  );

  const handleUpsertListItem = useCallback(
    async (item: UserListItem) => {
      await upsertUserListItem(item);
      setUserLists((prev) => {
        const rest = prev.filter((x) => x.anilistId !== item.anilistId);
        return [item, ...rest];
      });
      if (userProfile) {
        void pushUserListToCloud(userProfile.uid, item);
      }
    },
    [userProfile]
  );

  const handleRemoveListItem = useCallback(
    async (anilistId: number) => {
      await removeUserListItem(anilistId);
      setUserLists((prev) => prev.filter((x) => x.anilistId !== anilistId));
      if (userProfile) {
        void removeUserListFromCloud(userProfile.uid, anilistId);
      }
      notify("Убрано из списка");
    },
    [userProfile, notify]
  );

  const runCheckTrackedEpisodes = useCallback(async () => {
    if (offlineMode) return;
    setCheckingBell(true);
    try {
      const alerts = await checkTrackedUpdates();
      setTrackedAlerts(alerts);
    } catch {
      // silent background check
    } finally {
      setCheckingBell(false);
    }
  }, [offlineMode]);

  useEffect(() => {
    void probeRenderEnvLiteHint().then((hint) => {
      if (hint && perfModeRef.current === "auto") {
        setPerfLiteOn(applyPerfModeClass("auto"));
      }
    });
    const onVis = () => {
      document.documentElement.classList.toggle("akari-doc-hidden", document.hidden);
    };
    onVis();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useEffect(() => {
    if (offlineMode) return;
    const t0 = window.setTimeout(() => void runCheckTrackedEpisodes(), 6000);
    const id = window.setInterval(() => {
      if (!document.hidden) void runCheckTrackedEpisodes();
    }, 30 * 60 * 1000);
    return () => {
      window.clearTimeout(t0);
      window.clearInterval(id);
    };
  }, [offlineMode, runCheckTrackedEpisodes]);

  // Global F11 native OS fullscreen toggle, Ctrl+K / `/` contextual search focus, Escape closes modals
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "F11") {
        e.preventDefault();
        void toggleWindowFullscreen().catch(() => {});
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        window.dispatchEvent(new Event("akari:focus-search"));
        return;
      }
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag !== "INPUT" &&
          tag !== "TEXTAREA" &&
          tag !== "SELECT" &&
          !target?.isContentEditable
        ) {
          e.preventDefault();
          window.dispatchEvent(new Event("akari:focus-search"));
          return;
        }
      }
      if (e.key === "Escape") {
        setStandaloneStream(null);
        setQueuePlayIndex(null);
        setFrameSearchOpen(false);
        setDiscordOpen(false);
        setUpdateOpen(false);
        setWebDownloadOpen(false);
        setProfileOpen(false);
        setSourcesOpen(false);
        setAuthModalOpen(false);
        setThemeMenuOpen(false);
        setLangMenuOpen(false);
        setBellOpen(false);
        setMobileMenuOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Subscribe Firebase Auth & live profile; merge local SQLite progress + lists <-> cloud once per UID!
  useEffect(() => {
    let progressUnsub: (() => void) | null = null;
    let friendsUnsub: (() => void) | null = null;
    let invitesUnsub: (() => void) | null = null;
    // Hard 2.2s failsafe so authReady NEVER hangs on an infinite spinner on any OS/network
    const authTimeout = window.setTimeout(() => setAuthReady(true), 2200);
    const annUnsub = subscribeAnnouncement((a) => {
      setAnnouncement(a);
    });
    const cfgUnsub = subscribeGlobalConfig((cfg) => {
      setGlobalConfig(cfg);
    });
    const unsub = subscribeAuth((user, profile) => {
      window.clearTimeout(authTimeout);
      setAuthReady(true);
      setAuthUserEmail(user?.email ?? null);
      setAuthEmailVerified(Boolean(user?.emailVerified));

      if (user && profile) {
        setUserProfile(profile);
        setAuthModalOpen(false);
        void touchUserSession(user, profile, appVersionRef.current);
        if (boundUidRef.current !== user.uid) {
          boundUidRef.current = user.uid;
          prefsReadyRef.current = false;
          if (progressUnsub) {
            progressUnsub();
            progressUnsub = null;
          }
          if (friendsUnsub) {
            friendsUnsub();
            friendsUnsub = null;
          }
          if (invitesUnsub) {
            invitesUnsub();
            invitesUnsub = null;
          }
          void loadWatchProgress()
            .then((localItems) =>
              mergeProgressWithCloud(user.uid, localItems, saveWatchProgress)
            )
            .then(setWatchHistory)
            .catch(() => {});
          void loadUserLists()
            .then((localLists) =>
              mergeUserListsWithCloud(user.uid, localLists, upsertUserListItem)
            )
            .then(setUserLists)
            .catch(() => {});
          void loadCloudPreferences(user.uid)
            .then((prefs) => {
              if (prefs?.theme) setTheme(prefs.theme as ThemeId);
              if (prefs?.lang) setLang(prefs.lang as LangCode);
            })
            .finally(() => {
              prefsReadyRef.current = true;
            });
          progressUnsub = subscribeCloudProgress(user.uid, (cloudItems) => {
            if (cloudItems.length > 0) {
              setWatchHistory(cloudItems);
            }
          });
          friendsUnsub = subscribeFriends(user.uid, setFriends);
          invitesUnsub = subscribeRoomInvites(user.uid, setRoomInvites);
        }
      } else if (user && !profile) {
        if (!isAuthFlowActive()) {
          void ensureUserProfile(user, appVersionRef.current)
            .then(setUserProfile)
            .catch(() => {});
        }
      } else {
        boundUidRef.current = null;
        prefsReadyRef.current = false;
        if (progressUnsub) {
          progressUnsub();
          progressUnsub = null;
        }
        if (friendsUnsub) {
          friendsUnsub();
          friendsUnsub = null;
        }
        if (invitesUnsub) {
          invitesUnsub();
          invitesUnsub = null;
        }
        setUserProfile(null);
        setFriends([]);
        setRoomInvites([]);
      }
    });
    return () => {
      window.clearTimeout(authTimeout);
      unsub();
      annUnsub();
      cfgUnsub();
      if (progressUnsub) progressUnsub();
      if (friendsUnsub) friendsUnsub();
      if (invitesUnsub) invitesUnsub();
    };
  }, []);

  // Sync theme & language changes up to cloud only after initial cloud load finishes
  useEffect(() => {
    if (!userProfile || !prefsReadyRef.current) return;
    void saveCloudPreferences(userProfile.uid, {
      theme,
      lang,
      autoSkip: localStorage.getItem("akari_auto_skip") === "1",
      favorites: [],
      updatedAt: Date.now(),
    });
  }, [theme, lang, userProfile?.uid]);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory, selectedAnime]);

  useEffect(() => {
    setPerfLiteOn(applyPerfModeClass(perfMode));
  }, [perfMode]);

  const loadShowcase = useCallback(
    async (forceRefresh = false, silent = false) => {
      const hasSnap = Boolean(loadShowcaseSnapshot());
      if (!silent && !hasSnap) setShowcaseLoading(true);
      setShowcaseError(null);
      try {
        const data = await fetchHomeShowcase(
          filter.includeAdult,
          offlineMode,
          forceRefresh
        );
        setShowcase(data);
        if (!filter.includeAdult) saveShowcaseSnapshot(data);
      } catch (e) {
        if (!silent && !hasSnap) setShowcaseError(String(e));
      } finally {
        setShowcaseLoading(false);
      }
    },
    [filter.includeAdult, offlineMode]
  );

  useEffect(() => {
    void loadShowcase(false, false);
  }, [loadShowcase]);

  // Automatic 15-minute background refresh for newly aired episodes & fresh titles
  useEffect(() => {
    if (offlineMode) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void loadShowcase(true, true);
    }, 15 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [loadShowcase, offlineMode]);

  // Silent background update check once after launch (native apps only)
  useEffect(() => {
    if (!isTauriApp || offlineMode) return;
    const timer = window.setTimeout(() => {
      void checkForUpdate()
        .then((info) => {
          if (info.hasUpdate) {
            setAvailableUpdate(info);
          }
        })
        .catch(() => {});
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [isTauriApp, offlineMode]);

  const loadCatalog = useCallback(async () => {
    const reqId = ++catalogReqIdRef.current;
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const data = await fetchCatalog({
        ...filter,
        offlineMode,
        search: debouncedSearch.trim() || undefined,
      });
      if (reqId !== catalogReqIdRef.current) return;
      setCatalog(data);
    } catch (e) {
      if (reqId === catalogReqIdRef.current) setCatalogError(String(e));
    } finally {
      if (reqId === catalogReqIdRef.current) setCatalogLoading(false);
    }
  }, [
    debouncedSearch,
    filter.genre,
    filter.year,
    filter.season,
    filter.status,
    filter.minScore,
    filter.format,
    filter.sort,
    filter.includeAdult,
    filter.page,
    filter.perPage,
    offlineMode,
  ]);

  useEffect(() => {
    if (activeTab === "catalog") {
      void loadCatalog();
    }
  }, [activeTab, loadCatalog]);

  function patchFilter(patch: Partial<CatalogFilter>) {
    setFilter((prev) => ({ ...prev, ...patch }));
  }

  async function handleManualRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await loadShowcase(true, true);
      refreshHistory();
      if (activeTab === "catalog") {
        await loadCatalog();
      }
      notify(t.refreshNow, "info");
    } catch (e) {
      notify(String(e), "error");
    } finally {
      setRefreshing(false);
    }
  }

  async function playQueueAt(index: number) {
    const item = watchQueue[index];
    if (!item) {
      setQueuePlayIndex(null);
      return;
    }
    setQueuePlayIndex(index);
    try {
      const res = await launchEpisodePlayer({
        anime: item.anime,
        providerId: item.providerId,
        voiceoverId: item.voiceoverId,
        episode: item.episode,
        preferredQuality: item.quality,
        player: "webView",
      });
      setStandaloneStream(res.stream);
    } catch (e) {
      notify(String(e), "error");
    }
  }

  async function handleClearCache() {
    try {
      const removed = await clearApiCache();
      notify(`${t.clearCache}: ${removed}`, "info");
      void loadShowcase(true, false);
      if (activeTab === "catalog") void loadCatalog();
    } catch (e) {
      notify(String(e), "error");
    }
  }

  // Global Android hardware/gesture Back button router
  useEffect(() => {
    const win = window as unknown as {
      __akariBack?: () => boolean;
      __akariPlayerBack?: () => boolean;
      __akariSubBack?: () => boolean;
    };
    win.__akariBack = () => {
      if (win.__akariPlayerBack && win.__akariPlayerBack()) return true;
      if (win.__akariSubBack && win.__akariSubBack()) return true;
      if (standaloneStream) {
        setStandaloneStream(null);
        setQueuePlayIndex(null);
        return true;
      }
      if (frameSearchOpen) {
        setFrameSearchOpen(false);
        return true;
      }
      if (profileOpen) {
        setProfileOpen(false);
        return true;
      }
      if (discordOpen) {
        setDiscordOpen(false);
        return true;
      }
      if (authModalOpen) {
        setAuthModalOpen(false);
        return true;
      }
      if (updateOpen) {
        setUpdateOpen(false);
        return true;
      }
      if (sourcesOpen) {
        setSourcesOpen(false);
        return true;
      }
      if (themeMenuOpen || langMenuOpen || bellOpen || mobileMenuOpen) {
        setThemeMenuOpen(false);
        setLangMenuOpen(false);
        setBellOpen(false);
        setMobileMenuOpen(false);
        return true;
      }
      if (filtersOpen && window.innerWidth < 768) {
        setFiltersOpen(false);
        return true;
      }
      if (selectedAnime !== null) {
        setSelectedAnime(null);
        return true;
      }
      if (activeTab !== "home") {
        setActiveTab("home");
        return true;
      }
      return false;
    };
    return () => {
      delete win.__akariBack;
    };
  }, [
    standaloneStream,
    frameSearchOpen,
    profileOpen,
    discordOpen,
    authModalOpen,
    updateOpen,
    sourcesOpen,
    themeMenuOpen,
    langMenuOpen,
    bellOpen,
    mobileMenuOpen,
    filtersOpen,
    selectedAnime,
    activeTab,
  ]);

  // Active filter chips in Catalog view
  const activeChips: { label: string; clear: () => void }[] = [];
  if (filter.genre) {
    activeChips.push({
      label: `${t.genre}: ${filter.genre === "Ecchi" && lang === "ru" ? "Этти 16+" : t.genres[filter.genre] ?? filter.genre}`,
      clear: () => patchFilter({ genre: undefined, page: 1 }),
    });
  }
  if (filter.format) {
    activeChips.push({
      label: `${t.format}: ${t.formats[filter.format] ?? filter.format}`,
      clear: () => patchFilter({ format: undefined, page: 1 }),
    });
  }
  if (filter.status) {
    activeChips.push({
      label: `${t.status}: ${t.statuses[filter.status] ?? filter.status}`,
      clear: () => patchFilter({ status: undefined, page: 1 }),
    });
  }
  if (filter.year) {
    activeChips.push({
      label: `${t.year}: ${filter.year}`,
      clear: () => patchFilter({ year: undefined, page: 1 }),
    });
  }
  if (filter.season) {
    activeChips.push({
      label: `${t.season}: ${t.seasons[filter.season] ?? filter.season}`,
      clear: () => patchFilter({ season: undefined, page: 1 }),
    });
  }
  if (filter.minScore) {
    activeChips.push({
      label: `${t.minRating} ${filter.minScore}+`,
      clear: () => patchFilter({ minScore: undefined, page: 1 }),
    });
  }
  if (filter.includeAdult) {
    activeChips.push({
      label: lang === "ru" ? "18+ / Этти" : "18+ / Ecchi",
      clear: () =>
        patchFilter({
          includeAdult: false,
          genre: filter.genre === "Ecchi" ? undefined : filter.genre,
          page: 1,
        }),
    });
  }

  const currentStreak = useMemo(
    () => computeStreakAndWrapped(watchHistory, userLists).currentStreak,
    [watchHistory, userLists]
  );

  const isStaff =
    userProfile?.role === "creator" || userProfile?.role === "moderator";

  const navItems: { id: NavTab; label: string; icon: typeof Home; badge?: number }[] = [
    { id: "home", label: t.navHome, icon: Home },
    { id: "catalog", label: t.navCatalog, icon: Compass },
    { id: "schedule", label: "Расписание", icon: Calendar },
    {
      id: "lists",
      label: "Списки",
      icon: Bookmark,
      badge: userLists.length > 0 ? userLists.length : undefined,
    },
    { id: "rooms", label: "Вместе", icon: Users },
    { id: "manga", label: t.navManga, icon: BookOpen },
    { id: "cinema", label: t.navCinema, icon: Clapperboard },
    { id: "cartoons", label: t.navCartoons, icon: Sparkles },
    { id: "genres", label: t.navTopGenres, icon: Crown },
    ...(isTauriApp
      ? [
          {
            id: "offline" as NavTab,
            label: t.navOffline,
            icon: HardDrive,
            badge: watchQueue.length > 0 ? watchQueue.length : undefined,
          },
        ]
      : []),
    ...(isStaff ? [{ id: "moderation" as NavTab, label: "Модерация", icon: Shield }] : []),
  ];

  const brandIconSrc = !isTauriApp
    ? "./akari-icon.svg"
    : appIcon.startsWith("custom:")
      ? (customIcons.find((x) => x.id === appIcon)?.dataUrl ?? "/icons/icon-classic.svg")
      : (APP_ICONS.find((x) => x.id === appIcon)?.src ?? "/icons/icon-classic.svg");

  if (!authReady) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-canvas text-ink">
        <Loader2 size={28} className="animate-spin text-accent" />
      </div>
    );
  }

  if (!userProfile && !guestMode) {
    return (
      <MotionConfig reducedMotion={perfLiteOn ? "always" : "user"}>
        <Suspense
          fallback={
            <div className="flex h-screen w-screen items-center justify-center bg-canvas text-ink">
              <Loader2 size={28} className="animate-spin text-accent" />
            </div>
          }
        >
          <AuthGateScreen
            appVersion={appVersion}
            onAuthenticated={(prof) => {
              setUserProfile(prof);
              setGuestMode(false);
              localStorage.removeItem("akari_guest_mode");
            }}
            onContinueAsGuest={() => {
              localStorage.setItem("akari_guest_mode", "1");
              setGuestMode(true);
            }}
          />
        </Suspense>
      </MotionConfig>
    );
  }

  if (isUserActivelyBanned(userProfile)) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-canvas p-6 text-center text-ink">
        <AlertCircle size={36} className="text-rosewarn" />
        <h1 className="text-xl font-bold">Аккаунт заблокирован</h1>
        <p className="max-w-sm text-xs text-muted">
          Доступ к Akari для @{userProfile?.username} ограничен модерацией
          {userProfile?.bannedUntil && userProfile.bannedUntil > Date.now()
            ? ` до ${new Date(userProfile.bannedUntil).toLocaleString("ru-RU")}.`
            : "."}
        </p>
        {userProfile?.modReason && (
          <p className="max-w-sm rounded-lg border border-rosewarn/30 bg-rosewarn/10 px-3 py-2 text-xs text-rosewarn">
            Причина: {userProfile.modReason}
          </p>
        )}
        <button
          type="button"
          onClick={() => void logoutCloud()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-4 py-2 text-xs font-semibold text-ink"
        >
          <LogOut size={14} />
          <span>Выйти из аккаунта</span>
        </button>
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion={perfLiteOn ? "always" : "user"}>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink md:flex-row">
        {/* Desktop & Tablet Left Navigation Rail (hidden on phones — phones use bottom thumb nav!) */}
        <nav
          aria-label="Primary navigation"
          onMouseDown={handleWindowDragMouseDown}
          className="hidden shrink-0 flex-col items-stretch border-r border-line bg-surface px-3 py-3.5 md:flex md:w-[206px]"
        >
          <button
            type="button"
            onClick={() => {
              setSelectedAnime(null);
              setActiveTab("home");
            }}
            className="mb-5 flex items-center justify-start gap-2.5 px-1"
          >
            <img src={brandIconSrc} alt="Akari" className="h-8 w-8 shrink-0 rounded-lg" />
            <span className="text-lg font-bold tracking-tight text-ink">
              Akari
            </span>
          </button>

          <div className="flex flex-1 flex-col gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = selectedAnime === null && activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedAnime(null);
                    setActiveTab(item.id);
                  }}
                  className={`flex items-center justify-start gap-2.5 rounded-lg px-2.5 py-2.5 text-xs font-medium transition-colors ${
                    active
                      ? "bg-accent/15 text-accent"
                      : "text-muted hover:bg-elevated hover:text-ink"
                  }`}
                >
                  <Icon size={17} className="shrink-0" />
                  <span className="flex-1 truncate text-left">
                    {item.label}
                  </span>
                  {item.badge != null && (
                    <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-accent-ink">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Bottom Download/Discord + Update + Online/Offline switch */}
          {isTauriApp ? (
            <button
              type="button"
              onClick={() => setDiscordOpen(true)}
              className={`mt-2 flex items-center justify-start gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                discordConfig?.enabled
                  ? "border-accent/50 bg-accent/10 text-accent"
                  : "border-line bg-canvas/60 text-muted hover:border-accent/50 hover:text-ink"
              }`}
            >
              <Gamepad2 size={15} className="shrink-0" />
              <span className="truncate">Discord Статус</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setWebDownloadOpen(true)}
              className="mt-2 flex items-center justify-start gap-2 rounded-lg border border-accent/60 bg-accent/10 px-2.5 py-2 text-xs font-semibold text-accent transition-colors hover:bg-accent/20"
            >
              <ArrowDownToLine size={15} className="shrink-0" />
              <span className="truncate">Скачать лаунчер</span>
            </button>
          )}

          {isTauriApp ? (
            <button
              type="button"
              onClick={() => setUpdateOpen(true)}
              className={`mt-2 flex items-center justify-start gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                availableUpdate
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-line bg-canvas/60 text-muted hover:border-accent/50 hover:text-ink"
              }`}
            >
              <span className="relative shrink-0">
                <ArrowDownToLine size={15} className={availableUpdate ? "text-accent" : ""} />
                {availableUpdate && (
                  <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent" />
                )}
              </span>
              <span className="truncate">
                {availableUpdate
                  ? `Обновить v${availableUpdate.latestVersion}`
                  : "Обновления"}
              </span>
            </button>
          ) : (
            <a
              href="https://github.com/gandonio1234/akari"
              target="_blank"
              rel="noreferrer"
              className="mt-2 flex items-center justify-start gap-2 rounded-lg border border-line bg-canvas/60 px-2.5 py-2 text-xs font-medium text-muted transition-colors hover:border-accent/50 hover:text-ink"
            >
              <Globe size={15} className="shrink-0" />
              <span className="truncate">GitHub</span>
            </a>
          )}

          {isTauriApp ? (
            <button
              type="button"
              onClick={() => setOfflineMode((v) => !v)}
              className={`mt-2 flex items-center justify-start gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                offlineMode
                  ? "border-accent/60 bg-accent/15 text-accent"
                  : "border-line bg-canvas/60 text-muted hover:text-ink"
              }`}
            >
              {offlineMode ? (
                <WifiOff size={15} className="shrink-0" />
              ) : (
                <Wifi size={15} className="shrink-0 text-accent" />
              )}
              <span className="truncate">
                {offlineMode ? t.offlineMode : t.onlineMode}
              </span>
            </button>
          ) : (
            pwaInstallPrompt && (
              <button
                type="button"
                onClick={() => {
                  void pwaInstallPrompt.prompt().finally(() => setPwaInstallPrompt(null));
                }}
                className="mt-2 flex items-center justify-start gap-2 rounded-lg border border-line bg-canvas/60 px-2.5 py-2 text-xs font-medium text-ink transition-colors hover:border-accent/60"
              >
                <ArrowDownToLine size={15} className="shrink-0 text-accent" />
                <span className="truncate">Установить сайт</span>
              </button>
            )
          )}
        </nav>

        {/* Main Workspace */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Clean Top Bar (with Android safe-top inset & native desktop drag region) */}
          <header
            data-tauri-drag-region
            onMouseDown={handleWindowDragMouseDown}
            className="safe-top flex select-none items-center justify-between gap-2 border-b border-line bg-canvas/95 px-2.5 pb-2.5 sm:gap-3 sm:px-5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedAnime(null);
                  setActiveTab("home");
                }}
                aria-label="Akari Home"
                className="shrink-0 md:hidden"
              >
                <img src={brandIconSrc} alt="Akari" className="h-7 w-7 rounded-md" />
              </button>
              {selectedAnime === null && activeTab === "catalog" && (
                <button
                  type="button"
                  onClick={() => setFiltersOpen((v) => !v)}
                  aria-label={t.filters}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors sm:px-3 ${
                    filtersOpen
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-line bg-surface text-ink hover:border-accent/60"
                  }`}
                >
                  <SlidersHorizontal size={14} />
                  <span className="hidden sm:inline">{t.filters}</span>
                </button>
              )}

              {selectedAnime !== null || activeTab === "home" || activeTab === "catalog" ? (
                <SearchBar
                  value={filter.search ?? ""}
                  lang={lang}
                  includeAdult={filter.includeAdult}
                  offlineMode={offlineMode}
                  onChange={(next) => {
                    patchFilter({ search: next, page: 1 });
                    if (activeTab === "catalog" && selectedAnime !== null) {
                      setSelectedAnime(null);
                    }
                  }}
                  onSubmitQuery={(q) => {
                    patchFilter({ search: q, page: 1 });
                    setSelectedAnime(null);
                    setActiveTab("catalog");
                  }}
                  onSelectAnime={(id) => setSelectedAnime({ id })}
                  onOpenFrameSearch={() => setFrameSearchOpen(true)}
                />
              ) : (
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-bold tracking-tight text-ink sm:text-base">
                    {navItems.find((n) => n.id === activeTab)?.label ?? "Akari"}
                  </span>
                </div>
              )}
            </div>

            {/* Right Controls: Clean & spacious on mobile (Bell + Menu + Avatar), full controls on desktop */}
            <div ref={headerMenusRef} className="relative flex shrink-0 items-center gap-1.5 sm:gap-2">
              {/* Ongoing New Episode Bell */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setBellOpen((v) => !v);
                    setThemeMenuOpen(false);
                    setLangMenuOpen(false);
                    setMobileMenuOpen(false);
                  }}
                  title="Новые серии онгоингов"
                  aria-label="Уведомления о сериях"
                  className={`relative inline-flex items-center justify-center rounded-lg border p-1.5 transition-colors ${
                    trackedAlerts.length > 0
                      ? "border-accent/60 bg-accent/15 text-accent"
                      : "border-line bg-surface text-muted hover:border-accent/60 hover:text-ink"
                  }`}
                >
                  <Bell size={15} />
                  {trackedAlerts.length > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent px-1 text-[9px] font-bold tabular-nums text-accent-ink">
                      {trackedAlerts.length}
                    </span>
                  )}
                </button>

                {bellOpen && (
                  <div className="absolute right-0 top-full z-50 mt-1.5 w-72 rounded-xl border border-line bg-surface p-2.5 shadow-xl sm:w-80">
                    <div className="mb-2 flex items-center justify-between border-b border-line pb-2">
                      <span className="text-xs font-bold text-ink">Новые серии</span>
                      <button
                        type="button"
                        disabled={checkingBell || offlineMode}
                        onClick={() => void runCheckTrackedEpisodes()}
                        className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline disabled:opacity-40"
                      >
                        <RefreshCw size={11} className={checkingBell ? "animate-spin" : ""} />
                        <span>Проверить</span>
                      </button>
                    </div>
                    {trackedAlerts.length === 0 ? (
                      <p className="py-4 text-center text-[11px] text-muted">
                        Новых серий пока нет. Добавьте онгоинги в «Смотрю» и нажмите колокольчик на странице аниме.
                      </p>
                    ) : (
                      <div className="max-h-64 space-y-1.5 overflow-y-auto">
                        {trackedAlerts.map((al) => (
                          <button
                            key={al.anilistId}
                            type="button"
                            onClick={() => {
                              setBellOpen(false);
                              void markTrackedEpisodeSeen(
                                al.anilistId,
                                al.latestReleasedEpisode
                              )
                                .then(refreshLists)
                                .catch((e) => notify(String(e), "error"));
                              setTrackedAlerts((prev) =>
                                prev.filter((x) => x.anilistId !== al.anilistId)
                              );
                              setSelectedAnime({ id: al.anilistId, autoWatch: true });
                            }}
                            className="flex w-full items-center gap-2.5 rounded-lg border border-line bg-canvas/70 p-2 text-left transition-colors hover:border-accent"
                          >
                            {al.coverImage && (
                              <img
                                src={al.coverImage}
                                alt=""
                                className="h-11 w-8 shrink-0 rounded object-cover"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-semibold text-ink">
                                {al.titleRussian || al.titleRomaji}
                              </p>
                              <p className="text-[11px] text-accent">
                                Вышла серия {al.latestReleasedEpisode}
                              </p>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="mt-2 border-t border-line pt-2">
                      <p className="mb-1.5 px-2 text-[10px] font-medium text-muted">
                        Скорость (слабый ПК / телефон)
                      </p>
                      <div className="grid grid-cols-3 gap-1 px-1">
                        {(
                          [
                            { id: "auto", label: "Авто" },
                            { id: "lite", label: "Турбо" },
                            { id: "full", label: "Полный" },
                          ] as { id: PerfModeSetting; label: string }[]
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setPerfMode(opt.id)}
                            className={`rounded-md border py-1 text-[10px] font-semibold transition-colors ${
                              perfMode === opt.id
                                ? "border-accent bg-accent text-accent-ink"
                                : "border-line bg-canvas text-muted hover:text-ink"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Mobile Compact Overflow Menu (keeps mobile SearchBar wide and uncrushed!) */}
              <div className="relative md:hidden">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen((v) => !v);
                    setBellOpen(false);
                    setThemeMenuOpen(false);
                    setLangMenuOpen(false);
                  }}
                  aria-label="Меню и настройки"
                  className={`relative inline-flex items-center justify-center rounded-lg border p-1.5 transition-colors ${
                    mobileMenuOpen || availableUpdate
                      ? "border-accent/60 bg-accent/15 text-accent"
                      : "border-line bg-surface text-muted hover:text-ink"
                  }`}
                >
                  <MoreVertical size={15} />
                  {availableUpdate && (
                    <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent" />
                  )}
                </button>

                {mobileMenuOpen && (
                  <div className="absolute right-0 top-full z-50 mt-1.5 w-60 space-y-2 rounded-xl border border-line bg-surface p-2.5 shadow-xl">
                    <div className="space-y-1">
                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          setSelectedAnime(null);
                          setActiveTab("lists");
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium text-ink hover:bg-elevated"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Bookmark size={14} className="text-accent" />
                          <span>Мои списки</span>
                        </span>
                        {userLists.length > 0 && (
                          <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-accent">
                            {userLists.length}
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          setSelectedAnime(null);
                          setActiveTab("cinema");
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-ink hover:bg-elevated"
                      >
                        <Clapperboard size={14} className="text-accent" />
                        <span>{t.navCinema}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          setSelectedAnime(null);
                          setActiveTab("cartoons");
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-ink hover:bg-elevated"
                      >
                        <Sparkles size={14} className="text-accent" />
                        <span>{t.navCartoons}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          setSelectedAnime(null);
                          setActiveTab("schedule");
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-ink hover:bg-elevated"
                      >
                        <Calendar size={14} className="text-accent" />
                        <span>Расписание</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          setSelectedAnime(null);
                          setActiveTab("genres");
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-ink hover:bg-elevated"
                      >
                        <Crown size={14} className="text-accent" />
                        <span>{t.navTopGenres}</span>
                      </button>

                      {!isTauriApp && (
                        <button
                          type="button"
                          onClick={() => {
                            setMobileMenuOpen(false);
                            setWebDownloadOpen(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-accent hover:bg-elevated"
                        >
                          <ArrowDownToLine size={14} />
                          <span>Скачать лаунчер</span>
                        </button>
                      )}

                      {isTauriApp && (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          setUpdateOpen(true);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium text-ink hover:bg-elevated"
                      >
                        <span className="inline-flex items-center gap-2">
                          <ArrowDownToLine size={14} className="text-accent" />
                          <span>
                            {availableUpdate
                              ? `Обновить v${availableUpdate.latestVersion}`
                              : "Обновления"}
                          </span>
                        </span>
                      </button>
                      )}

                      {isStaff && (
                        <button
                          type="button"
                          onClick={() => {
                            setMobileMenuOpen(false);
                            setSelectedAnime(null);
                            setActiveTab("moderation");
                          }}
                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-accent hover:bg-elevated"
                        >
                          <Shield size={14} />
                          <span>Модерация</span>
                        </button>
                      )}
                    </div>

                    <div className="border-t border-line pt-2">
                      <p className="mb-1.5 px-1 text-[10px] font-medium text-muted">Тема</p>
                      <div className="grid grid-cols-3 gap-1">
                        {THEMES.map((th) => (
                          <button
                            key={th.id}
                            type="button"
                            onClick={() => setTheme(th.id)}
                            className={`flex items-center gap-1.5 rounded-md border px-1.5 py-1 text-[10px] ${
                              theme === th.id
                                ? "border-accent bg-accent/15 font-semibold text-accent"
                                : "border-line bg-canvas text-ink"
                            }`}
                          >
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: th.swatch }}
                            />
                            <span className="truncate">{th.name.split(" ")[0]}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    {isTauriApp && (
                    <div className="border-t border-line pt-2">
                      <p className="mb-1.5 px-1 text-[10px] font-medium text-muted">Иконка Akari</p>
                      <div className="grid grid-cols-6 gap-1">
                        {APP_ICONS.map((ic) => (
                          <button
                            key={ic.id}
                            type="button"
                            title={ic.label}
                            onClick={() => {
                              void handleSelectAppIcon(ic.id);
                              setMobileMenuOpen(false);
                            }}
                            className={`flex items-center justify-center rounded-md border p-1 ${
                              appIcon === ic.id
                                ? "border-accent bg-accent/15"
                                : "border-line bg-canvas"
                            }`}
                          >
                            <img src={ic.src} alt={ic.label} className="h-5 w-5 rounded object-cover" />
                          </button>
                        ))}
                        {customIcons.map((ci) => (
                          <button
                            key={ci.id}
                            type="button"
                            title={ci.label}
                            onClick={() => {
                              void handleSelectAppIcon(ci.id as AppIconId);
                              setMobileMenuOpen(false);
                            }}
                            className={`flex items-center justify-center rounded-md border p-1 ${
                              appIcon === ci.id
                                ? "border-accent bg-accent/15"
                                : "border-line bg-canvas"
                            }`}
                          >
                            <img src={ci.dataUrl} alt={ci.label} className="h-5 w-5 rounded object-cover" />
                          </button>
                        ))}
                      </div>
                    </div>
                    )}

                    <div className="border-t border-line pt-2">
                      <p className="mb-1.5 px-1 text-[10px] font-medium text-muted">Язык</p>
                      <div className="grid grid-cols-4 gap-1">
                        {LANGUAGES.map((l) => (
                          <button
                            key={l.code}
                            type="button"
                            onClick={() => setLang(l.code)}
                            className={`rounded-md border py-1 text-[10px] font-semibold ${
                              lang === l.code
                                ? "border-accent bg-accent text-accent-ink"
                                : "border-line bg-canvas text-muted"
                            }`}
                          >
                            {l.short}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="mt-2 border-t border-line pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !chibiHidden;
                          setChibiHidden(next);
                          saveChibiHidden(next);
                          setMobileMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-[11px] font-medium text-ink hover:bg-elevated"
                      >
                        <span>Чиби-помощник</span>
                        <span className={chibiHidden ? "text-muted" : "text-accent"}>
                          {chibiHidden ? "Скрыт" : "Показан"}
                        </span>
                      </button>
                    </div>
                    <div className="mt-2 border-t border-line pt-2">
                      <p className="mb-1.5 px-2 text-[10px] font-medium text-muted">
                        Скорость (слабый ПК / телефон)
                      </p>
                      <div className="grid grid-cols-3 gap-1 px-1">
                        {(
                          [
                            { id: "auto", label: "Авто" },
                            { id: "lite", label: "Турбо" },
                            { id: "full", label: "Полный" },
                          ] as { id: PerfModeSetting; label: string }[]
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setPerfMode(opt.id)}
                            className={`rounded-md border py-1 text-[10px] font-semibold transition-colors ${
                              perfMode === opt.id
                                ? "border-accent bg-accent text-accent-ink"
                                : "border-line bg-canvas text-muted hover:text-ink"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={refreshing || offlineMode}
                onClick={() => void handleManualRefresh()}
                title={t.refreshNow}
                className="hidden items-center justify-center rounded-lg border border-line bg-surface p-1.5 text-muted transition-colors hover:border-accent/60 hover:text-ink disabled:opacity-40 md:inline-flex"
              >
                <RefreshCw size={14} className={refreshing ? "animate-spin text-accent" : ""} />
              </button>

              {/* Desktop Theme selector */}
              <div className="relative hidden md:block">
                <button
                  type="button"
                  onClick={() => {
                    setThemeMenuOpen((v) => !v);
                    setLangMenuOpen(false);
                    setBellOpen(false);
                  }}
                  aria-label="Тема оформления"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent/60"
                >
                  <Palette size={14} className="text-accent" />
                  <span>{THEMES.find((th) => th.id === theme)?.name}</span>
                </button>

                {themeMenuOpen && (
                  <div className="absolute right-0 top-full z-50 mt-1.5 w-56 rounded-xl border border-line bg-surface p-2 shadow-xl">
                    <p className="mb-1 px-2 text-[10px] font-medium text-muted">Тема оформления</p>
                    {THEMES.map((th) => (
                      <button
                        key={th.id}
                        type="button"
                        onClick={() => {
                          setTheme(th.id);
                          setThemeMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                          theme === th.id
                            ? "bg-accent/15 font-semibold text-accent"
                            : "text-ink hover:bg-elevated"
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25"
                          style={{ backgroundColor: th.swatch }}
                        />
                        <span>{th.name}</span>
                      </button>
                    ))}
                    {isTauriApp && (
                    <div className="mt-2 border-t border-line pt-2">
                      <p className="mb-1.5 px-2 text-[10px] font-medium text-muted">
                        Иконка Akari ({APP_ICONS.length + customIcons.length})
                      </p>
                      <div className="grid grid-cols-6 gap-1 px-1">
                        {APP_ICONS.map((ic) => (
                          <button
                            key={ic.id}
                            type="button"
                            title={ic.label}
                            onClick={() => {
                              void handleSelectAppIcon(ic.id);
                              setThemeMenuOpen(false);
                            }}
                            className={`flex items-center justify-center rounded-md border p-1 transition-colors ${
                              appIcon === ic.id
                                ? "border-accent bg-accent/15"
                                : "border-line bg-canvas hover:border-accent/60"
                            }`}
                          >
                            <img src={ic.src} alt={ic.label} className="h-5 w-5 rounded object-cover" />
                          </button>
                        ))}
                        {customIcons.map((ci) => (
                          <button
                            key={ci.id}
                            type="button"
                            title={ci.label}
                            onClick={() => {
                              void handleSelectAppIcon(ci.id as AppIconId);
                              setThemeMenuOpen(false);
                            }}
                            className={`flex items-center justify-center rounded-md border p-1 transition-colors ${
                              appIcon === ci.id
                                ? "border-accent bg-accent/15"
                                : "border-line bg-canvas hover:border-accent/60"
                            }`}
                          >
                            <img src={ci.dataUrl} alt={ci.label} className="h-5 w-5 rounded object-cover" />
                          </button>
                        ))}
                      </div>
                    </div>
                    )}
                    <div className="mt-2 border-t border-line pt-2">
                      <p className="mb-1.5 px-2 text-[10px] font-medium text-muted">
                        Скорость (слабый ПК / телефон)
                      </p>
                      <div className="grid grid-cols-3 gap-1 px-1">
                        {(
                          [
                            { id: "auto", label: "Авто" },
                            { id: "lite", label: "Турбо" },
                            { id: "full", label: "Полный" },
                          ] as { id: PerfModeSetting; label: string }[]
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setPerfMode(opt.id)}
                            className={`rounded-md border py-1 text-[10px] font-semibold transition-colors ${
                              perfMode === opt.id
                                ? "border-accent bg-accent text-accent-ink"
                                : "border-line bg-canvas text-muted hover:text-ink"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="mt-2 border-t border-line pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !chibiHidden;
                          setChibiHidden(next);
                          saveChibiHidden(next);
                          setThemeMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-[11px] font-medium text-ink hover:bg-elevated"
                      >
                        <span>Чиби-помощник</span>
                        <span className={chibiHidden ? "text-muted" : "text-accent"}>
                          {chibiHidden ? "Скрыт" : "Показан"}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Desktop Language selector */}
              <div className="relative hidden md:block">
                <button
                  type="button"
                  onClick={() => {
                    setLangMenuOpen((v) => !v);
                    setThemeMenuOpen(false);
                    setBellOpen(false);
                  }}
                  aria-label="Язык"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent/60"
                >
                  <Globe size={14} className="text-accent" />
                  <span>{LANGUAGES.find((l) => l.code === lang)?.short}</span>
                </button>

                {langMenuOpen && (
                  <div className="absolute right-0 top-full z-50 mt-1.5 w-40 rounded-lg border border-line bg-surface p-1.5 shadow-md">
                    {LANGUAGES.map((l) => (
                      <button
                        key={l.code}
                        type="button"
                        onClick={() => {
                          setLang(l.code);
                          setLangMenuOpen(false);
                        }}
                        className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                          lang === l.code
                            ? "bg-accent/15 font-semibold text-accent"
                            : "text-ink hover:bg-elevated"
                        }`}
                      >
                        <span>{l.label}</span>
                        <span className="text-[11px] text-muted">{l.short}</span>
                      </button>
                    ))}
                    <div className="mt-2 border-t border-line pt-2">
                      <p className="mb-1.5 px-2 text-[10px] font-medium text-muted">
                        Скорость (слабый ПК / телефон)
                      </p>
                      <div className="grid grid-cols-3 gap-1 px-1">
                        {(
                          [
                            { id: "auto", label: "Авто" },
                            { id: "lite", label: "Турбо" },
                            { id: "full", label: "Полный" },
                          ] as { id: PerfModeSetting; label: string }[]
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setPerfMode(opt.id)}
                            className={`rounded-md border py-1 text-[10px] font-semibold transition-colors ${
                              perfMode === opt.id
                                ? "border-accent bg-accent text-accent-ink"
                                : "border-line bg-canvas text-muted hover:text-ink"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {userProfile ? (
                <div className="flex items-center gap-1.5">
                  {userProfile.customBadge && (
                    <span className="hidden rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 text-[10px] font-semibold text-accent lg:inline-flex">
                      {userProfile.customBadge}
                    </span>
                  )}
                  {currentStreak > 0 && (
                    <button
                      type="button"
                      onClick={() => setProfileOpen(true)}
                      title={`Серия дней: ${pluralDaysRu(currentStreak)} подряд · Открыть карточку итогов`}
                      className="hidden items-center gap-1 rounded-full border border-accent/40 bg-accent/10 px-2 py-0.5 text-[11px] font-bold tabular-nums text-accent transition-colors hover:bg-accent/20 sm:inline-flex"
                    >
                      <Flame size={12} />
                      <span>{currentStreak}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setProfileOpen(true)}
                    title={`${userProfile.displayName} (@${userProfile.username})`}
                    className="rounded-full transition-transform hover:scale-105"
                  >
                    <UserAvatar
                      avatarId={userProfile.avatarId}
                      avatarDataUrl={userProfile.avatarDataUrl}
                      avatarGifUrl={userProfile.avatarGifUrl}
                      decoration={userProfile.avatarDecoration}
                      displayName={userProfile.displayName}
                      size="sm"
                    />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-2.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                >
                  <LogIn size={13} />
                  <span>Войти</span>
                </button>
              )}

              {!isTauriApp && (
                <button
                  type="button"
                  onClick={() => setWebDownloadOpen(true)}
                  title="Скачать лаунчер (Android, Windows, Linux, iOS)"
                  className="hidden items-center gap-1.5 rounded-lg border border-accent/50 bg-accent/10 px-2.5 py-1.5 text-xs font-semibold text-accent transition-colors hover:bg-accent/20 sm:inline-flex lg:hidden"
                >
                  <ArrowDownToLine size={13} />
                  <span>Скачать</span>
                </button>
              )}

              {/* Desktop Window Controls (Minimize / Maximize / Close) */}
              {isTauriApp && !isMobileUa && (
                <div className="ml-1 hidden items-center gap-0.5 border-l border-line pl-1.5 md:flex">
                  <button
                    type="button"
                    onClick={() => void getCurrentWindow().minimize().catch(() => {})}
                    title="Свернуть окно"
                    aria-label="Свернуть"
                    className="rounded-md p-1.5 text-muted transition-colors hover:bg-elevated hover:text-ink"
                  >
                    <Minus size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void getCurrentWindow().toggleMaximize().catch(() => {})}
                    title="Развернуть / Восстановить"
                    aria-label="Развернуть"
                    className="rounded-md p-1.5 text-muted transition-colors hover:bg-elevated hover:text-ink"
                  >
                    <Square size={11} />
                  </button>
                  <button
                    type="button"
                    onClick={() => void getCurrentWindow().close().catch(() => {})}
                    title="Закрыть Akari"
                    aria-label="Закрыть"
                    className="rounded-md p-1.5 text-muted transition-colors hover:bg-rosewarn/20 hover:text-rosewarn"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
            </div>
          </header>

          {/* Auto-Updater Available Banner (native apps only) */}
          {isTauriApp && availableUpdate?.hasUpdate && !updateBannerDismissed && (
            <div className="flex items-center justify-between gap-2 border-b border-accent/40 bg-accent/15 px-3.5 py-2 text-xs text-ink sm:px-5">
              <div className="flex min-w-0 items-center gap-2">
                <ArrowDownToLine size={14} className="shrink-0 text-accent" />
                <span className="truncate font-semibold">
                  Вышла новая версия Akari v{availableUpdate.latestVersion}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setUpdateOpen(true)}
                  className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-bold text-accent-ink hover:bg-accent-strong"
                >
                  Обновить
                </button>
                <button
                  type="button"
                  onClick={() => setUpdateBannerDismissed(true)}
                  aria-label="Скрыть уведомление об обновлении"
                  className="text-muted hover:text-ink"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          {/* Live Room Invite Toast Banner (1-click join friend's room/stream!) */}
          {roomInvites.length > 0 && userProfile && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs text-ink sm:px-5">
              <div className="flex min-w-0 items-center gap-2">
                <UserAvatar avatarId={roomInvites[0].fromAvatarId} size="xs" />
                <span className="truncate">
                  <strong>{roomInvites[0].fromName}</strong> зовёт в{" "}
                  {roomInvites[0].kind === "stream" ? "стрим" : "комнату"} «
                  {roomInvites[0].roomTitle}»
                  {roomInvites[0].animeTitle ? ` (${roomInvites[0].animeTitle})` : ""}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const inv = roomInvites[0];
                    void dismissRoomInvite(userProfile.uid, inv.id).catch(
                      () => {}
                    );
                    setSelectedAnime(null);
                    setPendingJoinRoomId(inv.roomId);
                    setActiveTab("rooms");
                  }}
                  className="rounded-md bg-accent px-3 py-1 text-[11px] font-bold text-accent-ink hover:bg-accent-strong"
                >
                  Войти
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void dismissRoomInvite(
                      userProfile.uid,
                      roomInvites[0].id
                    ).catch(() => {})
                  }
                  aria-label="Отклонить приглашение"
                  className="text-muted hover:text-ink"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          {/* Maintenance Mode Banner (meta/config) */}
          {globalConfig?.maintenanceMode && (
            <div className="flex items-center gap-2 border-b border-rosewarn/40 bg-rosewarn/15 px-3.5 py-2 text-xs text-ink sm:px-5">
              <AlertCircle size={14} className="shrink-0 text-rosewarn" />
              <span className="truncate font-semibold">
                {globalConfig.maintenanceText ||
                  "Идут технические работы — некоторые источники могут отвечать медленнее."}
              </span>
            </div>
          )}

          {/* Creator Global Announcement Banner (styled by kind, persisted dismissal) */}
          {announcement?.active &&
            announcement.text &&
            dismissedAnnTs !== announcement.updatedAt && (
              <div
                className={`flex items-center justify-between gap-2 border-b px-3.5 py-2 text-xs text-ink sm:px-5 ${
                  announcement.kind === "update"
                    ? "border-accent/40 bg-accent/15"
                    : announcement.kind === "event"
                      ? "border-emerald-500/40 bg-emerald-500/10"
                      : "border-sky-400/35 bg-sky-500/10"
                }`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <Megaphone
                    size={14}
                    className={`shrink-0 ${
                      announcement.kind === "event"
                        ? "text-emerald-400"
                        : announcement.kind === "info"
                          ? "text-sky-400"
                          : "text-accent"
                    }`}
                  />
                  <span className="truncate font-medium">{announcement.text}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const ts = announcement.updatedAt || Date.now();
                    setDismissedAnnTs(ts);
                    localStorage.setItem(ANN_DISMISS_KEY, String(ts));
                  }}
                  aria-label="Скрыть объявление"
                  className="shrink-0 text-muted hover:text-ink"
                >
                  <X size={14} />
                </button>
              </div>
            )}

          {/* Route Body */}
          {selectedAnime !== null ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <AnimePage
                animeId={selectedAnime.id}
                lang={lang}
                includeAdult={filter.includeAdult}
                offlineMode={offlineMode}
                autoWatch={selectedAnime.autoWatch}
                profile={userProfile}
                listItem={
                  userLists.find((x) => x.anilistId === selectedAnime.id) ?? null
                }
                onUpsertListItem={handleUpsertListItem}
                onRemoveListItem={handleRemoveListItem}
                onRequestAuth={() => setAuthModalOpen(true)}
                onPresenceHint={handlePresenceHint}
                onStartWatchParty={(payload) => {
                  if (!userProfile) {
                    setAuthModalOpen(true);
                    notify("Войдите в аккаунт, чтобы создать комнату с другом.");
                    return;
                  }
                  setPendingPartyAnime(payload);
                  setSelectedAnime(null);
                  setActiveTab("rooms");
                }}
                onBack={() => setSelectedAnime(null)}
                onNavigateAnime={(nextId) => setSelectedAnime({ id: nextId })}
                onAddToQueue={(item) => {
                  setWatchQueue((prev) => [...prev, item]);
                  notify(
                    `${t.addToQueue}: ${item.anime.titleRussian || item.anime.titleRomaji} (${t.epShort} ${item.episode})`,
                    "info"
                  );
                }}
                onNotify={notify}
              />
            </Suspense>
          ) : activeTab === "schedule" ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <ScheduleView
                lang={lang}
                includeAdult={filter.includeAdult}
                offlineMode={offlineMode}
                userLists={userLists}
                onSelectAnime={(id) => setSelectedAnime({ id })}
              />
            </Suspense>
          ) : activeTab === "lists" ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <ListsView
                items={userLists}
                lang={lang}
                onSelectAnime={(id) => setSelectedAnime({ id })}
                onUpsertItem={handleUpsertListItem}
                onRemoveItem={handleRemoveListItem}
                onImported={async (importedItems) => {
                  refreshLists();
                  if (userProfile) {
                    const cloudSyncLimit = 80;
                    for (const it of importedItems.slice(0, cloudSyncLimit)) {
                      void pushUserListToCloud(userProfile.uid, it).catch(
                        () => {}
                      );
                    }
                    if (importedItems.length > cloudSyncLimit) {
                      notify(
                        `Локально сохранено ${importedItems.length} тайтлов, в облако синхронизированы первые ${cloudSyncLimit}.`
                      );
                    }
                  }
                }}
                onNotify={notify}
              />
            </Suspense>
          ) : activeTab === "home" || activeTab === "genres" ? (
            <HomeView
              showcase={showcase}
              loading={showcaseLoading}
              error={showcaseError}
              lang={lang}
              watchHistory={watchHistory}
              onlyGenreChampions={activeTab === "genres"}
              onSelectAnime={(id, autoWatch) =>
                setSelectedAnime({ id, autoWatch })
              }
              onOpenCatalogGenre={(genre) => {
                patchFilter({ genre, sort: "SCORE_DESC", page: 1 });
                setActiveTab("catalog");
              }}
              onOpenCatalog={(sort) => {
                patchFilter({
                  status: undefined,
                  sort: sort ?? "POPULARITY_DESC",
                  page: 1,
                });
                setActiveTab("catalog");
              }}
              onOpenOngoing={() => {
                setSelectedAnime(null);
                setActiveTab("schedule");
              }}
              onRemoveHistory={(id) => {
                const removed = watchHistory.find((h) => h.anilistId === id);
                void removeWatchProgress(id)
                  .then(() => {
                    refreshHistory();
                    if (removed) {
                      notify("Удалено из истории", "info", {
                        label: "Вернуть",
                        onUndo: () => {
                          void saveWatchProgress(removed)
                            .then(refreshHistory)
                            .catch(() => {});
                        },
                      });
                    }
                  })
                  .catch((e) => notify(String(e), "error"));
              }}
              onRetry={() => void loadShowcase(true, false)}
            />
          ) : activeTab === "rooms" ? (
            userProfile ? (
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center p-16 text-muted">
                    <Loader2 size={24} className="animate-spin text-accent" />
                  </div>
                }
              >
                <WatchTogetherView
                  profile={userProfile}
                  emailVerified={authEmailVerified}
                  friends={friends}
                  pendingJoinRoomId={pendingJoinRoomId}
                  onClearPendingJoin={() => setPendingJoinRoomId(null)}
                  onPresenceHint={handlePresenceHint}
                  initialRoomAnime={pendingPartyAnime}
                  onClearInitialAnime={() => setPendingPartyAnime(null)}
                  onNotify={notify}
                />
              </Suspense>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <Users size={36} className="text-accent" />
                <h2 className="text-lg font-bold text-ink">
                  Совместный просмотр и друзья
                </h2>
                <p className="max-w-sm text-xs text-muted">
                  Войдите в аккаунт Akari, чтобы создавать комнаты, стримы, добавлять друзей и
                  общаться голосом.
                </p>
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                >
                  <LogIn size={14} />
                  <span>Войти или зарегистрироваться</span>
                </button>
              </div>
            )
          ) : activeTab === "moderation" && isStaff && userProfile ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <ModerationView
                profile={userProfile}
                appVersion={appVersion}
                onNotify={notify}
              />
            </Suspense>
          ) : activeTab === "manga" ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <MangaView
                lang={lang}
                includeAdult={filter.includeAdult}
                offlineMode={offlineMode}
                profile={userProfile}
                onRequestAuth={() => setAuthModalOpen(true)}
                onOpenWebDownload={!isTauriApp ? () => setWebDownloadOpen(true) : undefined}
                onNotify={notify}
              />
            </Suspense>
          ) : activeTab === "cinema" || activeTab === "cartoons" ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <CinemaView
                key={activeTab}
                mode={activeTab === "cartoons" ? "cartoons" : "cinema"}
                lang={lang}
                offlineMode={offlineMode}
                profile={userProfile}
                onRequestAuth={() => setAuthModalOpen(true)}
                onNotify={notify}
              />
            </Suspense>
          ) : activeTab === "offline" && isTauriApp ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <OfflineQueueView
                lang={lang}
                watchQueue={watchQueue}
                onPlayQueueItem={(idx) => void playQueueAt(idx)}
                onRemoveQueueItem={(id) =>
                  setWatchQueue((prev) => prev.filter((x) => x.id !== id))
                }
                onClearQueue={() => setWatchQueue([])}
                onPlayLocalStream={(stream) => {
                  setQueuePlayIndex(null);
                  setStandaloneStream(stream);
                }}
                onNotify={notify}
              />
            </Suspense>
          ) : (
            /* Catalog View with responsive slide-over drawer on mobile & sidebar on desktop */
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              {filtersOpen && (
                <div className="fixed inset-0 z-40 flex bg-black/60 md:static md:z-auto md:bg-transparent">
                  <FilterPanel
                    filter={filter}
                    lang={lang}
                    onChange={(patch) => patchFilter(patch)}
                    onReset={() => setFilter(INITIAL_FILTER)}
                    onOpenSources={() => setSourcesOpen(true)}
                    onClearCache={handleClearCache}
                    onClose={() => setFiltersOpen(false)}
                  />
                  <div
                    className="flex-1 md:hidden"
                    onClick={() => setFiltersOpen(false)}
                  />
                </div>
              )}

              <main className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-5">
                {activeChips.length > 0 && (
                  <div className="mb-4 flex flex-wrap items-center gap-2">
                    {activeChips.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        onClick={chip.clear}
                        className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1 text-xs text-accent transition-colors hover:bg-accent/20"
                      >
                        <span>{chip.label}</span>
                        <X size={12} />
                      </button>
                    ))}
                  </div>
                )}

                {catalogError && (
                  <div className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-rosewarn/40 bg-surface p-4 text-xs">
                    <div className="flex items-center gap-2 text-ink">
                      <AlertCircle size={16} className="shrink-0 text-rosewarn" />
                      <span>{catalogError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadCatalog()}
                      className="rounded border border-line bg-elevated px-3 py-1 text-ink hover:border-accent"
                    >
                      {t.retry}
                    </button>
                  </div>
                )}

                {catalogLoading ? (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                    {Array.from({ length: 12 }).map((_, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-line/60 bg-surface"
                      >
                        <div className="aspect-[2/3] animate-pulse rounded-t-[7px] bg-elevated" />
                        <div className="space-y-2 p-3">
                          <div className="h-4 w-4/5 animate-pulse rounded bg-elevated" />
                          <div className="h-3 w-3/5 animate-pulse rounded bg-elevated" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : catalog && catalog.items.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-line py-20 text-center">
                    <p className="text-sm font-medium text-ink">{t.noResults}</p>
                    <button
                      type="button"
                      onClick={() => setFilter(INITIAL_FILTER)}
                      className="mt-3 rounded-md bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                    >
                      {t.reset}
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                      {catalog?.items.map((anime, index) => (
                        <AnimeCard
                          key={anime.id}
                          anime={anime}
                          lang={lang}
                          rankBadge={
                            filter.sort === "SCORE_DESC" && filter.page === 1 && index < 3
                              ? index + 1
                              : undefined
                          }
                          onSelect={(id) => setSelectedAnime({ id })}
                        />
                      ))}
                    </div>

                    {catalog && (catalog.currentPage > 1 || catalog.hasNextPage) && (
                      <nav
                        aria-label="Pagination"
                        className="mt-8 flex items-center justify-center gap-3 pb-4"
                      >
                        <button
                          type="button"
                          disabled={catalog.currentPage <= 1}
                          onClick={() =>
                            patchFilter({ page: Math.max(1, filter.page - 1) })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink transition-colors hover:border-accent disabled:opacity-40"
                        >
                          <ChevronLeft size={14} />
                          <span>{t.prevPage}</span>
                        </button>
                        <span className="text-xs tabular-nums text-muted">
                          {t.page} {catalog.currentPage}
                        </span>
                        <button
                          type="button"
                          disabled={!catalog.hasNextPage}
                          onClick={() => patchFilter({ page: filter.page + 1 })}
                          className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink transition-colors hover:border-accent disabled:opacity-40"
                        >
                          <span>{t.nextPage}</span>
                          <ChevronRight size={14} />
                        </button>
                      </nav>
                    )}
                  </>
                )}
              </main>
            </div>
          )}
        </div>

        {/* Mobile Bottom Thumb Navigation Bar (Android & compact phones) */}
        <nav
          aria-label="Mobile navigation"
          className="safe-bottom flex shrink-0 items-center justify-around border-t border-line bg-surface px-1 pt-1.5 md:hidden"
        >
          {(
            [
              { id: "home", label: t.navHome, icon: Home },
              { id: "catalog", label: t.navCatalog, icon: Compass },
              { id: "rooms", label: "Вместе", icon: Users },
              { id: "manga", label: t.navManga, icon: BookOpen },
              isTauriApp
                ? { id: "offline", label: "Офлайн", icon: HardDrive }
                : { id: "cinema", label: "Кино", icon: Clapperboard },
            ] as { id: NavTab; label: string; icon: typeof Home }[]
          ).map((item) => {
            const Icon = item.icon;
            const active = selectedAnime === null && activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSelectedAnime(null);
                  setActiveTab(item.id);
                }}
                className={`flex min-w-[58px] flex-col items-center gap-0.5 rounded-lg px-2 py-1 text-[10px] font-medium transition-colors ${
                  active ? "text-accent" : "text-muted"
                }`}
              >
                <Icon size={19} />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Standalone Cinema Player Overlay for Watch Queue / Offline Local Files */}
        {standaloneStream && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-6">
            <div className="w-full max-w-5xl">
              <Suspense
                fallback={
                  <div className="flex aspect-video w-full items-center justify-center rounded-xl border border-line bg-canvas text-muted">
                    <Loader2 size={28} className="animate-spin text-accent" />
                  </div>
                }
              >
                <CinemaPlayer
                  stream={standaloneStream}
                  lang={lang}
                  hasNextEpisode={
                    queuePlayIndex !== null &&
                    queuePlayIndex + 1 < watchQueue.length
                  }
                  onPlayNext={() => {
                    if (queuePlayIndex !== null) {
                      void playQueueAt(queuePlayIndex + 1);
                    }
                  }}
                  onClose={() => {
                    setStandaloneStream(null);
                    setQueuePlayIndex(null);
                  }}
                />
              </Suspense>
            </div>
          </div>
        )}

        {profileOpen && userProfile && (
          <Suspense fallback={null}>
            <ProfileModal
              profile={userProfile}
              userEmail={authUserEmail}
              emailVerified={authEmailVerified}
              appVersion={appVersion}
              appIcon={appIcon}
              customIcons={customIcons}
              watchHistory={watchHistory}
              userLists={userLists}
              onSelectAppIcon={(id) => void handleSelectAppIcon(id)}
              onUploadCustomIcon={handleUploadCustomIcon}
              onDeleteCustomIcon={handleDeleteCustomIcon}
              onOpenDiscordStudio={() => setDiscordOpen(true)}
              onClose={() => setProfileOpen(false)}
              onUpdated={setUserProfile}
              onEmailVerified={(v) => setAuthEmailVerified(v)}
              onNotify={notify}
            />
          </Suspense>
        )}

        {frameSearchOpen && (
          <Suspense fallback={null}>
            <FrameSearchModal
              includeAdult={filter.includeAdult}
              onSelectAnime={(id, autoWatch) => {
                setSelectedAnime({ id, autoWatch });
                setFrameSearchOpen(false);
              }}
              onClose={() => setFrameSearchOpen(false)}
            />
          </Suspense>
        )}

        {isTauriApp && discordOpen && (
          <Suspense fallback={null}>
            <DiscordRpcModal
              isCreator={userProfile?.role === "creator"}
              appVersion={appVersion}
              onClose={() => setDiscordOpen(false)}
              onConfigSaved={(cfg) => setDiscordConfig(cfg)}
              onNotify={notify}
            />
          </Suspense>
        )}

        {authModalOpen && !userProfile && (
          <div className="fixed inset-0 z-50 overflow-y-auto bg-canvas/95">
            <Suspense fallback={null}>
              <AuthGateScreen
                appVersion={appVersion}
                onClose={() => setAuthModalOpen(false)}
                onAuthenticated={(prof) => {
                  setUserProfile(prof);
                  setAuthModalOpen(false);
                  setGuestMode(false);
                  localStorage.removeItem("akari_guest_mode");
                }}
              />
            </Suspense>
          </div>
        )}

        <WebDownloadModal
          open={webDownloadOpen}
          onClose={() => setWebDownloadOpen(false)}
          onNotify={notify}
        />

        {isTauriApp && updateOpen && (
          <Suspense fallback={null}>
            <UpdateModal
              initialInfo={availableUpdate}
              appVersion={appVersion}
              onClose={() => setUpdateOpen(false)}
              onUpdateFound={setAvailableUpdate}
              onNotify={notify}
              onHistoryRestored={() => {
                refreshHistory();
                refreshLists();
                const nextTheme = localStorage.getItem("akari_theme") as ThemeId | null;
                const resolvedTheme =
                  nextTheme && THEMES.some((th) => th.id === nextTheme)
                    ? nextTheme
                    : theme;
                if (nextTheme && THEMES.some((th) => th.id === nextTheme)) {
                  setTheme(nextTheme);
                }
                const nextLang = localStorage.getItem("akari_lang") as LangCode | null;
                const resolvedLang =
                  nextLang && LANGUAGES.some((l) => l.code === nextLang)
                    ? nextLang
                    : lang;
                if (nextLang && LANGUAGES.some((l) => l.code === nextLang)) {
                  setLang(nextLang);
                }
                const rawQueue = localStorage.getItem("akari_watch_queue");
                if (rawQueue) {
                  try {
                    const parsed = JSON.parse(rawQueue);
                    if (Array.isArray(parsed)) setWatchQueue(parsed);
                  } catch {
                    // ignore malformed backup queue
                  }
                }
                if (userProfile) {
                  void saveCloudPreferences(userProfile.uid, {
                    theme: resolvedTheme,
                    lang: resolvedLang,
                    autoSkip: localStorage.getItem("akari_auto_skip") === "1",
                    favorites: [],
                    updatedAt: Date.now(),
                  });
                }
              }}
            />
          </Suspense>
        )}

        {isTauriApp && sourcesOpen && (
          <Suspense fallback={null}>
            <SourcesModal
              onClose={() => setSourcesOpen(false)}
              onSaved={(msg) => notify(msg, "info")}
            />
          </Suspense>
        )}

        {!chibiHidden && activeTab !== "rooms" && activeTab !== "moderation" && (
          <Suspense fallback={null}>
            <ChibiCompanion
              lang={lang}
              includeAdult={Boolean(filter.includeAdult)}
              onHide={() => {
                setChibiHidden(true);
                saveChibiHidden(true);
              }}
              onOpenAnime={(animeId) => setSelectedAnime({ id: animeId })}
              onOpenSection={(section) => {
                setSelectedAnime(null);
                setActiveTab(section);
              }}
              onNotify={notify}
            />
          </Suspense>
        )}

        {toast && (
          <div
            role="status"
            className={`fixed bottom-16 left-3 right-3 z-50 flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs shadow-md sm:bottom-5 sm:left-auto sm:right-5 sm:max-w-md sm:px-4 sm:py-3 ${
              toast.kind === "error"
                ? "border-rosewarn bg-surface text-ink"
                : "border-accent/60 bg-surface text-ink"
            }`}
          >
            {toast.kind === "error" ? (
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-rosewarn" />
            ) : (
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-accent" />
            )}
            <span className="flex-1 leading-relaxed">{toast.message}</span>
            {toast.undoLabel && toast.onUndo && (
              <button
                type="button"
                onClick={() => {
                  toast.onUndo?.();
                  setToast(null);
                }}
                className="shrink-0 rounded border border-accent/40 bg-accent/15 px-2 py-0.5 font-semibold text-accent hover:bg-accent/25"
              >
                {toast.undoLabel}
              </button>
            )}
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="Close"
              className="text-muted hover:text-ink"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    </MotionConfig>
  );
}

export default App;
