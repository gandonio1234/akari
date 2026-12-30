import { useId, type CSSProperties } from "react";

export type AvatarDecorationId =
  | "none"
  | "akari-halo"
  | "cat-ears"
  | "sakura-petals"
  | "cursed-energy"
  | "ghoul-mask"
  | "cyber-visor"
  | "angel-wings"
  | "devil-horns"
  | "creator-crown";

export type ProfileEffectId =
  | "none"
  | "sakura-fall"
  | "spark-rain"
  | "snow-drift"
  | "cyber-grid"
  | "crimson-embers";

export interface AvatarDecorationMeta {
  id: AvatarDecorationId;
  label: string;
  accent: string;
}

export const AVATAR_DECORATIONS: AvatarDecorationMeta[] = [
  { id: "none", label: "Без рамки", accent: "#64748B" },
  { id: "cat-ears", label: "Кошачьи ушки", accent: "#F472B6" },
  { id: "akari-halo", label: "Золотой нимб", accent: "#EEAC48" },
  { id: "sakura-petals", label: "Сакура", accent: "#F9A8D4" },
  { id: "cursed-energy", label: "Проклятие", accent: "#818CF8" },
  { id: "ghoul-mask", label: "Аура Гуля", accent: "#EF4444" },
  { id: "cyber-visor", label: "Кибер-визор", accent: "#38BDF8" },
  { id: "angel-wings", label: "Крылья ангела", accent: "#E2E8F0" },
  { id: "devil-horns", label: "Рожки демона", accent: "#F43F5E" },
  { id: "creator-crown", label: "Корона", accent: "#FBBF24" },
];

export interface ProfileEffectMeta {
  id: ProfileEffectId;
  label: string;
  accent: string;
}

export const PROFILE_EFFECTS: ProfileEffectMeta[] = [
  { id: "none", label: "Без эффекта", accent: "#64748B" },
  { id: "sakura-fall", label: "Лепестки сакуры", accent: "#F9A8D4" },
  { id: "spark-rain", label: "Золотые искры", accent: "#EEAC48" },
  { id: "snow-drift", label: "Мягкий снег", accent: "#BAE6FD" },
  { id: "cyber-grid", label: "Кибер-скан", accent: "#38BDF8" },
  { id: "crimson-embers", label: "Алые угли", accent: "#EF4444" },
];

export interface PresetBannerMeta {
  id: string; // stored as `preset:<slug>`
  label: string;
  style: CSSProperties;
}

export const PRESET_BANNERS: PresetBannerMeta[] = [
  {
    id: "preset:akari-night",
    label: "Ночной Akari",
    style: {
      background:
        "radial-gradient(120% 90% at 15% 15%, rgba(238,172,72,0.42), transparent 55%), linear-gradient(135deg, #101420 0%, #1c1928 100%)",
    },
  },
  {
    id: "preset:tokyo-crimson",
    label: "Алый Токио",
    style: {
      background:
        "radial-gradient(90% 90% at 85% 20%, rgba(239,68,68,0.45), transparent 60%), linear-gradient(135deg, #140a0e 0%, #260d15 100%)",
    },
  },
  {
    id: "preset:frieren-sky",
    label: "Небо Фрирен",
    style: {
      background:
        "radial-gradient(100% 90% at 30% 10%, rgba(147,197,253,0.42), transparent 58%), linear-gradient(135deg, #0d1626 0%, #18273e 100%)",
    },
  },
  {
    id: "preset:sakura-dusk",
    label: "Закат сакуры",
    style: {
      background:
        "radial-gradient(110% 95% at 75% 18%, rgba(244,114,182,0.38), transparent 60%), linear-gradient(135deg, #1b1020 0%, #2a1830 100%)",
    },
  },
  {
    id: "preset:shadow-monarch",
    label: "Тень Монарха",
    style: {
      background:
        "radial-gradient(100% 90% at 50% 15%, rgba(99,102,241,0.44), transparent 60%), linear-gradient(135deg, #090b17 0%, #141736 100%)",
    },
  },
  {
    id: "preset:emerald-forest",
    label: "Изумруд",
    style: {
      background:
        "radial-gradient(100% 90% at 25% 25%, rgba(52,211,153,0.38), transparent 58%), linear-gradient(135deg, #091512 0%, #122923 100%)",
    },
  },
  {
    id: "preset:cyber-horizon",
    label: "Киберпанк",
    style: {
      background:
        "radial-gradient(100% 80% at 80% 15%, rgba(56,189,248,0.42), transparent 58%), linear-gradient(135deg, #0a101d 0%, #112233 100%)",
    },
  },
  {
    id: "preset:obsidian-gold",
    label: "Обсидиан",
    style: {
      background:
        "radial-gradient(80% 90% at 50% 100%, rgba(238,172,72,0.28), transparent 62%), linear-gradient(180deg, #0d0f15 0%, #171a23 100%)",
    },
  },
];

