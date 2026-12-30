import type { UserListItem, WatchProgress } from "../types/anime";

const STREAK_KEY = "akari_watch_streak_v1";

interface StoredStreakData {
  /** YYYY-MM-DD local date keys when the user watched anime */
  days: string[];
  /** Genre watch tally (Russian or English normalized) */
  genres: Record<string, number>;
  /** Voiceover studio watch tally */
  voiceovers: Record<string, number>;
}

const GENRE_RU_MAP: Record<string, string> = {
  Action: "Экшен",
  Adventure: "Приключения",
  Comedy: "Комедия",
  Drama: "Драма",
  Ecchi: "Этти",
  Fantasy: "Фэнтези",
  Horror: "Ужасы",
  "Mahou Shoujo": "Махо-сёдзё",
  Mecha: "Меха",
  Music: "Музыка",
  Mystery: "Мистика",
  Psychological: "Психология",
  Romance: "Романтика",
  "Sci-Fi": "Фантастика",
  "Slice of Life": "Повседневность",
  Sports: "Спорт",
  Supernatural: "Сверхъестественное",
  Thriller: "Триллер",
};

const WEEKDAY_SHORT = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
}

function addDays(date: Date, delta: number): Date {
  const copy = new Date(date.getTime());
  copy.setDate(copy.getDate() + delta);
  return copy;
}

let cachedStoredStreak: StoredStreakData | null = null;

function loadStored(): StoredStreakData {
  if (cachedStoredStreak) return cachedStoredStreak;
  try {
    const raw = JSON.parse(localStorage.getItem(STREAK_KEY) || "{}");
    const days = Array.isArray(raw.days)
      ? raw.days.filter((x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x))
      : [];
    const genres =
      raw.genres && typeof raw.genres === "object" ? (raw.genres as Record<string, number>) : {};
    const voiceovers =
      raw.voiceovers && typeof raw.voiceovers === "object"
        ? (raw.voiceovers as Record<string, number>)
        : {};
    cachedStoredStreak = { days, genres, voiceovers };
    return cachedStoredStreak;
  } catch {
    return { days: [], genres: {}, voiceovers: {} };
  }
}

function saveStored(data: StoredStreakData) {
  const uniqDays = Array.from(new Set(data.days)).sort().slice(-400);
  const normalized: StoredStreakData = {
    days: uniqDays,
    genres: data.genres,
    voiceovers: data.voiceovers,
  };
  cachedStoredStreak = normalized;
  try {
    localStorage.setItem(STREAK_KEY, JSON.stringify(normalized));
  } catch {
    // ignore quota
  }
}

function cleanVoiceoverLabel(raw: string): string {
  return raw
    .replace(/\s*\(резерв[^)]*\)/gi, "")
    .replace(/\s*\(прямой[^)]*\)/gi, "")
    .replace(/\s*\(\d+\s*сер[^)]*\)/gi, "")
    .trim();
}

/**
 * Call whenever the user actively watches an episode (throttled per episode/day).
 */
export function recordWatchActivity(input: {
  voiceoverName?: string | null;
  genres?: string[];
  timestampMs?: number;
}) {
  const store = loadStored();
  const key = toLocalDateKey(new Date(input.timestampMs ?? Date.now()));
  if (!store.days.includes(key)) {
    store.days.push(key);
  }
  if (input.voiceoverName) {
    const cleaned = cleanVoiceoverLabel(input.voiceoverName);
    if (cleaned) {
      store.voiceovers[cleaned] = (store.voiceovers[cleaned] || 0) + 1;
    }
  }
  if (Array.isArray(input.genres)) {
    for (const g of input.genres.slice(0, 4)) {
      const ru = GENRE_RU_MAP[g] || g;
      if (ru) {
        store.genres[ru] = (store.genres[ru] || 0) + 1;
      }
    }
  }
  saveStored(store);
}

export interface DayPill {
  key: string;
  label: string;
  active: boolean;
  isToday: boolean;
}

export interface WrappedStats {
  currentStreak: number;
  bestStreak: number;
  watchedToday: boolean;
  totalActiveDays: number;
  last7Days: DayPill[];
  totalEpisodes: number;
  estHours: number;
  watchedTitles: number;
  completedCount: number;
  xp: number;
  level: number;
  levelPct: number;
  rankTitle: string;
  topVoiceover: string;
  topGenre: string;
  topAnime: Array<{ title: string; episodes: number }>;
}

