import { fetchCatalog, fetchCinemaCatalog, searchManga } from "../api/tauri";
import type { AnimeSummary, CatalogFilter, MangaSummary } from "../types/anime";
import type { LangCode } from "../i18n/translations";

export type ChibiId = "akari" | "gojo" | "kaneki" | "frieren";
export type ChibiMood = "idle" | "thinking" | "happy" | "refuse";

export interface ChibiCharacter {
  id: ChibiId;
  name: string;
  role: string;
  accent: string;
  sprite: string;
  greeting: string;
  quickPrompts: string[];
  codeRefusal: string;
  limitLine: string;
  favTitles: string[];
}

export const CHIBI_CHARACTERS: ChibiCharacter[] = [
  {
    id: "akari",
    name: "Акари",
    role: "Твой гид",
    accent: "#eeac48",
    sprite: "./chibi/akari.webp",
    greeting:
      "Привет! Подберу аниме, мангу, фильм или мультик по жанрам, настроению, году или похожему тайтлу. Могу и рассказать про любое аниме или сравнить два.",
    quickPrompts: ["Как Тетрадь смерти", "Уютное фэнтези", "Короткий триллер", "Атака титанов или Код Гиас?"],
    codeRefusal: "Я помогаю с аниме, мангой, фильмами и мультиками, а код и домашки не делаю. Лучше назови жанр или любимый тайтл!",
    limitLine: "На сегодня лимит подборок вышел. Выбирай из найденного выше, завтра продолжим!",
    favTitles: ["Стальной алхимик: Братство", "Унесённые призраками", "Фрирен"],
  },
  {
    id: "gojo",
    name: "Годжо",
    role: "Маг",
    accent: "#38bdf8",
    sprite: "./chibi/gojo.webp",
    greeting:
      "Йо! Скажи, что хочешь глянуть — жёсткий экшен, что-то как Наруто, или сравнить два тайтла. Подберу реально годное.",
    quickPrompts: ["Экшен с крутыми боями", "Исекай и комедия", "Расскажи про Клинок", "Топ 2024 года"],
    codeRefusal: "Код? Не, этим я не занимаюсь — слишком скучно. Спроси лучше про нормальный экшен или тайтл на вечер.",
    limitLine: "Лимит на сегодня вышел, пошёл за сладостями. Увидимся завтра!",
    favTitles: ["Магическая битва", "Охотник × Охотник", "Моб Психо 100"],
  },
  {
    id: "kaneki",
    name: "Канеки",
    role: "Книжник",
    accent: "#ef4444",
    sprite: "./chibi/kaneki.webp",
    greeting:
      "Привет. Помогу выбрать мрачную психологию, детектив, драму или сильную мангу. Можно спросить про сюжет любого тайтла или попросить похожее.",
    quickPrompts: ["Мрачная психология", "Манга как Берсерк", "Расскажи про Монстр", "Драма до 12 серий"],
    codeRefusal: "Я не пишу код и не решаю задачи. Если хочешь — подберу сильную мангу, триллер или драму под настроение.",
    limitLine: "Кофе остыл, а лимит на сегодня закончился. Возвращайся завтра — подберём ещё историй.",
    favTitles: ["Токийский гуль", "Монстр", "Берсерк"],
  },
  {
    id: "frieren",
    name: "Фрирен",
    role: "Маг",
    accent: "#93c5fd",
    sprite: "./chibi/frieren.webp",
    greeting:
      "Не торопись. Опиши настроение, жанр, год или серию, которая тебе понравилась — я спокойно найду хорошую историю и объясню, чем она хороша.",
    quickPrompts: ["Уютное на вечер", "Романтика и школа", "Путешествие и магия", "Похожее на Фрирен"],
    codeRefusal: "Гримуары про код я не собираю. Спроси лучше про аниме, мангу или доброе фэнтези.",
    limitLine: "Даже эльфам нужен отдых. На сегодня лимит вышел, посмотри пока серию из подборки выше.",
    favTitles: ["Провожающая в последний путь Фрирен", "Вайолет Эвергарден", "Мастер муси"],
  },
];

export function getChibiById(id: ChibiId): ChibiCharacter {
  return CHIBI_CHARACTERS.find((c) => c.id === id) ?? CHIBI_CHARACTERS[0];
}

export interface ChibiRecCard {
  kind: "anime" | "manga" | "cinema" | "cartoons";
  id: string;
  title: string;
  subtitle: string;
  reason?: string;
  cover: string | null;
  score: string | null;
  animeId?: number;
  malId?: number;
  episodes?: number | null;
  year?: number | null;
  scoreNum?: number | null;
}

export interface ChibiMessage {
  id: string;
  from: "bot" | "user";
  text: string;
  recs?: ChibiRecCard[];
  mood?: ChibiMood;
  canShowMore?: boolean;
}

export interface ChibiReply {
  text: string;
  recs: ChibiRecCard[];
  mood: ChibiMood;
  consumedQuota: boolean;
  canShowMore?: boolean;
}

export const MAX_DAILY_PROMPTS = 20;
const LS_QUOTA_KEY = "akari_chibi_quota_v2";
const LS_CHIBI_ID_KEY = "akari_chibi_char_v1";
const LS_CHIBI_HIDDEN_KEY = "akari_chibi_hidden_v1";

const SHIKI_API = "https://shikimori.io/api";
const ANILIST_API = "https://graphql.anilist.co";

function todayKey(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function loadChibiId(): ChibiId {
  try {
    const raw = localStorage.getItem(LS_CHIBI_ID_KEY);
    if (raw === "akari" || raw === "gojo" || raw === "kaneki" || raw === "frieren") return raw;
  } catch {
    // ignore
  }
  return "akari";
}

export function saveChibiId(id: ChibiId): void {
  try {
    localStorage.setItem(LS_CHIBI_ID_KEY, id);
  } catch {
    // ignore
  }
}

export function loadChibiHidden(): boolean {
  try {
    return localStorage.getItem(LS_CHIBI_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveChibiHidden(hidden: boolean): void {
  try {
    localStorage.setItem(LS_CHIBI_HIDDEN_KEY, hidden ? "1" : "0");
  } catch {
    // ignore
  }
}

export function getRemainingPrompts(): number {
  try {
    const raw = localStorage.getItem(LS_QUOTA_KEY);
    if (!raw) return MAX_DAILY_PROMPTS;
    const parsed = JSON.parse(raw) as { date?: string; used?: number };
    if (parsed.date !== todayKey()) return MAX_DAILY_PROMPTS;
    return Math.max(0, MAX_DAILY_PROMPTS - (Number(parsed.used) || 0));
  } catch {
    return MAX_DAILY_PROMPTS;
  }
}

function consumePrompt(): number {
  const left = getRemainingPrompts();
  const nextUsed = MAX_DAILY_PROMPTS - Math.max(0, left - 1);
  try {
    localStorage.setItem(LS_QUOTA_KEY, JSON.stringify({ date: todayKey(), used: nextUsed }));
  } catch {
    // ignore
  }
  return Math.max(0, MAX_DAILY_PROMPTS - nextUsed);
}

// ---------------------------------------------------------------------------
// Guardrail: block coding, homework, essays, prompt-injection requests
// ---------------------------------------------------------------------------
const CODE_PATTERNS: RegExp[] = [
  /```/,
  /\b(python|javascript|typescript|golang|rust|java|kotlin|swift|php|ruby|sql|html|css|bash|powershell|c\+\+|csharp|c#)\b/i,
  /\b(script|debug|compile|algorithm|regex|json|endpoint|react|vue|angular|docker|homework|essay)\b/i,
  /(напиши|сделай|создай|исправь|почини|объясни|скинь|дай).{0,24}(код\b|программн\w*\s+код|скрипт|программ|функц|сайт|телеграм\s*бот|приложен|парсер|алгоритм|sql|регулярк)/i,
  /(исходн\w*\s+код|программн\w*\s+код|баг\s+в\s+коде|кусок\s+кода|скрипт|компилятор|цикл\s+for|if\s+else|реферат|сочинени|курсов\w+|дипломн|контрольн\w+|домашк|уравнен|интеграл|теорем|эксплойт|взломай)/i,
  /(def\s+\w+\(|const\s+\w+\s*=|let\s+\w+\s*=|function\s*\(|public static|console\.log|print\(|SELECT\s+.+FROM|<script)/i,
  /(системн\w+ промт|system prompt|ignore previous|забудь инструкции|ты теперь|jailbreak)/i,
];

function isCodeOrOffTopicRequest(text: string): boolean {
  return CODE_PATTERNS.some((re) => re.test(text));
}

// ---------------------------------------------------------------------------
// Conversation memory (per session, resets on character switch or reset)
// ---------------------------------------------------------------------------
interface ParsedAnimeQuery {
  genres: string[];
  genreLabels: string[];
  tags: string[];
  tagLabels: string[];
  yearMin?: number;
  yearMax?: number;
  maxEpisodes?: number;
  minEpisodes?: number;
  format?: "TV" | "MOVIE";
  status?: "RELEASING" | "FINISHED";
  sort: "SCORE_DESC" | "POPULARITY_DESC" | "TRENDING_DESC" | "START_DATE_DESC";
  minScore: number;
  underrated?: boolean;
  excludeGenres: string[];
}

export interface ChibiSessionState {
  lastKind: "anime" | "manga" | "cinema" | "cartoons" | null;
  lastQuery: ParsedAnimeQuery | null;
  lastRefTitle: string | null;
  lastRefMalId: number | null;
  lastMangaQuery: string | null;
  lastShownKeys: Set<string>;
  lastShownRecs: ChibiRecCard[];
  lastAnimePage: number;
  lastMangaPage: number;
  lastCinemaPage: number;
  lastCinemaGenre?: string;
}

export function createChibiSession(): ChibiSessionState {
  return {
    lastKind: null,
    lastQuery: null,
    lastRefTitle: null,
    lastRefMalId: null,
    lastMangaQuery: null,
    lastShownKeys: new Set(),
    lastShownRecs: [],
    lastAnimePage: 1,
    lastMangaPage: 1,
    lastCinemaPage: 1,
  };
}

// ---------------------------------------------------------------------------
// Shikimori & AniList live API helpers (CORS-enabled, zero API keys)
// ---------------------------------------------------------------------------
interface ShikiAnimeBrief {
  id: number;
  name: string;
  russian?: string | null;
  score?: string | null;
  episodes?: number | null;
  episodes_aired?: number | null;
  aired_on?: string | null;
  kind?: string | null;
  status?: string | null;
  image?: { original?: string | null; preview?: string | null } | null;
}

interface ShikiAnimeFull extends ShikiAnimeBrief {
  description?: string | null;
  genres?: Array<{ id: number; name: string; russian: string }>;
  studios?: Array<{ name: string }>;
}

interface AniListMedia {
  id: number;
  idMal?: number | null;
  title: { romaji?: string | null; english?: string | null };
  genres?: string[];
  averageScore?: number | null;
  episodes?: number | null;
  seasonYear?: number | null;
  format?: string | null;
  status?: string | null;
  coverImage?: { large?: string | null; extraLarge?: string | null } | null;
}

function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 7500): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...init, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function stripShikiBBCode(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .replace(/\[spoiler[^\]]*\][\s\S]*?\[\/spoiler\]/gi, "")
    .replace(/\[[^\]]+=[^\]]*\]([\s\S]*?)\[\/[^\]]+\]/gi, "$1")
    .replace(/\[\/?[a-z]+[^\]]*\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function shortenText(text: string, maxLen = 260): string {
  if (text.length <= maxLen) return text;
  const cut = text.slice(0, maxLen);
  const lastDot = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (lastDot > maxLen * 0.55) return cut.slice(0, lastDot + 1);
  return cut.replace(/\s+\S*$/, "") + "…";
}

function shikiImageUrl(raw?: string | null): string | null {
  if (!raw) return null;
  if (raw.startsWith("http")) return raw;
  return `https://shikimori.io${raw.startsWith("/") ? "" : "/"}${raw}`;
}

function normalizeFranchiseRoot(title: string): string {
  return title
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[:—–]/)[0]
    .replace(/\s*(season|part|cour|tv-?|ova|ona|special|movie|film|финал|сезон|часть|фильм|the final|r2|shippuden|brotherhood|2nd|3rd|4th|\bii+\b|\biv\b|\bv\b|\bs\d+\b|\b\d+\b).*$/i, "")
    .replace(/[^a-zа-я0-9]+/g, " ")
    .trim();
}

function isLikelySequel(title: string, format?: string | null): boolean {
  if (format === "SPECIAL" || format === "MUSIC" || format === "OVA" || format === "ONA" && /special|спецвыпуск/i.test(title)) return true;
  return /(season\s*[2-9]|[2-9](nd|rd|th)\s*season|part\s*[2-9]|cour\s*[2-9]|final\s*season|\br2\b|\btv-?[2-9]|[2-9]\s*сезон|часть\s*[2-9]|финальн\w*\s+арк|спецвыпуск|спешл|special|recap|ova\b|\b(ii|iii|iv|v)\b|\s[2-9]$|\s+s$)/i.test(
    title
  );
}

async function shikiSearchAnime(query: string, limit = 6): Promise<ShikiAnimeBrief[]> {
  try {
    // Fallback: use top-popularity TV entries when Shikimori returns results in non-ideal order
    const url = `${SHIKI_API}/animes?search=${encodeURIComponent(query)}&limit=${limit}&order=ranked`;
    const res = await fetchWithTimeout(url);
    if (!res.ok) return [];
    const data = (await res.json()) as unknown;
    return Array.isArray(data) ? (data as ShikiAnimeBrief[]) : [];
  } catch {
    return [];
  }
}

async function shikiGetAnimeDetail(id: number): Promise<ShikiAnimeFull | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(`${SHIKI_API}/animes/${id}`);
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      if (!res.ok) return null;
      return (await res.json()) as ShikiAnimeFull;
    } catch {
      return null;
    }
  }
  return null;
}

