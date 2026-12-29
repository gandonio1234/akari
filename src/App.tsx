import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { MotionConfig } from "framer-motion";
import {
  AlertCircle,
  ArrowDownToLine,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Compass,
  Crown,
  Globe,
  HardDrive,
  Home,
  Loader2,
  LogOut,
  Megaphone,
  Palette,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Users,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import {
  checkForUpdate,
  clearApiCache,
  fetchCatalog,
  fetchHomeShowcase,
  getAppVersion,
  launchEpisodePlayer,
  loadWatchProgress,
  removeWatchProgress,
  saveWatchProgress,
  toggleWindowFullscreen,
} from "./api/tauri";
import { UserAvatar } from "./cloud/avatars";
import {
  ensureUserProfile,
  loadCloudPreferences,
  logoutCloud,
  mergeProgressWithCloud,
  saveCloudPreferences,
  subscribeAnnouncement,
  subscribeAuth,
  subscribeCloudProgress,
  touchUserSession,
} from "./cloud/cloudService";
import type { AkariAnnouncement, AkariUserProfile } from "./cloud/types";
import { AnimeCard } from "./components/AnimeCard";
import { AnimePage } from "./components/AnimePage";
import { AuthGateScreen } from "./components/AuthGateScreen";
import { FilterPanel } from "./components/FilterPanel";
import { HomeView } from "./components/HomeView";
import { OfflineQueueView } from "./components/OfflineQueueView";
import { ProfileModal } from "./components/ProfileModal";
import { SearchBar } from "./components/SearchBar";
import { SourcesModal } from "./components/SourcesModal";
import { UpdateModal } from "./components/UpdateModal";
import { useDebounce } from "./hooks/useDebounce";
import {
  DICTIONARIES,
  LANGUAGES,
  THEMES,
  type LangCode,
  type ThemeId,
} from "./i18n/translations";
import type {
  CatalogFilter,
  CatalogResponse,
  HomeShowcase,
  StreamResult,
  UpdateInfo,
  WatchProgress,
  WatchQueueItem,
} from "./types/anime";

const CinemaPlayer = lazy(() =>
  import("./components/CinemaPlayer").then((m) => ({ default: m.CinemaPlayer }))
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

type NavTab =
  | "home"
  | "catalog"
  | "rooms"
  | "manga"
  | "cinema"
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
}

export function App() {
  const [theme, setTheme] = useState<ThemeId>(
    () => (localStorage.getItem("akari_theme") as ThemeId) || "akari"
  );
  const [lang, setLang] = useState<LangCode>(
    () => (localStorage.getItem("akari_lang") as LangCode) || "ru"
  );
  const [offlineMode, setOfflineMode] = useState<boolean>(
    () => localStorage.getItem("akari_offline") === "1"
  );
  const [activeTab, setActiveTab] = useState<NavTab>("home");
  const [filtersOpen, setFiltersOpen] = useState<boolean>(
    () => typeof window === "undefined" || window.innerWidth >= 900
  );
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [langMenuOpen, setLangMenuOpen] = useState(false);

  const [filter, setFilter] = useState<CatalogFilter>(INITIAL_FILTER);
  const [showcase, setShowcase] = useState<HomeShowcase | null>(null);
  const [showcaseLoading, setShowcaseLoading] = useState<boolean>(true);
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
  } | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState<boolean>(false);
  const [updateOpen, setUpdateOpen] = useState<boolean>(false);
  const [profileOpen, setProfileOpen] = useState<boolean>(false);
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  // Cloud Auth, Profile, Sync & Announcement
  const [appVersion, setAppVersion] = useState<string>("5.1.1");
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authUserEmail, setAuthUserEmail] = useState<string | null>(null);
  const [authEmailVerified, setAuthEmailVerified] = useState<boolean>(false);
  const [userProfile, setUserProfile] = useState<AkariUserProfile | null>(null);
  const [announcement, setAnnouncement] = useState<AkariAnnouncement | null>(null);
  const [annDismissed, setAnnDismissed] = useState<boolean>(false);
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
  const debouncedSearch = useDebounce(filter.search ?? "", 300);
  const t = DICTIONARIES[lang];

  // Apply theme CSS token set immediately
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("akari_theme", theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem("akari_lang", lang);
  }, [lang]);

  useEffect(() => {
    localStorage.setItem("akari_offline", offlineMode ? "1" : "0");
  }, [offlineMode]);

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
      }
    }
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  const notify = useCallback(
    (message: string, kind: "info" | "error" = "info") => {
      setToast({ message, kind });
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

  useEffect(() => {
    void getAppVersion().then(setAppVersion).catch(() => {});
  }, []);

  // Global F11 native OS fullscreen toggle for desktop (Windows & Linux)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "F11") {
        e.preventDefault();
        void toggleWindowFullscreen().catch(() => {});
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Subscribe Firebase Auth & live profile; merge local SQLite progress <-> cloud on sign-in!
  useEffect(() => {
    let progressUnsub: (() => void) | null = null;
    let annUnsub: (() => void) | null = null;
    const unsub = subscribeAuth((user, profile) => {
      setAuthReady(true);
      setAuthUserEmail(user?.email ?? null);
      setAuthEmailVerified(Boolean(user?.emailVerified));
      if (progressUnsub) {
        progressUnsub();
        progressUnsub = null;
      }
      if (annUnsub) {
        annUnsub();
        annUnsub = null;
      }
      if (user && profile) {
        setUserProfile(profile);
        void touchUserSession(user, profile, appVersion);
        void loadWatchProgress()
          .then((localItems) =>
            mergeProgressWithCloud(user.uid, localItems, saveWatchProgress)
          )
          .then(setWatchHistory)
          .catch(() => {});
        void loadCloudPreferences(user.uid).then((prefs) => {
          if (prefs?.theme) setTheme(prefs.theme as ThemeId);
          if (prefs?.lang) setLang(prefs.lang as LangCode);
        });
        progressUnsub = subscribeCloudProgress(user.uid, (cloudItems) => {
          if (cloudItems.length > 0) {
            setWatchHistory(cloudItems);
          }
        });
        annUnsub = subscribeAnnouncement((a) => {
          setAnnouncement(a);
          setAnnDismissed(false);
        });
      } else if (user && !profile) {
        void ensureUserProfile(user, appVersion)
          .then(setUserProfile)
          .catch(() => {});
      } else {
        setUserProfile(null);
      }
    });
    return () => {
      unsub();
      if (progressUnsub) progressUnsub();
      if (annUnsub) annUnsub();
    };
  }, [appVersion]);

  // Sync theme & language changes up to cloud
  useEffect(() => {
    if (!userProfile) return;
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

  const loadShowcase = useCallback(
    async (forceRefresh = false, silent = false) => {
      if (!silent) setShowcaseLoading(true);
      setShowcaseError(null);
      try {
        const data = await fetchHomeShowcase(
          filter.includeAdult,
          offlineMode,
          forceRefresh
        );
        setShowcase(data);
      } catch (e) {
        if (!silent) setShowcaseError(String(e));
      } finally {
        if (!silent) setShowcaseLoading(false);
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
      void loadShowcase(true, true);
    }, 15 * 60 * 1000);
    return () => window.clearInterval(id);
  }, [loadShowcase, offlineMode]);

  // Silent background update check once after launch (never blocks UI or errors out)
  useEffect(() => {
    if (offlineMode) return;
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
  }, [offlineMode]);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const data = await fetchCatalog({
        ...filter,
        offlineMode,
        search: debouncedSearch.trim() || undefined,
      });
      setCatalog(data);
    } catch (e) {
      setCatalogError(String(e));
    } finally {
      setCatalogLoading(false);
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
      if (profileOpen) {
        setProfileOpen(false);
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
      if (themeMenuOpen || langMenuOpen) {
        setThemeMenuOpen(false);
        setLangMenuOpen(false);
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
    profileOpen,
    updateOpen,
    sourcesOpen,
    themeMenuOpen,
    langMenuOpen,
    filtersOpen,
    selectedAnime,
    activeTab,
  ]);

  // Active filter chips in Catalog view
  const activeChips: { label: string; clear: () => void }[] = [];
  if (filter.genre) {
    activeChips.push({
      label: `${t.genre}: ${t.genres[filter.genre] ?? filter.genre}`,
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
      label: "18+ / Ecchi",
      clear: () =>
        patchFilter({
          includeAdult: false,
          genre: filter.genre === "Ecchi" ? undefined : filter.genre,
          page: 1,
        }),
    });
  }

  const isStaff =
    userProfile?.role === "creator" || userProfile?.role === "moderator";

  const navItems: { id: NavTab; label: string; icon: typeof Home; badge?: number }[] = [
    { id: "home", label: t.navHome, icon: Home },
    { id: "catalog", label: t.navCatalog, icon: Compass },
    { id: "rooms", label: "Вместе", icon: Users },
    { id: "manga", label: t.navManga, icon: BookOpen },
    { id: "cinema", label: t.navCinema, icon: Clapperboard },
    { id: "genres", label: t.navTopGenres, icon: Crown },
    {
      id: "offline",
      label: t.navOffline,
      icon: HardDrive,
      badge: watchQueue.length > 0 ? watchQueue.length : undefined,
    },
    ...(isStaff ? [{ id: "moderation" as NavTab, label: "Модерация", icon: Shield }] : []),
  ];

  if (!authReady) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-canvas text-ink">
        <Loader2 size={28} className="animate-spin text-accent" />
      </div>
    );
  }

  if (!userProfile) {
    return (
      <MotionConfig reducedMotion="user">
        <AuthGateScreen
          appVersion={appVersion}
          onAuthenticated={(prof) => setUserProfile(prof)}
        />
      </MotionConfig>
    );
  }

  if (userProfile.banned) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-canvas p-6 text-center text-ink">
        <AlertCircle size={36} className="text-rosewarn" />
        <h1 className="text-xl font-bold">Аккаунт заблокирован</h1>
        <p className="max-w-sm text-xs text-muted">
          Доступ к Akari для @{userProfile.username} ограничен модератором.
        </p>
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
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink md:flex-row">
        {/* Desktop & Tablet Left Navigation Rail (hidden on phones — phones use bottom thumb nav!) */}
        <nav
          aria-label="Primary navigation"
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
            <img src="/akari-icon.svg" alt="Akari" className="h-8 w-8 shrink-0" />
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

          {/* Bottom Update + Online/Offline switch */}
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
        </nav>

        {/* Main Workspace */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Clean Top Bar (with Android safe-top inset) */}
          <header className="safe-top flex items-center justify-between gap-2 border-b border-line bg-canvas/95 px-3 pb-2.5 sm:gap-3 sm:px-5">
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
                <img src="/akari-icon.svg" alt="Akari" className="h-7 w-7" />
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

              {selectedAnime === null &&
              (activeTab === "manga" ||
                activeTab === "cinema" ||
                activeTab === "offline") ? (
                <>
                  <span className="truncate text-sm font-semibold tracking-tight text-ink md:hidden">
                    Akari ·{" "}
                    {activeTab === "manga"
                      ? t.navManga
                      : activeTab === "cinema"
                      ? t.navCinema
                      : t.navOffline}
                  </span>
                  <div className="hidden min-w-0 flex-1 md:block">
                    <SearchBar
                      value={filter.search ?? ""}
                      lang={lang}
                      includeAdult={filter.includeAdult}
                      offlineMode={offlineMode}
                      onChange={(next) => {
                        patchFilter({ search: next, page: 1 });
                        if (next.trim().length > 0) {
                          setSelectedAnime(null);
                          setActiveTab("catalog");
                        }
                      }}
                      onSelectAnime={(id) => setSelectedAnime({ id })}
                    />
                  </div>
                </>
              ) : (
                <SearchBar
                  value={filter.search ?? ""}
                  lang={lang}
                  includeAdult={filter.includeAdult}
                  offlineMode={offlineMode}
                  onChange={(next) => {
                    patchFilter({ search: next, page: 1 });
                    if (next.trim().length > 0) {
                      setSelectedAnime(null);
                      setActiveTab("catalog");
                    }
                  }}
                  onSelectAnime={(id) => setSelectedAnime({ id })}
                />
              )}
            </div>

            {/* Right Controls: Admin (staff) + Update + Refresh + Theme + Lang + Profile Avatar */}
            <div ref={headerMenusRef} className="relative flex shrink-0 items-center gap-1.5 sm:gap-2">
              {isStaff && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedAnime(null);
                    setActiveTab("moderation");
                  }}
                  title="Панель модерации"
                  className={`inline-flex items-center justify-center rounded-lg border p-1.5 transition-colors md:hidden ${
                    activeTab === "moderation"
                      ? "border-accent bg-accent/20 text-accent"
                      : "border-line bg-surface text-accent hover:border-accent"
                  }`}
                >
                  <Shield size={14} />
                </button>
              )}
              <button
                type="button"
                onClick={() => setUpdateOpen(true)}
                title={
                  availableUpdate
                    ? `Доступна версия v${availableUpdate.latestVersion}`
                    : "Проверить обновления и резервная копия"
                }
                aria-label="Обновления"
                className={`relative inline-flex items-center justify-center rounded-lg border p-1.5 transition-colors md:hidden ${
                  availableUpdate
                    ? "border-accent bg-accent/20 text-accent"
                    : "border-line bg-surface text-muted hover:border-accent/60 hover:text-ink"
                }`}
              >
                <ArrowDownToLine size={14} />
                {availableUpdate && (
                  <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent" />
                )}
              </button>

              <button
                type="button"
                disabled={refreshing || offlineMode}
                onClick={() => void handleManualRefresh()}
                title={t.refreshNow}
                className="hidden items-center justify-center rounded-lg border border-line bg-surface p-1.5 text-muted transition-colors hover:border-accent/60 hover:text-ink disabled:opacity-40 sm:inline-flex"
              >
                <RefreshCw size={14} className={refreshing ? "animate-spin text-accent" : ""} />
              </button>

              {/* Theme selector */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setThemeMenuOpen((v) => !v);
                    setLangMenuOpen(false);
                  }}
                  aria-label="Тема оформления"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface p-1.5 text-xs font-medium text-ink transition-colors hover:border-accent/60 sm:px-2.5"
                >
                  <Palette size={14} className="text-accent" />
                  <span className="hidden md:inline">
                    {THEMES.find((th) => th.id === theme)?.name}
                  </span>
                </button>

                {themeMenuOpen && (
                  <div className="absolute right-0 top-full z-50 mt-1.5 w-48 rounded-lg border border-line bg-surface p-1.5 shadow-md">
                    {THEMES.map((th) => (
                      <button
                        key={th.id}
                        type="button"
                        onClick={() => {
                          setTheme(th.id);
                          setThemeMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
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
                  </div>
                )}
              </div>

              {/* Language selector */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setLangMenuOpen((v) => !v);
                    setThemeMenuOpen(false);
                  }}
                  aria-label="Язык"
                  className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface p-1.5 text-xs font-medium text-ink transition-colors hover:border-accent/60 sm:gap-1.5 sm:px-2.5"
                >
                  <Globe size={14} className="text-accent" />
                  <span className="hidden sm:inline">{LANGUAGES.find((l) => l.code === lang)?.short}</span>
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
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setProfileOpen(true)}
                title={`${userProfile.displayName} (@${userProfile.username})`}
                className="rounded-full transition-transform hover:scale-105"
              >
                <UserAvatar
                  avatarId={userProfile.avatarId}
                  avatarDataUrl={userProfile.avatarDataUrl}
                  displayName={userProfile.displayName}
                  size="sm"
                />
              </button>
            </div>
          </header>

          {/* Creator Global Announcement Banner */}
          {announcement?.active && announcement.text && !annDismissed && (
            <div className="flex items-center justify-between gap-2 border-b border-accent/30 bg-accent/10 px-3.5 py-2 text-xs text-ink sm:px-5">
              <div className="flex min-w-0 items-center gap-2">
                <Megaphone size={14} className="shrink-0 text-accent" />
                <span className="truncate font-medium">{announcement.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setAnnDismissed(true)}
                aria-label="Скрыть объявление"
                className="shrink-0 text-muted hover:text-ink"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Route Body */}
          {selectedAnime !== null ? (
            <AnimePage
              animeId={selectedAnime.id}
              lang={lang}
              includeAdult={filter.includeAdult}
              offlineMode={offlineMode}
              autoWatch={selectedAnime.autoWatch}
              profile={userProfile}
              onStartWatchParty={(payload) => {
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
                patchFilter({
                  status: "RELEASING",
                  sort: "TRENDING_DESC",
                  page: 1,
                });
                setActiveTab("catalog");
              }}
              onRemoveHistory={(id) => {
                void removeWatchProgress(id).then(refreshHistory);
              }}
              onRetry={() => void loadShowcase(true, false)}
            />
          ) : activeTab === "rooms" ? (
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
                initialRoomAnime={pendingPartyAnime}
                onClearInitialAnime={() => setPendingPartyAnime(null)}
                onNotify={notify}
              />
            </Suspense>
          ) : activeTab === "moderation" && isStaff ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <ModerationView profile={userProfile} onNotify={notify} />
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
                onNotify={notify}
              />
            </Suspense>
          ) : activeTab === "cinema" ? (
            <Suspense
              fallback={
                <div className="flex flex-1 items-center justify-center p-16 text-muted">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
              <CinemaView
                lang={lang}
                offlineMode={offlineMode}
                profile={userProfile}
                onNotify={notify}
              />
            </Suspense>
          ) : activeTab === "offline" ? (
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
              { id: "offline", label: "Офлайн", icon: HardDrive },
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
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/88 p-6">
            <div className="w-full max-w-5xl">
              <Suspense fallback={null}>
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
          <ProfileModal
            profile={userProfile}
            userEmail={authUserEmail}
            emailVerified={authEmailVerified}
            appVersion={appVersion}
            onClose={() => setProfileOpen(false)}
            onUpdated={setUserProfile}
            onNotify={notify}
          />
        )}

        {updateOpen && (
          <UpdateModal
            initialInfo={availableUpdate}
            onClose={() => setUpdateOpen(false)}
            onUpdateFound={setAvailableUpdate}
            onNotify={notify}
            onHistoryRestored={refreshHistory}
          />
        )}

        {sourcesOpen && (
          <SourcesModal
            onClose={() => setSourcesOpen(false)}
            onSaved={(msg) => notify(msg, "info")}
          />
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
