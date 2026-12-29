import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Clapperboard,
  Film,
  Loader2,
  Play,
  Plug,
  Plus,
  Save,
  Search,
  Star,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import {
  fetchCinemaCatalog,
  fetchCinemaDetail,
  fetchCinemaStreams,
  loadCinemaAddons,
  saveCinemaAddons,
} from "../api/tauri";
import { useDebounce } from "../hooks/useDebounce";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import type { AkariUserProfile } from "../cloud/types";
import { ReviewsSection } from "./ReviewsSection";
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
  profile?: AkariUserProfile | null;
  onRequestAuth?: () => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

const FEATURED_SHORTCUTS = [
  { label: "Пацаны (The Boys)", kind: "series" as const, id: "tt1190634" },
  { label: "Во все тяжкие (Breaking Bad)", kind: "series" as const, id: "tt0903747" },
  { label: "Дюна: Часть 2", kind: "movie" as const, id: "tt15239678" },
  { label: "Острые козырьки", kind: "series" as const, id: "tt2442560" },
  { label: "Очень странные дела", kind: "series" as const, id: "tt4574334" },
  { label: "Фоллаут", kind: "series" as const, id: "tt12637874" },
  { label: "Декстер", kind: "series" as const, id: "tt0773262" },
  { label: "Игра престолов", kind: "series" as const, id: "tt0944947" },
  { label: "Интерстеллар", kind: "movie" as const, id: "tt0816692" },
];

