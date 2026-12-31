import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  ExternalLink,
  Film,
  Loader2,
  Play,
  Plug,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Star,
  Subtitles,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import {
  fetchCinemaCatalog,
  fetchCinemaDetail,
  fetchCinemaStreams,
  fetchCinemaSuggestions,
  loadCinemaAddons,
  saveCinemaAddons,
} from "../api/tauri";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import type { AkariUserProfile } from "../cloud/types";
import { ContextualSearchInput, type ContextualSuggestion } from "./ContextualSearchInput";
import { ReviewsSection } from "./ReviewsSection";
import { SafeImage } from "./SafeImage";
import { SelectMenu } from "./SelectMenu";
import type {
  CinemaAddonConfig,
  CinemaDetail,
  CinemaStreamOption,
  CinemaSummary,
  StreamResult,
} from "../types/anime";

const CinemaPlayer = lazy(() =>
  import("./CinemaPlayer").then((m) => ({ default: m.CinemaPlayer }))
);

interface CinemaViewProps {
  lang: LangCode;
  offlineMode: boolean;
  mode?: "cinema" | "cartoons";
  profile?: AkariUserProfile | null;
  onRequestAuth?: () => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

const MOVIE_GENRES: { value: string; label: string }[] = [
  { value: "", label: "Все жанры" },
  { value: "Action", label: "Боевик" },
  { value: "Adventure", label: "Приключения" },
  { value: "Animation", label: "Анимация" },
  { value: "Biography", label: "Биография" },
  { value: "Comedy", label: "Комедия" },
  { value: "Crime", label: "Криминал" },
  { value: "Documentary", label: "Документальный" },
  { value: "Drama", label: "Драма" },
  { value: "Family", label: "Семейный" },
  { value: "Fantasy", label: "Фэнтези" },
  { value: "History", label: "История" },
  { value: "Horror", label: "Ужасы" },
  { value: "Mystery", label: "Детектив" },
  { value: "Romance", label: "Романтика" },
  { value: "Sci-Fi", label: "Фантастика" },
  { value: "Sport", label: "Спорт" },
  { value: "Thriller", label: "Триллер" },
  { value: "War", label: "Военный" },
  { value: "Western", label: "Вестерн" },
];

const SERIES_EXTRA_GENRES = [
  { value: "Reality-TV", label: "Реалити-шоу" },
  { value: "Talk-Show", label: "Ток-шоу" },
  { value: "Game-Show", label: "Игровое шоу" },
];

const SORT_OPTIONS = [
  { value: "popular", label: "Популярные" },
  { value: "rating", label: "Высокий рейтинг IMDb" },
  { value: "views", label: "Популярные (RU/UA)" },
  { value: "year", label: "Новинки по году" },
];

const GENRE_LABEL_MAP: Record<string, string> = Object.fromEntries(
  [...MOVIE_GENRES, ...SERIES_EXTRA_GENRES]
    .filter((g) => g.value)
    .map((g) => [g.value.toLowerCase(), g.label])
);

function localizeCinemaGenre(raw: string, lang: LangCode): string {
  if (lang !== "ru") return raw;
  const k = raw.trim().toLowerCase();
  if (GENRE_LABEL_MAP[k]) return GENRE_LABEL_MAP[k];
  if (k === "science fiction") return "Фантастика";
  if (k === "musical" || k === "music") return "Музыкальный";
  if (k === "film-noir" || k === "noir") return "Нуар";
  if (k === "short") return "Короткометражка";
  if (k === "news") return "Новости";
  return raw;
}

function formatCinemaRuntime(raw: string, lang: LangCode): string {
  if (lang !== "ru") return raw;
  return raw
    .replace(/\b(\d+)\s*h(?:r|ours?)?\b/gi, "$1 ч")
    .replace(/\b(\d+)\s*min(?:utes?|s)?\b/gi, "$1 мин");
}

const YEAR_OPTIONS = (() => {
  const out = [{ value: "", label: "Любой год" }];
  const cur = new Date().getFullYear();
  for (let y = cur; y >= 1960; y--) {
    out.push({ value: String(y), label: String(y) });
  }
  return out;
})();

const FEATURED_SHORTCUTS = [
  { label: "Пацаны (The Boys)", kind: "series" as const, id: "tt1190634" },
  { label: "Во все тяжкие", kind: "series" as const, id: "tt0903747" },
  { label: "Дюна: Часть 2", kind: "movie" as const, id: "tt15239678" },
  { label: "Острые козырьки", kind: "series" as const, id: "tt2442560" },
  { label: "Очень странные дела", kind: "series" as const, id: "tt4574334" },
  { label: "Фоллаут", kind: "series" as const, id: "tt12637874" },
  { label: "Декстер", kind: "series" as const, id: "tt0773262" },
  { label: "Игра престолов", kind: "series" as const, id: "tt0944947" },
  { label: "Интерстеллар", kind: "movie" as const, id: "tt0816692" },
  { label: "Оппенгеймер", kind: "movie" as const, id: "tt15398776" },
  { label: "Матрица", kind: "movie" as const, id: "tt0133093" },
];

const CARTOON_GENRES: { value: string; label: string }[] = [
  { value: "", label: "Все мультфильмы" },
  { value: "Adventure", label: "Приключения" },
  { value: "Comedy", label: "Комедия" },
  { value: "Fantasy", label: "Фэнтези" },
  { value: "Family", label: "Семейный" },
  { value: "Sci-Fi", label: "Фантастика" },
  { value: "Action", label: "Боевик" },
  { value: "Drama", label: "Драма" },
  { value: "Mystery", label: "Детектив" },
];

const CARTOON_SHORTCUTS = [
  { label: "Рик и Морти", kind: "series" as const, id: "tt2861424" },
  { label: "Аркейн", kind: "series" as const, id: "tt11126994" },
  { label: "Гравити Фолз", kind: "series" as const, id: "tt1865718" },
  { label: "Аватар: Легенда об Аанге", kind: "series" as const, id: "tt0417299" },
  { label: "Неуязвимый", kind: "series" as const, id: "tt6741278" },
  { label: "Шрек", kind: "movie" as const, id: "tt0126029" },
  { label: "Человек-паук: Паутина вселенных", kind: "movie" as const, id: "tt9362722" },
  { label: "Головоломка 2", kind: "movie" as const, id: "tt22022452" },
  { label: "Кунг-фу Панда", kind: "movie" as const, id: "tt0441773" },
  { label: "Время приключений", kind: "series" as const, id: "tt1305826" },
  { label: "Симпсоны", kind: "series" as const, id: "tt0096697" },
];

export function CinemaView({
  lang,
  offlineMode,
  mode = "cinema",
  profile,
  onRequestAuth,
  onNotify,
}: CinemaViewProps) {
  const isCartoons = mode === "cartoons";
  const t = DICTIONARIES[lang];
  const [kind, setKind] = useState<"all" | "series" | "movie">("all");
  const [query, setQuery] = useState("");
  const [genre, setGenre] = useState("");
  const [year, setYear] = useState("");
  const [sort, setSort] = useState<"popular" | "rating" | "year" | "views">("popular");
  const [page, setPage] = useState(1);
  const [loadedPage, setLoadedPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [sources, setSources] = useState<string[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);

  const [items, setItems] = useState<CinemaSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const mainScrollRef = useRef<HTMLElement>(null);
  const catalogReqIdRef = useRef(0);

  // Detail & Player state
  const [selected, setSelected] = useState<{ kind: string; id: string } | null>(
    null
  );
  const [detail, setDetail] = useState<CinemaDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [season, setSeason] = useState<number>(1);
  const [episode, setEpisode] = useState<number>(1);
  const [streams, setStreams] = useState<CinemaStreamOption[]>([]);
  const [streamsLoading, setStreamsLoading] = useState(false);
  const [streamsError, setStreamsError] = useState<string | null>(null);
  const [dubFilter, setDubFilter] = useState<"all" | "ru" | "ua" | "sub" | "orig">("all");
  const [preferredDubId, setPreferredDubId] = useState<string | null>(null);
  const [activeStreamId, setActiveStreamId] = useState<string | null>(null);
  const [activeStream, setActiveStream] = useState<StreamResult | null>(null);
  const playerAnchorRef = useRef<HTMLDivElement>(null);
  const detailReqIdRef = useRef(0);
  const streamsReqIdRef = useRef(0);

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

  // Stremio Addons Modal (for Russian dubs / LostFilm / HDRezka / Jellyfin)
  const [addonsOpen, setAddonsOpen] = useState(false);
  const [addons, setAddons] = useState<CinemaAddonConfig[]>([]);

  const loadCatalog = useCallback(
    async (targetPage = page, append = false) => {
      const reqId = ++catalogReqIdRef.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetchCinemaCatalog({
          kind,
          category: isCartoons ? "cartoons" : "cinema",
          search: query || undefined,
          genre: genre || undefined,
          year: year ? Number(year) : undefined,
          sort,
          page: targetPage,
          perPage: 50,
          offlineMode,
        });
        if (reqId !== catalogReqIdRef.current) return;
        setHasNextPage(res.hasNextPage);
        setSources(res.sources);
        setLoadedPage(targetPage);
        if (append) {
          setItems((prev) => {
            const seen = new Set(prev.map((x) => x.id));
            return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
          });
        } else {
          setItems(res.items);
        }
      } catch (e) {
        if (reqId === catalogReqIdRef.current) setError(String(e));
      } finally {
        if (reqId === catalogReqIdRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [kind, isCartoons, query, genre, year, sort, page, offlineMode]
  );

  useEffect(() => {
    void loadCatalog(page, false);
  }, [kind, isCartoons, query, genre, year, sort, page, offlineMode]);

  const handleLoadSuggestions = useCallback(
    async (q: string): Promise<ContextualSuggestion[]> => {
      const list = await fetchCinemaSuggestions(
        q,
        kind,
        offlineMode,
        isCartoons ? "cartoons" : "cinema"
      );
      return list.map((s) => ({
        id: `${s.kind}::${s.id}`,
        title: s.name,
        subtitle: s.subtitle ?? null,
        meta: s.year ?? null,
        badge: isCartoons
          ? s.kind === "movie"
            ? "Мультфильм"
            : "Мультсериал"
          : s.kind === "movie"
            ? "Фильм"
            : "Сериал",
        poster: s.poster ?? null,
      }));
    },
    [kind, isCartoons, offlineMode]
  );

  const genreOptions = useMemo(
    () =>
      isCartoons
        ? CARTOON_GENRES
        : kind === "movie"
          ? MOVIE_GENRES
          : [...MOVIE_GENRES, ...SERIES_EXTRA_GENRES],
    [kind, isCartoons]
  );

  const hasActiveFilters = Boolean(query || genre || year || sort !== "popular");

  // Android Back button support inside Cinema detail / Trailer / Addons modal
  useEffect(() => {
    const win = window as unknown as { __akariSubBack?: () => boolean };
    win.__akariSubBack = () => {
      if (trailerOpen) {
        setTrailerOpen(false);
        return true;
      }
      if (addonsOpen) {
        setAddonsOpen(false);
        return true;
      }
      if (selected) {
        detailReqIdRef.current += 1;
        streamsReqIdRef.current += 1;
        setSelected(null);
        setActiveStream(null);
        setActiveStreamId(null);
        return true;
      }
      return false;
    };
    return () => {
      delete win.__akariSubBack;
    };
  }, [trailerOpen, addonsOpen, selected]);

  // Close Trailer / Stremio Addons modal on Escape
  useEffect(() => {
    if (!addonsOpen && !trailerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setTrailerOpen(false);
        setAddonsOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addonsOpen, trailerOpen]);

  async function openTitle(targetKind: string, imdbId: string) {
    const reqId = ++detailReqIdRef.current;
    streamsReqIdRef.current += 1;
    setSelected({ kind: targetKind, id: imdbId });
    setDetail(null);
    setStreams([]);
    setStreamsError(null);
    setStreamsLoading(false);
    setDubFilter("all");
    setPreferredDubId(null);
    setActiveStream(null);
    setDetailLoading(true);
    try {
      const d = await fetchCinemaDetail(targetKind, imdbId, offlineMode);
      if (reqId !== detailReqIdRef.current) return;
      setDetail(d);
      setDetailLoading(false);
      const firstSeason = d.seasons[0] ?? 1;
      setSeason(firstSeason);
      const firstEp =
        d.episodes.find((e) => e.season === firstSeason)?.episode ?? 1;
      setEpisode(firstEp);
      // Resolve streams asynchronously so movie/series metadata renders IMMEDIATELY!
      void loadStreamsFor(targetKind, imdbId, d.summary.name, firstSeason, firstEp, false);
    } catch (e) {
      if (reqId === detailReqIdRef.current) {
        setDetailLoading(false);
        onNotify(String(e), "error");
      }
    }
  }

  async function loadStreamsFor(
    targetKind: string,
    imdbId: string,
    titleName: string,
    s: number,
    ep: number,
    autoPlay: boolean
  ) {
    const reqId = ++streamsReqIdRef.current;
    setStreamsLoading(true);
    setStreamsError(null);
    try {
      const list = await fetchCinemaStreams(
        targetKind,
        imdbId,
        targetKind === "series" ? s : undefined,
        targetKind === "series" ? ep : undefined
      );
      if (reqId !== streamsReqIdRef.current) return;
      setStreams(list);
      if (autoPlay && list.length > 0) {
        const picked =
          (preferredDubId && list.find((x) => x.id === preferredDubId)) ||
          list[0];
        launchOption(picked, titleName, targetKind === "series" ? `S${s}E${ep}` : "", ep);
      }
    } catch (e) {
      if (reqId !== streamsReqIdRef.current) return;
      setStreamsError(String(e));
      onNotify(String(e), "error");
    } finally {
      if (reqId === streamsReqIdRef.current) setStreamsLoading(false);
    }
  }

  function launchOption(
    opt: CinemaStreamOption,
    titleName: string,
    epTag: string,
    epNumber: number
  ) {
    setPreferredDubId(opt.id);
    setActiveStreamId(opt.id);
    setActiveStream({
      url: opt.url,
      proxyUrl: opt.proxyUrl,
      quality: opt.quality,
      mimeType: opt.mimeType,
      headers: {},
      episode: epNumber,
      title: epTag ? `${titleName} — ${epTag}` : titleName,
      providerId: opt.sourceName,
      voiceoverName: opt.label,
      streamKind: opt.streamKind,
      opening: null,
      ending: null,
      isLocal: false,
      subtitles: opt.subtitles ?? [],
      sandboxStrict: Boolean(opt.sandboxStrict),
    });
  }

  const filteredStreams = useMemo(
    () =>
      streams.filter((st) => {
        const l = st.label.toLowerCase();
        const k = st.kind || (l.includes("субтитр") ? "sub" : l.includes("оригинал") || l.includes("original") ? "orig" : "dub");
        const langCode = st.language || (l.includes("[ua]") || l.includes("укр") ? "UA" : "RU");
        if (dubFilter === "ru") return langCode === "RU" && k === "dub";
        if (dubFilter === "ua") return langCode === "UA" && k === "dub";
        if (dubFilter === "sub") return k === "sub" || (st.subtitles?.length ?? 0) > 0;
        if (dubFilter === "orig") {
          return (
            k === "orig" ||
            l.includes("оригинал") ||
            l.includes("original") ||
            l.includes("vidsrc") ||
            l.includes("vidlink") ||
            l.includes("multiembed")
          );
        }
        return true;
      }),
    [streams, dubFilter]
  );

  const seasonEpisodes = useMemo(
    () => detail?.episodes.filter((e) => e.season === season) ?? [],
    [detail, season]
  );

  async function openAddonsModal() {
    const current = await loadCinemaAddons().catch(() => []);
    setAddons(current);
    setAddonsOpen(true);
  }

  async function handleSaveAddons() {
    try {
      const count = await saveCinemaAddons(addons);
      onNotify(`Сохранено аддонов: ${count}`, "info");
      setAddonsOpen(false);
    } catch (e) {
      onNotify(String(e), "error");
    }
  }

  // =================== MOVIE / SERIES DETAIL VIEW ===================
  if (selected) {
    return (
      <main className="flex-1 overflow-y-auto">
        {detailLoading || !detail ? (
          <div className="flex h-full items-center justify-center py-24">
            <Loader2 size={28} className="animate-spin text-accent" />
          </div>
        ) : (
          <>
            <div className="relative w-full overflow-hidden border-b border-line bg-surface">
              {(detail.summary.background || detail.summary.poster) && (
                <img
                  src={detail.summary.background ?? detail.summary.poster ?? ""}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover opacity-35"
                />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-canvas via-canvas/75 to-canvas/35" />

              <div className="relative z-10 mx-auto max-w-6xl px-6 pb-7 pt-5">
                <button
                  type="button"
                  onClick={() => {
                    detailReqIdRef.current += 1;
                    streamsReqIdRef.current += 1;
                    setSelected(null);
                    setActiveStream(null);
                  }}
                  className="mb-5 inline-flex items-center gap-1.5 rounded-md border border-line bg-canvas/85 px-3 py-1.5 text-xs font-medium text-ink hover:border-accent"
                >
                  <ArrowLeft size={14} />
                  <span>{t.backToCatalog}</span>
                </button>

                <div className="flex flex-col gap-6 sm:flex-row sm:items-end">
                  <div className="w-36 shrink-0 overflow-hidden rounded-lg border border-line bg-elevated shadow-md sm:w-44">
                    <SafeImage
                      src={detail.summary.poster}
                      alt={detail.summary.name}
                      className="aspect-[2/3] w-full rounded-[7px] object-cover"
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-3">
                    <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-4xl">
                      {detail.summary.name}
                    </h1>

                    <div className="flex flex-wrap items-center gap-2.5 text-xs">
                      {detail.summary.imdbRating && (
                        <span className="inline-flex items-center gap-1 rounded bg-accent px-2 py-1 font-bold text-accent-ink">
                          <Star size={12} className="fill-current" />
                          <span>IMDb {detail.summary.imdbRating}</span>
                        </span>
                      )}
                      {detail.summary.releaseInfo && (
                        <span className="rounded border border-line bg-surface/90 px-2.5 py-1 text-ink">
                          {detail.summary.releaseInfo}
                        </span>
                      )}
                      {detail.runtime && (
                        <span className="rounded border border-line bg-surface/90 px-2.5 py-1 text-muted">
                          {formatCinemaRuntime(detail.runtime, lang)}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {detail.summary.genres.map((g) => (
                        <span
                          key={g}
                          className="rounded border border-line bg-surface/80 px-2 py-0.5 text-xs text-muted"
                        >
                          {localizeCinemaGenre(g, lang)}
                        </span>
                      ))}
                      {detail.country && (
                        <span className="rounded border border-line bg-surface/80 px-2 py-0.5 text-xs text-muted">
                          {detail.country}
                        </span>
                      )}
                      {detail.ageRating && (
                        <span className="rounded border border-accent/40 bg-accent/10 px-2 py-0.5 text-xs font-semibold text-accent">
                          {detail.ageRating}
                        </span>
                      )}
                    </div>

                    {detail.director.length > 0 && (
                      <p className="text-xs text-muted">
                        Режиссёр: <span className="text-ink">{detail.director.slice(0, 4).join(", ")}</span>
                      </p>
                    )}

                    {detail.summary.description && (
                      <p className="max-w-3xl text-sm leading-relaxed text-ink/85">
                        {detail.summary.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2.5 pt-1">
                      {streams[0] && (
                        <button
                          type="button"
                          onClick={() =>
                            launchOption(
                              streams[0],
                              detail.summary.name,
                              detail.summary.kind === "series"
                                ? `S${season}E${episode}`
                                : "",
                              episode
                            )
                          }
                          className="inline-flex items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-accent-ink hover:bg-accent-strong"
                        >
                          <Play size={15} className="fill-current" />
                          <span>
                            {t.watchNow}
                            {detail.summary.kind === "series"
                              ? ` · S${season}E${episode}`
                              : ""}
                          </span>
                        </button>
                      )}
                      {(detail.trailerYoutubeId || detail.trailerIframeUrl) && (
                        <button
                          type="button"
                          onClick={() => setTrailerOpen(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-xs font-medium text-ink hover:border-accent"
                        >
                          <ExternalLink size={14} className="text-accent" />
                          <span>Трейлер</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void openAddonsModal()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-xs font-medium text-ink hover:border-accent"
                      >
                        <Plug size={14} className="text-accent" />
                        <span>{lang === "ru" ? "Источники и озвучки" : t.cinemaAddons}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="mx-auto max-w-6xl space-y-7 px-6 py-7 pb-14">
              {/* Built-in Cinema Player */}
              {activeStream && (
                <div ref={playerAnchorRef}>
                  <Suspense
                    fallback={
                      <div className="flex aspect-video items-center justify-center rounded-lg border border-line bg-black">
                        <Loader2 size={24} className="animate-spin text-accent" />
                      </div>
                    }
                  >
                    <CinemaPlayer
                      stream={activeStream}
                      lang={lang}
                      episodesList={
                        detail.summary.kind === "series"
                          ? seasonEpisodes.map((e) => ({ number: e.episode }))
                          : undefined
                      }
                      currentEpisode={episode}
                      hasNextEpisode={
                        detail.summary.kind === "series" &&
                        seasonEpisodes.some((e) => e.episode === episode + 1)
                      }
                      onSelectEpisode={(epNum) => {
                        setEpisode(epNum);
                        void loadStreamsFor(
                          detail.summary.kind,
                          detail.summary.id,
                          detail.summary.name,
                          season,
                          epNum,
                          true
                        );
                      }}
                      onPlayNext={() => {
                        const nextEp = seasonEpisodes.find((e) => e.episode === episode + 1);
                        if (nextEp) {
                          setEpisode(nextEp.episode);
                          void loadStreamsFor(
                            detail.summary.kind,
                            detail.summary.id,
                            detail.summary.name,
                            season,
                            nextEp.episode,
                            true
                          );
                        }
                      }}
                      nextVoiceoverLabel={(() => {
                        if (streams.length <= 1) return undefined;
                        const curIdx = streams.findIndex((s) => s.id === activeStreamId);
                        const next = streams[(curIdx + 1) % streams.length];
                        return next ? next.sourceName : undefined;
                      })()}
                      onTryNextVoiceover={
                        streams.length > 1
                          ? () => {
                              const curIdx = streams.findIndex((s) => s.id === activeStreamId);
                              const next = streams[(curIdx + 1) % streams.length];
                              if (next) {
                                launchOption(
                                  next,
                                  detail.summary.name,
                                  detail.summary.kind === "series" ? `S${season}E${episode}` : "",
                                  episode
                                );
                              }
                            }
                          : undefined
                      }
                      onClose={() => setActiveStream(null)}
                    />
                  </Suspense>
                </div>
              )}

              {/* Server / Voiceover Picker (RU + UA + Direct 1080p HLS + Original) */}
              <section className="space-y-4 rounded-lg border border-line bg-surface p-5">
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-semibold tracking-tight text-ink">
                        {t.cinemaServers}
                      </h2>
                      {streams.length > 0 && (
                        <span className="rounded bg-elevated px-2 py-0.5 text-xs tabular-nums text-muted">
                          {streams.length}
                        </span>
                      )}
                    </div>

                    {streams.length > 2 && (
                      <div className="flex flex-wrap rounded-md border border-line bg-elevated p-0.5 text-xs">
                        {(
                          [
                            { id: "all", label: "Все" },
                            { id: "ru", label: "Русский [RU]" },
                            { id: "ua", label: "Українська [UA]" },
                            { id: "sub", label: "Субтитры" },
                            { id: "orig", label: "Оригинал" },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setDubFilter(tab.id)}
                            className={`rounded px-2.5 py-1 transition-colors ${
                              dubFilter === tab.id
                                ? "bg-accent font-semibold text-accent-ink"
                                : "text-muted hover:text-ink"
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {streamsLoading ? (
                    <div className="flex items-center gap-2 py-2 text-xs text-muted">
                      <Loader2 size={15} className="animate-spin text-accent" />
                      <span>Поиск источников…</span>
                    </div>
                  ) : streamsError ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rosewarn/40 bg-rosewarn/10 px-3 py-2.5 text-xs text-ink">
                      <span>{streamsError}</span>
                      <button
                        type="button"
                        onClick={() =>
                          void loadStreamsFor(
                            detail.summary.kind,
                            detail.summary.id,
                            detail.summary.name,
                            season,
                            episode,
                            false
                          )
                        }
                        className="rounded border border-rosewarn/50 bg-elevated px-2.5 py-1 font-medium text-ink hover:border-accent"
                      >
                        Повторить
                      </button>
                    </div>
                  ) : streams.length === 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-line bg-canvas/50 px-3 py-3 text-xs text-muted">
                      <span>Источники не найдены. Попробуйте повторить или подключить аддон Stremio.</span>
                      <button
                        type="button"
                        onClick={() =>
                          void loadStreamsFor(
                            detail.summary.kind,
                            detail.summary.id,
                            detail.summary.name,
                            season,
                            episode,
                            false
                          )
                        }
                        className="rounded border border-line bg-elevated px-2.5 py-1 font-medium text-ink hover:border-accent"
                      >
                        Повторить
                      </button>
                    </div>
                  ) : filteredStreams.length === 0 ? (
                    <p className="rounded-md border border-dashed border-line bg-canvas/50 px-3 py-3 text-xs text-muted">
                      Нет озвучек по выбранному фильтру.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {filteredStreams.map((st) => {
                        const isDirect = st.streamKind === "directVideo";
                        const isSelected = activeStreamId === st.id;
                        return (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() =>
                              launchOption(
                                st,
                                detail.summary.name,
                                detail.summary.kind === "series"
                                  ? `S${season}E${episode}`
                                  : "",
                                episode
                              )
                            }
                            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs transition-colors ${
                              isSelected
                                ? "border-accent bg-accent/15 font-semibold text-accent"
                                : isDirect
                                  ? "border-accent/40 bg-elevated text-ink hover:border-accent"
                                  : "border-line bg-elevated text-ink hover:border-accent/60"
                            }`}
                          >
                            <span>{st.label}</span>
                            {st.uhd && (
                              <span className="rounded bg-accent/20 px-1 py-0.2 text-[9px] font-bold text-accent">
                                4K
                              </span>
                            )}
                            {(st.subtitles?.length ?? 0) > 0 && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-white/10 px-1 py-0.2 text-[9px] text-muted">
                                <Subtitles size={9} />
                                <span>CC</span>
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Seasons & Episodes for Series */}
                {detail.summary.kind === "series" && detail.seasons.length > 0 && (
                  <div className="space-y-4 pt-2">
                    <div className="flex flex-wrap gap-1.5">
                      {detail.seasons.map((sNum) => (
                        <button
                          key={sNum}
                          type="button"
                          onClick={() => {
                            setSeason(sNum);
                            const firstEp =
                              detail.episodes.find((e) => e.season === sNum)
                                ?.episode ?? 1;
                            setEpisode(firstEp);
                            void loadStreamsFor(
                              detail.summary.kind,
                              detail.summary.id,
                              detail.summary.name,
                              sNum,
                              firstEp,
                              Boolean(activeStream)
                            );
                          }}
                          className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
                            season === sNum
                              ? "border-accent bg-accent text-accent-ink"
                              : "border-line bg-elevated text-ink hover:border-accent/60"
                          }`}
                        >
                          {t.cinemaSeason} {sNum}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {seasonEpisodes.map((ep) => {
                        const active = ep.episode === episode;
                        return (
                          <button
                            key={ep.id}
                            type="button"
                            onClick={() => {
                              setEpisode(ep.episode);
                              void loadStreamsFor(
                                detail.summary.kind,
                                detail.summary.id,
                                detail.summary.name,
                                season,
                                ep.episode,
                                true
                              );
                            }}
                            className={`flex items-center gap-3 rounded-lg border p-2 text-left transition-colors ${
                              active
                                ? "border-accent bg-accent/15"
                                : "border-line bg-elevated/60 hover:border-accent/60"
                            }`}
                          >
                            {ep.thumbnail && (
                              <img
                                src={ep.thumbnail}
                                alt={ep.title}
                                loading="lazy"
                                decoding="async"
                                className="h-14 w-24 shrink-0 rounded object-cover"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <span className="text-[11px] font-semibold text-accent">
                                {t.cinemaEpisode} {ep.episode}
                              </span>
                              <p className="line-clamp-2 text-xs font-medium text-ink">
                                {ep.title}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              {detail.cast.length > 0 && (
                <section className="space-y-2">
                  <h2 className="text-lg font-semibold tracking-tight text-ink">
                    {t.cinemaCast}
                  </h2>
                  <div className="flex flex-wrap gap-2">
                    {detail.cast.slice(0, 12).map((actor) => (
                      <span
                        key={actor}
                        className="rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink"
                      >
                        {actor}
                      </span>
                    ))}
                  </div>
                </section>
              )}

              <ReviewsSection
                targetType="cinema"
                targetId={detail.summary.id}
                targetTitle={detail.summary.name}
                targetCover={detail.summary.poster}
                profile={profile ?? null}
                onRequestAuth={onRequestAuth}
                onNotify={onNotify}
              />
            </div>
          </>
        )}

        {/* Trailer Modal */}
        {trailerOpen && detail && (detail.trailerYoutubeId || detail.trailerIframeUrl) && (
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setTrailerOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
          >
            <div className="w-full max-w-4xl overflow-hidden rounded-xl border border-line bg-surface">
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                <span className="truncate text-sm font-semibold text-ink">
                  Трейлер · {detail.summary.name}
                </span>
                <button
                  type="button"
                  onClick={() => setTrailerOpen(false)}
                  className="rounded p-1 text-muted hover:text-ink"
                >
                  <X size={16} />
                </button>
              </div>
              <div className="aspect-video w-full bg-black">
                <iframe
                  src={
                    detail.trailerYoutubeId
                      ? `https://www.youtube-nocookie.com/embed/${detail.trailerYoutubeId}?autoplay=1`
                      : detail.trailerIframeUrl || ""
                  }
                  title="Трейлер"
                  allow="autoplay; fullscreen; encrypted-media"
                  allowFullScreen
                  className="h-full w-full border-0"
                />
              </div>
            </div>
          </div>
        )}

        {/* Stremio Addons Modal */}
        {addonsOpen && (
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => {
              if (e.target === e.currentTarget) setAddonsOpen(false);
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          >
            <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-md">
              <div className="flex shrink-0 items-center justify-between border-b border-line px-5 py-3.5">
                <div>
                  <h2 className="text-lg font-semibold text-ink">
                    {lang === "ru" ? "Источники и озвучки" : t.cinemaAddons}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted">
                    Поддерживается открытый протокол Stremio (manifest.json) —
                    можно подключить любые русские озвучки (LostFilm, HDRezka,
                    TorrServer, Jellyfin).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAddonsOpen(false)}
                  className="rounded p-1 text-muted hover:text-ink"
                >
                  <X size={18} />
                </button>
              </div>
              <div className="space-y-2.5 overflow-y-auto p-5">
                {addons.map((ad, idx) => (
                  <div
                    key={ad.id || `addon-${idx}`}
                    className="flex flex-col gap-2 rounded border border-line bg-canvas/60 p-2.5 sm:flex-row sm:items-center"
                  >
                    <input
                      type="text"
                      value={ad.name}
                      onChange={(e) =>
                        setAddons((prev) =>
                          prev.map((x, i) =>
                            i === idx ? { ...x, name: e.target.value } : x
                          )
                        )
                      }
                      placeholder="Название"
                      className="w-full rounded border border-line bg-elevated px-2 py-1.5 text-xs text-ink sm:w-40 sm:shrink-0"
                    />
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <input
                        type="url"
                        value={ad.manifestOrBaseUrl}
                        onChange={(e) =>
                          setAddons((prev) =>
                            prev.map((x, i) =>
                              i === idx
                                ? { ...x, manifestOrBaseUrl: e.target.value }
                                : x
                            )
                          )
                        }
                        placeholder="https://.../manifest.json"
                        className="min-w-0 flex-1 rounded border border-line bg-elevated px-2 py-1.5 text-xs text-ink"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setAddons((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="shrink-0 p-1 text-muted hover:text-rosewarn"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setAddons((prev) => [
                      ...prev,
                      {
                        id: `addon-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        name: "Stremio Addon",
                        manifestOrBaseUrl: "https://",
                        enabled: true,
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1.5 rounded-md border border-line bg-elevated px-3 py-1.5 text-xs text-ink hover:border-accent"
                >
                  <Plus size={14} />
                  <span>Добавить аддон</span>
                </button>
              </div>
              <div className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3">
                <button
                  type="button"
                  onClick={() => setAddonsOpen(false)}
                  className="px-3 py-1.5 text-xs text-muted hover:text-ink"
                >
                  Отмена
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveAddons()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink"
                >
                  <Save size={14} />
                  <span>Сохранить</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    );
  }

  // =================== MOVIES & SERIES CATALOG (100,000+ TITLES) ===================
  return (
    <main ref={mainScrollRef} className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-5">
      <div className="mx-auto max-w-[1440px] space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2.5 sm:justify-start sm:gap-3">
            <div className="flex shrink-0 items-center gap-2">
              {isCartoons ? (
                <Sparkles size={19} className="shrink-0 text-accent" />
              ) : (
                <Clapperboard size={19} className="shrink-0 text-accent" />
              )}
              <h1 className="whitespace-nowrap text-xl font-bold tracking-tight text-ink sm:text-2xl">
                {isCartoons ? t.navCartoons : t.navCinema}
              </h1>
            </div>

            <div className="flex shrink-0 rounded-lg border border-line bg-surface p-0.5">
              <button
                type="button"
                onClick={() => {
                  setKind("all");
                  setPage(1);
                }}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  kind === "all"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                <span>Все</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setKind("series");
                  setPage(1);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  kind === "series"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Tv size={13} />
                <span>{isCartoons ? "Мультсериалы" : t.cinemaSeries}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setKind("movie");
                  setPage(1);
                }}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  kind === "movie"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Film size={13} />
                <span>{isCartoons ? "Полнометражные" : t.cinemaMovies}</span>
              </button>
            </div>
          </div>

          <div className="flex w-full max-w-xl items-center gap-2">
            <ContextualSearchInput
              value={query}
              onChange={(next) => {
                setQuery(next);
                setPage(1);
              }}
              onSubmit={(q) => {
                setQuery(q);
                setPage(1);
              }}
              fetchSuggestions={handleLoadSuggestions}
              onSelectSuggestion={(s) => {
                const [sKind, sId] = s.id.split("::");
                if (sId) void openTitle(sKind || "movie", sId);
              }}
              placeholder={
                isCartoons
                  ? "Поиск мультфильмов и мультсериалов (RU / UA / EN)..."
                  : "Поиск фильмов и сериалов (RU / UA / EN)..."
              }
              shortcutTarget
              className="flex-1"
            />
            <button
              type="button"
              onClick={() => void openAddonsModal()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:border-accent"
            >
              <Plug size={14} className="text-accent" />
              <span className="hidden sm:inline">{lang === "ru" ? "Источники и озвучки" : t.cinemaAddons}</span>
            </button>
          </div>
        </div>

        {/* Genre / Year / Sort Filter Bar (zero native white <select>!) */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-44">
            <SelectMenu
              value={genre}
              options={genreOptions}
              onChange={(v) => {
                setGenre(v);
                setPage(1);
              }}
            />
          </div>
          <div className="w-32">
            <SelectMenu
              value={year}
              options={YEAR_OPTIONS}
              onChange={(v) => {
                setYear(v);
                setPage(1);
              }}
            />
          </div>
          <div className="w-48">
            <SelectMenu
              value={sort}
              options={SORT_OPTIONS}
              onChange={(v) => {
                setSort(v as "popular" | "rating" | "year" | "views");
                setPage(1);
              }}
            />
          </div>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setGenre("");
                setYear("");
                setSort("popular");
                setPage(1);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-2 text-xs text-muted hover:border-accent hover:text-ink"
            >
              <RotateCcw size={12} />
              <span>Сбросить</span>
            </button>
          )}
          <div className="ml-auto flex items-center gap-2 text-[11px] text-muted">
            {sources.length > 0 && <span>{sources.join(" · ")}</span>}
            <span className="tabular-nums">Стр. {page}</span>
          </div>
        </div>

        {/* Instant Iconic Hits Strip */}
        <div className="no-scrollbar -mx-3.5 flex flex-nowrap gap-2 overflow-x-auto px-3.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
          {(isCartoons ? CARTOON_SHORTCUTS : FEATURED_SHORTCUTS).map((hit) => (
            <button
              key={hit.id}
              type="button"
              onClick={() => void openTitle(hit.kind, hit.id)}
              className="shrink-0 whitespace-nowrap rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
            >
              {hit.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rosewarn/40 bg-surface p-4 text-xs text-ink">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadCatalog(page, false)}
              className="rounded-md border border-rosewarn/50 bg-elevated px-3 py-1.5 font-medium text-ink hover:border-accent"
            >
              Повторить
            </button>
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {Array.from({ length: 18 }).map((_, i) => (
              <div key={i} className="rounded-lg border border-line/60 bg-surface">
                <div className="aspect-[2/3] animate-pulse rounded-t-[7px] bg-elevated" />
                <div className="space-y-2 p-3">
                  <div className="h-4 w-4/5 animate-pulse rounded bg-elevated" />
                </div>
              </div>
            ))}
          </div>
        ) : !error && items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface/50 px-5 py-14 text-center">
            <p className="text-sm font-medium text-ink">Ничего не найдено</p>
            <p className="mt-1 text-xs text-muted">
              Попробуйте изменить запрос, жанр или год.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setGenre("");
                  setYear("");
                  setSort("popular");
                  setPage(1);
                }}
                className="mt-3 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink"
              >
                Сбросить фильтры
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void openTitle(item.kind, item.id)}
                  className="akari-card group flex flex-col rounded-lg border border-line/80 bg-surface text-left transition-colors hover:border-accent"
                >
                  <div className="relative aspect-[2/3] w-full overflow-hidden rounded-t-[7px] bg-elevated">
                    <SafeImage
                      src={item.poster}
                      alt={item.name}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                    {(item.imdbRating || item.kpRating) && (
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-black/85 px-1.5 py-0.5 text-[11px] font-bold text-accent">
                        <Star size={10} className="fill-current" />
                        <span>{item.imdbRating || `KP ${item.kpRating}`}</span>
                      </span>
                    )}
                    {item.releaseInfo && (
                      <span className="absolute right-2 top-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] tabular-nums text-white">
                        {item.releaseInfo}
                      </span>
                    )}
                    <span className="absolute bottom-2 left-2 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-white/90">
                      {isCartoons
                        ? item.kind === "movie"
                          ? "Мультфильм"
                          : "Мультсериал"
                        : item.kind === "movie"
                          ? "Фильм"
                          : "Сериал"}
                      {item.lastSeason ? ` · ${item.lastSeason} сез.` : ""}
                    </span>
                  </div>
                  <div className="flex flex-1 flex-col justify-between gap-1.5 p-3">
                    <div>
                      <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-ink group-hover:text-accent">
                        {item.name}
                      </h3>
                      {item.originalName && item.originalName !== item.name && (
                        <p className="mt-0.5 truncate text-[11px] text-muted">
                          {item.originalName}
                        </p>
                      )}
                    </div>
                    {item.genres.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.genres.slice(0, 2).map((g) => (
                          <span
                            key={g}
                            className="rounded bg-elevated px-1.5 py-0.5 text-[11px] text-muted"
                          >
                            {localizeCinemaGenre(g, lang)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </button>
              ))}
            </div>

            {/* Pagination Controls */}
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2 pb-4">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => {
                  setPage((p) => Math.max(1, p - 1));
                  mainScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:border-accent disabled:opacity-40"
              >
                <ChevronLeft size={14} />
                <span>Назад</span>
              </button>

              <span className="rounded-lg border border-line bg-elevated px-3.5 py-2 text-xs font-semibold tabular-nums text-ink">
                Страница {page} · {items.length} на экране
              </span>

              {hasNextPage && (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadCatalog(loadedPage + 1, true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-accent/60 bg-accent/15 px-3.5 py-2 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-50"
                >
                  {loadingMore && <Loader2 size={13} className="animate-spin" />}
                  <span>Показать ещё</span>
                </button>
              )}

              <button
                type="button"
                disabled={!hasNextPage || loading}
                onClick={() => {
                  setPage((p) => p + 1);
                  mainScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:border-accent disabled:opacity-40"
              >
                <span>Далее</span>
                <ChevronRight size={14} />
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
