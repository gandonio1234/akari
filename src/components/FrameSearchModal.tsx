import { useEffect, useRef, useState } from "react";
import {
  Camera,
  Crop,
  ExternalLink,
  Film,
  ImageUp,
  Link2,
  Loader2,
  Play,
  Sparkles,
  X,
} from "lucide-react";
import { searchAnimeByFrame } from "../api/tauri";
import { formatTimecode, type FrameSearchMatch } from "../types/anime";

interface FrameSearchModalProps {
  includeAdult: boolean;
  onSelectAnime: (animeId: number, autoWatch?: boolean) => void;
  onClose: () => void;
}

type CropMode = "auto" | "center16x9" | "full";

interface PreparedFrames {
  primaryBytes: number[];
  altCropBytes: number[] | null;
  previewDataUrl: string;
  infoLabel: string;
}

function canvasToJpegBytes(canvas: HTMLCanvasElement, quality = 0.9): Promise<number[]> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Не удалось закодировать кадр."));
          return;
        }
        blob
          .arrayBuffer()
          .then((buf) => resolve(Array.from(new Uint8Array(buf))))
          .catch(reject);
      },
      "image/jpeg",
      quality
    );
  });
}

/**
 * Detects uniform black/white/solid letterbox & pillarbox borders (phone screenshots,
 * TikTok/YouTube black bars) and returns the clean inner anime bounding box.
 */
function detectContentBounds(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number
): { sx: number; sy: number; sw: number; sh: number; trimmed: boolean } {
  const data = ctx.getImageData(0, 0, w, h).data;
  const maxTrimY = Math.floor(h * 0.34);
  const maxTrimX = Math.floor(w * 0.30);

  const isUniformRow = (y: number): boolean => {
    let minL = 255;
    let maxL = 0;
    const step = Math.max(1, Math.floor(w / 48));
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      if (lum < minL) minL = lum;
      if (lum > maxL) maxL = lum;
    }
    return maxL - minL < 18 && (maxL < 28 || minL > 235);
  };

  const isUniformCol = (x: number, y0: number, y1: number): boolean => {
    let minL = 255;
    let maxL = 0;
    const step = Math.max(1, Math.floor((y1 - y0) / 36));
    for (let y = y0; y < y1; y += step) {
      const i = (y * w + x) * 4;
      const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      if (lum < minL) minL = lum;
      if (lum > maxL) maxL = lum;
    }
    return maxL - minL < 18 && (maxL < 28 || minL > 235);
  };

  let top = 0;
  while (top < maxTrimY && isUniformRow(top)) top += 2;
  let bottom = h - 1;
  while (bottom > h - 1 - maxTrimY && isUniformRow(bottom)) bottom -= 2;

  let left = 0;
  while (left < maxTrimX && isUniformCol(left, top, bottom)) left += 2;
  let right = w - 1;
  while (right > w - 1 - maxTrimX && isUniformCol(right, top, bottom)) right -= 2;

  const sw = Math.max(32, right - left + 1);
  const sh = Math.max(32, bottom - top + 1);
  const trimmed = top > 4 || h - 1 - bottom > 4 || left > 4 || w - 1 - right > 4;
  return { sx: left, sy: top, sw, sh, trimmed };
}

function drawResized(
  src: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxDim = 960
): HTMLCanvasElement {
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const dw = Math.max(32, Math.round(sw * scale));
  const dh = Math.max(32, Math.round(sh * scale));
  const out = document.createElement("canvas");
  out.width = dw;
  out.height = dh;
  const ctx = out.getContext("2d");
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
  }
  return out;
}

/**
 * Super-preprocessor: trims black/white screenshot borders, builds optimal 960px JPEG
 * (~75 KB for instant upload on poor networks), and generates a parallel 16:9 center crop
 * for vertical TikTok/Shorts/mobile screenshots so Trace.moe hits 95%+ accuracy!
 */
