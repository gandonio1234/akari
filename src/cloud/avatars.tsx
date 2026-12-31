import { useEffect, useState } from "react";
import { Crown, Shield, Video } from "lucide-react";
import type { UserRole } from "./types";
import { AvatarDecorationOverlay, isValidSafeGifUrl } from "./cosmetics";

export type AvatarCategory = "anime" | "tv" | "symbol";

export interface PresetAvatar {
  id: string;
  label: string;
  category: AvatarCategory;
  bg: string;
  accent: string;
  glyph: string;
  src?: string;
}

export const PRESET_AVATARS: PresetAvatar[] = [
  // Popular Anime characters (bundled locally in public/avatars — instant & offline)
  { id: "anime-gojo", label: "Годжо", category: "anime", bg: "#111827", accent: "#60A5FA", glyph: "五", src: "/avatars/anime-gojo.jpg" },
  { id: "anime-tanjiro", label: "Тандзиро", category: "anime", bg: "#14201B", accent: "#34D399", glyph: "炭", src: "/avatars/anime-tanjiro.jpg" },
  { id: "anime-nezuko", label: "Недзуко", category: "anime", bg: "#24141D", accent: "#F472B6", glyph: "禰", src: "/avatars/anime-nezuko.jpg" },
  { id: "anime-naruto", label: "Наруто", category: "anime", bg: "#24180F", accent: "#FB923C", glyph: "鳴", src: "/avatars/anime-naruto.jpg" },
  { id: "anime-itachi", label: "Итачи", category: "anime", bg: "#241016", accent: "#F43F5E", glyph: "鼬", src: "/avatars/anime-itachi.jpg" },
  { id: "anime-luffy", label: "Луффи", category: "anime", bg: "#241812", accent: "#FACC15", glyph: "麦", src: "/avatars/anime-luffy.jpg" },
  { id: "anime-eren", label: "Эрен", category: "anime", bg: "#161B1A", accent: "#84CC16", glyph: "進", src: "/avatars/anime-eren.jpg" },
  { id: "anime-levi", label: "Леви", category: "anime", bg: "#141822", accent: "#94A3B8", glyph: "兵", src: "/avatars/anime-levi.jpg" },
  { id: "anime-kaneki", label: "Канеки", category: "anime", bg: "#1A1419", accent: "#F43F5E", glyph: "金", src: "/avatars/anime-kaneki.jpg" },
  { id: "anime-light", label: "Лайт", category: "anime", bg: "#1A1512", accent: "#EAB308", glyph: "夜", src: "/avatars/anime-light.jpg" },
  { id: "anime-l", label: "L", category: "anime", bg: "#12151C", accent: "#CBD5E1", glyph: "L", src: "/avatars/anime-l.jpg" },
  { id: "anime-jotaro", label: "Джотаро", category: "anime", bg: "#141326", accent: "#A78BFA", glyph: "承", src: "/avatars/anime-jotaro.jpg" },
  { id: "anime-makima", label: "Макима", category: "anime", bg: "#241215", accent: "#F87171", glyph: "マ", src: "/avatars/anime-makima.jpg" },
  { id: "anime-denji", label: "Дэндзи", category: "anime", bg: "#24180F", accent: "#F59E0B", glyph: "鋸", src: "/avatars/anime-denji.jpg" },
  { id: "anime-killua", label: "Киллуа", category: "anime", bg: "#111A29", accent: "#38BDF8", glyph: "奇", src: "/avatars/anime-killua.jpg" },
  { id: "anime-zerotwo", label: "Zero Two", category: "anime", bg: "#261522", accent: "#FB7185", glyph: "02", src: "/avatars/anime-zerotwo.jpg" },
  { id: "anime-frieren", label: "Фрирен", category: "anime", bg: "#0F172A", accent: "#93C5FD", glyph: "葬", src: "/avatars/anime-frieren.jpg" },
  { id: "anime-sukuna", label: "Сукуна", category: "anime", bg: "#1F0D12", accent: "#F43F5E", glyph: "宿", src: "/avatars/anime-sukuna.jpg" },
  { id: "anime-jinwoo", label: "Джин-Ву", category: "anime", bg: "#101228", accent: "#818CF8", glyph: "影", src: "/avatars/anime-jinwoo.jpg" },
  { id: "anime-saitama", label: "Сайтама", category: "anime", bg: "#231B0E", accent: "#FACC15", glyph: "拳", src: "/avatars/anime-saitama.jpg" },
  { id: "anime-lelouch", label: "Лелуш", category: "anime", bg: "#171124", accent: "#C084FC", glyph: "零", src: "/avatars/anime-lelouch.jpg" },
  { id: "anime-guts", label: "Гатс", category: "anime", bg: "#181414", accent: "#DC2626", glyph: "剣", src: "/avatars/anime-guts.jpg" },
  { id: "anime-zoro", label: "Зоро", category: "anime", bg: "#0E1F18", accent: "#34D399", glyph: "斬", src: "/avatars/anime-zoro.jpg" },
  { id: "anime-power", label: "Пауэр", category: "anime", bg: "#26121A", accent: "#FB7185", glyph: "血", src: "/avatars/anime-power.jpg" },
  { id: "anime-rem", label: "Рем", category: "anime", bg: "#0F1C2E", accent: "#60A5FA", glyph: "藍", src: "/avatars/anime-rem.jpg" },
  { id: "anime-dio", label: "Дио", category: "anime", bg: "#231E0C", accent: "#EAB308", glyph: "時", src: "/avatars/anime-dio.jpg" },

  // Popular TV series
  { id: "tv-breaking-bad", label: "Breaking Bad", category: "tv", bg: "#1A1C11", accent: "#EAB308", glyph: "Br", src: "/avatars/tv-breaking-bad.jpg" },
  { id: "tv-the-boys", label: "The Boys", category: "tv", bg: "#151722", accent: "#F43F5E", glyph: "TB", src: "/avatars/tv-the-boys.jpg" },
  { id: "tv-dexter", label: "Dexter", category: "tv", bg: "#1C1013", accent: "#EF4444", glyph: "Dx", src: "/avatars/tv-dexter.jpg" },
  { id: "tv-peaky", label: "Peaky Blinders", category: "tv", bg: "#15161A", accent: "#CBD5E1", glyph: "PB", src: "/avatars/tv-peaky.jpg" },
  { id: "tv-better-call-saul", label: "Better Call Saul", category: "tv", bg: "#1D1812", accent: "#F59E0B", glyph: "S", src: "/avatars/tv-better-call-saul.jpg" },
  { id: "tv-stranger-things", label: "Stranger Things", category: "tv", bg: "#1F1013", accent: "#FB7185", glyph: "ST", src: "/avatars/tv-stranger-things.jpg" },
  { id: "tv-wednesday", label: "Wednesday", category: "tv", bg: "#15151B", accent: "#94A3B8", glyph: "W", src: "/avatars/tv-wednesday.jpg" },
  { id: "tv-got", label: "Game of Thrones", category: "tv", bg: "#121822", accent: "#60A5FA", glyph: "GT", src: "/avatars/tv-got.jpg" },
  { id: "tv-squid-game", label: "Squid Game", category: "tv", bg: "#1E1118", accent: "#F43F5E", glyph: "SG", src: "/avatars/tv-squid-game.jpg" },
  { id: "tv-fallout", label: "Fallout", category: "tv", bg: "#171C12", accent: "#FACC15", glyph: "FO", src: "/avatars/tv-fallout.jpg" },
  { id: "tv-arcane", label: "Arcane", category: "tv", bg: "#131728", accent: "#38BDF8", glyph: "AR", src: "/avatars/tv-arcane.jpg" },
  { id: "tv-sherlock", label: "Sherlock", category: "tv", bg: "#141820", accent: "#94A3B8", glyph: "SH", src: "/avatars/tv-sherlock.jpg" },

  // Classic kanji / minimalist symbol avatars (kept for backwards compatibility!)
  { id: "akari-moon", label: "Акари", category: "symbol", bg: "#141822", accent: "#F5B74B", glyph: "月" },
  { id: "demon-flame", label: "Пламя", category: "symbol", bg: "#261215", accent: "#FF6B4A", glyph: "炎" },
  { id: "water-breath", label: "Вода", category: "symbol", bg: "#0E1D2B", accent: "#38BDF8", glyph: "水" },
  { id: "thunder-bolt", label: "Гром", category: "symbol", bg: "#241E0D", accent: "#FACC15", glyph: "雷" },
  { id: "sakura-wind", label: "Сакура", category: "symbol", bg: "#261522", accent: "#F472B6", glyph: "桜" },
  { id: "jade-blade", label: "Клинок", category: "symbol", bg: "#0F211B", accent: "#34D399", glyph: "刃" },
  { id: "obsidian-star", label: "Ночь", category: "symbol", bg: "#131620", accent: "#CBD5E1", glyph: "星" },
  { id: "shadow-fox", label: "Лис", category: "symbol", bg: "#211610", accent: "#FB923C", glyph: "狐" },
  { id: "crimson-eye", label: "Алый", category: "symbol", bg: "#241016", accent: "#F43F5E", glyph: "紅" },
  { id: "sky-drifter", label: "Небо", category: "symbol", bg: "#111B29", accent: "#60A5FA", glyph: "空" },
  { id: "forest-spirit", label: "Лес", category: "symbol", bg: "#142014", accent: "#84CC16", glyph: "森" },
  { id: "crown-gold", label: "Корона", category: "symbol", bg: "#1D1910", accent: "#EAB308", glyph: "王" },
];

