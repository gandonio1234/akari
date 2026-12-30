import { useEffect, useRef, useState } from "react";
import {
  Camera,
  ExternalLink,
  ImageUp,
  Loader2,
  X,
} from "lucide-react";
import { searchAnimeByFrame } from "../api/tauri";
import { formatTimecode, type FrameSearchMatch } from "../types/anime";

interface FrameSearchModalProps {
  includeAdult: boolean;
  onSelectAnime: (animeId: number) => void;
  onClose: () => void;
}

export function FrameSearchModal({
  includeAdult,
  onSelectAnime,
  onClose,
}: FrameSearchModalProps) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<FrameSearchMatch[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    function onPaste(e: ClipboardEvent) {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            void analyzeFile(f);
            break;
          }
        }
      }
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [includeAdult, onClose]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  async function analyzeFile(file: File) {
    if (!file.type.startsWith("image/")) {
      setError("Выберите файл изображения (PNG, JPG или WebP).");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError("Скриншот слишком большой (максимум 10 МБ).");
      return;
    }
    setError(null);
    setMatches([]);
    setLoading(true);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));

    try {
      const buf = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buf));
      const res = await searchAnimeByFrame(bytes, file.type || "image/jpeg", includeAdult);
      setMatches(res);
      if (res.length === 0) {
        setError("Точных совпадений не найдено. Попробуйте более чёткий кадр без рамок и текста.");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Camera size={18} className="text-accent" />
            <div>
              <h2 className="text-sm font-bold text-ink">Поиск аниме по кадру</h2>
              <p className="text-[11px] text-muted">
                Загрузите скриншот, перетащите файл или вставьте из буфера (Ctrl+V)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="rounded-lg p-1.5 text-muted hover:bg-elevated hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) void analyzeFile(f);
            }}
            onClick={() => fileRef.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed p-6 text-center transition-colors ${
              dragOver
                ? "border-accent bg-accent/10"
                : "border-line bg-elevated/40 hover:border-accent/60"
            }`}
          >
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void analyzeFile(f);
              }}
            />
            {previewUrl ? (
              <div className="flex flex-col items-center gap-2">
                <img
                  src={previewUrl}
                  alt="Кадр для поиска"
                  className="max-h-40 rounded-lg border border-line object-contain"
                />
                <span className="text-xs text-accent">Нажмите или вставьте новый кадр</span>
              </div>
            ) : (
              <>
                <ImageUp size={26} className="text-accent" />
                <div>
                  <p className="text-sm font-semibold text-ink">
                    Выберите скриншот из аниме
                  </p>
                  <p className="mt-0.5 text-xs text-muted">
                    PNG, JPG или WebP · работает Ctrl+V · распознавание через Trace.moe
                  </p>
                </div>
              </>
            )}
          </div>

          {loading && (
            <div className="flex items-center justify-center gap-2.5 py-6 text-sm text-muted">
              <Loader2 size={18} className="animate-spin text-accent" />
              <span>Ищем совпадение сцены…</span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          {matches.length > 0 && (
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-muted">
                Найденные совпадения ({matches.length})
              </div>
              {matches.map((m, idx) => {
                const pct = Math.round(m.similarity * 100);
                const high = pct >= 87;
                return (
                  <div
                    key={`${m.anilistId}-${m.episode ?? idx}-${idx}`}
                    className="flex flex-col gap-3 rounded-xl border border-line bg-elevated/50 p-3 sm:flex-row sm:items-center"
                  >
                    {m.imageUrl && (
                      <img
                        src={m.imageUrl}
                        alt=""
                        className="h-20 w-36 shrink-0 rounded-lg border border-line object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                            high
                              ? "bg-accent text-accent-ink"
                              : "bg-accent/15 text-accent"
                          }`}
                        >
                          {pct}% совпадение
                        </span>
                        {m.episode != null && (
                          <span className="text-xs font-semibold text-ink">
                            Серия {m.episode}
                          </span>
                        )}
                        <span className="text-xs tabular-nums text-muted">
                          {formatTimecode(m.fromSec)}
                        </span>
                      </div>
                      <p className="truncate text-sm font-bold text-ink">
                        {m.titleEnglish || m.titleRomaji}
                      </p>
                      {m.titleEnglish && m.titleRomaji !== m.titleEnglish && (
                        <p className="truncate text-xs text-muted">{m.titleRomaji}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectAnime(m.anilistId);
                        onClose();
                      }}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-bold text-accent-ink transition-colors hover:bg-accent-strong"
                    >
                      <span>Открыть</span>
                      <ExternalLink size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
