import { useEffect, useRef, useState } from "react";
import { Loader2, Search, ShieldCheck, X } from "lucide-react";
import { searchSafeGifs } from "../api/tauri";
import { getSavedWebApiBase, isWebRuntime } from "../utils/runtime";
import type { SafeGifItem } from "../types/anime";

interface GifPickerPopoverProps {
  title?: string;
  onSelect: (gifUrl: string, label: string) => void;
  onClose: () => void;
}

const MOOD_CHIPS: { id: string; label: string }[] = [
  { id: "happy", label: "Радость" },
  { id: "laugh", label: "Смех" },
  { id: "hug", label: "Обнимашки" },
  { id: "pat", label: "Погладить" },
  { id: "dance", label: "Танец" },
  { id: "smug", label: "Круто" },
  { id: "wave", label: "Привет" },
  { id: "blush", label: "Смущение" },
  { id: "wink", label: "Подмигнуть" },
  { id: "clap", label: "Браво" },
  { id: "thumbsup", label: "Лайк" },
  { id: "cry", label: "Плач" },
  { id: "facepalm", label: "Фейспалм" },
  { id: "stare", label: "Шок" },
  { id: "sleep", label: "Сон" },
];

export function GifPickerPopover({
  title = "Безопасные аниме-GIF (SFW)",
  onSelect,
  onClose,
}: GifPickerPopoverProps) {
  const [query, setQuery] = useState("");
  const [activeCat, setActiveCat] = useState<string>("happy");
  const [items, setItems] = useState<SafeGifItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqIdRef = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);

  async function runFetch(q: string, cat?: string) {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const list = await searchSafeGifs(q, cat);
      if (reqId !== reqIdRef.current) return;
      setItems(list);
      if (list.length === 0) {
        if (isWebRuntime() && !getSavedWebApiBase()) {
          setError("Поиск GIF в статической веб-версии отключён (нужен сервер akari-web). В профиле можно загрузить свою GIF с устройства.");
        } else {
          setError("По этому запросу ничего не найдено — попробуйте название аниме на английском (Frieren, Naruto) или выберите эмоцию.");
        }
      }
    } catch (e) {
      if (reqId === reqIdRef.current) setError(String(e));
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void runFetch("", "happy");
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    }
    function onDocDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDocDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDocDown);
    };
  }, [onClose]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      void runFetch("", activeCat);
      return;
    }
    setActiveCat("");
    void runFetch(trimmed);
  }

  return (
    <div ref={rootRef} className="w-full max-w-md rounded-xl border border-line bg-surface p-3 shadow-xl">
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <ShieldCheck size={14} className="text-accent" />
          <span className="text-xs font-bold text-ink">{title}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрыть GIF"
          className="rounded p-1 text-muted hover:bg-elevated hover:text-ink"
        >
          <X size={14} />
        </button>
      </div>

      <form onSubmit={handleSearchSubmit} className="mb-2 flex gap-1.5">
        <div className="relative flex-1">
          <Search
            size={12}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Эмоция или аниме (Frieren, смех, танец)..."
            className="w-full rounded-lg border border-line bg-canvas py-1.5 pl-7 pr-2.5 text-xs text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none"
          />
        </div>
        <button
          type="submit"
          className="rounded-lg bg-accent px-2.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
        >
          Найти
        </button>
      </form>

      <div className="no-scrollbar mb-2.5 flex gap-1 overflow-x-auto pb-0.5">
        {MOOD_CHIPS.map((chip) => (
          <button
            key={chip.id}
            type="button"
            onClick={() => {
              setQuery("");
              setActiveCat(chip.id);
              void runFetch("", chip.id);
            }}
            className={`shrink-0 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
              activeCat === chip.id
                ? "border-accent bg-accent text-accent-ink"
                : "border-line bg-canvas text-muted hover:text-ink"
            }`}
          >
            {chip.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex h-44 items-center justify-center">
          <Loader2 size={20} className="animate-spin text-accent" />
        </div>
      ) : error ? (
        <div className="flex h-36 items-center justify-center px-3 text-center text-xs text-muted">
          {error}
        </div>
      ) : (
        <div className="grid max-h-56 grid-cols-3 gap-1.5 overflow-y-auto pr-0.5">
          {items.map((gif) => (
            <button
              key={gif.url}
              type="button"
              title={gif.title}
              onClick={() => onSelect(gif.url, gif.title)}
              className="group relative aspect-video overflow-hidden rounded-lg border border-line bg-canvas transition-colors hover:border-accent"
            >
              <img
                src={gif.url}
                alt={gif.title}
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
              />
              <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-black/75 px-1 py-0.5 text-[9px] text-white opacity-0 transition-opacity group-hover:opacity-100">
                {gif.title}
              </span>
            </button>
          ))}
        </div>
      )}

      <p className="mt-2 text-[10px] text-muted">
        Проверенный SFW-источник без 18+, безопасно для чата, отзывов и профиля.
      </p>
    </div>
  );
}