async function prepareFromDrawable(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  mode: CropMode
): Promise<PreparedFrames> {
  const workScale = Math.min(1, 1280 / Math.max(srcW, srcH));
  const ww = Math.max(32, Math.round(srcW * workScale));
  const wh = Math.max(32, Math.round(srcH * workScale));
  const base = document.createElement("canvas");
  base.width = ww;
  base.height = wh;
  const bctx = base.getContext("2d", { willReadFrequently: true });
  if (!bctx) throw new Error("Canvas 2D недоступен.");
  bctx.drawImage(source, 0, 0, ww, wh);

  const bounds =
    mode === "full"
      ? { sx: 0, sy: 0, sw: ww, sh: wh, trimmed: false }
      : detectContentBounds(bctx, ww, wh);

  const primaryCanvas = drawResized(base, bounds.sx, bounds.sy, bounds.sw, bounds.sh, 960);

  // Build smart 16:9 center crop (cuts off TikTok/Shorts/Reels UI & text overlays)
  let cropCanvas: HTMLCanvasElement | null = null;
  const aspect = bounds.sw / Math.max(1, bounds.sh);
  if (mode === "center16x9" || (mode === "auto" && (aspect < 1.45 || aspect > 2.15))) {
    let cw = bounds.sw;
    let ch = Math.round(cw * (9 / 16));
    if (ch > bounds.sh) {
      ch = bounds.sh;
      cw = Math.round(ch * (16 / 9));
    }
    const cx = bounds.sx + Math.round((bounds.sw - cw) / 2);
    const cy = bounds.sy + Math.round((bounds.sh - ch) / 2);
    cropCanvas = drawResized(base, cx, cy, cw, ch, 960);
  }

  if (mode === "center16x9" && cropCanvas) {
    const bytes = await canvasToJpegBytes(cropCanvas, 0.9);
    return {
      primaryBytes: bytes,
      altCropBytes: null,
      previewDataUrl: cropCanvas.toDataURL("image/jpeg", 0.86),
      infoLabel: `Центр 16:9 · ${Math.round(bytes.length / 1024)} КБ`,
    };
  }

  const primaryBytes = await canvasToJpegBytes(primaryCanvas, 0.9);
  const altCropBytes = cropCanvas ? await canvasToJpegBytes(cropCanvas, 0.9) : null;
  const kb = Math.round((primaryBytes.length + (altCropBytes?.length ?? 0)) / 1024);
  const passText = altCropBytes
    ? "Двойной поиск (кадр + 16:9 кроп)"
    : bounds.trimmed
    ? "Автообрезка рамок"
    : "Оптимизированный кадр";

  return {
    primaryBytes,
    altCropBytes,
    previewDataUrl: primaryCanvas.toDataURL("image/jpeg", 0.86),
    infoLabel: `${passText} · ${kb} КБ`,
  };
}