export function UserAvatar({
  avatarId,
  avatarDataUrl,
  avatarGifUrl,
  decoration,
  displayName,
  size = "md",
  className = "",
}: {
  avatarId?: string | null;
  avatarDataUrl?: string | null;
  avatarGifUrl?: string | null;
  decoration?: string | null;
  displayName?: string | null;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  className?: string;
}) {
  const sizeClass =
    size === "xs"
      ? "h-6 w-6 text-[11px]"
      : size === "sm"
      ? "h-8 w-8 text-sm"
      : size === "lg"
      ? "h-14 w-14 text-2xl"
      : size === "xl"
      ? "h-20 w-20 text-3xl"
      : "h-10 w-10 text-base";

  const hasDeco = Boolean(decoration && decoration !== "none");
  const safeGif = isValidSafeGifUrl(avatarGifUrl) ? avatarGifUrl : null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [safeGif, avatarDataUrl, avatarId]);

  const preset =
    PRESET_AVATARS.find((p) => p.id === avatarId) ?? PRESET_AVATARS[0];

  let core: JSX.Element;
  if (safeGif && !imgFailed) {
    core = (
      <img
        src={safeGif}
        alt={displayName || "Avatar"}
        loading="lazy"
        decoding="async"
        onError={() => setImgFailed(true)}
        className="h-full w-full rounded-full border border-line object-cover"
      />
    );
  } else if (avatarDataUrl && avatarDataUrl.startsWith("data:image/") && !imgFailed) {
    core = (
      <img
        src={avatarDataUrl}
        alt={displayName || "Avatar"}
        onError={() => setImgFailed(true)}
        className="h-full w-full rounded-full border border-line object-cover"
      />
    );
  } else if (preset.src && !imgFailed) {
    core = (
      <img
        src={preset.src}
        alt={displayName || preset.label}
        title={displayName || preset.label}
        loading="lazy"
        decoding="async"
        onError={() => setImgFailed(true)}
        style={{ borderColor: `${preset.accent}88` }}
        className="h-full w-full rounded-full border object-cover"
      />
    );
  } else {
    core = (
      <div
        style={{
          backgroundColor: preset.bg,
          borderColor: `${preset.accent}66`,
          color: preset.accent,
        }}
        title={displayName || preset.label}
        className="flex h-full w-full select-none items-center justify-center rounded-full border font-serifjp font-bold"
      >
        {preset.glyph}
      </div>
    );
  }

  return (
    <div className={`relative inline-flex shrink-0 items-center justify-center ${sizeClass} ${className}`}>
      {core}
      {hasDeco && <AvatarDecorationOverlay decoration={decoration} />}
    </div>
  );
}