export function isValidSafeGifUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return (
    /^https:\/\/nekos\.best\/api\/v2\/[a-zA-Z0-9/_\-.]+\.gif$/.test(url) ||
    /^https:\/\/cdn\.otakugifs\.xyz\/gifs\/[a-zA-Z0-9/_\-.]+\.gif$/.test(url) ||
    /^https:\/\/akari-anime-cloud\.web\.app\/[a-zA-Z0-9/_\-.]+\.(gif|webp|png|jpg)$/.test(url)
  );
}

/**
 * Compresses an uploaded static banner to crisp 480x160 JPEG/WebP (<= 60 KB),
 * OR preserves a compact animated GIF (<= 64 KB raw -> <= 86 KB base64) so it stays animated!
 */
export async function compressBannerFile(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Выберите картинку (PNG, JPG, WebP или GIF).");
  }
  if (file.type === "image/gif" && file.size <= 64 * 1024) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(new Error("Не удалось прочитать GIF."));
      r.readAsDataURL(file);
    });
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Файл слишком большой (максимум 10 МБ).");
  }
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Не удалось загрузить изображение."));
      el.src = imgUrl;
    });
    const tw = 480;
    const th = 160;
    const canvas = document.createElement("canvas");
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D недоступен.");
    const scale = Math.max(tw / img.naturalWidth, th / img.naturalHeight);
    const sw = tw / scale;
    const sh = th / scale;
    const sx = (img.naturalWidth - sw) / 2;
    const sy = (img.naturalHeight - sh) / 2;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

/**
 * Discord-style crisp 3D-shaded SVG Avatar Decoration layered cleanly around any UserAvatar.
 */
