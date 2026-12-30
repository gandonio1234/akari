import { useEffect, useRef, useState } from "react";
import { Check, Copy, Download, Flame, Sparkles, X } from "lucide-react";
import type { AkariUserProfile } from "../cloud/types";
import { pluralDaysRu, type WrappedStats } from "../utils/watchStreak";

interface WrappedCardModalProps {
  profile: AkariUserProfile;
  stats: WrappedStats;
  onClose: () => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

type CardFormat = "post" | "story";
type CardThemeId = "gold" | "crimson" | "midnight";

const CARD_THEMES: Record<
  CardThemeId,
  {
    label: string;
    bgTop: string;
    bgBottom: string;
    glow: string;
    accent: string;
    accentSoft: string;
    surface: string;
    border: string;
  }
> = {
  gold: {
    label: "Akari Gold",
    bgTop: "#131724",
    bgBottom: "#090b11",
    glow: "rgba(238, 172, 72, 0.22)",
    accent: "#eeac48",
    accentSoft: "rgba(238, 172, 72, 0.14)",
    surface: "rgba(20, 25, 38, 0.88)",
    border: "rgba(238, 172, 72, 0.34)",
  },
  crimson: {
    label: "Токийский гуль",
    bgTop: "#1c0e14",
    bgBottom: "#0a0709",
    glow: "rgba(225, 29, 72, 0.24)",
    accent: "#fb7185",
    accentSoft: "rgba(244, 63, 94, 0.15)",
    surface: "rgba(28, 15, 22, 0.88)",
    border: "rgba(251, 113, 133, 0.34)",
  },
  midnight: {
    label: "Ночной Киото",
    bgTop: "#0e1726",
    bgBottom: "#070a12",
    glow: "rgba(56, 189, 248, 0.2)",
    accent: "#38bdf8",
    accentSoft: "rgba(56, 189, 248, 0.14)",
    surface: "rgba(15, 24, 40, 0.88)",
    border: "rgba(56, 189, 248, 0.32)",
  },
};

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 2 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export function WrappedCardModal({
  profile,
  stats,
  onClose,
  onNotify,
}: WrappedCardModalProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [format, setFormat] = useState<CardFormat>("post");
  const [themeId, setThemeId] = useState<CardThemeId>("gold");
  const [copied, setCopied] = useState(false);
  const [rendering, setRendering] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    async function renderCard() {
      const canvas = canvasRef.current;
      if (!canvas) return;
      setRendering(true);
      const W = 1080;
      const H = format === "story" ? 1920 : 1350;
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const theme = CARD_THEMES[themeId];
      const pad = 72;
      const isStory = format === "story";

      // Background gradient
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, theme.bgTop);
      bg.addColorStop(1, theme.bgBottom);
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // Subtle architectural radial glow top-right
      const radGlow = ctx.createRadialGradient(W * 0.82, H * 0.14, 40, W * 0.82, H * 0.14, 640);
      radGlow.addColorStop(0, theme.glow);
      radGlow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = radGlow;
      ctx.fillRect(0, 0, W, H);

      // Subtle dot grid texture
      ctx.fillStyle = "rgba(255,255,255,0.03)";
      for (let gx = 48; gx < W; gx += 44) {
        for (let gy = 48; gy < H; gy += 44) {
          ctx.fillRect(gx, gy, 2, 2);
        }
      }

      // Outer editorial frame
      drawRoundedRect(ctx, 34, 34, W - 68, H - 68, 36);
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 2;
      ctx.stroke();

      let y = isStory ? 130 : 96;

      // Top brand bar
      ctx.fillStyle = theme.accent;
      ctx.font = '800 30px "Fira Sans", "Segoe UI", sans-serif';
      ctx.fillText("AKARI · ИТОГИ ПРОСМОТРА", pad, y);

      const yearLabel = String(new Date().getFullYear());
      ctx.fillStyle = "rgba(242,244,248,0.55)";
      ctx.font = '700 28px "Fira Sans", "Segoe UI", sans-serif';
      const yw = ctx.measureText(yearLabel).width;
      ctx.fillText(yearLabel, W - pad - yw, y);

      y += isStory ? 82 : 56;

      // User profile header card
      const headerH = 168;
      drawRoundedRect(ctx, pad, y, W - pad * 2, headerH, 28);
      ctx.fillStyle = theme.surface;
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.09)";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Avatar circle
      const avX = pad + 32;
      const avY = y + 28;
      const avSize = 112;
      const avatarSrc = profile.avatarGifUrl || profile.avatarDataUrl || null;
      const img = avatarSrc ? await loadImageSafe(avatarSrc) : null;
      if (cancelled) return;

