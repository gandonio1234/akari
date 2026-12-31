import { Plug, RotateCcw, ShieldAlert, SlidersHorizontal, Trash2, X } from "lucide-react";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import type { CatalogFilter } from "../types/anime";
import { isWebRuntime } from "../utils/runtime";
import { SelectMenu } from "./SelectMenu";

interface FilterPanelProps {
  filter: CatalogFilter;
  lang: LangCode;
  onChange: (patch: Partial<CatalogFilter>) => void;
  onReset: () => void;
  onOpenSources: () => void;
  onClearCache: () => void;
  onClose?: () => void;
}

const SAFE_GENRES = [
  "Action",
  "Adventure",
  "Comedy",
  "Drama",
  "Fantasy",
  "Horror",
  "Mecha",
  "Music",
  "Mystery",
  "Psychological",
  "Romance",
  "Sci-Fi",
  "Slice of Life",
  "Sports",
  "Supernatural",
  "Thriller",
];

const SCORE_PRESETS = [
  { value: undefined, labelKey: "any" as const },
  { value: 60, label: "60+" },
  { value: 70, label: "70+" },
  { value: 80, label: "80+" },
  { value: 85, label: "85+" },
];

const CURRENT_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: 42 }, (_, i) => CURRENT_YEAR + 1 - i);