export function AvatarDecorationOverlay({
  decoration,
}: {
  decoration?: AvatarDecorationId | string | null;
}) {
  const uid = useId().replace(/:/g, "");
  if (!decoration || decoration === "none") return null;

  switch (decoration) {
    case "cat-ears":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[22%] h-[144%] w-[144%] overflow-visible"
        >
          <defs>
            <linearGradient id={`ak-ear-outer-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2d2638" />
              <stop offset="100%" stopColor="#14111c" />
            </linearGradient>
            <linearGradient id={`ak-ear-inner-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f9a8d4" />
              <stop offset="100%" stopColor="#db2777" />
            </linearGradient>
          </defs>
          {/* Left 3D cat ear */}
          <path d="M18 36 L14 6 L42 22 Z" fill={`url(#ak-ear-outer-${uid})`} stroke="#f472b6" strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M21 31 L19 14 L36 24 Z" fill={`url(#ak-ear-inner-${uid})`} opacity="0.92" />
          {/* Right 3D cat ear */}
          <path d="M82 36 L86 6 L58 22 Z" fill={`url(#ak-ear-outer-${uid})`} stroke="#f472b6" strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M79 31 L81 14 L64 24 Z" fill={`url(#ak-ear-inner-${uid})`} opacity="0.92" />
          <circle cx="50" cy="50" r="37" fill="none" stroke="#f472b6" strokeWidth="2.5" opacity="0.85" />
        </svg>
      );

    case "akari-halo":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[22%] h-[144%] w-[144%] overflow-visible"
        >
          <ellipse
            cx="50"
            cy="12"
            rx="24"
            ry="6.5"
            fill="none"
            stroke="#fbbf24"
            strokeWidth="3.2"
            className="akari-cosmetic-float"
          />
          <circle
            cx="50"
            cy="50"
            r="38"
            fill="none"
            stroke="#eeac48"
            strokeWidth="2.5"
            strokeDasharray="16 6 4 6"
            className="akari-cosmetic-spin"
          />
          <circle cx="84" cy="24" r="3" fill="#fde68a" />
          <circle cx="16" cy="74" r="2.2" fill="#fbbf24" />
        </svg>
      );

    case "sakura-petals":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[20%] h-[140%] w-[140%] overflow-visible"
        >
          <circle cx="50" cy="50" r="38" fill="none" stroke="#f9a8d4" strokeWidth="2.6" opacity="0.85" />
          <g className="akari-cosmetic-spin">
            <path d="M50 6 C54 12 54 17 50 19 C46 17 46 12 50 6 Z" fill="#fbcfe8" stroke="#ec4899" strokeWidth="1" />
            <path d="M88 38 C84 44 79 45 76 42 C77 38 82 36 88 38 Z" fill="#f9a8d4" stroke="#ec4899" strokeWidth="1" />
            <path d="M76 84 C70 82 68 78 70 74 C74 74 77 78 76 84 Z" fill="#fbcfe8" stroke="#ec4899" strokeWidth="1" />
            <path d="M16 68 C20 62 25 61 28 64 C27 68 22 70 16 68 Z" fill="#f9a8d4" stroke="#ec4899" strokeWidth="1" />
            <path d="M22 22 C28 24 30 28 27 32 C23 31 20 27 22 22 Z" fill="#fbcfe8" stroke="#ec4899" strokeWidth="1" />
          </g>
        </svg>
      );

    case "cursed-energy":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[20%] h-[140%] w-[140%] overflow-visible"
        >
          <defs>
            <linearGradient id={`ak-cursed-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#38bdf8" />
              <stop offset="50%" stopColor="#6366f1" />
              <stop offset="100%" stopColor="#1e1b4b" />
            </linearGradient>
          </defs>
          <circle
            cx="50"
            cy="50"
            r="38"
            fill="none"
            stroke={`url(#ak-cursed-${uid})`}
            strokeWidth="3.8"
            strokeDasharray="24 8 10 8"
            className="akari-cosmetic-spin"
          />
          <circle
            cx="50"
            cy="50"
            r="42"
            fill="none"
            stroke="#818cf8"
            strokeWidth="1.5"
            strokeDasharray="6 12"
            opacity="0.7"
            className="akari-cosmetic-spin-rev"
          />
        </svg>
      );

    case "ghoul-mask":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[20%] h-[140%] w-[140%] overflow-visible"
        >
          <circle cx="50" cy="50" r="38" fill="none" stroke="#dc2626" strokeWidth="3.2" />
          <path
            d="M12 52 Q6 32 22 18 M88 48 Q94 68 78 82"
            fill="none"
            stroke="#ef4444"
            strokeWidth="3.4"
            strokeLinecap="round"
            className="akari-cosmetic-pulse"
          />
          <circle cx="20" cy="20" r="3" fill="#f87171" />
          <circle cx="80" cy="80" r="3" fill="#f87171" />
        </svg>
      );

    case "cyber-visor":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[18%] h-[136%] w-[136%] overflow-visible"
        >
          <polygon
            points="50,8 87,28 87,72 50,92 13,72 13,28"
            fill="none"
            stroke="#38bdf8"
            strokeWidth="2.8"
            strokeLinejoin="round"
          />
          <polygon
            points="50,12 83,30 83,70 50,88 17,70 17,30"
            fill="none"
            stroke="#7dd3fc"
            strokeWidth="1.2"
            strokeDasharray="10 6"
            opacity="0.7"
          />
        </svg>
      );

    case "angel-wings":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[26%] h-[152%] w-[152%] overflow-visible"
        >
          <g className="akari-cosmetic-float">
            <path
              d="M16 54 C2 44 2 24 14 20 C12 32 18 36 22 40 C10 38 6 50 18 58 Z"
              fill="#f1f5f9"
              stroke="#94a3b8"
              strokeWidth="1.5"
            />
            <path
              d="M84 54 C98 44 98 24 86 20 C88 32 82 36 78 40 C90 38 94 50 82 58 Z"
              fill="#f1f5f9"
              stroke="#94a3b8"
              strokeWidth="1.5"
            />
          </g>
          <circle cx="50" cy="50" r="35" fill="none" stroke="#e2e8f0" strokeWidth="2.2" opacity="0.85" />
        </svg>
      );

    case "devil-horns":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[22%] h-[144%] w-[144%] overflow-visible"
        >
          <defs>
            <linearGradient id={`ak-horn-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fb7185" />
              <stop offset="100%" stopColor="#9f1239" />
            </linearGradient>
          </defs>
          <path d="M26 24 C14 18 12 6 18 4 C22 12 29 14 35 18 Z" fill={`url(#ak-horn-${uid})`} stroke="#fda4af" strokeWidth="1.2" />
          <path d="M74 24 C86 18 88 6 82 4 C78 12 71 14 65 18 Z" fill={`url(#ak-horn-${uid})`} stroke="#fda4af" strokeWidth="1.2" />
          <circle cx="50" cy="50" r="37" fill="none" stroke="#f43f5e" strokeWidth="2.6" />
        </svg>
      );

    case "creator-crown":
      return (
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute -inset-[24%] h-[148%] w-[148%] overflow-visible"
        >
          <defs>
            <linearGradient id={`ak-crown-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fde68a" />
              <stop offset="100%" stopColor="#d97706" />
            </linearGradient>
          </defs>
          <path
            d="M28 22 L32 6 L43 16 L50 3 L57 16 L68 6 L72 22 Z"
            fill={`url(#ak-crown-${uid})`}
            stroke="#fef3c7"
            strokeWidth="1.5"
            strokeLinejoin="round"
            className="akari-cosmetic-float"
          />
          <circle cx="50" cy="50" r="36" fill="none" stroke="#fbbf24" strokeWidth="2.8" />
        </svg>
      );

    default:
      return null;
  }
}

export function ProfileBannerBackdrop({
  bannerUrl,
  className = "",
}: {
  bannerUrl?: string | null;
  className?: string;
}) {
  if (bannerUrl && !bannerUrl.startsWith("preset:")) {
    return (
      <img
        src={bannerUrl}
        alt=""
        loading="lazy"
        decoding="async"
        className={`h-full w-full object-cover ${className}`}
      />
    );
  }
  const preset =
    PRESET_BANNERS.find((p) => p.id === bannerUrl) ?? PRESET_BANNERS[0];
  return <div style={preset.style} className={`h-full w-full ${className}`} />;
}

export function ProfileEffectOverlay({
  effect,
}: {
  effect?: ProfileEffectId | string | null;
}) {
  if (!effect || effect === "none") return null;

  if (effect === "cyber-grid") {
    return (
      <div
        aria-hidden="true"
        className="akari-effect-cyber pointer-events-none absolute inset-0 overflow-hidden"
      />
    );
  }

  const colorMap: Record<string, string> = {
    "sakura-fall": "#f9a8d4",
    "spark-rain": "#eeac48",
    "snow-drift": "#e0f2fe",
    "crimson-embers": "#ef4444",
  };
  const col = colorMap[effect] ?? "#eeac48";
  const rise = effect === "crimson-embers";

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {[8, 22, 37, 51, 66, 79, 91].map((leftPct, i) => (
        <span
          key={leftPct}
          style={{
            left: `${leftPct}%`,
            backgroundColor: col,
            animationDelay: `${i * 0.45}s`,
            animationDuration: `${2.8 + (i % 3) * 0.7}s`,
          }}
          className={
            rise
              ? "akari-particle-rise absolute bottom-0 h-1.5 w-1.5 rounded-full opacity-80"
              : "akari-particle-fall absolute top-0 h-1.5 w-2 rounded-full opacity-80"
          }
        />
      ))}
    </div>
  );
}
