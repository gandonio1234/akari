import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertCircle,
  ArrowLeft,
  Bell,
  BellOff,
  Bookmark,
  Check,
  ChevronDown,
  Download,
  Heart,
  Layers,
  ListPlus,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Share2,
  Square,
  Star,
  Tv,
  Users,
} from "lucide-react";
import { isWebRuntime } from "../utils/runtime";
import {
  enqueueDownload,
  fetchAnimeDetail,
  fetchSeasonCharacters,
  fetchVoiceovers,
  launchEpisodePlayer,
  loadAnimeEpisodesProgress,
  saveWatchProgress,
  sendMpvCommand,
} from "../api/tauri";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import { pushWatchProgressToCloud } from "../cloud/cloudService";
import type { AkariUserProfile } from "../cloud/types";
import { recordWatchActivity } from "../utils/watchStreak";
import {
  formatCountdown,
  formatTimecode,
  pickDisplayTitle,
  pickSubTitle,
  type AnimeDetail,
  type CharacterSummary,
  type EpisodeProgress,
  type PlayerKind,
  type StreamResult,
  type UserListItem,
  type UserListStatus,
  type VoiceoverInfo,
  type WatchQueueItem,
} from "../types/anime";
import { ReviewsSection } from "./ReviewsSection";
import { StarRating } from "./StarRating";

const CinemaPlayer = lazy(() =>
  import("./CinemaPlayer").then((m) => ({ default: m.CinemaPlayer }))
);

interface AnimePageProps {
  animeId: number;
  lang: LangCode;
  includeAdult: boolean;
  offlineMode: boolean;
  autoWatch?: boolean;
  profile?: AkariUserProfile | null;
  listItem?: UserListItem | null;
  onUpsertListItem?: (item: UserListItem) => Promise<void>;
  onRemoveListItem?: (anilistId: number) => Promise<void>;
  onRequestAuth?: () => void;
  onPresenceHint?: (hint: {
    details: string;
    state?: string;
    largeImage?: string | null;
    activityType?: number;
  }) => void;
  onStartWatchParty?: (payload: {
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
  }) => void;
  onBack: () => void;
  onNavigateAnime: (nextId: number) => void;
  onAddToQueue: (item: WatchQueueItem) => void;
  onNotify: (message: string, kind?: "info" | "error") => void;
}

function stripSpoilersSafe(text: string): string {
  return text
    .replace(/<~spoiler~>[\s\S]*?<\/~spoiler~>/gi, "")
    .replace(/~![\s\S]*?!~/g, "")
    .trim();
}

const FAV_STUDIOS_KEY = "akari_favorite_studios";

function normalizeStudioKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\[ua[^\]]*\]/g, "")
    .replace(/\(резерв[^)]*\)/g, "")
    .replace(/\(прямой[^)]*\)/g, "")
    .replace(/\.tv/g, "")
    .trim();
}