      ctx.save();
      ctx.beginPath();
      ctx.arc(avX + avSize / 2, avY + avSize / 2, avSize / 2, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      if (img) {
        ctx.drawImage(img, avX, avY, avSize, avSize);
      } else {
        ctx.fillStyle = theme.accentSoft;
        ctx.fillRect(avX, avY, avSize, avSize);
        ctx.fillStyle = theme.accent;
        ctx.font = '800 48px "Fira Sans", sans-serif';
        const initial = (profile.displayName || profile.username || "A").slice(0, 1).toUpperCase();
        const iw = ctx.measureText(initial).width;
        ctx.fillText(initial, avX + (avSize - iw) / 2, avY + 72);
      }
      ctx.restore();

      // Ring around avatar
      ctx.beginPath();
      ctx.arc(avX + avSize / 2, avY + avSize / 2, avSize / 2 + 2, 0, Math.PI * 2);
      ctx.strokeStyle = theme.accent;
      ctx.lineWidth = 4;
      ctx.stroke();

      // User name & rank
      const textX = avX + avSize + 28;
      ctx.fillStyle = "#f2f4f8";
      ctx.font = '800 42px "Fira Sans", "Segoe UI", sans-serif';
      ctx.fillText(
        truncateText(ctx, profile.displayName || profile.username, W - textX - pad - 24),
        textX,
        y + 76
      );

      ctx.fillStyle = "rgba(180,192,216,0.8)";
      ctx.font = '500 26px "Fira Sans", "Segoe UI", sans-serif';
      const roleSuffix =
        profile.role === "creator"
          ? " · Создатель Akari"
          : profile.role === "moderator"
          ? " · Модератор"
          : "";
      ctx.fillText(`@${profile.username}${roleSuffix}`, textX, y + 114);

      ctx.fillStyle = theme.accent;
      ctx.font = '700 24px "Fira Sans", "Segoe UI", sans-serif';
      ctx.fillText(`Уровень ${stats.level} · ${stats.rankTitle} · ${stats.xp} XP`, textX, y + 148);

      y += headerH + (isStory ? 44 : 32);

      // STREAK HERO BLOCK
      const streakH = isStory ? 270 : 230;
      drawRoundedRect(ctx, pad, y, W - pad * 2, streakH, 28);
      ctx.fillStyle = theme.accentSoft;
      ctx.fill();
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = theme.accent;
      ctx.font = '700 26px "Fira Sans", "Segoe UI", sans-serif';
      ctx.fillText("СЕРИЯ ДНЕЙ ПОДРЯД", pad + 36, y + 54);

      const streakLabel =
        stats.currentStreak > 0
          ? `🔥 ${pluralDaysRu(stats.currentStreak)}`
          : `🔥 Старт сегодня`;
      ctx.fillStyle = "#ffffff";
      ctx.font = '800 68px "Fira Sans", "Segoe UI", sans-serif';
      ctx.fillText(streakLabel, pad + 36, y + 132);

      ctx.fillStyle = "rgba(242,244,248,0.72)";
      ctx.font = '600 24px "Fira Sans", "Segoe UI", sans-serif';
      const bestTxt = `Рекорд: ${pluralDaysRu(Math.max(stats.bestStreak, stats.currentStreak))} · Активных дней: ${stats.totalActiveDays}`;
      ctx.fillText(bestTxt, pad + 36, y + 174);

      // 7-day flame dots strip on the right / bottom
      const stripY = y + (isStory ? 204 : 184);
      const pillW = (W - pad * 2 - 72 - 6 * 14) / 7;
      stats.last7Days.forEach((day, idx) => {
        const px = pad + 36 + idx * (pillW + 14);
        drawRoundedRect(ctx, px, stripY, pillW, 38, 12);
        ctx.fillStyle = day.active ? theme.accent : "rgba(255,255,255,0.08)";
        ctx.fill();
        ctx.fillStyle = day.active ? "#0d1017" : "rgba(242,244,248,0.6)";
        ctx.font = '700 20px "Fira Sans", "Segoe UI", sans-serif';
        const lw = ctx.measureText(day.label).width;
        ctx.fillText(day.label, px + (pillW - lw) / 2, stripY + 26);
      });

      y += streakH + (isStory ? 44 : 30);

      // 3-column BIG STATS
      const colGap = 24;
      const colW = (W - pad * 2 - colGap * 2) / 3;
      const statH = isStory ? 185 : 158;
      const statCards = [
        { val: String(stats.totalEpisodes), label: "Серий просмотрено" },
        { val: `${stats.estHours} ч`, label: "Времени в аниме" },
        { val: String(stats.watchedTitles), label: "Тайтлов открыто" },
      ];
      statCards.forEach((item, idx) => {
        const sx = pad + idx * (colW + colGap);
        drawRoundedRect(ctx, sx, y, colW, statH, 24);
        ctx.fillStyle = theme.surface;
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.08)";
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = "#ffffff";
        ctx.font = '800 56px "Fira Sans", "Segoe UI", sans-serif';
        const vw = ctx.measureText(item.val).width;
        ctx.fillText(item.val, sx + (colW - vw) / 2, y + (isStory ? 96 : 82));

        ctx.fillStyle = "rgba(180,192,216,0.78)";
        ctx.font = '600 22px "Fira Sans", "Segoe UI", sans-serif';
        const lw = ctx.measureText(item.label).width;
        ctx.fillText(item.label, sx + (colW - lw) / 2, y + (isStory ? 142 : 124));
      });

