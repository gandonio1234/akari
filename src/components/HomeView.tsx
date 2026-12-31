import { memo, useEffect, useMemo, useState } from "react";
import {
  ChevronRight,
  Clock,
  Crown,
  Flame,
  Info,
  Loader2,
  Play,
  Radio,
  Shuffle,
  Trash2,
  Trophy,
} from "lucide-react";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import {
  formatCountdown,
  formatTimecode,
  pickDisplayTitle,
  pickSubTitle,
  type HomeShowcase,
  type WatchProgress,
} from "../types/anime";
import { AnimeCard } from "./AnimeCard";
import { ContextualSearchInput } from "./ContextualSearchInput";
import { StarRating } from "./StarRating";

interface HomeViewProps {
  showcase: HomeShowcase | null;
  loading: boolean;
  error: string | null;
  lang: LangCode;
  watchHistory: WatchProgress[];
  onlyGenreChampions?: boolean;
  onSelectAnime: (animeId: number, autoWatch?: boolean) => void;
  onOpenCatalogGenre: (genre: string) => void;
  onOpenCatalog: (sort?: string) => void;
  onOpenOngoing?: () => void;
  onRemoveHistory: (anilistId: number) => void;
  onRetry: () => void;
}

export const HomeView = memo(function HomeView({
  showcase,
  loading,
  error,
  lang,
  watchHistory,
  onlyGenreChampions = false,
  onSelectAnime,
  onOpenCatalogGenre,
  onOpenCatalog,
  onOpenOngoing,
  onRemoveHistory,
  onRetry,
}: HomeViewProps) {
  const t = DICTIONARIES[lang];
  const [heroIdx, setHeroIdx] = useState(0);
  const [genreQuery, setGenreQuery] = useState("");
  const [nowEpochSec, setNowEpochSec] = useState(() =>
    Math.floor(Date.now() / 1000)
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNowEpochSec(Math.floor(Date.now() / 1000));
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  const heroList = showcase?.hero ?? [];
  useEffect(() => {
    if (onlyGenreChampions || heroList.length <= 1) return;
    const id = window.setInterval(() => {
      if (!document.hidden) setHeroIdx((prev) => (prev + 1) % heroList.length);
    }, 8000);
    return () => window.clearInterval(id);
  }, [onlyGenreChampions, heroList.length]);

  const filteredChampions = useMemo(() => {
    const list = showcase?.genreChampions ?? [];
    const q = genreQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(({ genre, anime }) => {
      const hay = `${genre} ${t.genres[genre] ?? ""} ${anime.title.russian ?? ""} ${anime.title.romaji} ${anime.title.english ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [showcase?.genreChampions, genreQuery, t.genres]);

  if (loading && !showcase) {
    return (
      <div className="flex flex-1 items-center justify-center p-16 text-muted">
        <Loader2 size={26} className="animate-spin text-accent" />
      </div>
    );
  }

  if (error && !showcase) {
    return (
      <div className="mx-auto max-w-xl p-10 text-center">
        <p className="text-sm text-ink">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink"
        >
          {t.retry}
        </button>
      </div>
    );
  }

  if (!showcase) return null;

  if (onlyGenreChampions) {
    return (
      <main className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
        <div className="mx-auto max-w-7xl space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Crown size={20} className="text-accent" />
              <h1 className="text-2xl font-bold tracking-tight text-ink">
                {t.topByGenre}
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <ContextualSearchInput
                value={genreQuery}
                onChange={setGenreQuery}
                placeholder="Поиск жанра или аниме"
                shortcutTarget
                debounceMs={150}
                className="w-full sm:w-64"
              />
              <button
                type="button"
                onClick={() => onOpenCatalog("SCORE_DESC")}
                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent hover:underline"
              >
                <span>{lang === "ru" ? "Весь каталог" : t.openAll}</span>
                <ChevronRight size={14} />
              </button>
            </div>
          </div>

          {filteredChampions.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-line bg-surface/40 px-6 py-16 text-center">
              <Crown size={26} className="text-muted/60" />
              <p className="text-sm font-medium text-ink">{t.noResults}</p>
              <button
                type="button"
                onClick={() => (genreQuery ? setGenreQuery("") : onRetry())}
                className="rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
              >
                {genreQuery ? "Сбросить поиск" : t.retry}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {filteredChampions.map(({ genre, anime }) => (
                <div key={genre} className="space-y-1.5">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-xs font-semibold text-ink">
                      {t.genres[genre] ?? genre}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenCatalogGenre(genre)}
                      className="text-[11px] text-accent hover:underline"
                    >
                      {t.openAll}
                    </button>
                  </div>
                  <AnimeCard
                    anime={anime}
                    lang={lang}
                    nowEpochSec={nowEpochSec}
                    genreChampionLabel={`${t.topGenreBadge} · ${t.genres[genre] ?? genre}`}
                    onSelect={onSelectAnime}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </main>
    );
  }

  const safeHeroIdx = heroList.length > 0 ? heroIdx % heroList.length : 0;
  const activeHero = heroList[safeHeroIdx];
  const heroAiring = activeHero?.nextAiringEpisode;

  return (
    <main className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1440px] space-y-8 px-3.5 py-4 pb-14 sm:space-y-10 sm:px-6 sm:py-6">
        {/* Full-bleed Hero Spotlight */}
        {activeHero && (
          <section className="relative overflow-hidden rounded-lg border border-line bg-surface">
            <div className="relative min-h-[340px] w-full sm:min-h-[390px]">
              {(activeHero.bannerImage || activeHero.coverImage) && (
                <img
                  src={activeHero.bannerImage ?? activeHero.coverImage ?? ""}
                  alt=""
                  decoding="async"
                  className="absolute inset-0 h-full w-full object-cover object-center"
                />
              )}
              <div className="absolute inset-0 bg-gradient-to-r from-[#090b10] via-[#090b10]/85 to-[#090b10]/25" />
              <div className="absolute inset-0 bg-gradient-to-t from-[#090b10] via-transparent to-transparent" />

              <div className="relative z-10 flex h-full min-h-[340px] max-w-2xl flex-col justify-end gap-3.5 p-5 pb-12 sm:min-h-[390px] sm:gap-4 sm:p-9">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded bg-accent px-2 py-0.5 text-xs font-bold text-accent-ink">
                    <Crown size={12} />
                    <span>#{safeHeroIdx + 1} · {t.heroTopLabel}</span>
                  </span>
                  {activeHero.seasonYear && (
                    <span className="rounded bg-white/10 px-2 py-0.5 text-xs font-medium text-white">
                      {activeHero.seasonYear}
                    </span>
                  )}
                  {heroAiring && heroAiring.airingAt > nowEpochSec && (
                    <span className="inline-flex items-center gap-1 rounded border border-accent/40 bg-black/70 px-2 py-0.5 text-xs font-semibold tabular-nums text-accent">
                      <Radio size={12} />
                      <span>
                        {t.epShort} {heroAiring.episode} ·{" "}
                        {formatCountdown(heroAiring.airingAt, nowEpochSec)}
                      </span>
                    </span>
                  )}
                  {activeHero.averageScore != null && (
                    <div className="rounded bg-black/55 px-2 py-0.5">
                      <StarRating
                        stars={activeHero.starRating}
                        averageScore={activeHero.averageScore}
                        showNumeric
                        size="sm"
                      />
                    </div>
                  )}
                </div>

                <div>
                  <h1 className="text-2xl font-bold leading-tight tracking-tight text-white sm:text-4xl">
                    {pickDisplayTitle(activeHero.title, lang).replace(/●{2,}/g, "…")}
                  </h1>
                  {pickSubTitle(activeHero.title, lang) && (
                    <p className="mt-1 font-serifjp text-sm text-white/70">
                      {pickSubTitle(activeHero.title, lang)?.replace(/●{2,}/g, "…")}
                    </p>
                  )}
                </div>

                {activeHero.descriptionShort && (
                  <p className="line-clamp-3 text-sm leading-relaxed text-white/80">
                    {(() => {
                      const raw = activeHero.descriptionShort.trim();
                      if (/(?:\.{3}|…)$/.test(raw)) {
                        return raw.replace(/\s+\S*(?:\.{3}|…)$/, (m, offset) =>
                          offset > 60 && m.length <= 24 ? "…" : m
                        );
                      }
                      if (raw.length >= 180 && !/[.!?]$/.test(raw)) {
                        return `${raw.replace(/\s+\S*$/, "")}…`;
                      }
                      return raw;
                    })()}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {activeHero.genres.slice(0, 4).map((g) => (
                    <span
                      key={g}
                      className="rounded border border-white/15 bg-white/10 px-2 py-0.5 text-xs text-white/90"
                    >
                      {t.genres[g] ?? g}
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => onSelectAnime(activeHero.id, true)}
                    className="inline-flex items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-strong"
                  >
                    <Play size={16} className="fill-current" />
                    <span>{t.watchNow}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectAnime(activeHero.id, false)}
                    className="inline-flex items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-white/20"
                  >
                    <Info size={16} />
                    <span>{t.details}</span>
                  </button>
                  <button
                    type="button"
                    title="Случайное аниме с высоким рейтингом"
                    onClick={() => {
                      const pool = [
                        ...showcase.hero,
                        ...showcase.topRanked,
                        ...showcase.trending,
                        ...showcase.genreChampions.map((g) => g.anime),
                      ];
                      const unique = Array.from(
                        new Map(pool.map((a) => [a.id, a])).values()
                      ).filter((a) => a.id !== activeHero.id);
                      const pick =
                        unique[Math.floor(Math.random() * unique.length)] ?? activeHero;
                      if (pick) onSelectAnime(pick.id, false);
                    }}
                    className="inline-flex items-center gap-2 rounded-lg border border-accent/40 bg-black/55 px-3.5 py-2.5 text-sm font-medium text-accent transition-colors hover:bg-accent/15"
                  >
                    <Shuffle size={15} />
                    <span>Что посмотреть?</span>
                  </button>

                  {activeHero.mainCharacters.length > 0 && (
                    <div className="ml-1 hidden items-center -space-x-2 sm:flex">
                      {activeHero.mainCharacters.slice(0, 3).map((ch) => (
                        <div
                          key={ch.id}
                          title={ch.name}
                          className="h-9 w-9 overflow-hidden rounded-full border-2 border-[#090b10] bg-elevated shadow"
                        >
                          {ch.imageUrl && (
                            <img
                              src={ch.imageUrl}
                              alt={ch.name}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover object-top"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Carousel selectors */}
              {heroList.length > 1 && (
                <div className="absolute bottom-5 right-6 z-10 flex items-center gap-1.5">
                  {heroList.map((item, idx) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-label={item.title.romaji}
                      onClick={() => setHeroIdx(idx)}
                      className={`h-2 rounded-full transition-[width,background-color] duration-150 ${
                        idx === safeHeroIdx
                          ? "w-7 bg-accent"
                          : "w-2 bg-white/40 hover:bg-white/70"
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Continue Watching (SQLite exact resume position) */}
        {watchHistory.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Clock size={17} className="text-accent" />
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {t.continueWatching}
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {watchHistory.slice(0, 4).map((item) => {
                const pct =
                  item.durationSec > 0
                    ? Math.min(
                        100,
                        Math.round((item.positionSec / item.durationSec) * 100)
                      )
                    : 0;
                const label =
                  (lang === "ru" || lang === "uk") && item.titleRussian
                    ? item.titleRussian
                    : item.titleRomaji;

                return (
                  <div
                    key={item.anilistId}
                    className="group relative flex items-center gap-3 rounded-lg border border-line bg-surface p-2.5 transition-colors hover:border-accent/60"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectAnime(item.anilistId, true)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <div className="relative h-16 w-12 shrink-0 overflow-hidden rounded bg-elevated">
                        {item.coverImage && (
                          <img
                            src={item.coverImage}
                            alt={label}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        )}
                        <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
                          <Play size={16} className="fill-white text-white" />
                        </div>
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="truncate text-sm font-semibold text-ink group-hover:text-accent">
                          {label}
                        </p>
                        <p className="truncate text-xs text-muted">
                          {t.epShort} {item.episode} · {item.voiceoverName}
                        </p>
                        <div className="flex items-center justify-between text-[11px] tabular-nums text-muted">
                          <span className="font-medium text-accent">
                            {formatTimecode(item.positionSec)}
                          </span>
                          {item.durationSec > 0 && (
                            <span>{formatTimecode(item.durationSec)}</span>
                          )}
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded bg-elevated">
                          <div
                            className="h-full bg-accent"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveHistory(item.anilistId)}
                      aria-label="Remove"
                      className="rounded p-1 text-muted opacity-100 transition-opacity hover:text-rosewarn sm:opacity-0 sm:group-hover:opacity-100"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Airing Ongoing Schedule with Live Episode Countdown */}
        {showcase.airingSoon && showcase.airingSoon.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Radio size={17} className="text-accent" />
                <h2 className="text-lg font-semibold tracking-tight text-ink">
                  {t.airingSchedule}
                </h2>
              </div>
              <button
                type="button"
                onClick={() =>
                  onOpenOngoing
                    ? onOpenOngoing()
                    : onOpenCatalog("TRENDING_DESC")
                }
                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
              >
                <span>{t.openAll}</span>
                <ChevronRight size={14} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
              {showcase.airingSoon.slice(0, 12).map((anime) => (
                <AnimeCard
                  key={anime.id}
                  anime={anime}
                  lang={lang}
                  nowEpochSec={nowEpochSec}
                  onSelect={onSelectAnime}
                />
              ))}
            </div>
          </section>
        )}

        {/* #1 Champion by Genre */}
        {showcase.genreChampions.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Crown size={18} className="text-accent" />
                <h2 className="text-lg font-semibold tracking-tight text-ink">
                  {t.topByGenre}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onOpenCatalog("SCORE_DESC")}
                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
              >
                <span>{t.openAll}</span>
                <ChevronRight size={14} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
              {showcase.genreChampions.map(({ genre, anime }) => (
                <AnimeCard
                  key={genre}
                  anime={anime}
                  lang={lang}
                  nowEpochSec={nowEpochSec}
                  genreChampionLabel={`${t.topGenreBadge} · ${t.genres[genre] ?? genre}`}
                  onSelect={onSelectAnime}
                />
              ))}
            </div>
          </section>
        )}

        {/* Top Rated #1..#12 */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Trophy size={18} className="text-accent" />
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {t.topRanked}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onOpenCatalog("SCORE_DESC")}
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <span>{t.openAll}</span>
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {showcase.topRanked.slice(0, 12).map((anime, index) => (
              <AnimeCard
                key={anime.id}
                anime={anime}
                lang={lang}
                nowEpochSec={nowEpochSec}
                rankBadge={index + 1}
                onSelect={onSelectAnime}
              />
            ))}
          </div>
        </section>

        {/* Trending Now */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Flame size={18} className="text-accent" />
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {t.trendingNow}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onOpenCatalog("TRENDING_DESC")}
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <span>{t.openAll}</span>
              <ChevronRight size={14} />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {showcase.trending.slice(0, 12).map((anime) => (
              <AnimeCard
                key={anime.id}
                anime={anime}
                lang={lang}
                nowEpochSec={nowEpochSec}
                onSelect={(id) => onSelectAnime(id)}
              />
            ))}
          </div>
        </section>
      </div>
    </main>
  );
});
