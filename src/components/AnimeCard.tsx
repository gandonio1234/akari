import { motion } from "framer-motion";
import { Clock, Crown, Film } from "lucide-react";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import {
  formatCountdown,
  pickDisplayTitle,
  pickSubTitle,
  type AnimeSummary,
} from "../types/anime";
import { ChibiHeroes } from "./ChibiHeroes";
import { StarRating } from "./StarRating";

interface AnimeCardProps {
  anime: AnimeSummary;
  lang: LangCode;
  rankBadge?: number;
  genreChampionLabel?: string;
  nowEpochSec?: number;
  onSelect: (animeId: number) => void;
}

function compactFormat(raw: string | null): string | null {
  if (!raw) return null;
  switch (raw) {
    case "TV":
      return "TV";
    case "MOVIE":
      return "Film";
    case "OVA":
      return "OVA";
    case "ONA":
      return "ONA";
    case "SPECIAL":
      return "SP";
    default:
      return raw;
  }
}

export function AnimeCard({
  anime,
  lang,
  rankBadge,
  genreChampionLabel,
  nowEpochSec,
  onSelect,
}: AnimeCardProps) {
  const t = DICTIONARIES[lang];
  const displayTitle = pickDisplayTitle(anime.title, lang);
  const subTitle = pickSubTitle(anime.title, lang);
  const statusLabel = anime.status
    ? t.statuses[anime.status] ?? anime.status
    : null;
  const formatShort = compactFormat(anime.format);
  const nowSec = nowEpochSec ?? Math.floor(Date.now() / 1000);
  const airing = anime.nextAiringEpisode;

  return (
    <motion.article
      layout
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: "easeOut" }}
      onClick={() => onSelect(anime.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(anime.id);
        }
      }}
      role="button"
      tabIndex={0}
      className="group relative flex cursor-pointer flex-col rounded-lg border border-line/80 bg-surface transition-colors duration-150 hover:border-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {genreChampionLabel && (
        <div className="flex items-center gap-1.5 rounded-t-[7px] border-b border-line bg-elevated/90 px-2.5 py-1.5 text-[11px] font-semibold text-accent">
          <Crown size={12} className="shrink-0" />
          <span className="truncate">{genreChampionLabel}</span>
        </div>
      )}

      <div
        className={`relative aspect-[2/3] w-full overflow-hidden bg-elevated ${
          genreChampionLabel ? "" : "rounded-t-[7px]"
        }`}
      >
        {anime.coverImage ? (
          <img
            src={anime.coverImage}
            alt={displayTitle}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-muted">
            <Film size={28} />
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/75 via-black/25 to-transparent" />

        <div className="absolute left-2 top-2 flex flex-col items-start gap-1">
          {rankBadge != null && (
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                rankBadge === 1
                  ? "bg-accent text-accent-ink"
                  : "bg-black/80 text-white"
              }`}
            >
              {rankBadge === 1 && <Crown size={11} />}
              <span>#{rankBadge}</span>
            </span>
          )}
          {(anime.isAdult || anime.isEcchi) && (
            <span className="rounded bg-rosewarn px-1.5 py-0.5 text-[11px] font-semibold text-white">
              {anime.isAdult ? "18+" : "Ecchi 16+"}
            </span>
          )}
        </div>

        <div className="absolute right-2 top-2">
          <ChibiHeroes characters={anime.mainCharacters} />
        </div>

        {/* Live ongoing next-episode countdown pill above rating bar */}
        {airing && airing.airingAt > nowSec && (
          <div className="absolute bottom-9 left-2 right-2 flex items-center justify-center gap-1 rounded bg-accent/95 px-2 py-0.5 text-[10px] font-bold tabular-nums text-accent-ink">
            <Clock size={10} className="shrink-0" />
            <span className="truncate">
              {t.epShort} {airing.episode} · {formatCountdown(airing.airingAt, nowSec)}
            </span>
          </div>
        )}

        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1.5 border-t border-white/10 bg-black/85 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <StarRating stars={anime.starRating} size="sm" />
            {anime.averageScore != null && (
              <span className="text-[11px] font-semibold tabular-nums text-white/90">
                {anime.averageScore}
              </span>
            )}
          </div>
          {formatShort && (
            <span className="shrink-0 whitespace-nowrap rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white/85">
              {formatShort}
            </span>
          )}
        </div>
      </div>

      <div className="flex flex-1 flex-col justify-between gap-2 p-3">
        <div>
          <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-ink transition-colors group-hover:text-accent">
            {displayTitle}
          </h3>
          {subTitle && (
            <p className="mt-0.5 line-clamp-1 font-serifjp text-xs text-muted">
              {subTitle}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="tabular-nums">{anime.seasonYear ?? "—"}</span>
            {statusLabel && (
              <span
                className={
                  anime.status === "RELEASING"
                    ? "font-medium text-accent"
                    : "text-muted"
                }
              >
                {statusLabel}
              </span>
            )}
          </div>

          {anime.genres.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {anime.genres.slice(0, 3).map((genre) => (
                <span
                  key={genre}
                  className="rounded bg-elevated px-1.5 py-0.5 text-[11px] text-muted"
                >
                  {t.genres[genre] ?? genre}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </motion.article>
  );
}