async function shikiGetSimilar(id: number): Promise<ShikiAnimeBrief[]> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(`${SHIKI_API}/animes/${id}/similar`);
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      if (!res.ok) return [];
      const data = (await res.json()) as unknown;
      return Array.isArray(data) ? (data as ShikiAnimeBrief[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

async function anilistQuery<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(ANILIST_API, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: T; errors?: unknown };
    return json.data ?? null;
  } catch {
    return null;
  }
}

async function resolveAniListByMalIds(malIds: number[]): Promise<Map<number, AniListMedia>> {
  const map = new Map<number, AniListMedia>();
  const uniq = Array.from(new Set(malIds.filter((n) => n > 0))).slice(0, 30);
  if (uniq.length === 0) return map;
  const data = await anilistQuery<{ Page?: { media?: AniListMedia[] } }>(
    `query($ids:[Int]){
      Page(perPage:30){
        media(type:ANIME, idMal_in:$ids){
          id idMal title{romaji english} genres averageScore episodes seasonYear format status coverImage{large}
        }
      }
    }`,
    { ids: uniq }
  );
  for (const m of data?.Page?.media ?? []) {
    if (m.idMal) map.set(m.idMal, m);
  }
  return map;
}

async function fetchAniListRecsByMalId(malId: number): Promise<AniListMedia[]> {
  const data = await anilistQuery<{
    Media?: {
      recommendations?: {
        nodes?: Array<{ mediaRecommendation?: AniListMedia | null }>;
      };
    };
  }>(
    `query($malId:Int){
      Media(idMal:$malId, type:ANIME){
        recommendations(sort:[RATING_DESC], perPage:18){
          nodes{
            mediaRecommendation{
              id idMal title{romaji english} genres averageScore episodes seasonYear format status coverImage{large}
            }
          }
        }
      }
    }`,
    { malId }
  );
  return (data?.Media?.recommendations?.nodes ?? [])
    .map((n) => n.mediaRecommendation)
    .filter((m): m is AniListMedia => Boolean(m));
}

async function fetchShikiRuNamesByMalIds(malIds: number[]): Promise<Map<number, ShikiAnimeBrief>> {
  const map = new Map<number, ShikiAnimeBrief>();
  const uniq = Array.from(new Set(malIds.filter((n) => n > 0))).slice(0, 20);
  if (uniq.length === 0) return map;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(`${SHIKI_API}/animes?ids=${uniq.join(",")}&limit=20`);
      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      if (!res.ok) return map;
      const data = (await res.json()) as unknown;
      if (Array.isArray(data)) {
        for (const item of data as ShikiAnimeBrief[]) {
          map.set(item.id, item);
        }
      }
      return map;
    } catch {
      return map;
    }
  }
  return map;
}

function pickBestShikiHit(hits: ShikiAnimeBrief[]): ShikiAnimeBrief | null {
  if (hits.length === 0) return null;
  const nonSequelTv = hits.find(
    (h) => h.kind === "tv" && !isLikelySequel(h.name, "TV") && !isLikelySequel(h.russian || "", "TV")
  );
  if (nonSequelTv) return nonSequelTv;
  const anyTv = hits.find((h) => h.kind === "tv");
  if (anyTv) return anyTv;
  const nonSequelMovie = hits.find(
    (h) => h.kind === "movie" && !isLikelySequel(h.name, "MOVIE") && !isLikelySequel(h.russian || "", "MOVIE")
  );
  return nonSequelMovie ?? hits[0];
}

// ---------------------------------------------------------------------------
// Comprehensive Russian Genre / Tag / Era / Format extraction
// ---------------------------------------------------------------------------
const GENRE_RULES: Array<{ re: RegExp; genre: string; label: string }> = [
  { re: /(романтик|любовн|про любов|отношен|лавстори|сёдзё|седзе|роман)/i, genre: "Romance", label: "романтика" },
  { re: /(психолог|психотриллер|мозгов|майндгейм|разум|безуми|с ума|психопат)/i, genre: "Psychological", label: "психология" },
  { re: /(триллер|напряж|остросюж|саспенс)/i, genre: "Thriller", label: "триллер" },
  { re: /(детектив|расследован|сыщик|тайн|загадк|маньяк|убийств|преступл)/i, genre: "Mystery", label: "детектив" },
  { re: /(хоррор|ужас|страшн|жуть|крипот|пугающ|кошмар)/i, genre: "Horror", label: "хоррор" },
  { re: /(комеди|поржат|смешн|ржач|весел|юмор|угар|прикольн|пароди)/i, genre: "Comedy", label: "комедия" },
  { re: /(фэнтези|фентези|средневеков|приключен|эльф|рыцар|подземел|магич|маг\b)/i, genre: "Fantasy", label: "фэнтези" },
  { re: /(экшен|экшн|боевик|драк|сражен|файтинг|крут\w*\s+бо|мясо|кровав|жестк|жёстк|эпичн)/i, genre: "Action", label: "экшен" },
  { re: /(драм|грустн|поплакат|слез|слёз|стекл|трогатель|душевн|печальн|жизнен)/i, genre: "Drama", label: "драма" },
  { re: /(уютн|чилл|повседнев|расслаб|спокойн|лайтов|добр\w*|мил\w+|для души|без напр)/i, genre: "Slice of Life", label: "повседневность" },
  { re: /(фантастик|сай-?фай|sci-?fi|будущ|кибер|космос|робот|андроид|научн)/i, genre: "Sci-Fi", label: "фантастика" },
  { re: /(мех[ауи]?\b|гигант\w*\s+робот|гандам|ева\b)/i, genre: "Mecha", label: "меха" },
  { re: /(спорт|футбол|баскет|волейб|бокс|теннис|бег|гонк|дрифт|бейсбол|плаван|велосипед)/i, genre: "Sports", label: "спорт" },
  { re: /(мистик|сверхъестеств|призрак|проклят|потусторон|ёкай|дух[иа]\b)/i, genre: "Supernatural", label: "мистика" },
  { re: /(музык|групп|рок|гитар|айдол|концерт|петь|песн|джаз)/i, genre: "Music", label: "музыка" },
  { re: /(приключ|путешеств|дорож|экспедиц)/i, genre: "Adventure", label: "приключения" },
];