export function computeStreakAndWrapped(
  watchHistory: WatchProgress[] = [],
  userLists: UserListItem[] = []
): WrappedStats {
  const store = loadStored();
  const daySet = new Set<string>(store.days);
  const voCounts: Record<string, number> = { ...store.voiceovers };

  // Seed retroactively from real watch history timestamps & voiceovers
  for (const item of watchHistory) {
    if (item.updatedAt && item.updatedAt > 1_000_000_000) {
      const ms = item.updatedAt < 10_000_000_000 ? item.updatedAt * 1000 : item.updatedAt;
      daySet.add(toLocalDateKey(new Date(ms)));
    }
    if (item.voiceoverName) {
      const cleaned = cleanVoiceoverLabel(item.voiceoverName);
      if (cleaned) {
        voCounts[cleaned] = (voCounts[cleaned] || 0) + Math.max(1, Math.round(item.episode || 1));
      }
    }
  }

  const today = new Date();
  const todayKey = toLocalDateKey(today);
  const yesterdayKey = toLocalDateKey(addDays(today, -1));
  const watchedToday = daySet.has(todayKey);

  // Current streak (counts backward from today, or from yesterday if user hasn't watched yet today)
  let currentStreak = 0;
  let cursor = watchedToday ? today : daySet.has(yesterdayKey) ? addDays(today, -1) : null;
  while (cursor && daySet.has(toLocalDateKey(cursor))) {
    currentStreak += 1;
    cursor = addDays(cursor, -1);
  }

  // Best all-time streak
  const sortedDays = Array.from(daySet).sort();
  let bestStreak = currentStreak;
  let run = 0;
  let prevDate: Date | null = null;
  for (const k of sortedDays) {
    const d = parseDateKey(k);
    if (prevDate) {
      const diffDays = Math.round((d.getTime() - prevDate.getTime()) / 86_400_000);
      run = diffDays === 1 ? run + 1 : 1;
    } else {
      run = 1;
    }
    if (run > bestStreak) bestStreak = run;
    prevDate = d;
  }

  // Last 7 days strip (oldest -> today)
  const last7Days: DayPill[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    const key = toLocalDateKey(d);
    last7Days.push({
      key,
      label: WEEKDAY_SHORT[d.getDay()],
      active: daySet.has(key),
      isToday: i === 0,
    });
  }

  // Watch totals & XP/Level
  const watchedTitles = Math.max(
    watchHistory.length,
    userLists.filter((x) => x.status === "watching" || x.status === "completed").length
  );
  const completedCount = userLists.filter((x) => x.status === "completed").length;
  const totalEpisodes = Math.max(
    watchHistory.reduce((acc, item) => acc + Math.max(1, Math.floor(item.episode || 1)), 0),
    userLists.reduce(
      (acc, item) =>
        acc +
        (item.status === "completed"
          ? Math.max(item.totalEpisodes ?? 12, item.lastKnownEpisode || 0)
          : item.lastKnownEpisode || 0),
      0
    )
  );
  const estHours = Math.round((totalEpisodes * 24) / 60);
  const xp =
    totalEpisodes * 15 + completedCount * 80 + userLists.length * 10 + currentStreak * 25;
  const level = Math.max(1, Math.floor(Math.sqrt(xp / 45)) + 1);
  const currLvlXp = (level - 1) * (level - 1) * 45;
  const nextLvlXp = level * level * 45;
  const levelPct = Math.min(
    100,
    Math.max(6, Math.round(((xp - currLvlXp) / Math.max(1, nextLvlXp - currLvlXp)) * 100))
  );
  const rankTitle =
    level >= 15
      ? "Легенда Akari"
      : level >= 10
      ? "Отаку"
      : level >= 5
      ? "Ценитель"
      : level >= 2
      ? "Зритель"
      : "Новичок";

  // Top voiceover
  const sortedVos = Object.entries(voCounts).sort((a, b) => b[1] - a[1]);
  const topVoiceover = sortedVos[0]?.[0] || "AniLibria";

  // Top genre
  const sortedGenres = Object.entries(store.genres).sort((a, b) => b[1] - a[1]);
  const topGenre = sortedGenres[0]?.[0] || "Экшен / Фэнтези";

  // Top 3 anime
  const animeMap = new Map<string, number>();
  for (const h of watchHistory) {
    const t = (h.titleRussian || h.titleRomaji || "").trim();
    if (!t) continue;
    animeMap.set(t, Math.max(animeMap.get(t) || 0, Math.max(1, Math.floor(h.episode || 1))));
  }
  for (const l of userLists) {
    if (l.status !== "watching" && l.status !== "completed") continue;
    const t = (l.titleRussian || l.titleRomaji || "").trim();
    if (!t) continue;
    const eps =
      l.status === "completed"
        ? Math.max(l.totalEpisodes ?? 12, l.lastKnownEpisode || 0)
        : Math.max(1, l.lastKnownEpisode || 0);
    animeMap.set(t, Math.max(animeMap.get(t) || 0, eps));
  }
  const topAnime = Array.from(animeMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([title, episodes]) => ({ title, episodes }));

  return {
    currentStreak,
    bestStreak,
    watchedToday,
    totalActiveDays: daySet.size,
    last7Days,
    totalEpisodes,
    estHours,
    watchedTitles,
    completedCount,
    xp,
    level,
    levelPct,
    rankTitle,
    topVoiceover,
    topGenre,
    topAnime,
  };
}

export function pluralDaysRu(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} день`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} дня`;
  return `${n} дней`;
}
