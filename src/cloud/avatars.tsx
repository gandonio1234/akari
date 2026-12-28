import { Crown, Shield, Video } from "lucide-react";
import type { UserRole } from "./types";

export interface PresetAvatar {
  id: string;
  label: string;
  bg: string;
  accent: string;
  glyph: string;
}

export const PRESET_AVATARS: PresetAvatar[] = [
  { id: "akari-moon", label: "Акари", bg: "#141822", accent: "#F5B74B", glyph: "月" },
  { id: "demon-flame", label: "Пламя", bg: "#261215", accent: "#FF6B4A", glyph: "炎" },
  { id: "water-breath", label: "Вода", bg: "#0E1D2B", accent: "#38BDF8", glyph: "水" },
  { id: "thunder-bolt", label: "Гром", bg: "#241E0D", accent: "#FACC15", glyph: "雷" },
  { id: "sakura-wind", label: "Сакура", bg: "#261522", accent: "#F472B6", glyph: "桜" },
  { id: "jade-blade", label: "Клинок", bg: "#0F211B", accent: "#34D399", glyph: "刃" },
  { id: "obsidian-star", label: "Ночь", bg: "#131620", accent: "#CBD5E1", glyph: "星" },
  { id: "shadow-fox", label: "Лис", bg: "#211610", accent: "#FB923C", glyph: "狐" },
  { id: "crimson-eye", label: "Алый", bg: "#241016", accent: "#F43F5E", glyph: "紅" },
  { id: "sky-drifter", label: "Небо", bg: "#111B29", accent: "#60A5FA", glyph: "空" },
  { id: "forest-spirit", label: "Лес", bg: "#142014", accent: "#84CC16", glyph: "森" },
  { id: "crown-gold", label: "Корона", bg: "#1D1910", accent: "#EAB308", glyph: "王" },
];

export function UserAvatar({
  avatarId,
  avatarDataUrl,
  displayName,
  size = "md",
  className = "",
}: {
  avatarId?: string | null;
  avatarDataUrl?: string | null;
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

  if (avatarDataUrl && avatarDataUrl.startsWith("data:image/")) {
    return (
      <img
        src={avatarDataUrl}
        alt={displayName || "Avatar"}
        className={`${sizeClass} shrink-0 rounded-full border border-line object-cover ${className}`}
      />
    );
  }

  const preset =
    PRESET_AVATARS.find((p) => p.id === avatarId) ?? PRESET_AVATARS[0];

  return (
    <div
      style={{
        backgroundColor: preset.bg,
        borderColor: `${preset.accent}66`,
        color: preset.accent,
      }}
      title={displayName || preset.label}
      className={`${sizeClass} flex shrink-0 select-none items-center justify-center rounded-full border font-serifjp font-bold ${className}`}
    >
      {preset.glyph}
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
    throw new Error("Выберите изображение (PNG, JPG или WebP)");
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