      y += statH + (isStory ? 42 : 28);

      // FAVORITE VOICEOVER & GENRE (2 columns)
      const halfW = (W - pad * 2 - colGap) / 2;
      const favH = isStory ? 156 : 132;
      const favCards = [
        { title: "ЛЮБИМАЯ ОЗВУЧКА", value: stats.topVoiceover },
        { title: "ЛЮБИМЫЙ ЖАНР", value: stats.topGenre },
      ];
      favCards.forEach((item, idx) => {
        const fx = pad + idx * (halfW + colGap);
        drawRoundedRect(ctx, fx, y, halfW, favH, 24);
        ctx.fillStyle = theme.surface;
        ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.08)";
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.fillStyle = theme.accent;
        ctx.font = '700 20px "Fira Sans", "Segoe UI", sans-serif';
        ctx.fillText(item.title, fx + 28, y + 44);

        ctx.fillStyle = "#f2f4f8";
        ctx.font = '800 32px "Fira Sans", "Segoe UI", sans-serif';
        ctx.fillText(truncateText(ctx, item.value, halfW - 56), fx + 28, y + (isStory ? 104 : 92));
      });

      y += favH + (isStory ? 42 : 28);

      // TOP-3 WATCHED ANIME
      const topH = isStory ? 340 : 244;
      drawRoundedRect(ctx, pad, y, W - pad * 2, topH, 24);
      ctx.fillStyle = theme.surface;
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = theme.accent;
      ctx.font = '700 22px "Fira Sans", "Segoe UI", sans-serif';
      ctx.fillText("ТОП ТАЙТЛОВ В ПРОФИЛЕ", pad + 32, y + 46);

      const list =
        stats.topAnime.length > 0
          ? stats.topAnime
          : [{ title: "Начни смотреть — и здесь появится твой топ!", episodes: 0 }];
      const rowStep = isStory ? 84 : 58;
      list.forEach((entry, idx) => {
        const ry = y + (isStory ? 112 : 98) + idx * rowStep;
        ctx.fillStyle = theme.accent;
        ctx.font = '800 28px "Fira Sans", "Segoe UI", sans-serif';
        ctx.fillText(`#${idx + 1}`, pad + 32, ry);

        ctx.fillStyle = "#f2f4f8";
        ctx.font = '700 28px "Fira Sans", "Segoe UI", sans-serif';
        ctx.fillText(
          truncateText(ctx, entry.title, W - pad * 2 - 260),
          pad + 96,
          ry
        );

        if (entry.episodes > 0) {
          const epStr = `${entry.episodes} сер.`;
          ctx.fillStyle = "rgba(180,192,216,0.85)";
          ctx.font = '600 24px "Fira Sans", "Segoe UI", sans-serif';
          const ew = ctx.measureText(epStr).width;
          ctx.fillText(epStr, W - pad - 32 - ew, ry);
        }
      });

      // Bottom editorial footer
      const footY = H - (isStory ? 96 : 74);
      ctx.fillStyle = "rgba(242,244,248,0.55)";
      ctx.font = '600 24px "Fira Sans", "Segoe UI", sans-serif';
      ctx.fillText("akari-anime-cloud.web.app · Без рекламы · 1080p Full HD", pad, footY);

      ctx.fillStyle = theme.accent;
      ctx.font = '800 24px "Fira Sans", "Segoe UI", sans-serif';
      const tag = "#AkariAnime";
      const tw = ctx.measureText(tag).width;
      ctx.fillText(tag, W - pad - tw, footY);

      setRendering(false);
    }

    void renderCard();
    return () => {
      cancelled = true;
    };
  }, [profile, stats, format, themeId]);

  function handleDownloadPng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const dataUrl = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = `akari-wrapped-${profile.username || "profile"}-${format}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      onNotify("Карточка итогов PNG сохранена!");
    } catch (e) {
      onNotify(`Не удалось сохранить PNG: ${String(e)}`, "error");
    }
  }

  async function handleCopyPng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/png")
      );
      if (!blob || !navigator.clipboard || typeof ClipboardItem === "undefined") {
        handleDownloadPng();
        return;
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied(true);
      onNotify("Карточка скопирована — вставляй в Telegram / Discord / TikTok!");
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      handleDownloadPng();
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm sm:p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="flex items-center gap-2">
            <Flame size={17} className="text-accent" />
            <h3 className="text-sm font-bold text-ink">
              Карточка итогов Akari (PNG)
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="rounded p-1 text-muted hover:bg-elevated hover:text-ink"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 sm:flex-row">
          {/* Live PNG Canvas Preview */}
          <div className="flex flex-1 items-center justify-center rounded-lg border border-line bg-canvas p-3">
            <canvas
              ref={canvasRef}
              className={`max-h-[58vh] w-auto rounded-lg shadow-lg ${
                rendering ? "opacity-60" : "opacity-100"
              }`}
            />
          </div>

          {/* Controls */}
          <div className="flex w-full shrink-0 flex-col justify-between gap-4 sm:w-56">
            <div className="space-y-4">
              <div>
                <p className="mb-1.5 text-[11px] font-semibold text-muted">Формат</p>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFormat("post")}
                    className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                      format === "post"
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-line bg-canvas text-muted hover:text-ink"
                    }`}
                  >
                    4:5 Пост
                    <span className="block text-[10px] opacity-75">Telegram / VK</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormat("story")}
                    className={`rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                      format === "story"
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-line bg-canvas text-muted hover:text-ink"
                    }`}
                  >
                    9:16 Сторис
                    <span className="block text-[10px] opacity-75">TikTok / Reels</span>
                  </button>
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-[11px] font-semibold text-muted">Стиль карточки</p>
                <div className="space-y-1.5">
                  {(Object.keys(CARD_THEMES) as CardThemeId[]).map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setThemeId(id)}
                      className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors ${
                        themeId === id
                          ? "border-accent bg-accent/15 text-ink"
                          : "border-line bg-canvas text-muted hover:text-ink"
                      }`}
                    >
                      <span
                        className="h-3.5 w-3.5 rounded-full"
                        style={{ backgroundColor: CARD_THEMES[id].accent }}
                      />
                      <span>{CARD_THEMES[id].label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-lg border border-line bg-canvas/70 p-2.5 text-[11px] leading-relaxed text-muted">
                <Sparkles size={12} className="mb-1 inline text-accent" /> Карточка генерируется в HD (1080px) прямо на устройстве из твоего реального стрика и истории просмотра.
              </div>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={handleDownloadPng}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2.5 text-xs font-bold text-accent-ink hover:bg-accent-strong"
              >
                <Download size={14} />
                <span>Скачать PNG</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyPng()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-elevated px-3 py-2 text-xs font-semibold text-ink hover:border-accent"
              >
                {copied ? <Check size={14} className="text-accent" /> : <Copy size={14} />}
                <span>{copied ? "Скопировано!" : "Копировать картинку"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
