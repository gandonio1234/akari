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
  /** Emitted debounced (keeps giant App.tsx snappy instead of re-rendering per keystroke!). */
  onChange: (next: string) => void;
  /** Emitted on Enter when no suggestion is highlighted (navigates Home -> Catalog). */
  onSubmitQuery?: (query: string) => void;
  onSelectAnime: (animeId: number) => void;
  onOpenFrameSearch?: () => void;
}

export function SearchBar({
  value,
  lang,
  includeAdult,
  offlineMode,
  onChange,
  onSubmitQuery,
  onSelectAnime,
  onOpenFrameSearch,
}: SearchBarProps) {
  const t = DICTIONARIES[lang];
  const [localValue, setLocalValue] = useState(value);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const debouncedQuery = useDebounce(localValue.trim(), 280);

  // Sync debounced text to parent only when changed
  useEffect(() => {
    if (debouncedQuery !== value.trim()) {
      onChange(debouncedQuery);
    }
  }, [debouncedQuery]);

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

  useEffect(() => {
    function onFocusShortcut() {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
    window.addEventListener("akari:focus-search", onFocusShortcut);
    return () => window.removeEventListener("akari:focus-search", onFocusShortcut);
  }, []);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      if (open && suggestions.length > 0) {
        setOpen(false);
      } else if (localValue.length > 0) {
        setLocalValue("");
        onChange("");
        setSuggestions([]);
      } else {
        inputRef.current?.blur();
      }
      return;
    }
    if (open && suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) =>
          prev <= 0 ? suggestions.length - 1 : prev - 1
        );
        return;
      }
      if (e.key === "Enter" && activeIndex >= 0) {
        e.preventDefault();
        const chosen = suggestions[activeIndex];
        setOpen(false);
        onSelectAnime(chosen.id);
        return;
      }
    }
    if (e.key === "Enter" && onSubmitQuery) {
      e.preventDefault();
      setOpen(false);
      const q = localValue.trim();
      onChange(q);
      onSubmitQuery(q);
    }
  }

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1 max-w-lg">
      <div className="relative flex items-center">
        <Search
          size={15}
          className="pointer-events-none absolute left-3 text-muted"
        />
        <input
          ref={inputRef}
          type="text"
          value={localValue}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            const next = e.target.value;
            setLocalValue(next);
            setOpen(true);
            if (next.length === 0) {
              onChange("");
              setSuggestions([]);
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={t.searchPlaceholder}
          aria-label={t.searchPlaceholder}
          className={`min-w-0 w-full rounded-lg border border-line bg-surface py-1.5 pl-9 text-sm text-ink placeholder:text-muted/75 transition-colors focus:border-accent focus:outline-none ${
            onOpenFrameSearch
              ? localValue.length > 0 || loading
                ? "pr-14 sm:pr-24"
                : "pr-9 sm:pr-24"
              : localValue.length > 0 || loading
                ? "pr-8 sm:pr-16"
                : "pr-3 sm:pr-16"
          }`}
        />
        <div className="absolute right-2 flex items-center gap-1">
          {loading ? (
            <Loader2 size={14} className="animate-spin text-accent" />
          ) : localValue.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                setLocalValue("");
                onChange("");
                setSuggestions([]);
                inputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="rounded p-0.5 text-muted hover:text-ink"
            >
              <X size={14} />
            </button>
          ) : (
            <kbd className="hidden rounded border border-line/80 bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-muted sm:inline">
              Ctrl K
            </kbd>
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
          className="absolute left-0 right-0 top-full z-50 mt-1.5 rounded-lg border border-line bg-surface shadow-lg"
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
                          loading="lazy"
                          decoding="async"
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
                          <span className="shrink-0 rounded bg-[#a92638] px-1 py-0.5 text-[10px] font-semibold text-white">
                            {item.isAdult ? "18+" : lang === "ru" ? "Этти" : "Ecchi"}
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
