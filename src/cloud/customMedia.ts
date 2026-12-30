import type { DiscordRpcConfig } from "../types/anime";

export interface CustomAvatarItem {
  id: string;
  label: string;
  dataUrl: string;
  createdAt: number;
}

export interface CustomAppIconItem {
  id: string; // e.g. "custom:my_1735..."
  slug: string; // safe filename slug without "custom:"
  label: string;
  dataUrl: string; // 256x256 PNG data URL
  createdAt: number;
}

export interface CustomDiscordPreset {
  id: string;
  label: string;
  patch: Partial<DiscordRpcConfig>;
  createdAt: number;
}

const CUSTOM_AVATARS_KEY = "akari_custom_avatars_v1";
const CUSTOM_ICONS_KEY = "akari_custom_icons_v1";
const CUSTOM_DISCORD_PRESETS_KEY = "akari_discord_custom_presets_v1";

function safeParseArray<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function safeSaveArray<T>(key: string, items: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Handle storage quota gracefully by dropping oldest overflow item if needed
    if (items.length > 1) {
      localStorage.setItem(key, JSON.stringify(items.slice(0, items.length - 1)));
    }
  }
}

// --- Persistent Custom Profile Avatars (stay until explicitly deleted) ---

export function loadCustomAvatars(): CustomAvatarItem[] {
  return safeParseArray<CustomAvatarItem>(CUSTOM_AVATARS_KEY).filter(
    (x) => typeof x?.id === "string" && typeof x?.dataUrl === "string" && x.dataUrl.startsWith("data:image/")
  );
}

export function addCustomAvatar(dataUrl: string, label?: string): CustomAvatarItem[] {
  const existing = loadCustomAvatars();
  const duplicate = existing.find((item) => item.dataUrl === dataUrl);
  if (duplicate) return existing;
  const cleanLabel = (label || `Фото ${existing.length + 1}`).trim().slice(0, 24) || "Моё фото";
  const nextItem: CustomAvatarItem = {
    id: `av_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    label: cleanLabel,
    dataUrl,
    createdAt: Date.now(),
  };
  const next = [nextItem, ...existing].slice(0, 24);
  safeSaveArray(CUSTOM_AVATARS_KEY, next);
  return next;
}

export function deleteCustomAvatar(id: string): CustomAvatarItem[] {
  const next = loadCustomAvatars().filter((item) => item.id !== id);
  safeSaveArray(CUSTOM_AVATARS_KEY, next);
  return next;
}

// --- Persistent Custom App Icons (stay until explicitly deleted) ---

export function loadCustomAppIcons(): CustomAppIconItem[] {
  return safeParseArray<CustomAppIconItem>(CUSTOM_ICONS_KEY).filter(
    (x) => typeof x?.id === "string" && typeof x?.dataUrl === "string" && x.dataUrl.startsWith("data:image/")
  );
}

export function addCustomAppIcon(
  slug: string,
  dataUrl: string,
  label?: string
): { item: CustomAppIconItem; all: CustomAppIconItem[] } {
  const existing = loadCustomAppIcons();
  const cleanLabel = (label || `Иконка ${existing.length + 1}`).trim().slice(0, 22) || "Своя";
  const item: CustomAppIconItem = {
    id: `custom:${slug}`,
    slug,
    label: cleanLabel,
    dataUrl,
    createdAt: Date.now(),
  };
  const next = [item, ...existing.filter((x) => x.slug !== slug)].slice(0, 18);
  safeSaveArray(CUSTOM_ICONS_KEY, next);
  return { item, all: next };
}

export function deleteCustomAppIconFromStore(idOrSlug: string): CustomAppIconItem[] {
  const normId = idOrSlug.startsWith("custom:") ? idOrSlug : `custom:${idOrSlug}`;
  const next = loadCustomAppIcons().filter((item) => item.id !== normId);
  safeSaveArray(CUSTOM_ICONS_KEY, next);
  return next;
}

/**
 * Converts any uploaded PNG/JPG/WebP into a crisp 256x256 rounded-squircle PNG
 * returning both the PNG data URL (for instant UI display) and raw PNG bytes
 * (for native Rust window.set_icon on Windows/Linux).
 */
export async function compressCustomIconFile(
  file: File
): Promise<{ slug: string; label: string; dataUrl: string; pngBytes: number[] }> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Выберите изображение (PNG, JPG или WebP)");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Файл слишком большой (максимум 10 МБ)");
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

  const S = 256;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas недоступен");

  // Crisp rounded squircle clipping so custom icon looks native in taskbar & sidebar
  const r = 46;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(S - r, 0);
  ctx.quadraticCurveTo(S, 0, S, r);
  ctx.lineTo(S, S - r);
  ctx.quadraticCurveTo(S, S, S - r, S);
  ctx.lineTo(r, S);
  ctx.quadraticCurveTo(0, S, 0, S - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.clip();

  const side = Math.min(img.width, img.height);
  const sx = (img.width - side) / 2;
  const sy = (img.height - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, S, S);

  // Subtle rim border so dark icons remain visible on dark taskbars
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 4;
  ctx.stroke();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Не удалось закодировать PNG"))),
      "image/png"
    );
  });
  const arrayBuf = await blob.arrayBuffer();
  const pngBytes = Array.from(new Uint8Array(arrayBuf));
  const dataUrl = canvas.toDataURL("image/png");
  const baseName = file.name.replace(/\.[^.]+$/, "").trim().slice(0, 20) || "Своя иконка";
  const slug = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return { slug, label: baseName, dataUrl, pngBytes };
}

export function dataUrlToPngBytes(dataUrl: string): number[] | null {
  try {
    const idx = dataUrl.indexOf("base64,");
    if (idx === -1) return null;
    const bin = atob(dataUrl.slice(idx + 7));
    const bytes = new Array<number>(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

// --- Persistent Custom Discord RPC Activity Presets ---

export function loadCustomDiscordPresets(): CustomDiscordPreset[] {
  return safeParseArray<CustomDiscordPreset>(CUSTOM_DISCORD_PRESETS_KEY).filter(
    (x) => typeof x?.id === "string" && typeof x?.label === "string" && x?.patch
  );
}

export function saveCustomDiscordPreset(
  label: string,
  cfg: DiscordRpcConfig
): CustomDiscordPreset[] {
  const existing = loadCustomDiscordPresets();
  const cleanLabel = label.trim().slice(0, 32) || `Мой статус ${existing.length + 1}`;
  const item: CustomDiscordPreset = {
    id: `rpc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    label: cleanLabel,
    patch: {
      enabled: true,
      mode: cfg.mode,
      activityType: cfg.activityType,
      details: cfg.details,
      state: cfg.state,
      largeImage: cfg.largeImage,
      largeText: cfg.largeText,
      smallImage: cfg.smallImage,
      smallText: cfg.smallText,
      showTimer: cfg.showTimer,
      buttonLabel: cfg.buttonLabel,
      buttonUrl: cfg.buttonUrl,
    },
    createdAt: Date.now(),
  };
  const next = [item, ...existing].slice(0, 20);
  safeSaveArray(CUSTOM_DISCORD_PRESETS_KEY, next);
  return next;
}

export function deleteCustomDiscordPreset(id: string): CustomDiscordPreset[] {
  const next = loadCustomDiscordPresets().filter((p) => p.id !== id);
  safeSaveArray(CUSTOM_DISCORD_PRESETS_KEY, next);
  return next;
}