export function CinemaView({ lang, offlineMode, profile, onRequestAuth, onNotify }: CinemaViewProps) {
  const t = DICTIONARIES[lang];
  const [kind, setKind] = useState<"series" | "movie">("series");
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebounce(query.trim(), 350);

  const [items, setItems] = useState<CinemaSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
  const [dubFilter, setDubFilter] = useState<"all" | "ru" | "ua" | "orig">("all");
  const [preferredDubId, setPreferredDubId] = useState<string | null>(null);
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

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchCinemaCatalog(
        kind,
        debouncedQuery || null,
        null,
        offlineMode
      );
      setItems(list);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [kind, debouncedQuery, offlineMode]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  // Android Back button support inside Cinema detail / Addons modal
  useEffect(() => {
    const win = window as unknown as { __akariSubBack?: () => boolean };
    win.__akariSubBack = () => {
      if (addonsOpen) {
        setAddonsOpen(false);
        return true;
      }
      if (selected) {
        detailReqIdRef.current += 1;
        streamsReqIdRef.current += 1;
        setSelected(null);
        setActiveStream(null);
        return true;
      }
      return false;
    };
    return () => {
      delete win.__akariSubBack;
    };
  }, [addonsOpen, selected]);

  // Close Stremio Addons modal on Escape
  useEffect(() => {
    if (!addonsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAddonsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addonsOpen]);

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
      const firstSeason = d.seasons[0] ?? 1;
      setSeason(firstSeason);
      const firstEp =
        d.episodes.find((e) => e.season === firstSeason)?.episode ?? 1;
      setEpisode(firstEp);
      await loadStreamsFor(targetKind, imdbId, d.summary.name, firstSeason, firstEp, false);
    } catch (e) {
      if (reqId === detailReqIdRef.current) onNotify(String(e), "error");
    } finally {
      if (reqId === detailReqIdRef.current) setDetailLoading(false);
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
    });
  }

  const filteredStreams = useMemo(
    () =>
      streams.filter((st) => {
        const l = st.label.toLowerCase();
        if (dubFilter === "ru") return l.includes("[ru]");
        if (dubFilter === "ua") return l.includes("[ua]") || l.includes("укр");
        if (dubFilter === "orig") {
          return (
            l.includes("оригинал") ||
            l.includes("original") ||
            l.includes("vidsrc") ||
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
                  <div className="w-36 shrink-0 rounded-lg border border-line bg-elevated shadow-md sm:w-44">
                    {detail.summary.poster && (
                      <img
                        src={detail.summary.poster}
                        alt={detail.summary.name}
                        className="aspect-[2/3] w-full rounded-[7px] object-cover"
                      />
                    )}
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
                          {detail.runtime}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {detail.summary.genres.map((g) => (
                        <span
                          key={g}
                          className="rounded border border-line bg-surface/80 px-2 py-0.5 text-xs text-muted"
                        >
                          {g}
                        </span>
                      ))}
                    </div>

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
                      <button
                        type="button"
                        onClick={() => void openAddonsModal()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-xs font-medium text-ink hover:border-accent"
                      >
                        <Plug size={14} className="text-accent" />
                        <span>{t.cinemaAddons}</span>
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

                    {streams.length > 3 && (
                      <div className="flex rounded-md border border-line bg-elevated p-0.5 text-xs">
                        {(
                          [
                            { id: "all", label: "Все" },
                            { id: "ru", label: "Русский [RU]" },
                            { id: "ua", label: "Українська [UA]" },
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
                            className={`rounded-md border px-3 py-1.5 text-xs transition-colors ${
                              activeStream?.voiceoverName === st.label
                                ? "border-accent bg-accent/15 font-semibold text-accent"
                                : isDirect
                                  ? "border-accent/40 bg-elevated text-ink hover:border-accent"
                                  : "border-line bg-elevated text-ink hover:border-accent/60"
                            }`}
                          >
                            {st.label}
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
                    {t.cinemaAddons}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted">
                    Поддерживается открытый протокол Stremio (`manifest.json`) —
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

  // =================== MOVIES & SERIES CATALOG ===================
  return (
    <main className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-5">
      <div className="mx-auto max-w-[1440px] space-y-4 sm:space-y-6">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center justify-between gap-2.5 sm:justify-start sm:gap-3">
            <div className="flex shrink-0 items-center gap-2">
              <Clapperboard size={19} className="shrink-0 text-accent" />
              <h1 className="whitespace-nowrap text-xl font-bold tracking-tight text-ink sm:text-2xl">
                {t.navCinema}
              </h1>
            </div>

            <div className="flex shrink-0 rounded-lg border border-line bg-surface p-0.5">
              <button
                type="button"
                onClick={() => setKind("series")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  kind === "series"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Tv size={13} />
                <span>{t.cinemaSeries}</span>
              </button>
              <button
                type="button"
                onClick={() => setKind("movie")}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  kind === "movie"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Film size={13} />
                <span>{t.cinemaMovies}</span>
              </button>
            </div>
          </div>

          <div className="flex w-full max-w-lg items-center gap-2">
            <div className="relative flex-1">
              <Search
                size={15}
                className="pointer-events-none absolute left-3 top-2.5 text-muted"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t.cinemaSearchPlaceholder}
                className="w-full rounded-lg border border-line bg-surface py-2 pl-9 pr-3 text-sm text-ink placeholder:text-muted/75 focus:border-accent focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => void openAddonsModal()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:border-accent"
            >
              <Plug size={14} className="text-accent" />
              <span className="hidden sm:inline">{t.cinemaAddons}</span>
            </button>
          </div>
        </div>

        {/* Instant Iconic Hits Strip (horizontal swipe on phones, wrap on desktop) */}
        <div className="no-scrollbar -mx-3.5 flex flex-nowrap gap-2 overflow-x-auto px-3.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
          {FEATURED_SHORTCUTS.map((hit) => (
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
              onClick={() => void loadCatalog()}
              className="rounded-md border border-rosewarn/50 bg-elevated px-3 py-1.5 font-medium text-ink hover:border-accent"
            >
              Повторить
            </button>
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {Array.from({ length: 12 }).map((_, i) => (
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
              Попробуйте изменить поисковый запрос или повторить загрузку каталога.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void openTitle(item.kind, item.id)}
                className="group flex flex-col rounded-lg border border-line/80 bg-surface text-left transition-colors hover:border-accent"
              >
                <div className="relative aspect-[2/3] w-full overflow-hidden rounded-t-[7px] bg-elevated">
                  {item.poster && (
                    <img
                      src={item.poster}
                      alt={item.name}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  )}
                  {item.imdbRating && (
                    <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-black/85 px-1.5 py-0.5 text-[11px] font-bold text-accent">
                      <Star size={10} className="fill-current" />
                      <span>{item.imdbRating}</span>
                    </span>
                  )}
                  {item.releaseInfo && (
                    <span className="absolute right-2 top-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] tabular-nums text-white">
                      {item.releaseInfo}
                    </span>
                  )}
                </div>
                <div className="flex flex-1 flex-col justify-between gap-1.5 p-3">
                  <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-ink group-hover:text-accent">
                    {item.name}
                  </h3>
                  {item.genres.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {item.genres.slice(0, 2).map((g) => (
                        <span
                          key={g}
                          className="rounded bg-elevated px-1.5 py-0.5 text-[11px] text-muted"
                        >
                          {g}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