export function RoleBadge({
  role,
  isHost = false,
  compact = false,
}: {
  role?: UserRole;
  isHost?: boolean;
  compact?: boolean;
}) {
  if (role === "creator") {
    return (
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded border border-accent/60 bg-accent/15 font-semibold text-accent ${
          compact ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-0.5 text-[10px]"
        }`}
      >
        <Crown size={compact ? 9 : 11} />
        <span>Создатель</span>
      </span>
    );
  }
  if (role === "moderator") {
    return (
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded border border-sky-400/50 bg-sky-500/15 font-semibold text-sky-300 ${
          compact ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-0.5 text-[10px]"
        }`}
      >
        <Shield size={compact ? 9 : 11} />
        <span>Модератор</span>
      </span>
    );
  }
  if (isHost) {
    return (
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded border border-line bg-elevated font-semibold text-ink ${
          compact ? "px-1.5 py-0.5 text-[9px]" : "px-2 py-0.5 text-[10px]"
        }`}
      >
        <Video size={compact ? 9 : 11} className="text-accent" />
        <span>Хост</span>
      </span>
    );
  }
  return null;
}

/**
 * Compresses any uploaded image file on-device to a crisp 128x128 square JPEG/WebP
 * data URL (typically 6-18 KB, always <= 40 KB) so avatars live in Firestore free Forever!
 */
export async function compressAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Выберите изображение (PNG, JPG, WebP или GIF)");
  }
  // Preserve compact animated GIF avatars without flattening to static JPEG!
  if (file.type === "image/gif" && file.size <= 64 * 1024) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Не удалось прочитать GIF"));
      reader.onload = () => resolve(String(reader.result || ""));
      reader.readAsDataURL(file);
    });
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error("Файл слишком большой (максимум 8 МБ)");
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
    reader.onload = () => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Не удалось декодировать изображение"));
      el.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });

  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas недоступен");

  // Center-crop to square
  const side = Math.min(img.width, img.height);
  const sx = (img.width - side) / 2;
  const sy = (img.height - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, 128, 128);

  let dataUrl = canvas.toDataURL("image/webp", 0.78);
  if (dataUrl.length > 40_000 || !dataUrl.startsWith("data:image/webp")) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.72);
  }
  if (dataUrl.length > 42_000) {
    dataUrl = canvas.toDataURL("image/jpeg", 0.55);
  }
  return dataUrl;
}