export function FrameSearchModal({
  includeAdult,
  onSelectAnime,
  onClose,
}: FrameSearchModalProps) {
  const [cropMode, setCropMode] = useState<CropMode>("auto");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [prepInfo, setPrepInfo] = useState<string | null>(null);
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoTime, setVideoTime] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [matches, setMatches] = useState<FrameSearchMatch[]>([]);
  const [playingSceneIdx, setPlayingSceneIdx] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const lastImageFileRef = useRef<File | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    function onPaste(e: ClipboardEvent) {
      if (loading) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            void handleFile(f, cropMode);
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
  }, [includeAdult, cropMode, loading, onClose]);

  useEffect(() => {
    return () => {
      if (videoSrc) URL.revokeObjectURL(videoSrc);
    };
  }, [videoSrc]);

  async function runPreparedSearch(prep: PreparedFrames) {
    setPreviewUrl(prep.previewDataUrl);
    setPrepInfo(prep.infoLabel);
    setPlayingSceneIdx(null);
    const res = await searchAnimeByFrame(
      prep.primaryBytes,
      "image/jpeg",
      includeAdult,
      prep.altCropBytes,
      null
    );
    setMatches(res);
    if (res.length === 0) {
      setError(
        "Точных совпадений не найдено. Попробуйте переключить режим на «Центр 16:9» или взять кадр без текста."
      );
    }
  }

  async function handleFile(file: File, modeOverride?: CropMode) {
    const activeMode = modeOverride ?? cropMode;
    setError(null);
    setMatches([]);

    if (file.type.startsWith("video/")) {
      if (file.size > 80 * 1024 * 1024) {
        setError("Видеофайл слишком большой (максимум 80 МБ).");
        return;
      }
      lastImageFileRef.current = null;
      if (videoSrc) URL.revokeObjectURL(videoSrc);
      const url = URL.createObjectURL(file);
      setVideoSrc(url);
      setPreviewUrl(null);
      setPrepInfo("Выберите чистый кадр ползунком и нажмите «Найти по этому кадру»");
      return;
    }

    if (!file.type.startsWith("image/")) {
      setError("Поддерживаются скриншоты (PNG, JPG, WebP) и короткие видео (MP4, WebM).");
      return;
    }

    lastImageFileRef.current = file;
    if (videoSrc) {
      URL.revokeObjectURL(videoSrc);
      setVideoSrc(null);
    }

    setLoading(true);
    try {
      const imgUrl = URL.createObjectURL(file);
      let img: HTMLImageElement;
      try {
        img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error("Не удалось прочитать изображение."));
          el.src = imgUrl;
        });
      } finally {
        URL.revokeObjectURL(imgUrl);
      }

      const prep = await prepareFromDrawable(
        img,
        img.naturalWidth,
        img.naturalHeight,
        activeMode
      );
      await runPreparedSearch(prep);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function handleSearchVideoFrame() {
    const v = videoRef.current;
    if (!v || !v.videoWidth || !v.videoHeight) return;
    setLoading(true);
    setError(null);
    setMatches([]);
    try {
      const prep = await prepareFromDrawable(v, v.videoWidth, v.videoHeight, cropMode);
      await runPreparedSearch(prep);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  async function handleUrlSearch(e: React.FormEvent) {
    e.preventDefault();
    const url = imageUrlInput.trim();
    if (!url) return;
    setLoading(true);
    setError(null);
    setMatches([]);
    setPlayingSceneIdx(null);
    setPreviewUrl(url);
    setPrepInfo("Поиск напрямую по ссылке (без загрузки файла)");
    try {
      const res = await searchAnimeByFrame([], "image/jpeg", includeAdult, null, url);
      setMatches(res);
      if (res.length === 0) {
        setError("По этой ссылке совпадений не найдено. Проверьте, что это прямая ссылка на картинку.");
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }

  function handleCropModeChange(next: CropMode) {
    setCropMode(next);
    if (lastImageFileRef.current && !loading) {
      void handleFile(lastImageFileRef.current, next);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-3 sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <Camera size={18} className="text-accent" />
            <div>
              <h2 className="text-sm font-bold text-ink">
                Сверхточный поиск аниме по кадру
              </h2>
              <p className="text-[11px] text-muted">
                Скриншот, видео-клип (MP4/WebM), Ctrl+V или ссылка · автообрезка рамок + 16:9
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

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
          {/* Crop accuracy mode selector */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted">
              <Crop size={13} className="text-accent" />
              <span>Режим анализа:</span>
            </span>
            <div className="flex rounded-lg border border-line bg-canvas p-0.5 text-[11px]">
              {(
                [
                  { id: "auto", label: "Авто (2 прохода)" },
                  { id: "center16x9", label: "Центр 16:9 (TikTok)" },
                  { id: "full", label: "Полный кадр" },
                ] as { id: CropMode; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleCropModeChange(opt.id)}
                  className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                    cropMode === opt.id
                      ? "bg-accent text-accent-ink"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Dropzone / Video frame picker */}
          {videoSrc ? (
            <div className="space-y-2.5 rounded-xl border border-line bg-canvas/70 p-3">
              <video
                ref={videoRef}
                src={videoSrc}
                muted
                playsInline
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  setVideoDuration(v.duration || 0);
                  const mid = Math.min(Math.max(0.5, (v.duration || 0) * 0.25), v.duration || 0);
                  v.currentTime = mid;
                  setVideoTime(mid);
                }}
                onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime)}
                className="mx-auto max-h-56 rounded-lg border border-line bg-black object-contain"
              />
              <div className="flex items-center gap-3">
                <span className="w-11 text-[11px] tabular-nums text-muted">
                  {formatTimecode(videoTime)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0.1, videoDuration)}
                  step={0.1}
                  value={videoTime}
                  onChange={(e) => {
                    const nextT = Number(e.target.value);
                    setVideoTime(nextT);
                    if (videoRef.current) videoRef.current.currentTime = nextT;
                  }}
                  className="flex-1 accent-[rgb(var(--c-accent))]"
                />
                <span className="w-11 text-right text-[11px] tabular-nums text-muted">
                  {formatTimecode(videoDuration)}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    if (videoSrc) URL.revokeObjectURL(videoSrc);
                    setVideoSrc(null);
                  }}
                  className="rounded-lg border border-line bg-elevated px-3 py-1.5 text-xs text-muted hover:text-ink"
                >
                  Другой файл
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleSearchVideoFrame()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-1.5 text-xs font-bold text-accent-ink hover:bg-accent-strong disabled:opacity-50"
                >
                  <Sparkles size={13} />
                  <span>Найти по этому кадру</span>
                </button>
              </div>
            </div>
          ) : (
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
                if (f) void handleFile(f);
              }}
              onClick={() => fileRef.current?.click()}
              className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-5 text-center transition-colors ${
                dragOver
                  ? "border-accent bg-accent/10"
                  : "border-line bg-elevated/40 hover:border-accent/60"
              }`}
            >
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFile(f);
                }}
              />
              {previewUrl ? (
                <div className="flex flex-col items-center gap-1.5">
                  <img
                    src={previewUrl}
                    alt="Кадр для поиска"
                    className="max-h-36 rounded-lg border border-line object-contain"
                  />
                  {prepInfo && (
                    <span className="text-[11px] text-muted">{prepInfo}</span>
                  )}
                  <span className="text-xs font-medium text-accent">
                    Нажмите или вставьте новый кадр (Ctrl+V)
                  </span>
                </div>
              ) : (
                <>
                  <ImageUp size={24} className="text-accent" />
                  <div>
                    <p className="text-sm font-semibold text-ink">
                      Загрузите скриншот или видео-клип из аниме
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      Сжимается до ~80 КБ (быстро даже на 3G) · PNG, JPG, WebP, MP4 · Ctrl+V
                    </p>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Direct image URL input (zero upload traffic!) */}
          <form onSubmit={(e) => void handleUrlSearch(e)} className="flex gap-2">
            <div className="relative flex-1">
              <Link2
                size={13}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
              />
              <input
                type="url"
                value={imageUrlInput}
                onChange={(e) => setImageUrlInput(e.target.value)}
                placeholder="Или вставьте прямую ссылку на картинку (https://...)"
                className="w-full rounded-lg border border-line bg-canvas py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !imageUrlInput.trim()}
              className="shrink-0 rounded-lg border border-line bg-elevated px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-accent hover:text-accent disabled:opacity-40"
            >
              По ссылке
            </button>
          </form>

          {loading && (
            <div className="flex items-center justify-center gap-2.5 py-6 text-sm text-muted">
              <Loader2 size={18} className="animate-spin text-accent" />
              <span>Анализируем кадр и сверяем сцены…</span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rosewarn/40 bg-rosewarn/10 px-3.5 py-2.5 text-xs text-ink">
              {error}
            </div>
          )}

          {matches.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs text-muted">
                <span className="font-semibold">
                  Найденные совпадения ({matches.length})
                </span>
                <span>Нажмите «Сцена», чтобы проверить момент на видео</span>
              </div>
              {matches.map((m, idx) => {
                const pct = Math.round(m.similarity * 100);
                const exact = pct >= 90;
                const displayTitle = m.titleRussian || m.titleEnglish || m.titleRomaji;
                const subTitle =
                  displayTitle !== m.titleRomaji ? m.titleRomaji : m.titleNative;
                const showVideo = playingSceneIdx === idx && Boolean(m.videoUrl);

                return (
                  <div
                    key={`${m.anilistId}-${m.episode ?? idx}-${idx}`}
                    className={`rounded-xl border p-3 transition-colors ${
                      idx === 0 && exact
                        ? "border-accent/60 bg-accent/[0.06]"
                        : "border-line bg-elevated/45"
                    }`}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                      <div className="relative h-[88px] w-40 shrink-0 overflow-hidden rounded-lg border border-line bg-black">
                        {showVideo && m.videoUrl ? (
                          <video
                            src={`${m.videoUrl}${m.videoUrl.includes("?") ? "&" : "?"}mute`}
                            autoPlay
                            loop
                            muted
                            playsInline
                            className="h-full w-full object-cover"
                          />
                        ) : m.imageUrl ? (
                          <img
                            src={m.imageUrl}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        ) : null}
                        {m.videoUrl && (
                          <button
                            type="button"
                            onClick={() => setPlayingSceneIdx(showVideo ? null : idx)}
                            className="absolute bottom-1 right-1 inline-flex items-center gap-1 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-accent hover:text-accent-ink"
                          >
                            <Film size={10} />
                            <span>{showVideo ? "Стоп" : "Сцена"}</span>
                          </button>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                              exact
                                ? "bg-accent text-accent-ink"
                                : "bg-accent/15 text-accent"
                            }`}
                          >
                            {exact ? `Точно · ${pct}%` : `${pct}%`}
                          </span>
                          {m.episode != null && (
                            <span className="text-xs font-semibold text-ink">
                              Серия {m.episode}
                            </span>
                          )}
                          <span className="text-xs tabular-nums text-muted">
                            {formatTimecode(m.fromSec)}–{formatTimecode(m.toSec)}
                          </span>
                          {m.matchedPass === "crop16x9" && (
                            <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted">
                              16:9 кроп
                            </span>
                          )}
                        </div>
                        <p className="truncate text-sm font-bold text-ink">
                          {displayTitle}
                        </p>
                        {subTitle && (
                          <p className="truncate text-xs text-muted">{subTitle}</p>
                        )}
                      </div>

                      <div className="flex shrink-0 gap-1.5 sm:flex-col">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectAnime(m.anilistId, true);
                            onClose();
                          }}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-bold text-accent-ink transition-colors hover:bg-accent-strong"
                        >
                          <Play size={12} className="fill-current" />
                          <span>Смотреть</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectAnime(m.anilistId, false);
                            onClose();
                          }}
                          className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
                        >
                          <span>Открыть</span>
                          <ExternalLink size={11} />
                        </button>
                      </div>
                    </div>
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