export function FilterPanel({
  filter,
  lang,
  onChange,
  onReset,
  onOpenSources,
  onClearCache,
  onClose,
}: FilterPanelProps) {
  const t = DICTIONARIES[lang];
  const genres = filter.includeAdult ? [...SAFE_GENRES, "Ecchi"] : SAFE_GENRES;

  const sortOptions = Object.entries(t.sorts).map(([value, label]) => ({
    value,
    label,
  }));
  const yearOptions = [
    { value: "", label: t.any },
    ...YEARS.map((y) => ({ value: String(y), label: String(y) })),
  ];
  const seasonOptions = [
    { value: "", label: t.any },
    ...Object.entries(t.seasons).map(([value, label]) => ({ value, label })),
  ];

  function toggleAdult(next: boolean) {
    const patch: Partial<CatalogFilter> = { includeAdult: next, page: 1 };
    if (!next && filter.genre === "Ecchi") {
      patch.genre = undefined;
    }
    onChange(patch);
  }

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-line bg-surface">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink">
          <SlidersHorizontal size={15} className="text-accent" />
          <span>{t.filters}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted transition-colors hover:bg-elevated hover:text-ink"
          >
            <RotateCcw size={12} />
            <span>{t.reset}</span>
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close filters"
              className="rounded p-1 text-muted hover:bg-elevated hover:text-ink"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {/* Custom dark/light Sort dropdown (NO native select!) */}
        <SelectMenu
          label={t.sort}
          value={filter.sort ?? "POPULARITY_DESC"}
          options={sortOptions}
          onChange={(v) => onChange({ sort: v, page: 1 })}
        />

        {/* Format */}
        <section className="space-y-1.5">
          <span className="block text-xs font-medium text-muted">
            {t.format}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(t.formats).map(([key, label]) => {
              const active = filter.format === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() =>
                    onChange({ format: active ? undefined : key, page: 1 })
                  }
                  className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                    active
                      ? "border-accent bg-accent/15 font-medium text-accent"
                      : "border-line bg-elevated/70 text-muted hover:text-ink"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Status */}
        <section className="space-y-1.5">
          <span className="block text-xs font-medium text-muted">
            {t.status}
          </span>
          <div className="grid grid-cols-2 gap-1.5">
            {["RELEASING", "FINISHED", "NOT_YET_RELEASED", "HIATUS"].map(
              (statusKey) => {
                const active = filter.status === statusKey;
                return (
                  <button
                    key={statusKey}
                    type="button"
                    onClick={() =>
                      onChange({
                        status: active ? undefined : statusKey,
                        page: 1,
                      })
                    }
                    className={`rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                      active
                        ? "border-accent bg-accent/15 font-medium text-accent"
                        : "border-line bg-elevated/70 text-muted hover:text-ink"
                    }`}
                  >
                    {t.statuses[statusKey]}
                  </button>
                );
              }
            )}
          </div>
        </section>

        {/* Year + Season (Custom dark dropdowns!) */}
        <section className="grid grid-cols-2 gap-2">
          <SelectMenu
            label={t.year}
            value={filter.year ? String(filter.year) : ""}
            options={yearOptions}
            onChange={(v) =>
              onChange({ year: v ? Number(v) : undefined, page: 1 })
            }
          />
          <SelectMenu
            label={t.season}
            value={filter.season ?? ""}
            options={seasonOptions}
            onChange={(v) => onChange({ season: v || undefined, page: 1 })}
          />
        </section>

        {/* Min Score */}
        <section className="space-y-1.5">
          <span className="block text-xs font-medium text-muted">
            {t.minRating}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {SCORE_PRESETS.map((preset) => {
              const label = preset.labelKey ? t.any : preset.label!;
              const active = filter.minScore === preset.value;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => onChange({ minScore: preset.value, page: 1 })}
                  className={`rounded-md border px-2.5 py-1 text-xs tabular-nums transition-colors ${
                    active
                      ? "border-accent bg-accent/15 font-medium text-accent"
                      : "border-line bg-elevated/70 text-muted hover:text-ink"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Genres */}
        <section className="space-y-1.5">
          <span className="block text-xs font-medium text-muted">{t.genre}</span>
          <div className="flex flex-wrap gap-1.5">
            {genres.map((genre) => {
              const active = filter.genre === genre;
              const isEcchi = genre === "Ecchi";
              return (
                <button
                  key={genre}
                  type="button"
                  onClick={() =>
                    onChange({ genre: active ? undefined : genre, page: 1 })
                  }
                  className={`rounded-md border px-2 py-1 text-xs transition-colors ${
                    active
                      ? isEcchi
                        ? "border-rosewarn bg-rosewarn/20 font-medium text-ink"
                        : "border-accent bg-accent/15 font-medium text-accent"
                      : isEcchi
                        ? "border-rosewarn/40 bg-elevated/70 text-rosewarn hover:border-rosewarn"
                        : "border-line bg-elevated/70 text-muted hover:text-ink"
                  }`}
                >
                  {isEcchi && lang === "ru" ? "Этти 16+" : t.genres[genre] ?? genre}
                </button>
              );
            })}
          </div>
        </section>

        {/* Adult toggle */}
        <section className="rounded-lg border border-line bg-canvas/70 p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                <ShieldAlert
                  size={14}
                  className={filter.includeAdult ? "text-rosewarn" : "text-muted"}
                />
                <span>{t.adultTitle}</span>
              </div>
              <p className="text-[11px] leading-relaxed text-muted">
                {lang === "ru"
                  ? "Открывает этти (16+) и 18+ с явной маркировкой. Детские тайтлы исключены всегда."
                  : t.adultDesc}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={filter.includeAdult}
              onClick={() => toggleAdult(!filter.includeAdult)}
              className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors ${
                filter.includeAdult ? "bg-rosewarn" : "bg-line"
              }`}
            >
              <span
                className={`block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                  filter.includeAdult ? "translate-x-5" : "translate-x-0.5"
                }`}
              />
            </button>
          </div>
        </section>
      </div>

      <div className="space-y-1.5 border-t border-line p-3">
        {!isWebRuntime() && (
          <button
            type="button"
            onClick={onOpenSources}
            className="flex w-full items-center gap-2 rounded-md border border-line bg-elevated/60 px-3 py-2 text-xs font-medium text-ink transition-colors hover:border-accent/60"
          >
            <Plug size={14} className="text-accent" />
            <span>{t.customSources}</span>
          </button>
        )}
        <button
          type="button"
          onClick={onClearCache}
          className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-xs text-muted transition-colors hover:bg-elevated hover:text-ink"
        >
          <Trash2 size={13} />
          <span>{t.clearCache}</span>
        </button>
      </div>
    </aside>
  );
}