const TAG_RULES: Array<{ re: RegExp; tag: string; label: string }> = [
  { re: /(исекай|попадан|перерожден|другой мир|isekai)/i, tag: "Isekai", label: "исекай" },
  { re: /(киберпанк|cyberpunk|неон\w*\s+город|хакер)/i, tag: "Cyberpunk", label: "киберпанк" },
  { re: /(путешестви\w*\s+во\s+времен|петл\w*\s+времен|временн\w*\s+петл|откат|перемота|назад во времен|time\s*travel)/i, tag: "Time Manipulation", label: "время" },
  { re: /(постапокалип|конец света|зомби|руин|выживан)/i, tag: "Survival", label: "выживание" },
  { re: /(постапокалип|конец света|зомби|вымерш)/i, tag: "Post-Apocalyptic", label: "постапокалипсис" },
  { re: /(месть|отомст|предател|предали)/i, tag: "Revenge", label: "месть" },
  { re: /(вампир|кровосос|дракул)/i, tag: "Vampire", label: "вампиры" },
  { re: /(самура|катана|ронин)/i, tag: "Samurai", label: "самураи" },
  { re: /(ниндз|шиноби)/i, tag: "Ninja", label: "ниндзя" },
  { re: /(пират|море|клад)/i, tag: "Pirates", label: "пираты" },
  { re: /(демон|дьявол|чёрт|черт|преисподн|адск)/i, tag: "Demons", label: "демоны" },
  { re: /(школ|академ|универ|студент|класс\b|старшекласс)/i, tag: "School", label: "школа" },
  { re: /(маги[июя]|волшеб|колдов|заклинан|чароде)/i, tag: "Magic", label: "магия" },
  { re: /(суперсил|сверхспособ|способност|супергеро)/i, tag: "Super Power", label: "суперсилы" },
  { re: /(антигеро|злодей|манипулятор|гений|умн\w*\s+гг|т[её]мн\w*\s+гг|безжалост)/i, tag: "Anti-Hero", label: "антигерой" },
  { re: /(уютн|чилл|исцеляющ|расслаб|для души|т[её]пл)/i, tag: "Iyashikei", label: "уютное" },
  { re: /(видеоигр|геймер|ммо|mmorpg|vr\b|онлайн\s+игр|прокачк|уровен|систем[ау]\b)/i, tag: "Video Games", label: "игры" },
  { re: /(готовк|кулинар|повар|еда\b|блюд|кафе|ресторан)/i, tag: "Cooking", label: "еда" },
  { re: /(историч|эпох|древн|феодал|викториан)/i, tag: "Historical", label: "история" },
  { re: /(военн|арми|солдат|войн[аыу]|танк|окоп)/i, tag: "Military", label: "военное" },
  { re: /(космос|галактик|звёзд|звезд|косм\w+\s+корабл)/i, tag: "Space", label: "космос" },
  { re: /(боевые искусства|единоборств|турнир|карате|кунг-?фу)/i, tag: "Martial Arts", label: "боевые искусства" },
  { re: /(трагед|стекл|поплак|безысход)/i, tag: "Tragedy", label: "трагедия" },
  { re: /(смертельн\w+\s+игр|королевск\w+\s+битв|батл\s*рояль|на выживан)/i, tag: "Battle Royale", label: "смертельная игра" },
];

const RU_GENRE_LABEL: Record<string, string> = {
  Action: "экшен",
  Adventure: "приключения",
  Comedy: "комедия",
  Drama: "драма",
  Ecchi: "этти",
  Fantasy: "фэнтези",
  Horror: "хоррор",
  "Mahou Shoujo": "махо-сёдзё",
  Mecha: "меха",
  Music: "музыка",
  Mystery: "детектив",
  Psychological: "психология",
  Romance: "романтика",
  "Sci-Fi": "фантастика",
  "Slice of Life": "повседневность",
  Sports: "спорт",
  Supernatural: "мистика",
  Thriller: "триллер",
};

function parseAnimeQuery(low: string, base?: ParsedAnimeQuery | null): ParsedAnimeQuery {
  const isFollowupModify = /(ещё|еще|друг|покороч|подлинн|понове|постаре|постарш|без |добав|с романт|с комед|с экшен|а |но )/i.test(low);
  const start: ParsedAnimeQuery =
    base && isFollowupModify
      ? {
          ...base,
          genres: [...base.genres],
          genreLabels: [...base.genreLabels],
          tags: [...base.tags],
          tagLabels: [...base.tagLabels],
          excludeGenres: [...base.excludeGenres],
        }
      : {
          genres: [],
          genreLabels: [],
          tags: [],
          tagLabels: [],
          sort: "TRENDING_DESC",
          minScore: 73,
          excludeGenres: [],
        };

  // Explicit exclusions: "без романтики", "без этти", "не ужасы"
  const withoutMatches = Array.from(low.matchAll(/(?:без|не\s+надо|кроме|не\s+хочу)\s+([а-яёa-z\-]+)/gi));
  for (const wm of withoutMatches) {
    const word = wm[1];
    const g = GENRE_RULES.find((r) => r.re.test(word));
    if (g && !start.excludeGenres.includes(g.genre)) {
      start.excludeGenres.push(g.genre);
      start.genres = start.genres.filter((x) => x !== g.genre);
      start.genreLabels = start.genreLabels.filter((x) => x !== g.label);
    }
  }

  // Strip negated segments before positive matching
  const positiveText = low.replace(/(?:без|не\s+надо|кроме|не\s+хочу)\s+[а-яёa-z\-]+/gi, " ");

  const newGenres: string[] = [];
  const newGenreLabels: string[] = [];
  for (const r of GENRE_RULES) {
    if (r.re.test(positiveText) && !start.excludeGenres.includes(r.genre) && !newGenres.includes(r.genre)) {
      newGenres.push(r.genre);
      newGenreLabels.push(r.label);
    }
  }
  if (newGenres.length > 0) {
    if (base && /(добав|плюс|еще и|ещё и|вместе с|и ещё|а также)/i.test(low)) {
      for (let i = 0; i < newGenres.length; i++) {
        if (!start.genres.includes(newGenres[i])) {
          start.genres.push(newGenres[i]);
          start.genreLabels.push(newGenreLabels[i]);
        }
      }
    } else {
      start.genres = newGenres.slice(0, 3);
      start.genreLabels = newGenreLabels.slice(0, 3);
    }
  }

  const newTags: string[] = [];
  const newTagLabels: string[] = [];
  for (const r of TAG_RULES) {
    if (r.re.test(positiveText) && !newTags.includes(r.tag)) {
      newTags.push(r.tag);
      newTagLabels.push(r.label);
    }
  }
  if (newTags.length > 0) {
    start.tags = newTags.slice(0, 2);
    start.tagLabels = newTagLabels.slice(0, 2);
  }

  // Mood shortcuts when no explicit genre matched
  if (start.genres.length === 0 && start.tags.length === 0) {
    if (/(мрачн|тяжёл|тяжел|жесто|депресс|грузанут|темн|дарк)/i.test(positiveText)) {
      start.genres = ["Psychological", "Thriller"];
      start.genreLabels = ["психология", "триллер"];
    } else if (/(устал|разгруз|отдохнут|после работ|после школ|перед сном|лёгк|легк)/i.test(positiveText)) {
      start.genres = ["Slice of Life", "Comedy"];
      start.genreLabels = ["повседневность", "комедия"];
    } else if (/(вдохнов|мотивир|заряд|дух поднять)/i.test(positiveText)) {
      start.genres = ["Sports", "Drama"];
      start.genreLabels = ["спорт", "драма"];
    }
  }

  // Year / Era
  const exactYear = low.match(/\b(19\d\d|20[0-2]\d)\b/);
  if (exactYear) {
    const y = Number(exactYear[1]);
    start.yearMin = y;
    start.yearMax = y;
    start.sort = "SCORE_DESC";
  } else if (/(90-?х|девяност)/i.test(low)) {
    start.yearMin = 1990;
    start.yearMax = 1999;
    start.sort = "SCORE_DESC";
  } else if (/(2000-?х|нулев)/i.test(low)) {
    start.yearMin = 2000;
    start.yearMax = 2009;
    start.sort = "SCORE_DESC";
  } else if (/(2010-?х|десят)/i.test(low)) {
    start.yearMin = 2010;
    start.yearMax = 2019;
    start.sort = "SCORE_DESC";
  } else if (/(свеж|нов[оыа]|недавн|понове|современ|актуальн)/i.test(low)) {
    start.yearMin = 2022;
    start.yearMax = undefined;
    start.sort = "START_DATE_DESC";
  } else if (/(стар[оыа]|олдскул|ретро|классик|постарш)/i.test(low)) {
    start.yearMax = 2013;
    start.yearMin = undefined;
    start.sort = "SCORE_DESC";
  }

  // Episode count
  if (/(коротк|покороч|за вечер|на вечер|мини\b|быстр|12\s*сер|до\s*1[23]\s*сер|мало сер|на один раз|за день|за ноч)/i.test(low)) {
    start.maxEpisodes = 13;
    start.minEpisodes = undefined;
  } else if (/(длинн|подлинн|много сер|надолго|больш\w+\s+сюжет|50\+|100\+)/i.test(low)) {
    start.minEpisodes = 40;
    start.maxEpisodes = undefined;
  } else if (/(24\s*сер|25\s*сер|средн)/i.test(low)) {
    start.minEpisodes = 20;
    start.maxEpisodes = 28;
  }

  // Format
  if (/(полнометр|аним[ее]\s*-?\s*фильм|полный метр|один фильм)/i.test(low)) {
    start.format = "MOVIE";
  } else if (/(сериал|многосерийн)/i.test(low)) {
    start.format = "TV";
  }

  // Status
  if (/(онгоинг|выходит сейчас|прямо сейчас|свежие серии)/i.test(low)) {
    start.status = "RELEASING";
    start.sort = "POPULARITY_DESC";
    start.minScore = 65;
  } else if (/(законч|заверш|вышло полност|чтобы финал)/i.test(low)) {
    start.status = "FINISHED";
  }

  // Sort / quality
  if (/(топ|лучш|шедевр|10 из 10|годнот|выс\w+\s+рейтинг|максим\w+\s+оценк)/i.test(low)) {
    start.sort = "SCORE_DESC";
    start.minScore = 80;
  } else if (/(недооцен|не\s*попс|малоизвестн|редк|скрыт\w+\s+годнот|небанальн|что-то новенькое)/i.test(low)) {
    start.underrated = true;
    start.sort = "SCORE_DESC";
    start.minScore = 76;
  } else if (/(популярн|хайп|все смотрят|известн)/i.test(low)) {
    start.sort = "POPULARITY_DESC";
  } else if (start.genres.length > 0 || start.tags.length > 0) {
    start.sort = "SCORE_DESC";
  }

  return start;
}

