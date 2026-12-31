import { useEffect, useRef, useState } from "react";
import { Loader2, Search, X } from "lucide-react";
import { useDebounce } from "../hooks/useDebounce";

export interface ContextualSuggestion {
  id: string;
  title: string;
  subtitle?: string | null;
  meta?: string | null;
  badge?: string | null;
  poster?: string | null;
}

interface ContextualSearchInputProps {
  value: string;
  placeholder: string;
  onChange: (next: string) => void;
  onSubmit?: (query: string) => void;
  /** Optional instant autocomplete suggestions (e.g., IMDb Suggest for Cinema, MangaDex for Manga). */
  fetchSuggestions?: (query: string) => Promise<ContextualSuggestion[]>;
  onSelectSuggestion?: (item: ContextualSuggestion) => void;
  /** If true, listens for `akari:focus-search` event (Ctrl+K / `/`). */
  shortcutTarget?: boolean;
  className?: string;
  debounceMs?: number;
  trailing?: React.ReactNode;
}

export function ContextualSearchInput({
  value,
  placeholder,
  onChange,
  onSubmit,
  fetchSuggestions,
  onSelectSuggestion,
  shortcutTarget = false,
  className = "",
  debounceMs = 260,
  trailing,
}: ContextualSearchInputProps) {
  const [local, setLocal] = useState(value);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<ContextualSuggestion[]>([]);
  const [activeIdx, setActiveIdx] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const reqIdRef = useRef(0);

  // Sync external clears/resets
  useEffect(() => {
    setLocal(value);
  }, [value]);

  const debounced = useDebounce(local.trim(), debounceMs);

  // Emit debounced change upstream to keep parent grids snappy
  useEffect(() => {
    if (debounced !== value.trim()) {
      onChange(debounced);
    }
  }, [debounced]);

  useEffect(() => {
    if (!fetchSuggestions) return;
    if (debounced.length < 2) {
      setSuggestions([]);
      setLoading(false);
      return;
    }
    const myReq = ++reqIdRef.current;
    setLoading(true);
    fetchSuggestions(debounced)
      .then((list) => {
        if (myReq !== reqIdRef.current) return;
        setSuggestions(list);
        setActiveIdx(-1);
      })
      .catch(() => {
        if (myReq === reqIdRef.current) setSuggestions([]);
      })
      .finally(() => {
        if (myReq === reqIdRef.current) setLoading(false);
      });
  }, [debounced, fetchSuggestions]);

  useEffect(() => {
    function onDocDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, []);

  useEffect(() => {
    if (!shortcutTarget) return;
    function onFocusShortcut() {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
    window.addEventListener("akari:focus-search", onFocusShortcut);
    return () => window.removeEventListener("akari:focus-search", onFocusShortcut);
  }, [shortcutTarget]);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      if (open && suggestions.length > 0) {
        setOpen(false);
      } else if (local.length > 0) {
        setLocal("");
        onChange("");
        setSuggestions([]);
      } else {
        inputRef.current?.blur();
      }
      return;
    }
    if (open && suggestions.length > 0 && onSelectSuggestion) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
        return;
      }
      if (e.key === "Enter" && activeIdx >= 0) {
        e.preventDefault();
        const chosen = suggestions[activeIdx];
        setOpen(false);
        onSelectSuggestion(chosen);
        return;
      }
    }
    if (e.key === "Enter" && onSubmit) {
      e.preventDefault();
      setOpen(false);
      const q = local.trim();
      onChange(q);
      onSubmit(q);
    }
  }

  return (
    <div ref={rootRef} className={`relative min-w-0 ${className}`}>
      <div className="relative flex items-center">
        <Search size={14} className="pointer-events-none absolute left-3 text-muted" />
        <input
          ref={inputRef}
          type="text"
          value={local}
          onFocus={() => {
            if (fetchSuggestions) setOpen(true);
          }}
          onChange={(e) => {
            const next = e.target.value;
            setLocal(next);
            if (fetchSuggestions) setOpen(true);
            if (next.length === 0) {
              onChange("");
              setSuggestions([]);
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label={placeholder}
          className={`min-w-0 w-full rounded-lg border border-line bg-surface py-1.5 pl-9 text-xs text-ink placeholder:text-muted/70 transition-colors focus:border-accent focus:outline-none sm:text-sm ${
            trailing
              ? shortcutTarget && local.length === 0 && !loading
                ? "pr-14 sm:pr-28"
                : "pr-14 sm:pr-20"
              : shortcutTarget && local.length === 0 && !loading
                ? "pr-3 sm:pr-[4.5rem]"
                : "pr-9"
          }`}
        />
        <div className="absolute right-2 flex items-center gap-1">
          {loading ? (
            <Loader2 size={13} className="animate-spin text-accent" />
          ) : local.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                setLocal("");
                onChange("");
                setSuggestions([]);
                inputRef.current?.focus();
              }}
              aria-label="Очистить поиск"
              className="rounded p-0.5 text-muted hover:text-ink"
            >
              <X size={13} />
            </button>
          ) : shortcutTarget ? (
            <kbd className="hidden rounded border border-line/80 bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-muted sm:inline">
              Ctrl K
            </kbd>
          ) : null}
          {trailing}
        </div>
      </div>

      {fetchSuggestions && open && debounced.length >= 2 && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1.5 overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
        >
          {suggestions.length === 0 && !loading ? (
            <div className="px-3 py-2.5 text-xs text-muted">
              Ничего не найдено — нажмите Enter для полного поиска
            </div>
          ) : (
            <ul className="max-h-72 divide-y divide-line/60 overflow-y-auto">
              {suggestions.map((item, idx) => (
                <li key={`${item.id}-${idx}`}>
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      setOpen(false);
                      onSelectSuggestion?.(item);
                    }}
                    className={`flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors ${
                      idx === activeIdx ? "bg-elevated" : "hover:bg-elevated/60"
                    }`}
                  >
                    {item.poster ? (
                      <img
                        src={item.poster}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-10 w-7 shrink-0 rounded bg-elevated object-cover"
                      />
                    ) : (
                      <div className="h-10 w-7 shrink-0 rounded bg-elevated" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-ink sm:text-sm">
                          {item.title}
                        </span>
                        {item.badge && (
                          <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                            {item.badge}
                          </span>
                        )}
                      </div>
                      {(item.subtitle || item.meta) && (
                        <div className="mt-0.5 flex items-center gap-2 truncate text-[11px] text-muted">
                          {item.subtitle && <span className="truncate">{item.subtitle}</span>}
                          {item.meta && <span className="shrink-0 tabular-nums">{item.meta}</span>}
                        </div>
                      )}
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