function loadFavoriteStudios(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_STUDIOS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function AnimePage({
  animeId,
  lang,
  includeAdult,
  offlineMode,
  autoWatch = false,
  profile,
  listItem,
  onUpsertListItem,
  onRemoveListItem,
  onRequestAuth,
  onPresenceHint,
  onStartWatchParty,
  onBack,
  onNavigateAnime,
  onAddToQueue,
  onNotify,
}: AnimePageProps) {
  const t = DICTIONARIES[lang];
  const [detail, setDetail] = useState<AnimeDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowEpochSec, setNowEpochSec] = useState(() =>
    Math.floor(Date.now() / 1000)
  );

  // Per-episode saved progress from SQLite
  const [episodeProgressMap, setEpisodeProgressMap] = useState<
    Record<number, EpisodeProgress>
  >({});
  const episodeProgressRef = useRef<Record<number, EpisodeProgress>>({});
  const [pendingResumeSec, setPendingResumeSec] = useState<number>(0);

  const [activeCharSeasonId, setActiveCharSeasonId] = useState<number>(animeId);
  const [seasonCharacters, setSeasonCharacters] = useState<CharacterSummary[]>([]);
  const [charsLoading, setCharsLoading] = useState(false);

  // Voiceovers & Built-in Player state
  const [voiceovers, setVoiceovers] = useState<VoiceoverInfo[]>([]);
  const [voLoading, setVoLoading] = useState(false);
  const [voError, setVoError] = useState<string | null>(null);
  const [studioFilter, setStudioFilter] = useState<"all" | "ru" | "ua" | "sub" | "orig">("all");
  const [studioSearch, setStudioSearch] = useState("");
  const [favoriteStudios, setFavoriteStudios] = useState<string[]>(() => loadFavoriteStudios());
  const [selectedVoId, setSelectedVoId] = useState<string>("");
  const [selectedEpisode, setSelectedEpisode] = useState<number>(1);
  const [selectedQuality, setSelectedQuality] = useState<string>("1080p");
  const [selectedPlayer, setSelectedPlayer] = useState<PlayerKind>("webView");
  const [launching, setLaunching] = useState(false);
  const [activeStream, setActiveStream] = useState<StreamResult | null>(null);
  const [currentPlayerSec, setCurrentPlayerSec] = useState<number>(0);
  const [externalSeek, setExternalSeek] = useState<{ sec: number; nonce: number } | null>(null);
  const [draftTimecodeSignal, setDraftTimecodeSignal] = useState<{
    sec: number;
    episode: number;
    nonce: number;
  } | null>(null);
  const streakLoggedEpRef = useRef<string>("");
  const [mpvActive, setMpvActive] = useState(false);
  const [listMenuOpen, setListMenuOpen] = useState(false);
  const playerAnchorRef = useRef<HTMLDivElement>(null);
  const charsReqIdRef = useRef(0);
  const voReqIdRef = useRef(0);

  // Smoothly scroll CinemaPlayer into view whenever an episode stream starts
  useEffect(() => {
    if (!activeStream) return;
    const id = window.setTimeout(() => {
      playerAnchorRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 60);
    return () => window.clearTimeout(id);
  }, [activeStream]);

  function makeBaseListItem(status: UserListStatus): UserListItem {
    return {
      anilistId: detail!.id,
      malId: detail!.idMal,
      titleRomaji: detail!.title.romaji,
      titleRussian: detail!.title.russian,
      coverImage: detail!.coverImage,
      status,
      favorite: listItem?.favorite ?? false,
      trackEpisodes: listItem?.trackEpisodes ?? (detail!.status === "RELEASING" && status === "watching"),
      lastKnownEpisode: Math.max(listItem?.lastKnownEpisode ?? 0, Math.floor(selectedEpisode || 0)),
      totalEpisodes: detail!.episodes,
      averageScore: detail!.averageScore,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  }

  const isWeb = isWebRuntime();
  const isMobile =
    typeof navigator !== "undefined" &&
    /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

  const playerOptions: { value: PlayerKind; label: string }[] =
    isMobile || isWeb
      ? [{ value: "webView", label: t.playerBuiltIn }]
      : [
          { value: "webView", label: t.playerBuiltIn },
          { value: "mpvEmbeddedIpc", label: t.playerMpvIpc },
          { value: "mpvExternal", label: t.playerMpv },
          { value: "vlcExternal", label: t.playerVlc },
        ];

  // Live countdown ticker for ongoing anime
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowEpochSec(Math.floor(Date.now() / 1000));
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Load Anime detail + per-episode watch progress in parallel
  useEffect(() => {
    let cancelled = false;
    charsReqIdRef.current += 1;
    voReqIdRef.current += 1;
    setLoading(true);
    setError(null);
    setVoiceovers([]);
    setVoError(null);
    setSelectedVoId("");
    setSelectedEpisode(1);
    setSelectedQuality("1080p");
    setActiveStream(null);
    setMpvActive(false);
    setListMenuOpen(false);
    setPendingResumeSec(0);
    setStudioFilter("all");
    setStudioSearch("");
    setActiveCharSeasonId(animeId);
    setCharsLoading(false);
    setEpisodeProgressMap({});
    episodeProgressRef.current = {};

    Promise.all([
      fetchAnimeDetail(animeId, includeAdult, offlineMode),
      loadAnimeEpisodesProgress(animeId).catch(() => [] as EpisodeProgress[]),
    ])
      .then(([data, progList]) => {
        if (cancelled) return;
        const map: Record<number, EpisodeProgress> = {};
        for (const p of progList) {
          map[p.episode] = p;
        }
        episodeProgressRef.current = map;
        setEpisodeProgressMap(map);
        setDetail(data);
        setSeasonCharacters(data.mainCharacters);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [animeId, includeAdult, offlineMode]);

  function buildLookup(target: AnimeDetail) {
    return {
      anilistId: target.id,
      malId: target.idMal,
      titleRomaji: target.title.romaji,
      titleEnglish: target.title.english,
      titleNative: target.title.native,
      titleRussian: target.title.russian,
      seasonYear: target.seasonYear,
    };
  }

  async function loadVoiceoversForDetail(
    target: AnimeDetail,
    forceRefresh: boolean,
    triggerAutoWatch: boolean,
    isCancelled?: () => boolean
  ) {
    const reqId = ++voReqIdRef.current;
    const checkCancelled = () =>
      Boolean(isCancelled?.() || reqId !== voReqIdRef.current);
    setVoLoading(true);
    setVoError(null);
    try {
      const list = await fetchVoiceovers(buildLookup(target), forceRefresh);
      if (checkCancelled()) return;
      setVoiceovers(list);
      if (list.length > 0) {
        // Restore exact saved voiceover + episode + timestamp if user watched this anime before
        const savedEntries = Object.values(episodeProgressRef.current);
        const lastSaved =
          savedEntries.length > 0
            ? [...savedEntries].sort((a, b) => b.updatedAt - a.updatedAt)[0]
            : null;

        let pickedVo = list[0];
        if (lastSaved) {
          const exactVo =
            list.find((v) => v.id === lastSaved.voiceoverId) ??
            list.find((v) => v.providerId === lastSaved.providerId);
          if (exactVo) pickedVo = exactVo;
        } else {
          // Auto-select user's pinned favorite studio (just like AnimeON!)
          const favs = loadFavoriteStudios();
          if (favs.length > 0) {
            const favMatch = list.find((v) => favs.includes(normalizeStudioKey(v.name)));
            if (favMatch) pickedVo = favMatch;
          }
        }

        let targetEp = pickedVo.episodes[0];
        let initialSec = 0;

        if (lastSaved) {
          const savedIdx = pickedVo.episodes.findIndex(
            (e) => e.number === lastSaved.episode
          );
          if (savedIdx >= 0) {
            if (lastSaved.completed && savedIdx + 1 < pickedVo.episodes.length) {
              targetEp = pickedVo.episodes[savedIdx + 1];
              initialSec = 0;
            } else {
              targetEp = pickedVo.episodes[savedIdx];
              initialSec = lastSaved.completed ? 0 : lastSaved.positionSec;
            }
          }
        }

        setSelectedVoId(pickedVo.id);
        if (targetEp) {
          setSelectedEpisode(targetEp.number);
          const savedQ = localStorage.getItem("akari_preferred_quality");
          const q =
            (savedQ && savedQ !== "auto" && targetEp.qualities.includes(savedQ)
              ? savedQ
              : targetEp.qualities.includes("1080p")
                ? "1080p"
                : targetEp.qualities[0]) ?? "1080p";
          setSelectedQuality(q);
          if (triggerAutoWatch) {
            void startPlayback(target, pickedVo, targetEp.number, q, "webView", initialSec);
          }
        }
      }
    } catch (e) {
      if (!checkCancelled()) setVoError(String(e));
    } finally {
      if (!checkCancelled()) setVoLoading(false);
    }
  }

  // Automatically fetch voiceovers once detail loads
  useEffect(() => {
    if (!detail) return;
    let cancelled = false;
    void loadVoiceoversForDetail(detail, false, autoWatch, () => cancelled);
    return () => {
      cancelled = true;
      voReqIdRef.current += 1;
    };
  }, [detail?.id]);

  function toggleFavoriteStudio(voName: string) {
    const key = normalizeStudioKey(voName);
    if (!key) return;
    setFavoriteStudios((prev) => {
      const exists = prev.includes(key);
      const next = exists ? prev.filter((k) => k !== key) : [key, ...prev.slice(0, 11)];
      localStorage.setItem(FAV_STUDIOS_KEY, JSON.stringify(next));
      onNotify(
        exists
          ? `Студия «${voName}» убрана из любимых.`
          : `«${voName}» добавлена в любимые — плеер будет выбирать её автоматически.`
      );
      return next;
    });
  }

  const filteredVoiceovers = useMemo(() => {
    const q = studioSearch.trim().toLowerCase();
    const filtered = voiceovers.filter((vo) => {
      if (studioFilter === "ru" && (vo.language !== "RU" || vo.kind !== "dub")) return false;
      if (studioFilter === "ua" && (vo.language !== "UA" || vo.kind !== "dub")) return false;
      if (studioFilter === "sub" && vo.kind !== "sub") return false;
      if (studioFilter === "orig" && vo.kind !== "orig") return false;
      if (q && !vo.name.toLowerCase().includes(q) && !vo.providerName.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    if (favoriteStudios.length === 0) return filtered;
    return [...filtered].sort((a, b) => {
      const af = favoriteStudios.includes(normalizeStudioKey(a.name)) ? 0 : 1;
      const bf = favoriteStudios.includes(normalizeStudioKey(b.name)) ? 0 : 1;
      return af - bf;
    });
  }, [voiceovers, studioFilter, studioSearch, favoriteStudios]);

  const activeVoiceover = useMemo(
    () =>
      voiceovers.find((v) => v.id === selectedVoId) ??
      filteredVoiceovers[0] ??
      voiceovers[0],
    [voiceovers, filteredVoiceovers, selectedVoId]
  );

  // Update Discord Rich Presence hint when viewing or watching an anime
  useEffect(() => {
    if (!isWeb || !detail) return;
    document.title = `${pickDisplayTitle(detail.title, lang)} — Akari`;
  }, [isWeb, detail, lang]);

  useEffect(() => {
    if (!detail || !onPresenceHint) return;
    const title = pickDisplayTitle(detail.title, lang);
    if (activeStream) {
      onPresenceHint({
        details: title,
        state: `Серия ${selectedEpisode} · ${activeVoiceover?.name || "Akari"}`,
        largeImage: detail.coverImage,
        activityType: 3,
      });
    } else {
      onPresenceHint({
        details: title,
        state: "Выбирает серию в Akari",
        largeImage: detail.coverImage,
        activityType: 3,
      });
    }
  }, [detail?.id, activeStream?.url, selectedEpisode, activeVoiceover?.name, lang, onPresenceHint]);

  const activeEpisodeObj = useMemo(
    () =>
      activeVoiceover?.episodes.find((ep) => ep.number === selectedEpisode) ??
      activeVoiceover?.episodes[0],
    [activeVoiceover, selectedEpisode]
  );

  const nextEpisodeObj = useMemo(() => {
    if (!activeVoiceover) return null;
    const idx = activeVoiceover.episodes.findIndex(
      (ep) => ep.number === selectedEpisode
    );
    if (idx < 0 || idx + 1 >= activeVoiceover.episodes.length) return null;
    return activeVoiceover.episodes[idx + 1];
  }, [activeVoiceover, selectedEpisode]);

  const selectedEpisodeProgress = episodeProgressMap[selectedEpisode];

  async function startPlayback(
    targetDetail: AnimeDetail,
    vo: VoiceoverInfo,
    epNumber: number,
    quality: string,
    playerOverride?: PlayerKind,
    resumeSecOverride?: number
  ) {
    const chosenPlayer =
      vo.streamKind === "embedIframe"
        ? "webView"
        : (playerOverride ?? selectedPlayer);

    const savedEp = episodeProgressRef.current[epNumber];
    const resolvedResumeSec =
      resumeSecOverride !== undefined
        ? resumeSecOverride
        : savedEp && !savedEp.completed && savedEp.positionSec >= 10
          ? savedEp.positionSec
          : 0;

    setLaunching(true);
    setSelectedEpisode(epNumber);
    setSelectedQuality(quality);
    setPendingResumeSec(resolvedResumeSec);
    try {
      const res = await launchEpisodePlayer({
        anime: buildLookup(targetDetail),
        providerId: vo.providerId,
        voiceoverId: vo.id,
        episode: epNumber,
        preferredQuality: quality,
        player: chosenPlayer,
      });

      if (res.mode === "webView") {
        setActiveStream(res.stream);
        setMpvActive(false);
      } else {
        setMpvActive(res.mode === "mpvEmbeddedIpc");
        onNotify(res.message, "info");
      }
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setLaunching(false);
    }
  }

  async function handleSelectCharacterSeason(targetId: number) {
    const reqId = ++charsReqIdRef.current;
    setActiveCharSeasonId(targetId);
    if (detail && targetId === detail.id) {
      setSeasonCharacters(detail.mainCharacters);
      setCharsLoading(false);
      return;
    }
    setCharsLoading(true);
    try {
      const list = await fetchSeasonCharacters(targetId, offlineMode);
      if (reqId === charsReqIdRef.current) {
        setSeasonCharacters(list);
      }
    } catch {
      if (reqId === charsReqIdRef.current) {
        setSeasonCharacters([]);
      }
    } finally {
      if (reqId === charsReqIdRef.current) {
        setCharsLoading(false);
      }
    }
  }

  async function handleEnqueueDownload() {
    if (!detail || !activeVoiceover) return;
    try {
      await enqueueDownload({
        anime: buildLookup(detail),
        coverImage: detail.coverImage,
        providerId: activeVoiceover.providerId,
        voiceoverId: activeVoiceover.id,
        voiceoverName: activeVoiceover.name,
        episode: selectedEpisode,
        preferredQuality: selectedQuality,
      });
      onNotify(
        `${t.downloadOffline}: ${t.epShort} ${selectedEpisode} (${activeVoiceover.name})`,
        "info"
      );
    } catch (e) {
      onNotify(String(e), "error");
    }
  }

  function handleAddToWatchQueue() {
    if (!detail || !activeVoiceover) return;
    onAddToQueue({
      id: `${detail.id}:${activeVoiceover.id}:${selectedEpisode}:${Date.now()}`,
      anime: buildLookup(detail),
      coverImage: detail.coverImage,
      providerId: activeVoiceover.providerId,
      voiceoverId: activeVoiceover.id,
      voiceoverName: activeVoiceover.name,
      episode: selectedEpisode,
      quality: selectedQuality,
    });
  }

  async function runMpvControl(
    cmd:
      | { action: "togglePause" }
      | { action: "seek"; seconds: number }
      | { action: "stop" }
  ) {
    try {
      await sendMpvCommand(cmd);
      if (cmd.action === "stop") {
        setMpvActive(false);
      }
    } catch (e) {
      setMpvActive(false);
      onNotify(String(e), "error");
    }
  }

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center p-12 text-muted">
        <Loader2 size={24} className="animate-spin text-accent" />
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="mx-auto max-w-2xl p-8">
        <button
          type="button"
          onClick={onBack}
          className="mb-6 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"
        >
          <ArrowLeft size={16} />
          <span>{t.backToCatalog}</span>
        </button>
        <div className="flex items-start gap-3 rounded-lg border border-rosewarn/40 bg-surface p-5">
          <AlertCircle size={20} className="mt-0.5 shrink-0 text-rosewarn" />
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              {t.streamUnavailable}
            </h2>
            <p className="mt-1 text-xs text-muted">{error}</p>
          </div>
        </div>
      </div>
    );
  }

  const displayTitle = pickDisplayTitle(detail.title, lang);
  const subTitle = pickSubTitle(detail.title, lang);
  const rawDesc =
    (lang === "ru" || lang === "uk") && detail.descriptionRussian
      ? detail.descriptionRussian
      : detail.description;
  const cleanDescription = stripSpoilersSafe(rawDesc);

  const franchiseList =
    detail.franchiseSeasons && detail.franchiseSeasons.length > 1
      ? detail.franchiseSeasons
      : [];

  const characterSources =
    franchiseList.length > 0
      ? franchiseList.slice(0, 10)
      : detail.relations.slice(0, 6);

  const seasonTabs = [
    { id: detail.id, label: t.currentTitle, title: displayTitle },
    ...characterSources
      .filter((rel) => rel.id !== detail.id)
      .map((rel) => {
        const cleanTitle = pickDisplayTitle(rel.title, lang).replace(/●{2,}/g, "…");
        return {
          id: rel.id,
          label: rel.seasonYear ? `${cleanTitle} (${rel.seasonYear})` : cleanTitle,
          title: cleanTitle,
        };
      }),
  ];

  const canResumeSelected =
    selectedEpisodeProgress &&
    !selectedEpisodeProgress.completed &&
    selectedEpisodeProgress.positionSec >= 10;

  const hasSubStudios = voiceovers.some((v) => v.kind === "sub");
  const hasUaStudios = voiceovers.some((v) => v.language === "UA" && v.kind === "dub");
  const hasOrigStudios = voiceovers.some((v) => v.kind === "orig");

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.18 }}
      className="flex-1 overflow-y-auto"
    >
      {/* Top Cinematic Banner with crisp z-index separation so Title and dropdowns NEVER clip */}
      <div className="relative z-20 w-full border-b border-line bg-surface">
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {(detail.bannerImage || detail.coverImage) && (
            <img
              src={detail.bannerImage ?? detail.coverImage ?? ""}
              alt=""
              className="absolute inset-0 h-full w-full object-cover object-center opacity-35"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-canvas via-canvas/75 to-canvas/35" />
        </div>

        <div className="relative z-10 mx-auto max-w-6xl px-6 pb-7 pt-5">
          <button
            type="button"
            onClick={onBack}
            className="mb-5 inline-flex items-center gap-1.5 rounded-md border border-line bg-canvas/85 px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent"
          >
            <ArrowLeft size={14} />
            <span>{t.backToCatalog}</span>
          </button>

          <div className="flex flex-col gap-6 sm:flex-row sm:items-end">
            {/* Poster */}
            <div className="relative w-36 shrink-0 rounded-lg border border-line bg-elevated shadow-md sm:w-44">
              {detail.coverImage && (
                <img
                  src={detail.coverImage}
                  alt={displayTitle}
                  className="aspect-[2/3] w-full rounded-[7px] object-cover"
                />
              )}
              {(detail.isAdult || detail.isEcchi) && (
                <span className="absolute left-2 top-2 rounded bg-[#a92638] px-1.5 py-0.5 text-[11px] font-semibold text-white">
                  {detail.isAdult ? "18+" : lang === "ru" ? "Этти 16+" : "Ecchi 16+"}
                </span>
              )}
            </div>

            {/* Title, Native Title, Score, Ongoing Countdown, Genres & Primary Play/Resume Button */}
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <h1 className="text-2xl font-bold leading-tight tracking-tight text-ink sm:text-4xl">
                  {displayTitle.replace(/●{2,}/g, "…")}
                </h1>
                {subTitle && (
                  <p className="mt-1 font-serifjp text-sm text-muted">
                    {subTitle.replace(/●{2,}/g, "…")}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="inline-flex items-center gap-2 rounded-md border border-line bg-surface/90 px-3 py-1.5">
                  <StarRating
                    stars={detail.starRating}
                    averageScore={detail.averageScore}
                    size="md"
                  />
                  <span className="text-sm font-bold tabular-nums text-ink">
                    {detail.starRating.toFixed(1)}
                  </span>
                  {detail.averageScore != null && (
                    <span className="text-xs tabular-nums text-muted">
                      ({detail.averageScore}/100)
                    </span>
                  )}
                </div>

                {detail.nextAiringEpisode &&
                  detail.nextAiringEpisode.airingAt > nowEpochSec && (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-accent/50 bg-accent/15 px-3 py-1.5 text-xs font-semibold tabular-nums text-accent">
                      <Radio size={13} />
                      <span>
                        {t.ongoing} · {t.epShort} {detail.nextAiringEpisode.episode}{" "}
                        {t.nextEpCountdown}{" "}
                        {formatCountdown(detail.nextAiringEpisode.airingAt, nowEpochSec)}
                      </span>
                    </span>
                  )}

                {detail.seasonYear && (
                  <span className="rounded-md border border-line bg-surface/90 px-2.5 py-1.5 text-xs text-ink">
                    {detail.season ? `${t.seasons[detail.season] ?? detail.season} ` : ""}
                    {detail.seasonYear}
                  </span>
                )}
                {detail.format && (
                  <span className="rounded-md border border-line bg-surface/90 px-2.5 py-1.5 text-xs text-ink">
                    {t.formats[detail.format] ?? detail.format}
                  </span>
                )}
                {detail.episodes && (
                  <span className="rounded-md border border-line bg-surface/90 px-2.5 py-1.5 text-xs tabular-nums text-ink">
                    {detail.episodes} {t.epShort}
                  </span>
                )}
                {detail.studios.length > 0 && (
                  <span className="rounded-md border border-line bg-surface/90 px-2.5 py-1.5 text-xs text-muted">
                    {detail.studios.join(", ")}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {detail.genres.map((g) => (
                  <span
                    key={g}
                    className={`rounded-md border px-2 py-0.5 text-xs ${
                      g === "Ecchi"
                        ? "border-rosewarn/50 bg-rosewarn/15 text-ink"
                        : "border-line bg-surface/80 text-muted"
                    }`}
                  >
                    {g === "Ecchi" && lang === "ru" ? "Этти 16+" : t.genres[g] ?? g}
                  </span>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={launching || !activeVoiceover}
                  onClick={() =>
                    activeVoiceover &&
                    void startPlayback(
                      detail,
                      activeVoiceover,
                      selectedEpisode,
                      selectedQuality
                    )
                  }
                  className="inline-flex items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-strong disabled:opacity-50"
                >
                  {launching ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <Play size={15} className="fill-current" />
                  )}
                  <span>
                    {canResumeSelected
                      ? `${t.continueEp} · ${t.epShort} ${selectedEpisode} (${formatTimecode(selectedEpisodeProgress.positionSec)})`
                      : `${t.watchNow} · ${t.epShort} ${selectedEpisode}`}
                  </span>
                </button>

                {/* Bookmarks / Status + Favorite + Ongoing Tracker (custom dark dropdown — zero WebKitGTK white <select>) */}
                {onUpsertListItem && (
                  <div className="relative inline-flex items-center gap-1.5">
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setListMenuOpen((v) => !v)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2.5 text-xs font-semibold transition-colors ${
                          listItem
                            ? "border-accent/60 bg-accent/15 text-accent"
                            : "border-line bg-surface text-ink hover:border-accent"
                        }`}
                      >
                        <Bookmark
                          size={13}
                          className={listItem ? "fill-accent text-accent" : "text-muted"}
                        />
                        <span>
                          {listItem?.status === "watching"
                            ? "Смотрю"
                            : listItem?.status === "planned"
                              ? "В планах"
                              : listItem?.status === "completed"
                                ? "Просмотрено"
                                : listItem?.status === "dropped"
                                  ? "Брошено"
                                  : "В список"}
                        </span>
                        <ChevronDown size={13} className="opacity-70" />
                      </button>

                      {listMenuOpen && (
                        <>
                          <div
                            className="fixed inset-0 z-30"
                            onClick={() => setListMenuOpen(false)}
                          />
                          <div className="absolute left-0 top-full z-40 mt-1.5 w-44 rounded-lg border border-line bg-surface p-1 shadow-2xl">
                          {(
                            [
                              { id: "watching", label: "Смотрю" },
                              { id: "planned", label: "В планах" },
                              { id: "completed", label: "Просмотрено" },
                              { id: "dropped", label: "Брошено" },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                setListMenuOpen(false);
                                void onUpsertListItem(makeBaseListItem(opt.id));
                              }}
                              className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                                listItem?.status === opt.id
                                  ? "bg-accent/15 font-semibold text-accent"
                                  : "text-ink hover:bg-elevated"
                              }`}
                            >
                              <span>{opt.label}</span>
                              {listItem?.status === opt.id && <Check size={12} />}
                            </button>
                          ))}
                          {listItem && (
                            <button
                              type="button"
                              onClick={() => {
                                setListMenuOpen(false);
                                void onRemoveListItem?.(detail.id);
                              }}
                              className="mt-1 flex w-full items-center rounded-md border-t border-line px-2.5 py-1.5 text-left text-xs text-rosewarn hover:bg-rosewarn/10"
                            >
                              Убрать из списка
                            </button>
                          )}
                          </div>
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      title={listItem?.favorite ? "Убрать из избранного" : "Добавить в избранное"}
                      onClick={() =>
                        void onUpsertListItem({
                          ...makeBaseListItem(listItem?.status ?? "watching"),
                          favorite: !listItem?.favorite,
                        })
                      }
                      className={`inline-flex items-center justify-center rounded-lg border p-2.5 transition-colors ${
                        listItem?.favorite
                          ? "border-rosewarn/60 bg-rosewarn/15 text-rosewarn"
                          : "border-line bg-surface text-muted hover:border-accent hover:text-ink"
                      }`}
                    >
                      <Heart
                        size={14}
                        className={listItem?.favorite ? "fill-current" : ""}
                      />
                    </button>

                    {(detail.status === "RELEASING" || listItem?.trackEpisodes) && (
                      <button
                        type="button"
                        title={
                          listItem?.trackEpisodes
                            ? "Отписаться от уведомлений о новых сериях"
                            : "Уведомлять о выходе новых серий"
                        }
                        onClick={() =>
                          void onUpsertListItem({
                            ...makeBaseListItem(listItem?.status ?? "watching"),
                            trackEpisodes: !listItem?.trackEpisodes,
                          })
                        }
                        className={`inline-flex items-center justify-center rounded-lg border p-2.5 transition-colors ${
                          listItem?.trackEpisodes
                            ? "border-accent/60 bg-accent/15 text-accent"
                            : "border-line bg-surface text-muted hover:border-accent hover:text-ink"
                        }`}
                      >
                        {listItem?.trackEpisodes ? <Bell size={14} /> : <BellOff size={14} />}
                      </button>
                    )}
                  </div>
                )}

                {activeVoiceover && (
                  <>
                    {onStartWatchParty && (
                      <button
                        type="button"
                        onClick={() =>
                          onStartWatchParty({
                            anilistId: detail.id,
                            malId: detail.idMal,
                            seasonYear: detail.seasonYear,
                            title: displayTitle,
                            romaji: detail.title.romaji,
                            cover: detail.coverImage,
                            providerId: activeVoiceover.providerId,
                            voiceoverId: activeVoiceover.id,
                            voiceoverName: activeVoiceover.name,
                            episode: selectedEpisode,
                            quality: selectedQuality,
                          })
                        }
                        className="inline-flex items-center gap-1.5 rounded-lg border border-accent/50 bg-accent/15 px-3.5 py-2.5 text-xs font-semibold text-accent transition-colors hover:bg-accent/25"
                      >
                        <Users size={14} />
                        <span>Смотреть с другом</span>
                      </button>
                    )}
                    {!isWeb && (
                      <button
                        type="button"
                        onClick={handleAddToWatchQueue}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-xs font-medium text-ink transition-colors hover:border-accent"
                      >
                        <ListPlus size={14} className="text-accent" />
                        <span>{t.addToQueue}</span>
                      </button>
                    )}
                    {!isWeb && activeVoiceover.downloadable && (
                      <button
                        type="button"
                        onClick={() => void handleEnqueueDownload()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-xs font-medium text-ink transition-colors hover:border-accent"
                      >
                        <Download size={14} className="text-accent" />
                        <span>{t.downloadOffline}</span>
                      </button>
                    )}
                    {isWeb && (
                      <button
                        type="button"
                        onClick={() => {
                          const shareUrl = `${window.location.origin}${window.location.pathname}#anime/${detail.id}`;
                          if (navigator.share) {
                            void navigator.share({ title: displayTitle, url: shareUrl }).catch(() => {});
                          } else if (navigator.clipboard) {
                            void navigator.clipboard
                              .writeText(shareUrl)
                              .then(() => onNotify("Ссылка на тайтл скопирована!"))
                              .catch(() => onNotify(shareUrl));
                          } else {
                            onNotify(shareUrl);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-xs font-medium text-ink transition-colors hover:border-accent"
                      >
                        <Share2 size={14} className="text-accent" />
                        <span>Поделиться</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Page Body */}
      <div className="mx-auto max-w-6xl space-y-7 px-6 py-7 pb-14">
        {/* BUILT-IN CINEMA PLAYER right inside the page! */}
        {activeStream && (
          <div ref={playerAnchorRef}>
            <Suspense
              fallback={
                <div className="flex aspect-video w-full items-center justify-center rounded-lg border border-line bg-black">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              }
            >
            <CinemaPlayer
              stream={activeStream}
              lang={lang}
              initialTimeSec={pendingResumeSec}
              hasNextEpisode={Boolean(nextEpisodeObj)}
              qualities={
                activeVoiceover?.streamKind === "directVideo"
                  ? activeEpisodeObj?.qualities
                  : undefined
              }
              selectedQuality={selectedQuality}
              episodesList={activeVoiceover?.episodes.map((e) => ({
                number: e.number,
              }))}
              currentEpisode={activeStream.episode || selectedEpisode}
              malId={detail.idMal}
              externalSeek={externalSeek}
              onCommentAtTimecode={(sec) => {
                setDraftTimecodeSignal({
                  sec,
                  episode: activeStream.episode || selectedEpisode,
                  nonce: Date.now(),
                });
              }}
              nextVoiceoverLabel={(() => {
                if (voiceovers.length <= 1 || !activeVoiceover) return undefined;
                const idx = voiceovers.findIndex((v) => v.id === activeVoiceover.id);
                return voiceovers[(idx + 1) % voiceovers.length]?.name;
              })()}
              onTryNextVoiceover={
                voiceovers.length > 1 && activeVoiceover
                  ? () => {
                      const idx = voiceovers.findIndex((v) => v.id === activeVoiceover.id);
                      const nextVo = voiceovers[(idx + 1) % voiceovers.length];
                      if (!nextVo) return;
                      setSelectedVoId(nextVo.id);
                      const sameEp =
                        nextVo.episodes.find((e) => e.number === selectedEpisode) ??
                        nextVo.episodes[0];
                      if (sameEp) {
                        const prefQ = localStorage.getItem("akari_preferred_quality");
                        const qPick =
                          prefQ && sameEp.qualities.includes(prefQ)
                            ? prefQ
                            : (sameEp.qualities[0] ?? "720p");
                        void startPlayback(detail, nextVo, sameEp.number, qPick);
                      }
                    }
                  : undefined
              }
              onSelectEpisode={(epNum) => {
                if (!activeVoiceover) return;
                const found = activeVoiceover.episodes.find((e) => e.number === epNum);
                const prefQ = localStorage.getItem("akari_preferred_quality");
                const qPick =
                  prefQ && found?.qualities.includes(prefQ)
                    ? prefQ
                    : (found?.qualities[0] ?? selectedQuality);
                void startPlayback(detail, activeVoiceover, epNum, qPick);
              }}
              onSelectQuality={(q, currentSec) => {
                if (!activeVoiceover) return;
                void startPlayback(
                  detail,
                  activeVoiceover,
                  activeStream.episode || selectedEpisode,
                  q,
                  undefined,
                  currentSec
                );
              }}
              onProgress={(pos, dur) => {
                if (!activeVoiceover) return;
                // P0 FIX: Always bind saved progress to activeStream.episode, NEVER the pending selectedEpisode
                // while switching episodes, so Episode 1's timestamp can't overwrite Episode 2!
                const streamEp = activeStream.episode || selectedEpisode;
                setCurrentPlayerSec(pos);
                const epStreakKey = `${detail.id}:${streamEp}`;
                if (pos >= 30 && streakLoggedEpRef.current !== epStreakKey) {
                  streakLoggedEpRef.current = epStreakKey;
                  recordWatchActivity({
                    voiceoverName: activeStream.voiceoverName || activeVoiceover.name,
                    genres: detail.genres,
                  });
                }
                const completed = dur > 30 && pos / dur >= 0.9;
                const now = Math.floor(Date.now() / 1000);
                const updated: EpisodeProgress = {
                  anilistId: detail.id,
                  episode: streamEp,
                  positionSec: pos,
                  durationSec: dur,
                  completed,
                  providerId: activeStream.providerId || activeVoiceover.providerId,
                  voiceoverId: activeVoiceover.id,
                  voiceoverName: activeStream.voiceoverName || activeVoiceover.name,
                  updatedAt: now,
                };
                episodeProgressRef.current = {
                  ...episodeProgressRef.current,
                  [streamEp]: updated,
                };
                setEpisodeProgressMap(episodeProgressRef.current);

                const wp = {
                  anilistId: detail.id,
                  titleRomaji: detail.title.romaji,
                  titleRussian: detail.title.russian,
                  coverImage: detail.coverImage,
                  episode: streamEp,
                  positionSec: pos,
                  durationSec: dur,
                  providerId: activeStream.providerId || activeVoiceover.providerId,
                  voiceoverId: activeVoiceover.id,
                  voiceoverName: activeStream.voiceoverName || activeVoiceover.name,
                  updatedAt: now,
                };
                void saveWatchProgress(wp).catch(() => {});
                if (profile) {
                  void pushWatchProgressToCloud(profile.uid, wp);
                }
              }}
              onPlayNext={() => {
                if (nextEpisodeObj && activeVoiceover) {
                  void startPlayback(
                    detail,
                    activeVoiceover,
                    nextEpisodeObj.number,
                    nextEpisodeObj.qualities[0] ?? selectedQuality,
                    undefined,
                    0
                  );
                }
              }}
              onFallbackToMpv={
                isWeb
                  ? undefined
                  : () => {
                      if (activeVoiceover) {
                        void startPlayback(
                          detail,
                          activeVoiceover,
                          selectedEpisode,
                          selectedQuality,
                          "mpvEmbeddedIpc"
                        );
                      }
                    }
              }
              onClose={() => setActiveStream(null)}
            />
            </Suspense>
          </div>
        )}

        {/* Complete Franchise Seasons, OVAs, Movies & Specials Switcher */}
        {franchiseList.length > 0 && (
          <section className="space-y-3 rounded-lg border border-line bg-surface p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers size={16} className="text-accent" />
                <h2 className="text-lg font-semibold tracking-tight text-ink">
                  {t.allSeasonsFranchise}
                </h2>
                <span className="rounded bg-elevated px-2 py-0.5 text-xs tabular-nums text-muted">
                  {franchiseList.length}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {franchiseList.map((item, idx) => {
                const isCurrent = item.id === detail.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => !isCurrent && onNavigateAnime(item.id)}
                    className={`flex items-center gap-3 rounded-lg border p-2 text-left transition-colors ${
                      isCurrent
                        ? "border-accent bg-accent/10"
                        : "border-line bg-elevated/50 hover:border-accent/60"
                    }`}
                  >
                    <div className="h-14 w-10 shrink-0 overflow-hidden rounded bg-elevated">
                      {item.coverImage && (
                        <img
                          src={item.coverImage}
                          alt={item.title.romaji}
                          loading="lazy"
                          decoding="async"
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <span
                          className={`font-semibold ${
                            isCurrent ? "text-accent" : "text-muted"
                          }`}
                        >
                          #{idx + 1} ·{" "}
                          {item.format ? t.formats[item.format] ?? item.format : "TV"}
                        </span>
                        {item.seasonYear && (
                          <span className="tabular-nums text-muted">
                            {item.seasonYear}
                          </span>
                        )}
                        {item.episodes && (
                          <span className="tabular-nums text-muted">
                            · {item.episodes} {t.epShort}
                          </span>
                        )}
                      </div>
                      <p
                        className={`mt-0.5 line-clamp-2 text-xs font-semibold ${
                          isCurrent ? "text-accent" : "text-ink"
                        }`}
                      >
                        {pickDisplayTitle(item.title, lang).replace(/●{2,}/g, "…")}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Voiceovers, Quality, Episodes & Player selector */}
        <section className="space-y-4 rounded-lg border border-line bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Tv size={17} className="text-accent" />
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {t.voiceoversTitle}
              </h2>
              {voiceovers.length > 0 && (
                <span className="rounded bg-elevated px-2 py-0.5 text-xs tabular-nums text-muted">
                  {voiceovers.length}
                </span>
              )}
              <button
                type="button"
                disabled={voLoading}
                onClick={() => void loadVoiceoversForDetail(detail, true, false)}
                title={t.refreshNow}
                className="rounded-md border border-line bg-elevated p-1 text-muted transition-colors hover:border-accent hover:text-ink disabled:opacity-40"
              >
                <RefreshCw size={13} className={voLoading ? "animate-spin" : ""} />
              </button>
            </div>

            {!isMobile && (
              <div className="flex flex-wrap gap-1.5">
                {playerOptions.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setSelectedPlayer(opt.value)}
                    className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                      selectedPlayer === opt.value
                        ? "border-accent bg-accent/15 font-medium text-accent"
                        : "border-line bg-elevated text-muted hover:text-ink"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {voLoading ? (
            <div className="flex items-center gap-2 py-3 text-xs text-muted">
              <Loader2 size={15} className="animate-spin text-accent" />
              <span>{t.searchingVoiceovers}</span>
            </div>
          ) : voError ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-rosewarn/40 bg-rosewarn/10 p-3.5 text-xs text-ink">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-rosewarn" />
              <div>
                <p className="font-medium">{t.streamUnavailable}</p>
                <p className="mt-0.5 text-muted">{voError}</p>
              </div>
            </div>
          ) : (
            activeVoiceover && (
              <div className="space-y-4">
                {/* Language & Dub / Sub / Original filter + quick studio search */}
                {(voiceovers.length > 4 || hasSubStudios || hasUaStudios || hasOrigStudios) && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex flex-wrap rounded-md border border-line bg-elevated p-0.5 text-xs">
                      {(
                        [
                          { id: "all", label: t.studioFilterAll },
                          { id: "ru", label: "RU Озвучка" },
                          ...(hasUaStudios ? [{ id: "ua", label: "UA Українська" }] : []),
                          ...(hasSubStudios ? [{ id: "sub", label: t.studioFilterSub }] : []),
                          ...(hasOrigStudios ? [{ id: "orig", label: "Оригинал" }] : []),
                        ] as { id: "all" | "ru" | "ua" | "sub" | "orig"; label: string }[]
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setStudioFilter(tab.id)}
                          className={`rounded px-2.5 py-1 transition-colors ${
                            studioFilter === tab.id
                              ? "bg-accent font-semibold text-accent-ink"
                              : "text-muted hover:text-ink"
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    {voiceovers.length > 5 && (
                      <div className="relative flex-1 min-w-[180px] max-w-xs">
                        <Search
                          size={13}
                          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
                        />
                        <input
                          type="text"
                          value={studioSearch}
                          onChange={(e) => setStudioSearch(e.target.value)}
                          placeholder={t.searchStudioPlaceholder}
                          className="w-full rounded-md border border-line bg-canvas/80 py-1 pl-8 pr-2.5 text-xs text-ink placeholder:text-muted focus:border-accent focus:outline-none"
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Multi-studio pills (AniLibria, AnimeVost, Studio Band, Dream Cast, AniDUB, etc.) */}
                {filteredVoiceovers.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-line bg-canvas/50 px-3.5 py-4 text-xs text-muted">
                    <span>По выбранному фильтру озвучки не найдены.</span>
                    <button
                      type="button"
                      onClick={() => {
                        setStudioFilter("all");
                        setStudioSearch("");
                      }}
                      className="rounded-md border border-line bg-elevated px-2.5 py-1 font-medium text-ink hover:border-accent hover:text-accent"
                    >
                      Сбросить фильтр
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {filteredVoiceovers.map((vo) => {
                        const active = vo.id === activeVoiceover.id;
                        const isFav = favoriteStudios.includes(normalizeStudioKey(vo.name));
                        return (
                          <div
                            key={vo.id}
                            className={`inline-flex items-center rounded-md border text-xs transition-colors ${
                              active
                                ? "border-accent bg-accent/15 font-semibold text-accent"
                                : "border-line bg-elevated/80 text-ink hover:border-muted/60"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedVoId(vo.id);
                                const sameEp = vo.episodes.find(
                                  (e) => e.number === selectedEpisode
                                );
                                const targetEp = sameEp ?? vo.episodes[0];
                                if (targetEp) {
                                  setSelectedEpisode(targetEp.number);
                                  const savedQ = localStorage.getItem("akari_preferred_quality");
                                  const q =
                                    (savedQ && savedQ !== "auto" && targetEp.qualities.includes(savedQ)
                                      ? savedQ
                                      : targetEp.qualities.includes("1080p")
                                        ? "1080p"
                                        : targetEp.qualities[0]) ?? "1080p";
                                  setSelectedQuality(q);
                                  if (activeStream) {
                                    void startPlayback(detail, vo, targetEp.number, q);
                                  }
                                }
                              }}
                              className="py-1.5 pl-2.5 pr-1.5"
                            >
                              {vo.name}{" "}
                              <span className="text-muted">({vo.episodeCount})</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleFavoriteStudio(vo.name);
                              }}
                              title={isFav ? "Убрать из любимых озвучек" : "Сделать любимой озвучкой (автовыбор)"}
                              aria-label={isFav ? "Убрать из любимых" : "Сделать любимой озвучкой"}
                              className={`py-1.5 pr-2 pl-0.5 transition-colors ${
                                isFav ? "text-accent" : "text-muted/50 hover:text-accent"
                              }`}
                            >
                              <Star size={12} className={isFav ? "fill-accent" : ""} />
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {activeVoiceover.castNote && (
                      <p className="text-xs text-muted">{activeVoiceover.castNote}</p>
                    )}

                    {/* Quality pills for direct streams */}
                    {activeVoiceover.streamKind === "directVideo" && (
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-muted">{t.quality}:</span>
                        {(activeEpisodeObj?.qualities ?? ["1080p", "720p", "480p"]).map(
                          (q) => (
                            <button
                              key={q}
                              type="button"
                              onClick={() => {
                                localStorage.setItem("akari_preferred_quality", q);
                                setSelectedQuality(q);
                                if (activeStream) {
                                  const currentSaved =
                                    episodeProgressRef.current[selectedEpisode]
                                      ?.positionSec ?? pendingResumeSec;
                                  void startPlayback(
                                    detail,
                                    activeVoiceover,
                                    selectedEpisode,
                                    q,
                                    undefined,
                                    currentSaved
                                  );
                                }
                              }}
                              className={`rounded border px-2.5 py-0.5 text-xs font-medium tabular-nums ${
                                selectedQuality === q
                                  ? "border-accent bg-accent/15 text-accent"
                                  : "border-line bg-elevated text-muted hover:text-ink"
                              }`}
                            >
                              {q}
                            </button>
                          )
                        )}
                      </div>
                    )}

                    {/* Clickable episode buttons with exact watched checkmark & progress indicator */}
                    <div className="grid max-h-56 grid-cols-5 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-8 md:grid-cols-10">
                      {activeVoiceover.episodes.map((ep) => {
                        const active = ep.number === selectedEpisode;
                        const prog = episodeProgressMap[ep.number];
                        const epPct =
                          prog && prog.durationSec > 0
                            ? Math.min(100, Math.round((prog.positionSec / prog.durationSec) * 100))
                            : 0;
                        const tipParts = [ep.title ?? `${t.epShort} ${ep.number}`];
                        if (prog && prog.positionSec > 5) {
                          tipParts.push(
                            `${formatTimecode(prog.positionSec)} / ${formatTimecode(prog.durationSec)}`
                          );
                        }

                        return (
                          <button
                            key={ep.number}
                            type="button"
                            title={tipParts.join(" · ")}
                            onClick={() => {
                              const prefQ = localStorage.getItem("akari_preferred_quality");
                              const qPick =
                                prefQ && prefQ !== "auto" && ep.qualities.includes(prefQ)
                                  ? prefQ
                                  : ep.qualities.includes("1080p")
                                    ? "1080p"
                                    : (ep.qualities[0] ?? selectedQuality);
                              void startPlayback(detail, activeVoiceover, ep.number, qPick);
                            }}
                            className={`relative overflow-hidden rounded-md border px-2 py-2 text-center text-xs tabular-nums transition-colors ${
                              active
                                ? "border-accent bg-accent font-semibold text-accent-ink"
                                : prog?.completed
                                  ? "border-accent/40 bg-accent/10 text-ink hover:border-accent"
                                  : "border-line bg-elevated/80 text-ink hover:border-accent/60"
                            }`}
                          >
                            <span className="inline-flex items-center justify-center gap-1">
                              <span>{ep.number}</span>
                              {prog?.completed && (
                                <Check
                                  size={11}
                                  className={active ? "text-accent-ink" : "text-accent"}
                                />
                              )}
                            </span>
                            {epPct > 0 && !prog?.completed && (
                              <div className="absolute inset-x-0 bottom-0 h-[3px] bg-black/25">
                                <div
                                  className={`h-full ${active ? "bg-accent-ink" : "bg-accent"}`}
                                  style={{ width: `${epPct}%` }}
                                />
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}

                {mpvActive && (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-canvas/80 px-3 py-2 text-xs">
                    <span className="font-medium text-accent">mpv IPC</span>
                    <div className="ml-auto flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => runMpvControl({ action: "seek", seconds: -10 })}
                        className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2 py-1 text-ink hover:border-accent"
                      >
                        <RotateCcw size={12} />
                        <span>-10s</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => runMpvControl({ action: "togglePause" })}
                        className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2 py-1 text-ink hover:border-accent"
                      >
                        <Pause size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => runMpvControl({ action: "seek", seconds: 10 })}
                        className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2 py-1 text-ink hover:border-accent"
                      >
                        <RotateCw size={12} />
                        <span>+10s</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => runMpvControl({ action: "stop" })}
                        className="inline-flex items-center gap-1 rounded border border-rosewarn/50 bg-rosewarn/15 px-2 py-1 text-ink"
                      >
                        <Square size={11} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          )}
        </section>

        {/* Spoiler-free Synopsis */}
        <section className="space-y-2">
          <h2 className="text-lg font-semibold tracking-tight text-ink">
            {t.description}
          </h2>
          <p className="max-w-4xl whitespace-pre-line text-sm leading-relaxed text-ink/85">
            {cleanDescription || t.noDescription}
          </p>
        </section>

        {/* Direct Related Titles (when not already shown in franchise switcher or extra links) */}
        {detail.relations.length > 0 && franchiseList.length === 0 && (
          <section className="space-y-3">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              {t.seasonsRelations}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {detail.relations.map((rel) => (
                <button
                  key={`${rel.relationType}-${rel.id}`}
                  type="button"
                  onClick={() => onNavigateAnime(rel.id)}
                  className="flex items-center gap-3 rounded-lg border border-line bg-surface p-2.5 text-left transition-colors hover:border-accent/60"
                >
                  <div className="h-16 w-11 shrink-0 overflow-hidden rounded bg-elevated">
                    {rel.coverImage && (
                      <img
                        src={rel.coverImage}
                        alt={rel.title.romaji}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="block text-[11px] font-medium text-accent">
                      {t.relations[rel.relationType] ?? rel.relationType}
                    </span>
                    <span className="mt-0.5 line-clamp-2 block text-xs font-semibold text-ink">
                      {pickDisplayTitle(rel.title, lang).replace(/●{2,}/g, "…")}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-muted">
                      {rel.format ? t.formats[rel.format] ?? rel.format : ""}{" "}
                      {rel.seasonYear ?? ""}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Per-season Main Characters */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users size={17} className="text-accent" />
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {t.mainCharacters}
              </h2>
            </div>

            {seasonTabs.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {seasonTabs.map((tab) => {
                  const active = activeCharSeasonId === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      title={tab.title}
                      onClick={() => void handleSelectCharacterSeason(tab.id)}
                      className={`max-w-[260px] rounded-md border px-2.5 py-1 text-left text-xs leading-snug transition-colors ${
                        active
                          ? "border-accent bg-accent/15 font-medium text-accent"
                          : "border-line bg-surface text-muted hover:text-ink"
                      }`}
                    >
                      {tab.id === detail.id ? tab.label : tab.title}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {charsLoading ? (
            <div className="flex items-center gap-2 py-4 text-xs text-muted">
              <Loader2 size={15} className="animate-spin text-accent" />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
              {seasonCharacters.map((char) => (
                <div
                  key={char.id}
                  className="flex items-center gap-3 rounded-lg border border-line bg-surface p-2.5"
                >
                  <div className="h-14 w-14 shrink-0 overflow-hidden rounded-full border border-line bg-elevated">
                    {char.imageUrl && (
                      <img
                        src={char.imageUrl}
                        alt={char.name}
                        loading="lazy"
                        className="h-full w-full object-cover object-top"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">
                      {char.name}
                    </p>
                    {char.nativeName && (
                      <p className="truncate font-serifjp text-[11px] text-muted">
                        {char.nativeName}
                      </p>
                    )}
                    {char.voiceActor && (
                      <p className="mt-0.5 truncate text-[11px] text-accent">
                        {t.voiceActor}: {char.voiceActor}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Community Reviews & Per-Episode Timecode Comments */}
        <ReviewsSection
          targetType="anime"
          targetId={String(detail.id)}
          targetTitle={displayTitle}
          targetCover={detail.coverImage}
          profile={profile ?? null}
          currentEpisode={selectedEpisode}
          totalEpisodes={detail.episodes}
          currentPlayerSec={currentPlayerSec}
          draftTimecodeSignal={draftTimecodeSignal}
          onJumpToTimecode={(sec, epNum) => {
            const targetEp = epNum ?? selectedEpisode;
            if (activeStream && targetEp === selectedEpisode) {
              setExternalSeek({ sec, nonce: Date.now() });
              playerAnchorRef.current?.scrollIntoView({
                behavior: "smooth",
                block: "center",
              });
              return;
            }
            const vo = activeVoiceover ?? voiceovers[0];
            if (!vo) {
              onNotify("Выберите озвучку выше, чтобы перейти к таймкоду.", "error");
              return;
            }
            const found = vo.episodes.find((e) => Math.round(e.number) === Math.round(targetEp));
            const epToPlay = found?.number ?? targetEp;
            void startPlayback(
              detail,
              vo,
              epToPlay,
              found?.qualities[0] ?? selectedQuality,
              undefined,
              sec
            );
          }}
          onRequestAuth={onRequestAuth}
          onNotify={onNotify}
        />
      </div>
    </motion.div>
  );
}