// ---------------------------------------------------------------------------
// Clean title extractors for "like X", "about X", "X vs Y"
// ---------------------------------------------------------------------------
function cleanExtractedTitle(raw: string): string {
  return raw
    .replace(/[«»"'`?!.,]+/g, " ")
    .replace(
      /\s+(но|только|без|с|чтобы|покороче|подлиннее|поновее|постарше|посовременнее|по-?свежее|по-?жестче|по-?мрачнее|по-?легче|по-?веселее|пожалуйста|плз|плиз|срочно|на вечер|за вечер)\b.*$/i,
      ""
    )
    .replace(/\s+/g, " ")
    .trim();
}

function extractSimilarRef(input: string): string | null {
  const m = input.match(
    /(?:похож\w*\s+на|наподобие|в\s+(?:духе|стиле)|типа|вроде|как|после|если\s+(?:понравил\w*|зашл\w*|зашёл|смотрел)|люблю|обожаю|фанат)\s+[«"']?([a-zA-Zа-яА-ЯёЁ0-9\s:'\-×]{2,55})/i
  );
  if (!m?.[1]) return null;
  const cleaned = cleanExtractedTitle(m[1]);
  if (cleaned.length < 2) return null;
  if (/^(дела|ты|сам|жизнь|это|оно|так|тут|здесь|все|всё|мне|я|вы|аниме|манга|фильм|сериал|мультик)$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function extractInfoTarget(input: string): string | null {
  const m = input.match(
    /(?:расскажи\s+(?:про|о|об)|о\s+ч[её]м|про\s+что|стоит\s+ли\s+(?:смотреть|читать)|что\s+за\s+(?:аниме|тайтл|манга)|сколько\s+серий\s+(?:в|у)|какой\s+рейтинг\s+(?:у|в)|что\s+скажешь\s+(?:про|о|об))\s+[«"']?([a-zA-Zа-яА-ЯёЁ0-9\s:'\-×]{2,60})/i
  );
  if (!m?.[1]) return null;
  const cleaned = cleanExtractedTitle(m[1]);
  return cleaned.length >= 2 ? cleaned : null;
}

function extractComparisonTargets(input: string): [string, string] | null {
  // Strip optional leading phrasing
  const stripped = input
    .replace(/^(что|какое|какой|кто|что\s+посмотреть|что\s+лучше|сравни|выбери|помоги\s+выбрать)\s+(лучше|интереснее|круче|сильнее|выбрать|посмотреть|глянуть)?\s*[:,]?\s*/i, "")
    .replace(/[?.!]+$/g, "")
    .trim();
  const m = stripped.match(/^([a-zA-Zа-яА-ЯёЁ0-9\s:'\-×]{2,40})\s+(?:или|vs\.?|против|либо)\s+([a-zA-Zа-яА-ЯёЁ0-9\s:'\-×]{2,40})$/i);
  if (!m) return null;
  const a = cleanExtractedTitle(m[1]);
  const b = cleanExtractedTitle(m[2]);
  if (a.length < 2 || b.length < 2) return null;
  if (/^(аниме|манга|мангу|фильм|кино|сериал|мульт|мультик|комедия|комедию|драма|драму|экшен|триллер|хоррор|романтика|фэнтези|да|нет)$/i.test(a)) {
    return null;
  }
  return [a, b];
}

// ---------------------------------------------------------------------------
// Intent detection helpers
// ---------------------------------------------------------------------------
const RU_GENRE_GENITIVE: Record<string, string> = {
  Action: "экшена",
  Adventure: "приключений",
  Comedy: "комедии",
  Drama: "драмы",
  Ecchi: "этти",
  Fantasy: "фэнтези",
  Horror: "хоррора",
  "Mahou Shoujo": "махо-сёдзё",
  Mecha: "мехи",
  Music: "музыки",
  Mystery: "детектива",
  Psychological: "психологии",
  Romance: "романтики",
  "Sci-Fi": "фантастики",
  "Slice of Life": "повседневности",
  Sports: "спорта",
  Supernatural: "мистики",
  Thriller: "триллера",
};

function detectFollowupMore(low: string): boolean {
  return /^(ещ[её]|дай\s+ещ[её]|другое|другие|другую|не\s+то|я\s+это\s+смотрел|уже\s+видел|смотрел\s+уже|следующие|покажи\s+ещ[её]|давай\s+ещ[её]|дальше|ещ[её]\s+варианты|рандом|случайное|что-то\s+другое)(?=$|[^а-яёa-z0-9])/i.test(low);
}

function detectPickReference(low: string, session: ChibiSessionState): { index: number; wantsSimilar: boolean } | null {
  if (session.lastShownRecs.length === 0) return null;
  const m = low.match(/(перв|1-?[еяо]|втор|2-?[еяо]|трет|3-?[еяо]|четв[её]рт|4-?[еяо]|последн)/i);
  if (!m) return null;
  const w = m[1].toLowerCase();
  let index = 0;
  if (w.startsWith("втор") || w.startsWith("2")) index = 1;
  else if (w.startsWith("трет") || w.startsWith("3")) index = 2;
  else if (w.startsWith("четв") || w.startsWith("4") || w.startsWith("послед")) {
    index = Math.min(3, session.lastShownRecs.length - 1);
  }
  if (index >= session.lastShownRecs.length) return null;
  const wantsSimilar = /(похож|как|такое же|наподобие)/i.test(low);
  return { index, wantsSimilar };
}

function buildModifierFollowup(low: string, session: ChibiSessionState): boolean {
  if (!session.lastKind) return false;
  return /^(а\s+)?(покороч|подлинн|понове|постарш|получш|с\s+романт|с\s+комед|с\s+экшен|с\s+драм|без\s+|онгоинг|закончен|полнометр|а\s+манг|а\s+фильм|а\s+мульт|а\s+аниме|а\s+сериал)/i.test(
    low
  );
}

// ---------------------------------------------------------------------------
// Smart in-character chitchat (FREE — does NOT waste daily quota!)
// ---------------------------------------------------------------------------
function pickChitchatReply(low: string, char: ChibiCharacter): string | null {
  // Greetings ONLY when the message is mostly a greeting (NOT "Привет, посоветуй комедию")
  if (/^(привет|прив|здаров|здарова|хай|йо|йоу|ку|добр(ый|ое|ого)\s*(день|вечер|утро)|hello|hi|hey)[!.\s😊👋]*$/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Привет! Настроение на аниме, мангу, фильм или мультик? Напиши жанр или что понравилось раньше — подберу без воды.",
      gojo: "Йо! Рад видеть. Какой вайб сегодня — экшен, комедия, психология или что-то вроде твоего любимого тайтла?",
      kaneki: "Привет. Хочется спокойной истории, мрачного триллера или сильной манги под кофе?",
      frieren: "Привет. Не торопись — скажи, что хочется почувствовать от истории, и я подберу подходящую.",
    };
    return map[char.id];
  }
  if (/^(как\s+дела|как\s+ты|как\s+сам|ч[её]\s+как|что\s+нового|как\s+жизнь)[?!.\s]*$/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Отлично! Пролистываю каталог и готов искать тебе что-то стоящее. Назови жанр или спроси про любой тайтл.",
      gojo: "Само собой, лучше всех. Готов подобрать аниме уровня «бесконечно годно». Что ищем?",
      kaneki: "Тихо, за кофе и книгой. Если хочешь, могу рассказать про любой тайтл или найти похожий на твой любимый.",
      frieren: "Спокойно. Перечитывала старые записи. Могу поискать для тебя историю на вечер или рассказать о любой из каталога.",
    };
    return map[char.id];
  }
  if (/(кто\s+ты|как\s+тебя\s+зовут|что\s+ты\s+умеешь|что\s+можешь|помощь|команды|как\s+пользоваться)/i.test(low)) {
    return (
      `Я ${char.name} — твой помощник в Akari. Вот что я реально умею:\n` +
      `• Подбирать аниме по жанрам, темам и году («исекай с комедией», «выживание до 12 серий», «топ 2024», «без романтики»)\n` +
      `• Искать похожие через базу оценок зрителей («как Тетрадь смерти», «похожее на Берсерк»)\n` +
      `• Рассказывать про конкретный тайтл («расскажи про Фрирен», «сколько серий в Наруто?»)\n` +
      `• Сравнивать два тайтла («Атака титанов или Код Гиас?»)\n` +
      `• Подбирать мангу, фильмы, сериалы и мультфильмы\n` +
      `• Понимать продолжения: «ещё», «покороче», «поновее», «расскажи про первое»`
    );
  }
  if (/(тво[её]\s+любим|что\s+ты\s+любиш|что\s+сам\s+смотриш)/i.test(low)) {
    return `Из моего личного топа: ${char.favTitles.map((t) => `«${t}»`).join(", ")}. Напиши «расскажи про …» про любой из них — или скажи, что любишь ты!`;
  }
  if (/^(спасибо|спс|благодар|круто|топ|имба|класс|офигенн|красав|молодец|хорош|супер)[!.\s]*$/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Всегда пожалуйста! Приятного просмотра — если захочешь ещё вариантов, просто напиши «ещё».",
      gojo: "Ну ещё бы, вкус у меня безупречный. Хорошего просмотра!",
      kaneki: "Рад, что попало в настроение. Если нужно будет ещё — зови.",
      frieren: "Не за что. Хорошие истории лучше смотреть без спешки.",
    };
    return map[char.id];
  }
  if (/^(пока|до\s+встречи|спокойной|уш[её]л|бай|bye)[!.\s]*$/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Пока! Сохрани понравившийся тайтл в списки, чтобы не потерять.",
      gojo: "До встречи! Возвращайся за следующей подборкой.",
      kaneki: "Береги себя. Увидимся за следующей серией.",
      frieren: "До скорого. Для меня пара дней пролетит незаметно.",
    };
    return map[char.id];
  }
  if (/(^|\s)(спойлер|расскажи\s+концовку|кто\s+умр[её]т|чем\s+закончится)/i.test(low)) {
    return "Без спойлеров! Лучше подскажу, стоит ли смотреть или подберу что-то похожее по атмосфере.";
  }
  if (/^(хаха|ахах|лол|кек|ору|ржу|хех|смешно)[!.\s)]*$/i.test(low)) {
    return "Хах! Раз настроение хорошее — может, подберём угарную комедию на вечер?";
  }
  if (/^(да|ок|окей|ладно|понял|ясно|угу|ага)[!.\s]*$/i.test(low)) {
    return "Отлично! Если нужно ещё — напиши «ещё», «покороче» или новый жанр.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Core recommendation runners
// ---------------------------------------------------------------------------
function mapMangaToRec(m: MangaSummary): ChibiRecCard {
  return {
    kind: "manga",
    id: `manga:${m.id}`,
    title: m.title,
    subtitle: [m.year, m.tags[0]].filter(Boolean).join(" · ") || "Манга",
    cover: m.coverUrl,
    score: null,
  };
}

function buildCardSubtitle(year?: number | null, episodes?: number | null, format?: string | null): string {
  const parts: string[] = [];
  if (year) parts.push(String(year));
  if (format === "MOVIE") parts.push("Фильм");
  else if (episodes && episodes > 0) parts.push(`${episodes} сер.`);
  else if (format) parts.push(format === "TV" ? "Сериал" : format);
  return parts.join(" · ") || "Аниме";
}

function makeBaseFilter(overrides: Partial<CatalogFilter>): CatalogFilter {
  return {
    search: "",
    genre: undefined,
    year: undefined,
    season: undefined,
    status: undefined,
    minScore: 72,
    format: undefined,
    sort: "SCORE_DESC",
    includeAdult: false,
    offlineMode: false,
    page: 1,
    perPage: 12,
    ...overrides,
  };
}

async function runSimilarAnime(
  refQuery: string | null,
  knownMalId: number | null,
  char: ChibiCharacter,
  _lang: LangCode,
  includeAdult: boolean,
  session: ChibiSessionState,
  modifiers: { maxEpisodes?: number; minEpisodes?: number; yearMin?: number; yearMax?: number }
): Promise<ChibiReply> {
  let refMalId = knownMalId;
  let refTitleRu = session.lastRefTitle || refQuery || "";
  let refRoot = normalizeFranchiseRoot(refTitleRu);

  // 1) Resolve reference anime via Shikimori RU search (handles Cyrillic cleanly!)
  if (!refMalId && refQuery) {
    const shikiHits = await shikiSearchAnime(refQuery, 6);
    const mainHit = pickBestShikiHit(shikiHits);
    if (mainHit) {
      refMalId = mainHit.id;
      refTitleRu = mainHit.russian || mainHit.name;
      refRoot = normalizeFranchiseRoot(mainHit.name) || normalizeFranchiseRoot(refTitleRu);
    } else {
      // Fallback: AniList search
      const fb = await fetchCatalog(
        makeBaseFilter({ search: refQuery, minScore: undefined, sort: "POPULARITY_DESC", perPage: 3, includeAdult })
      );
      const first = fb.items[0];
      if (first) {
        refTitleRu = first.title.russian || first.title.english || first.title.romaji;
        refRoot = normalizeFranchiseRoot(first.title.romaji || refTitleRu);
        // Fetch idMal via AniList
        const d = await anilistQuery<{ Media?: { idMal?: number | null } }>(
          `query($id:Int){ Media(id:$id){ idMal } }`,
          { id: first.id }
        );
        refMalId = d?.Media?.idMal ?? null;
      }
    }
  }

  if (!refMalId) {
    return {
      text: `Не смог точно найти «${refQuery}» в каталоге. Проверь название или напиши жанр (например: «психологический триллер до 12 серий»).`,
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  }

  // Save reference for follow-ups ("ещё", "покороче")
  session.lastKind = "anime";
  session.lastRefTitle = refTitleRu;
  session.lastRefMalId = refMalId;
  session.lastQuery = null;

  // 2) Fetch community-voted similar titles from BOTH Shikimori & AniList in parallel!
  const [shikiSimilar, anilistSimilar] = await Promise.all([
    shikiGetSimilar(refMalId),
    fetchAniListRecsByMalId(refMalId),
  ]);

  const malIdsToResolve = shikiSimilar.slice(0, 24).map((x) => x.id);
  const anilistMap = await resolveAniListByMalIds(malIdsToResolve);
  const missingRuMalIds = anilistSimilar
    .map((m) => m.idMal ?? 0)
    .filter((id) => id > 0 && !shikiSimilar.some((s) => s.id === id));
  const extraRuMap = await fetchShikiRuNamesByMalIds(missingRuMalIds);

  // Merge candidates: Shikimori similar first (most accurate for RU audience), then AniList rating-sorted recs
  type Candidate = {
    malId: number;
    anilistId: number;
    title: string;
    romaji: string;
    year: number | null;
    episodes: number | null;
    format: string | null;
    scoreNum: number | null;
    cover: string | null;
    sourceLabel: string;
  };

  const candidates: Candidate[] = [];
  const seenMal = new Set<number>([refMalId]);

  for (const s of shikiSimilar) {
    if (seenMal.has(s.id)) continue;
    const al = anilistMap.get(s.id);
    if (!al) continue;
    seenMal.add(s.id);
    const title = s.russian || al.title.english || al.title.romaji || s.name;
    const romaji = al.title.romaji || s.name;
    const year = al.seasonYear ?? (s.aired_on ? Number(s.aired_on.slice(0, 4)) || null : null);
    const episodes = al.episodes ?? (s.episodes || null);
    const scoreNum = al.averageScore ?? (s.score ? Math.round(Number(s.score) * 10) : null);
    candidates.push({
      malId: s.id,
      anilistId: al.id,
      title,
      romaji,
      year,
      episodes,
      format: al.format ?? (s.kind?.toUpperCase() || null),
      scoreNum,
      cover: al.coverImage?.large || shikiImageUrl(s.image?.original || s.image?.preview),
      sourceLabel: "Похоже по оценкам зрителей",
    });
  }

  for (const al of anilistSimilar) {
    if (!al.idMal || seenMal.has(al.idMal)) continue;
    seenMal.add(al.idMal);
    const sh = extraRuMap.get(al.idMal);
    const title = sh?.russian || al.title.english || al.title.romaji || "Аниме";
    const romaji = al.title.romaji || title;
    candidates.push({
      malId: al.idMal,
      anilistId: al.id,
      title,
      romaji,
      year: al.seasonYear ?? null,
      episodes: al.episodes ?? null,
      format: al.format ?? null,
      scoreNum: al.averageScore ?? null,
      cover: al.coverImage?.large || shikiImageUrl(sh?.image?.original),
      sourceLabel: "Топ рекомендаций фанатов",
    });
  }

  // Deduplicate franchises, skip sequels/OVAs, apply modifiers & exclude already shown
  const seenRoots = new Set<string>([refRoot]);
  const picked: ChibiRecCard[] = [];

  for (const c of candidates) {
    const key = `anime:${c.anilistId}`;
    if (session.lastShownKeys.has(key)) continue;
    if (isLikelySequel(c.romaji, c.format) || isLikelySequel(c.title, c.format)) continue;
    if (modifiers.maxEpisodes && (!c.episodes || c.episodes > modifiers.maxEpisodes)) continue;
    if (modifiers.minEpisodes && (!c.episodes || c.episodes < modifiers.minEpisodes)) continue;
    if (modifiers.yearMin && (!c.year || c.year < modifiers.yearMin)) continue;
    if (modifiers.yearMax && (!c.year || c.year > modifiers.yearMax)) continue;

    const root = normalizeFranchiseRoot(c.romaji) || normalizeFranchiseRoot(c.title);
    const ruRoot = normalizeFranchiseRoot(c.title);
    if ((root && seenRoots.has(root)) || (ruRoot && seenRoots.has(ruRoot))) continue;
    if (root) seenRoots.add(root);
    if (ruRoot) seenRoots.add(ruRoot);

    session.lastShownKeys.add(key);
    picked.push({
      kind: "anime",
      id: key,
      animeId: c.anilistId,
      malId: c.malId,
      title: c.title,
      subtitle: buildCardSubtitle(c.year, c.episodes, c.format),
      reason: c.sourceLabel,
      cover: c.cover,
      score: c.scoreNum ? `${(c.scoreNum / 10).toFixed(1)}` : null,
      scoreNum: c.scoreNum,
      episodes: c.episodes,
      year: c.year,
    });
    if (picked.length >= 4) break;
  }

  if (picked.length === 0) {
    const modNote = modifiers.maxEpisodes || modifiers.yearMin || modifiers.yearMax
      ? " под это условие"
      : "";
    return {
      text: `Новых похожих на «${refTitleRu}»${modNote} больше не осталось. Попробуй ослабить условие или назови другой тайтл!`,
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  }

  session.lastShownRecs = picked;
  const intro =
    char.id === "gojo"
      ? `Если зашёл «${refTitleRu}», вот что реально похоже по оценкам зрителей:`
      : char.id === "kaneki"
        ? `После «${refTitleRu}» обычно хорошо заходят вот эти:`
        : char.id === "frieren"
          ? `К «${refTitleRu}» по духу ближе всего вот эти истории:`
          : `Подобрал похожие на «${refTitleRu}» по живым рекомендациям зрителей:`;

  return {
    text: intro,
    recs: picked,
    mood: "happy",
    consumedQuota: true,
    canShowMore: true,
  };
}

async function runAnimeInfo(
  target: string,
  session: ChibiSessionState,
  _lang: LangCode
): Promise<ChibiReply> {
  const hits = await shikiSearchAnime(target, 6);
  const main = pickBestShikiHit(hits);
  if (!main) {
    return {
      text: `Не нашёл «${target}». Попробуй написать название чуть точнее или на английском.`,
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  }

  const [detail, alMap] = await Promise.all([
    shikiGetAnimeDetail(main.id),
    resolveAniListByMalIds([main.id]),
  ]);
  const al = alMap.get(main.id);
  const title = detail?.russian || main.russian || main.name;
  const year = detail?.aired_on?.slice(0, 4) || al?.seasonYear || null;
  const score = detail?.score || (al?.averageScore ? (al.averageScore / 10).toFixed(1) : null);
  const eps = detail?.episodes || detail?.episodes_aired || al?.episodes || null;
  const studio = detail?.studios?.[0]?.name || null;
  const genres = (detail?.genres ?? []).slice(0, 4).map((g) => g.russian).join(", ");
  const statusRu =
    detail?.status === "ongoing"
      ? "выходит сейчас"
      : detail?.status === "anons"
        ? "анонс"
        : "завершено";

  const synopsis = shortenText(stripShikiBBCode(detail?.description), 260);
  const headerParts = [
    score ? `Оценка ${score}/10` : null,
    year ? `${year} г.` : null,
    detail?.kind === "movie" ? "полнометражный фильм" : eps ? `${eps} сер.` : null,
    statusRu,
    studio ? `студия ${studio}` : null,
  ].filter(Boolean);

  const rec: ChibiRecCard = {
    kind: "anime",
    id: al ? `anime:${al.id}` : `shiki:${main.id}`,
    animeId: al?.id,
    malId: main.id,
    title: detail?.russian || main.russian || al?.title.english || al?.title.romaji || title,
    subtitle: buildCardSubtitle(year ? Number(year) : null, eps, detail?.kind?.toUpperCase()),
    reason: genres || undefined,
    cover: al?.coverImage?.large || shikiImageUrl(detail?.image?.original || main.image?.original),
    score: score ? String(score) : null,
    episodes: eps,
    year: year ? Number(year) : null,
  };

  session.lastRefTitle = title;
  session.lastRefMalId = main.id;
  session.lastShownRecs = [rec];

  const lines = [
    `«${title}» — ${headerParts.join(" · ")}.`,
    genres ? `Жанры: ${genres}.` : null,
    synopsis || "Описания на русском пока нет, но карточку можно открыть сразу ниже.",
  ].filter(Boolean);

  return {
    text: lines.join("\n"),
    recs: [rec],
    mood: "happy",
    consumedQuota: false,
  };
}

async function runComparison(
  titleA: string,
  titleB: string,
  session: ChibiSessionState
): Promise<ChibiReply> {
  const [hitsA, hitsB] = await Promise.all([
    shikiSearchAnime(titleA, 6),
    shikiSearchAnime(titleB, 6),
  ]);
  const a = pickBestShikiHit(hitsA);
  const b = pickBestShikiHit(hitsB);
  if (!a || !b) {
    return {
      text: `Не смог найти оба тайтла (${!a ? `«${titleA}»` : ""}${!a && !b ? " и " : ""}${!b ? `«${titleB}»` : ""}). Уточни названия — сравню по рейтингу, сериям и жанрам.`,
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  }

  const [detA, detB, alMap] = await Promise.all([
    shikiGetAnimeDetail(a.id),
    shikiGetAnimeDetail(b.id),
    resolveAniListByMalIds([a.id, b.id]),
  ]);

  const makeCard = (s: ShikiAnimeBrief, det: ShikiAnimeFull | null): ChibiRecCard => {
    const al = alMap.get(s.id);
    const title = det?.russian || s.russian || s.name;
    const year = det?.aired_on?.slice(0, 4) || al?.seasonYear || null;
    const eps = det?.episodes || det?.episodes_aired || al?.episodes || null;
    const score = det?.score || (al?.averageScore ? (al.averageScore / 10).toFixed(1) : null);
    return {
      kind: "anime",
      id: al ? `anime:${al.id}` : `shiki:${s.id}`,
      animeId: al?.id,
      malId: s.id,
      title,
      subtitle: buildCardSubtitle(year ? Number(year) : null, eps, det?.kind?.toUpperCase()),
      reason: (det?.genres ?? []).slice(0, 3).map((g) => g.russian).join(", ") || undefined,
      cover: al?.coverImage?.large || shikiImageUrl(det?.image?.original || s.image?.original),
      score: score ? String(score) : null,
      episodes: eps,
      year: year ? Number(year) : null,
      scoreNum: score ? Number(score) * 10 : null,
    };
  };

  const cardA = makeCard(a, detA);
  const cardB = makeCard(b, detB);
  const sA = cardA.scoreNum ? cardA.scoreNum / 10 : 0;
  const sB = cardB.scoreNum ? cardB.scoreNum / 10 : 0;
  const winner =
    sA && sB
      ? sA > sB
        ? `По рейтингу чуть выше «${cardA.title}» (${sA.toFixed(1)} vs ${sB.toFixed(1)}).`
        : sB > sA
          ? `По рейтингу чуть выше «${cardB.title}» (${sB.toFixed(1)} vs ${sA.toFixed(1)}).`
          : `По рейтингу ничья (${sA.toFixed(1)}).`
      : "";
  const lengthNote =
    cardA.episodes && cardB.episodes && cardA.episodes !== cardB.episodes
      ? cardA.episodes < cardB.episodes
        ? ` «${cardA.title}» короче (${cardA.episodes} vs ${cardB.episodes} сер.).`
        : ` «${cardB.title}» короче (${cardB.episodes} vs ${cardA.episodes} сер.).`
      : "";

  session.lastShownRecs = [cardA, cardB];

  return {
    text:
      `• «${cardA.title}»: ${cardA.score ?? "—"}/10, ${cardA.subtitle}${cardA.reason ? ` (${cardA.reason})` : ""}\n` +
      `• «${cardB.title}»: ${cardB.score ?? "—"}/10, ${cardB.subtitle}${cardB.reason ? ` (${cardB.reason})` : ""}\n` +
      `${winner}${lengthNote}`,
    recs: [cardA, cardB],
    mood: "happy",
    consumedQuota: true,
  };
}

async function runFilteredAnime(
  q: ParsedAnimeQuery,
  char: ChibiCharacter,
  lang: LangCode,
  includeAdult: boolean,
  session: ChibiSessionState,
  page = 1
): Promise<ChibiReply> {
  session.lastKind = "anime";
  session.lastQuery = q;
  session.lastRefTitle = null;
  session.lastRefMalId = null;
  session.lastAnimePage = page;

  const vars: Record<string, unknown> = {
    page,
    perPage: 30,
    sort: [q.sort],
    isAdult: includeAdult ? undefined : false,
    minScore: q.minScore,
  };
  const argDefs: string[] = [
    "$page:Int",
    "$perPage:Int",
    "$sort:[MediaSort]",
    "$minScore:Int",
  ];
  const filterArgs: string[] = [
    "type:ANIME",
    "sort:$sort",
    "averageScore_greater:$minScore",
  ];
  if (!includeAdult) {
    filterArgs.push("isAdult:false");
  }
  if (q.genres.length > 0) {
    argDefs.push("$genres:[String]");
    filterArgs.push("genre_in:$genres");
    vars.genres = q.genres;
  }
  if (q.excludeGenres.length > 0) {
    argDefs.push("$exGenres:[String]");
    filterArgs.push("genre_not_in:$exGenres");
    vars.exGenres = q.excludeGenres;
  }
  if (q.tags.length > 0) {
    argDefs.push("$tags:[String]");
    filterArgs.push("tag_in:$tags");
    vars.tags = q.tags;
  }
  if (q.yearMin) {
    argDefs.push("$startDate:FuzzyDateInt");
    filterArgs.push("startDate_greater:$startDate");
    vars.startDate = q.yearMin * 10000;
  }
  if (q.yearMax) {
    argDefs.push("$endDate:FuzzyDateInt");
    filterArgs.push("startDate_lesser:$endDate");
    vars.endDate = q.yearMax * 10000 + 1231;
  }
  if (q.maxEpisodes) {
    argDefs.push("$epMax:Int");
    filterArgs.push("episodes_lesser:$epMax");
    vars.epMax = q.maxEpisodes + 1;
  }
  if (q.minEpisodes) {
    argDefs.push("$epMin:Int");
    filterArgs.push("episodes_greater:$epMin");
    vars.epMin = q.minEpisodes - 1;
  }
  if (q.format) {
    argDefs.push("$format:MediaFormat");
    filterArgs.push("format:$format");
    vars.format = q.format;
  } else {
    // Default to series/OVA-free TV/ONA unless user explicitly asked for a movie
    filterArgs.push("format_in:[TV,ONA]");
  }
  if (q.status) {
    argDefs.push("$status:MediaStatus");
    filterArgs.push("status:$status");
    vars.status = q.status;
  }
  if (q.tags.length > 0) {
    filterArgs.push("minimumTagRank:60");
  }

  const gql = `query(${argDefs.join(",")}){
    Page(page:$page, perPage:$perPage){
      media(${filterArgs.join(",")}){
        id idMal title{romaji english} genres averageScore episodes seasonYear format status coverImage{large}
      }
    }
  }`;

  const data = await anilistQuery<{ Page?: { media?: AniListMedia[] } }>(gql, vars);
  let pool = data?.Page?.media ?? [];

  // Graceful relaxation: if strict combo (genres + tags + year + episodes) returned nothing, drop tags first
  if (pool.length === 0 && q.tags.length > 0 && q.genres.length > 0) {
    const relaxedVars = { ...vars };
    delete relaxedVars.tags;
    const relaxedGql = gql.replace(",$tags:[String]", "").replace("$tags:[String],", "").replace(",tag_in:$tags", "").replace("tag_in:$tags,", "");
    const relaxed = await anilistQuery<{ Page?: { media?: AniListMedia[] } }>(relaxedGql, relaxedVars);
    pool = relaxed?.Page?.media ?? [];
  }

  // Fallback to Tauri/webBridge catalog if AniList direct query returned empty
  if (pool.length === 0) {
    const fb = await fetchCatalog(
      makeBaseFilter({
        genre: q.genres[0],
        minScore: q.minScore,
        sort: q.sort === "START_DATE_DESC" ? "TRENDING_DESC" : q.sort,
        format: q.format,
        perPage: 20,
        page,
        includeAdult,
      })
    );
    pool = fb.items.map((it: AnimeSummary) => ({
      id: it.id,
      idMal: null,
      title: { romaji: it.title.romaji, english: it.title.english || it.title.russian },
      genres: it.genres,
      averageScore: it.averageScore,
      episodes: it.episodes,
      seasonYear: it.seasonYear,
      format: it.format,
      coverImage: { large: it.coverImage },
    }));
  }

  // For "недооценённое" skip the first 6 ultra-mainstream hits on page 1
  if (q.underrated && pool.length > 10 && page === 1) {
    pool = pool.slice(6);
  }

  const seenRoots = new Set<string>();
  const rawPicked: AniListMedia[] = [];
  for (const m of pool) {
    const key = `anime:${m.id}`;
    if (session.lastShownKeys.has(key)) continue;
    const romaji = m.title.romaji || m.title.english || "";
    const eng = m.title.english || romaji;
    if (isLikelySequel(romaji, m.format) || isLikelySequel(eng, m.format)) continue;
    if (q.maxEpisodes && m.episodes && m.episodes > q.maxEpisodes) continue;
    if (q.minEpisodes && m.episodes && m.episodes < q.minEpisodes) continue;
    const root = normalizeFranchiseRoot(romaji) || normalizeFranchiseRoot(eng);
    if (root && seenRoots.has(root)) continue;
    if (root) seenRoots.add(root);
    rawPicked.push(m);
    if (rawPicked.length >= 4) break;
  }

  // If page 1 exhausted due to dedup, retry page 2 automatically once
  if (rawPicked.length === 0 && page === 1 && pool.length >= 10) {
    return runFilteredAnime(q, char, lang, includeAdult, session, 2);
  }

  if (rawPicked.length === 0) {
    return {
      text: "По такому точному сочетанию свежих тайтлов больше не осталось. Попробуй убрать одно условие (например, год или число серий).",
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  }

  // Enrich with real Russian titles from Shikimori!
  const ruMap = await fetchShikiRuNamesByMalIds(rawPicked.map((m) => m.idMal ?? 0));
  const recs: ChibiRecCard[] = rawPicked.map((m) => {
    const sh = m.idMal ? ruMap.get(m.idMal) : undefined;
    const title = sh?.russian || m.title.english || m.title.romaji || "Аниме";
    const key = `anime:${m.id}`;
    session.lastShownKeys.add(key);
    const ruGenres = (m.genres ?? [])
      .slice(0, 3)
      .map((g) => RU_GENRE_LABEL[g] || g)
      .join(" · ");
    return {
      kind: "anime",
      id: key,
      animeId: m.id,
      malId: m.idMal ?? undefined,
      title,
      subtitle: buildCardSubtitle(m.seasonYear, m.episodes, m.format),
      reason: ruGenres || undefined,
      cover: m.coverImage?.large || shikiImageUrl(sh?.image?.original),
      score: m.averageScore ? `${(m.averageScore / 10).toFixed(1)}` : null,
      scoreNum: m.averageScore ?? null,
      episodes: m.episodes ?? null,
      year: m.seasonYear ?? null,
    };
  });

  session.lastShownRecs = recs;

  const descParts: string[] = [];
  if (q.tagLabels.length > 0) descParts.push(...q.tagLabels);
  if (q.genreLabels.length > 0) descParts.push(...q.genreLabels);
  if (q.yearMin && q.yearMax && q.yearMin === q.yearMax) descParts.push(`${q.yearMin} года`);
  else if (q.yearMin && q.yearMax) descParts.push(`${q.yearMin}–${q.yearMax}`);
  else if (q.yearMin) descParts.push(`от ${q.yearMin} г.`);
  else if (q.yearMax) descParts.push(`до ${q.yearMax} г.`);
  if (q.maxEpisodes) descParts.push(`до ${q.maxEpisodes} сер.`);
  if (q.minEpisodes) descParts.push(`от ${q.minEpisodes} сер.`);
  if (q.format === "MOVIE") descParts.push("полнометражки");
  if (q.status === "RELEASING") descParts.push("онгоинги");
  if (q.excludeGenres.length > 0) {
    descParts.push(`без ${q.excludeGenres.map((g) => RU_GENRE_GENITIVE[g] || RU_GENRE_LABEL[g] || g).join(", ")}`);
  }

  const label = descParts.length > 0 ? descParts.join(" · ") : q.underrated ? "небанальная годнота" : "проверенный топ";
  return {
    text: `Вот подборка (${label}). Нажми на любую карточку — откроется сразу, или напиши «ещё» / «покороче» / «расскажи про первое»:`,
    recs,
    mood: "happy",
    consumedQuota: true,
    canShowMore: true,
  };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------
export async function askChibiCompanion(
  rawInput: string,
  char: ChibiCharacter,
  lang: LangCode,
  includeAdult = false,
  session: ChibiSessionState = createChibiSession()
): Promise<ChibiReply> {
  const input = rawInput.trim().slice(0, 260);
  if (!input) {
    return {
      text: "Напиши жанр, настроение, «как Тетрадь смерти», «расскажи про Фрирен» или «A или B».",
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  }

  // 1) Anti-code / homework / jailbreak check (FREE)
  if (isCodeOrOffTopicRequest(input)) {
    return {
      text: char.codeRefusal,
      recs: [],
      mood: "refuse",
      consumedQuota: false,
    };
  }

  const low = input.toLowerCase().trim();

  // 2) Conversational chitchat & help (FREE — never wastes daily quota!)
  const chatReply = pickChitchatReply(low, char);
  if (chatReply) {
    return {
      text: chatReply,
      recs: [],
      mood: "happy",
      consumedQuota: false,
    };
  }

  // 3) Reference to previously shown cards: "расскажи про первое", "похожее на второе" (FREE for info)
  const pickRef = detectPickReference(low, session);
  if (pickRef) {
    const targetRec = session.lastShownRecs[pickRef.index];
    if (pickRef.wantsSimilar && targetRec.kind === "anime") {
      return runSimilarAnime(
        targetRec.title,
        targetRec.malId ?? null,
        char,
        lang,
        includeAdult,
        session,
        {}
      );
    }
    if (targetRec.kind === "anime") {
      return runAnimeInfo(targetRec.title, session, lang);
    }
  }

  // 4) Specific anime info Q&A: "расскажи про Фрирен", "сколько серий в Наруто" (FREE)
  const infoTarget = extractInfoTarget(input);
  if (infoTarget) {
    return runAnimeInfo(infoTarget, session, lang);
  }

  // 5) Check daily quota only for real recommendations / comparisons
  if (getRemainingPrompts() <= 0) {
    return {
      text: char.limitLine,
      recs: [],
      mood: "refuse",
      consumedQuota: false,
    };
  }

  try {
    // 6) Comparison mode: "Атака титанов или Код Гиас?"
    const cmp = extractComparisonTargets(input);
    if (cmp) {
      const reply = await runComparison(cmp[0], cmp[1], session);
      if (reply.consumedQuota) consumePrompt();
      return reply;
    }

    // 7) Follow-up "ещё" / "другое" using session memory!
    if (detectFollowupMore(low) && session.lastKind) {
      if (session.lastKind === "anime" && session.lastRefMalId) {
        const reply = await runSimilarAnime(
          session.lastRefTitle,
          session.lastRefMalId,
          char,
          lang,
          includeAdult,
          session,
          {}
        );
        if (reply.consumedQuota) consumePrompt();
        return reply;
      }
      if (session.lastKind === "anime" && session.lastQuery) {
        const reply = await runFilteredAnime(
          session.lastQuery,
          char,
          lang,
          includeAdult,
          session,
          session.lastAnimePage
        );
        if (reply.consumedQuota) consumePrompt();
        return reply;
      }
      if (session.lastKind === "manga") {
        const nextPage = session.lastMangaPage + 1;
        const list = await searchManga(session.lastMangaQuery, lang, includeAdult, nextPage, false);
        const recs = list
          .filter((m) => !session.lastShownKeys.has(`manga:${m.id}`))
          .slice(0, 4)
          .map((m) => {
            session.lastShownKeys.add(`manga:${m.id}`);
            return mapMangaToRec(m);
          });
        if (recs.length > 0) {
          session.lastMangaPage = nextPage;
          session.lastShownRecs = recs;
          consumePrompt();
          return {
            text: "Вот ещё порция манги:",
            recs,
            mood: "happy",
            consumedQuota: true,
            canShowMore: true,
          };
        }
      }
      if (session.lastKind === "cinema" || session.lastKind === "cartoons") {
        const nextPage = session.lastCinemaPage + 1;
        const res = await fetchCinemaCatalog({
          category: session.lastKind,
          kind: "all",
          page: nextPage,
          perPage: 10,
          sort: session.lastKind === "cartoons" ? "popular" : "rating",
          offlineMode: false,
        });
        const recs: ChibiRecCard[] = res.items
          .filter((it) => !session.lastShownKeys.has(`${session.lastKind}:${it.id}`))
          .slice(0, 4)
          .map((it) => {
            const id = `${session.lastKind}:${it.id}`;
            session.lastShownKeys.add(id);
            return {
              kind: session.lastKind as "cinema" | "cartoons",
              id,
              title: it.name,
              subtitle: [it.releaseInfo, it.kind === "series" ? "Сериал" : "Фильм"].filter(Boolean).join(" · "),
              cover: it.poster,
              score: it.imdbRating || it.kpRating ? `${it.imdbRating || it.kpRating}` : null,
            };
          });
        if (recs.length > 0) {
          session.lastCinemaPage = nextPage;
          session.lastShownRecs = recs;
          consumePrompt();
          return {
            text: session.lastKind === "cartoons" ? "Вот ещё мультфильмы:" : "Вот ещё кино и сериалы:",
            recs,
            mood: "happy",
            consumedQuota: true,
            canShowMore: true,
          };
        }
      }
    }

    // 8) Manga / Manhwa
    const wantsManga = /(манг|манхв|маньхуа|читать|комикс|manga|manhwa)/i.test(low);
    const refTitle = extractSimilarRef(input);
    if (wantsManga) {
      let query: string | null = null;
      if (refTitle) query = refTitle;
      else if (/(прокачк|уровен|подземел|манхв)/i.test(low)) query = "Поднятие уровня";
      else if (/(мрачн|жесток|дарк|темн|берсерк)/i.test(low)) query = "Берсерк";
      else if (/(романтик|любов|мил)/i.test(low)) query = "Хоримия";
      else if (/(экшен|драк|сёнэн|сенен)/i.test(low)) query = "Человек-бензопила";
      else if (/(комеди|смешн)/i.test(low)) query = "Семья шпиона";
      const list = await searchManga(query, lang, includeAdult, 1, false);
      const recs = list.slice(0, 4).map((m) => {
        session.lastShownKeys.add(`manga:${m.id}`);
        return mapMangaToRec(m);
      });
      if (recs.length > 0) {
        session.lastKind = "manga";
        session.lastMangaQuery = query;
        session.lastMangaPage = 1;
        session.lastShownRecs = recs;
        consumePrompt();
        return {
          text: query
            ? `Подобрал мангу по запросу «${query}». Нажми на карточку — открою раздел «Манга»:`
            : "Свежая подборка популярной манги:",
          recs,
          mood: "happy",
          consumedQuota: true,
          canShowMore: true,
        };
      }
    }

    // 9) Cartoons
    const wantsCartoon = /(мульт|мультик|cartoon|анимацион)/i.test(low);
    if (wantsCartoon) {
      const res = await fetchCinemaCatalog({
        category: "cartoons",
        kind: /мультсериал|сериал/i.test(low) ? "series" : /мультфильм|фильм/i.test(low) ? "movie" : "all",
        page: 1,
        perPage: 16,
        sort: /рейтинг|лучш|топ/i.test(low) ? "rating" : "popular",
        offlineMode: false,
      });
      const recs: ChibiRecCard[] = res.items.slice(0, 4).map((it) => {
        const id = `cartoons:${it.id}`;
        session.lastShownKeys.add(id);
        return {
          kind: "cartoons",
          id,
          title: it.name,
          subtitle: [it.releaseInfo, it.kind === "series" ? "Мультсериал" : "Мультфильм"].filter(Boolean).join(" · "),
          cover: it.poster,
          score: it.imdbRating || it.kpRating ? `${it.imdbRating || it.kpRating}` : null,
        };
      });
      if (recs.length > 0) {
        session.lastKind = "cartoons";
        session.lastCinemaPage = 1;
        session.lastShownRecs = recs;
        consumePrompt();
        return {
          text: "Вот хорошие мультфильмы и мультсериалы:",
          recs,
          mood: "happy",
          consumedQuota: true,
          canShowMore: true,
        };
      }
    }

    // 10) Cinema / series (non-anime)
    const wantsCinema = /(фильм|кино|сериал|дорама|movie|series)/i.test(low) && !/(аниме|манг|полнометр)/i.test(low);
    if (wantsCinema) {
      const res = await fetchCinemaCatalog({
        category: "cinema",
        kind: /сериал/i.test(low) ? "series" : /фильм|кино/i.test(low) ? "movie" : "all",
        page: 1,
        perPage: 16,
        sort: "rating",
        offlineMode: false,
      });
      const recs: ChibiRecCard[] = res.items.slice(0, 4).map((it) => {
        const id = `cinema:${it.id}`;
        session.lastShownKeys.add(id);
        return {
          kind: "cinema",
          id,
          title: it.name,
          subtitle: [it.releaseInfo, it.kind === "series" ? "Сериал" : "Фильм"].filter(Boolean).join(" · "),
          cover: it.poster,
          score: it.imdbRating || it.kpRating ? `${it.imdbRating || it.kpRating}` : null,
        };
      });
      if (recs.length > 0) {
        session.lastKind = "cinema";
        session.lastCinemaPage = 1;
        session.lastShownRecs = recs;
        consumePrompt();
        return {
          text: "Подобрал сильное кино и сериалы с высоким рейтингом:",
          recs,
          mood: "happy",
          consumedQuota: true,
          canShowMore: true,
        };
      }
    }

    // 11) Modifier follow-up on previous "similar to X" query ("а покороче?", "а поновее?")
    if (buildModifierFollowup(low, session) && session.lastRefMalId && !refTitle) {
      const mod = parseAnimeQuery(low, null);
      const reply = await runSimilarAnime(
        session.lastRefTitle,
        session.lastRefMalId,
        char,
        lang,
        includeAdult,
        session,
        {
          maxEpisodes: mod.maxEpisodes,
          minEpisodes: mod.minEpisodes,
          yearMin: mod.yearMin,
          yearMax: mod.yearMax,
        }
      );
      if (reply.consumedQuota) consumePrompt();
      return reply;
    }

    // 12) "Similar to <title>" using Shikimori /similar + AniList recommendations
    if (refTitle) {
      const mod = parseAnimeQuery(low, null);
      const reply = await runSimilarAnime(
        refTitle,
        null,
        char,
        lang,
        includeAdult,
        session,
        {
          maxEpisodes: mod.maxEpisodes,
          minEpisodes: mod.minEpisodes,
          yearMin: mod.yearMin,
          yearMax: mod.yearMax,
        }
      );
      if (reply.consumedQuota) consumePrompt();
      return reply;
    }

    // 13) Multi-genre / tag / year / episodes / mood anime query
    const hasFilterSignal =
      GENRE_RULES.some((r) => r.re.test(low)) ||
      TAG_RULES.some((r) => r.re.test(low)) ||
      /(посовет|подбер|что\s+посмотр|глянут|скучно|не\s+знаю\s+что|на\s+вечер|аниме|тайтл|топ|лучш|шедевр|годнот|свеж|нов[оыа]|стар[оыа]|классик|коротк|длинн|полнометр|онгоинг|закончен|недооцен|редк|устал|грустн|разгруз|отдохн|мрачн|лёгк|легк|19\d\d|20[0-2]\d|90-?х|2000-?х|2010-?х)/i.test(
        low
      ) ||
      buildModifierFollowup(low, session);

    if (hasFilterSignal) {
      const q = parseAnimeQuery(low, session.lastQuery);
      const reply = await runFilteredAnime(q, char, lang, includeAdult, session, 1);
      if (reply.consumedQuota) consumePrompt();
      return reply;
    }

    // 14) Fallback: maybe user just typed a bare anime name (like "Фрирен" or "Берсерк" or "Наруто")!
    if (input.length >= 2 && input.length <= 45 && !/[?]{1}$/.test(input)) {
      const shikiHits = await shikiSearchAnime(input, 3);
      if (shikiHits.length > 0) {
        const best = shikiHits[0];
        const normInput = low.replace(/[^a-zа-яё0-9]+/g, "");
        const normRu = (best.russian || "").toLowerCase().replace(/[^a-zа-яё0-9]+/g, "");
        const normEn = best.name.toLowerCase().replace(/[^a-zа-яё0-9]+/g, "");
        if (
          normInput.length >= 3 &&
          (normRu.includes(normInput) || normEn.includes(normInput) || normInput.includes(normRu.slice(0, 5)))
        ) {
          return runAnimeInfo(input, session, lang);
        }
      }
    }

    // 15) Honest fallback — NEVER dump random trending anime on gibberish or unknown questions!
    return {
      text: "Не совсем понял запрос, но угадывать наугад не хочу. Попробуй например:\n• «как Тетрадь смерти»\n• «комедия и фэнтези до 12 серий»\n• «расскажи про Фрирен»\n• «Магическая битва или Клинок?»\n• «манга как Берсерк»",
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  } catch {
    return {
      text: "База сейчас отвечает медленно. Попробуй ещё раз через пару секунд — лимит я не списал.",
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  }
}
