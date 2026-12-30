import { useEffect, useRef, useState } from "react";
import { Camera, Loader2, Search, X } from "lucide-react";
import { fetchSearchSuggestions } from "../api/tauri";
import { useDebounce } from "../hooks/useDebounce";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import type { SearchSuggestion } from "../types/anime";

interface SearchBarProps {
  value: string;
  lang: LangCode;
  includeAdult: boolean;
  offlineMode: boolean;
  onChange: (next: string) => void;
  onSelectAnime: (animeId: number) => void;
  onOpenFrameSearch?: () => void;
}

export function SearchBar({
  value,
  lang,
  includeAdult,
  offlineMode,
  onChange,
  onSelectAnime,
  onOpenFrameSearch,
}: SearchBarProps) {
  const t = DICTIONARIES[lang];
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);

  const debouncedQuery = useDebounce(value.trim(), 300);

  useEffect(() => {
    let cancelled = false;
    if (debouncedQuery.length < 2) {
      setSuggestions([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    fetchSearchSuggestions(debouncedQuery, includeAdult, offlineMode)
      .then((list) => {
        if (!cancelled) {
          setSuggestions(list);
          setActiveIndex(-1);
        }
      })
      .catch(() => {
        if (!cancelled) setSuggestions([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, includeAdult, offlineMode]);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || suggestions.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) =>
        prev <= 0 ? suggestions.length - 1 : prev - 1
      );
    } else if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault();
      const chosen = suggestions[activeIndex];
      setOpen(false);
      onSelectAnime(chosen.id);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  return (
    <div ref={containerRef} className="relative w-full max-w-lg">
      <div className="relative flex items-center">
        <Search
          size={15}
          className="pointer-events-none absolute left-3 text-muted"
        />
        <input
          type="text"
          value={value}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={t.searchPlaceholder}
          aria-label={t.searchPlaceholder}
          className={`w-full rounded-lg border border-line bg-surface py-1.5 pl-9 text-sm text-ink placeholder:text-muted/75 transition-colors focus:border-accent focus:outline-none ${
            onOpenFrameSearch ? "pr-16" : "pr-8"
          }`}
        />
        <div className="absolute right-2 flex items-center gap-1">
          {loading ? (
            <Loader2 size={14} className="animate-spin text-accent" />
          ) : (
            value.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onChange("");
                  setSuggestions([]);
                }}
                aria-label="Clear search"
                className="rounded p-0.5 text-muted hover:text-ink"
              >
                <X size={14} />
              </button>
            )
          )}
          {onOpenFrameSearch && !offlineMode && (
            <button
              type="button"
              onClick={onOpenFrameSearch}
              title="Поиск аниме по скриншоту / кадру"
              aria-label="Поиск аниме по кадру"
              className="rounded p-1 text-muted transition-colors hover:bg-elevated hover:text-accent"
            >
              <Camera size={14} />
            </button>
          )}
        </div>
      </div>

      {open && debouncedQuery.length >= 2 && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1.5 rounded-lg border border-line bg-surface shadow-md"
        >
          {suggestions.length === 0 && !loading ? (
            <div className="px-3.5 py-3 text-xs text-muted">
              {t.noSearchMatches}
            </div>
          ) : (
            <ul className="max-h-80 divide-y divide-line/60 overflow-y-auto">
              {suggestions.map((item, idx) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      setOpen(false);
                      onSelectAnime(item.id);
                    }}
                    className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors ${
                      idx === activeIndex ? "bg-elevated" : "hover:bg-elevated/60"
                    }`}
                  >
                    <div className="h-11 w-8 shrink-0 overflow-hidden rounded bg-elevated">
                      {item.coverImage && (
                        <img
                          src={item.coverImage}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-ink">
                          {item.title.romaji}
                        </span>
                        {(item.isAdult || item.isEcchi) && (
                          <span className="shrink-0 rounded bg-rosewarn px-1 py-0.5 text-[10px] font-semibold text-white">
                            {item.isAdult ? "18+" : "Ecchi"}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                        {item.title.native && (
                          <span className="truncate font-serifjp">
                            {item.title.native}
                          </span>
                        )}
                        {item.seasonYear && (
                          <span className="tabular-nums">{item.seasonYear}</span>
                        )}
                        {item.averageScore != null && (
                          <span className="font-medium tabular-nums text-accent">
                            {item.averageScore}/100
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
