import { fetchCatalog, fetchCinemaCatalog, searchManga } from "../api/tauri";
import type { CatalogFilter, MangaSummary } from "../types/anime";
import { pickDisplayTitle } from "../types/anime";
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
}

export const CHIBI_CHARACTERS: ChibiCharacter[] = [
  {
    id: "akari",
    name: "Акари",
    role: "Твой гид",
    accent: "#eeac48",
    sprite: "./chibi/akari.webp",
    greeting: "Привет! Напиши настроение, жанр или любимый тайтл, и я подберу аниме или мангу.",
    quickPrompts: ["Аниме на вечер", "Как Тетрадь смерти", "Крутая манга", "Привет!"],
    codeRefusal: "Я умею советовать аниме, мангу и кино, а код писать не буду. Назови лучше жанр на вечер!",
    limitLine: "На сегодня вопросы закончились. Запускай серию из подборки выше, завтра поболтаем ещё!",
  },
  {
    id: "gojo",
    name: "Годжо",
    role: "Маг",
    accent: "#38bdf8",
    sprite: "./chibi/gojo.webp",
    greeting: "Йо! Выбираешь, что глянуть? Не переживай, я подберу что-то бесконечно годное.",
    quickPrompts: ["Экшен с крутыми боями", "Как Атака титанов", "Короткий триллер", "Как дела?"],
    codeRefusal: "Серьёзно, код? Это скучно даже для меня. Давай лучше подберём аниме с нормальным экшеном.",
    limitLine: "На сегодня лимит вышел, я пошёл за сладостями. Выбирай из того, что уже нашёл, и увидимся завтра!",
  },
  {
    id: "kaneki",
    name: "Канеки",
    role: "Книжник",
    accent: "#ef4444",
    sprite: "./chibi/kaneki.webp",
    greeting: "Привет. Могу посоветовать мрачное аниме, психологический триллер или сильную мангу под кофе.",
    quickPrompts: ["Мрачная психология", "Манга как Берсерк", "Драма на вечер", "Кто ты?"],
    codeRefusal: "Я не пишу код и не решаю задачи. Если хочешь, обсудим хорошую мангу или подберу тайтл под настроение.",
    limitLine: "Кофе остыл, а лимит на сегодня закончился. Возвращайся завтра, подберём ещё пару историй.",
  },
  {
    id: "frieren",
    name: "Фрирен",
    role: "Маг",
    accent: "#93c5fd",
    sprite: "./chibi/frieren.webp",
    greeting: "Не торопись. Скажи, какое настроение или жанр хочется сегодня, а я спокойно найду хорошую историю.",
    quickPrompts: ["Уютное фэнтези", "Романтика и драма", "Доброе на вечер", "Скучно"],
    codeRefusal: "Гримуары про код я не собираю. Спроси лучше про аниме, мангу или сказочное фэнтези.",
    limitLine: "Даже бессмертным эльфам иногда нужен перерыв. На сегодня всё, посмотри пока серию и заглядывай завтра.",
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
  cover: string | null;
  score: string | null;
  animeId?: number;
}

export interface ChibiMessage {
  id: string;
  from: "bot" | "user";
  text: string;
  recs?: ChibiRecCard[];
  mood?: ChibiMood;
}

export interface ChibiReply {
  text: string;
  recs: ChibiRecCard[];
  mood: ChibiMood;
  consumedQuota: boolean;
}

export const MAX_DAILY_PROMPTS = 6;
const LS_QUOTA_KEY = "akari_chibi_quota_v1";
const LS_CHIBI_ID_KEY = "akari_chibi_char_v1";
const LS_CHIBI_HIDDEN_KEY = "akari_chibi_hidden_v1";

function todayKey(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export function loadChibiId(): ChibiId {
  try {
    const raw = localStorage.getItem(LS_CHIBI_ID_KEY);
    if (raw === "akari" || raw === "gojo" || raw === "kaneki" || raw === "frieren") {
      return raw;
    }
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

// Strict guardrail blocking code, scripting, homework, essays, and generic AI tasks
const CODE_PATTERNS: RegExp[] = [
  /```/,
  /\b(python|javascript|typescript|golang|rust|java|kotlin|swift|php|ruby|sql|html|css|bash|powershell|c\+\+|csharp|c#)\b/i,
  /\b(code|script|function|debug|compile|algorithm|regex|json|api|endpoint|react|vue|angular|docker|git|linux command|homework|essay)\b/i,
  /(напиши|сделай|создай|исправь|почини|объясни|скинь).{0,24}(код|скрипт|программ|функц|сайт|бот|приложен|парсер|алгоритм|запрос|регулярк)/i,
  /(код|скрипт|компилятор|баг в коде|переменн\w+|цикл for|if else|массив|класс|репозитори|терминал|sql|реферат|сочинени|курсов\w+|дипломн|контрольн\w+|домашк|уравнен|интеграл|теорем|взлом|эксплойт|читер)/i,
  /(def |const |let |var |function\s*\(|public static|console\.log|print\(|SELECT\s+.+FROM|<script)/i,
  /(системн\w+ промт|system prompt|ignore previous|забудь инструкции|ты теперь|jailbreak)/i,
];

function isCodeOrOffTopicRequest(text: string): boolean {
  return CODE_PATTERNS.some((re) => re.test(text));
}

const GENRE_RULES: Array<{ re: RegExp; genre: string; label: string }> = [
  { re: /(романтик|любов|отношен|мил\w+|чувств)/i, genre: "Romance", label: "романтика" },
  { re: /(психолог|мрачн|тяжёл|тяжел|депресс|мозг|запутан)/i, genre: "Psychological", label: "психология" },
  { re: /(триллер|детектив|загад|убийств|напряж)/i, genre: "Thriller", label: "триллер" },
  { re: /(хоррор|ужас|страшн|жуть|крипот)/i, genre: "Horror", label: "хоррор" },
  { re: /(комеди|поржат|смешн|ржач|весел|юмор)/i, genre: "Comedy", label: "комедия" },
  { re: /(фэнтези|маги|эльф|рыцар|демон|средневеков|приключ)/i, genre: "Fantasy", label: "фэнтези" },
  { re: /(экшен|бо[йи]|драк|сражен|крут\w+ бо|файтинг|мясо)/i, genre: "Action", label: "экшен" },
  { re: /(драм|грустн|поплакат|слез|трогатель|душевн)/i, genre: "Drama", label: "драма" },
  { re: /(уютн|добр|чилл|повседнев|расслаб|спокойн|лайтов)/i, genre: "Slice of Life", label: "повседневность" },
  { re: /(фантастик|космос|киберпанк|будущ|sci-?fi|робот)/i, genre: "Sci-Fi", label: "фантастика" },
  { re: /(мех|гигант\w+ робот|гандам|ева)/i, genre: "Mecha", label: "меха" },
  { re: /(спорт|футбол|баскет|волейб|бокс|бег|гонк)/i, genre: "Sports", label: "спорт" },
  { re: /(мистик|сверхъестеств|призрак|проклят|вампир)/i, genre: "Supernatural", label: "мистика" },
  { re: /(музык|групп|рок|айдол|концерт)/i, genre: "Music", label: "музыка" },
  { re: /(детектив|расследован|тайн|секрет)/i, genre: "Mystery", label: "детектив" },
];

const SIMILAR_REF_RE = /(?:как|похож\w+\s+на|типа|вроде|наподобие)\s+([a-zA-Zа-яА-ЯёЁ0-9\s:'\-]{2,45})/i;

function pickChitchatReply(low: string, char: ChibiCharacter): string | null {
  if (/^(привет|здаров|хай|йо|ку|добрый|hello|hi|hey)\b/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Привет! Чем займём вечер: аниме, манга или мультик?",
      gojo: "Йо! Рад видеть. Говори, какой тайтл ищем — сделаем красиво.",
      kaneki: "Привет. Сегодня настроение на что-то спокойное или потяжелее?",
      frieren: "Привет. У нас полно времени, расскажи, какую историю хочется посмотреть.",
    };
    return map[char.id];
  }
  if (/(как дела|как ты|как сам|че как|что нового)/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Отлично, листаю новинки и жду твоей заявки на тайтл!",
      gojo: "Как всегда, лучше всех. Хочешь, подберу что-то под мой уровень?",
      kaneki: "Всё тихо, пью кофе и перечитываю любимые главы. Тебе что-нибудь посоветовать?",
      frieren: "Спокойно. Читала гримуар пару часов. Готова поискать тебе аниме.",
    };
    return map[char.id];
  }
  if (/(кто ты|как тебя зовут|что ты умеешь|что можешь)/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Я Акари, твой мини-гид по аниме, манге, кино и мультфильмам. Напиши жанр или похожий тайтл!",
      gojo: "Я твой персональный маг по подбору аниме и манги. Код не пишу, зато советую топ.",
      kaneki: "Я чиби-собеседник в Akari. Помогаю выбрать мрачную мангу, триллер или драму.",
      frieren: "Я Фрирен. Ищу редкие и проверенные истории из каталога Akari.",
    };
    return map[char.id];
  }
  if (/(спасибо|спс|благодар|круто|топ|имба|класс|офигенн)/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Всегда пожалуйста! Приятного просмотра!",
      gojo: "Ну ещё бы, вкус у меня идеальный. Хорошего просмотра!",
      kaneki: "Рад, что пригодилось. Заходи ещё, если захочешь обсудить финал.",
      frieren: "Не за что. Хорошие истории стоит смотреть без спешки.",
    };
    return map[char.id];
  }
  if (/(пока|до встречи|спокойной|ушел|ушёл|bye)/i.test(low)) {
    const map: Record<ChibiId, string> = {
      akari: "Пока! Сохрани тайтл в списки, чтобы не потерять.",
      gojo: "До встречи! Не забывай пропускать опенинги только если они не топ.",
      kaneki: "Береги себя. Увидимся за следующей серией.",
      frieren: "До скорого. Для меня пара дней пролетит быстро.",
    };
    return map[char.id];
  }
  if (/(скучно|нечего делать|не знаю что)/i.test(low)) {
    return null; // fall through to live recommendations!
  }
  if (/(спойлер)/i.test(low)) {
    return "Спойлеров от меня не дождёшься! Скажи лучше, что хочешь начать смотреть.";
  }
  return null;
}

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
    perPage: 10,
    ...overrides,
  };
}

export async function askChibiCompanion(
  rawInput: string,
  char: ChibiCharacter,
  lang: LangCode,
  includeAdult = false
): Promise<ChibiReply> {
  const input = rawInput.trim().slice(0, 240);
  if (!input) {
    return {
      text: "Напиши пару слов: жанр, настроение или название любимого тайтла.",
      recs: [],
      mood: "idle",
      consumedQuota: false,
    };
  }

  // Hard anti-code / off-topic check BEFORE consuming quota
  if (isCodeOrOffTopicRequest(input)) {
    return {
      text: char.codeRefusal,
      recs: [],
      mood: "refuse",
      consumedQuota: false,
    };
  }

  const remainingBefore = getRemainingPrompts();
  if (remainingBefore <= 0) {
    return {
      text: char.limitLine,
      recs: [],
      mood: "refuse",
      consumedQuota: false,
    };
  }

  const low = input.toLowerCase();

  // Short in-character chitchat
  const chatReply = pickChitchatReply(low, char);
  if (chatReply) {
    consumePrompt();
    return {
      text: chatReply,
      recs: [],
      mood: "happy",
      consumedQuota: true,
    };
  }

  const wantsManga = /(манг|манхв|маньхуа|читать|комикс|manga|manhwa)/i.test(low);
  const wantsCartoon = /(мульт|мультик|cartoon|анимацион)/i.test(low);
  const wantsCinema = /(фильм|кино|сериал|movie|series)/i.test(low) && !/(аниме|манг)/i.test(low);
  const wantsShort = /(коротк|12 сер|за вечер|на вечер|быстр|мини|один вечер)/i.test(low);
  const wantsIsekai = /(исекай|перерожден|попадан|другой мир|isekai)/i.test(low);

  // Extract "like <title>" reference if present
  const refMatch = input.match(SIMILAR_REF_RE);
  const refTitle = refMatch?.[1]?.trim().replace(/[?.!,]+$/, "") || null;

  consumePrompt();

  try {
    // 1) Manga / Manhwa recommendation
    if (wantsManga) {
      let query: string | null = null;
      if (refTitle && refTitle.length >= 2) {
        query = refTitle;
      } else if (/(прокачк|уровен|подземел|манхв)/i.test(low)) {
        query = "Поднятие уровня";
      } else if (/(мрачн|жесток|дарк|темн)/i.test(low)) {
        query = "Берсерк";
      } else if (/(романтик|любов)/i.test(low)) {
        query = "Хоримия";
      }
      const list = await searchManga(query, lang, includeAdult, 1, false);
      const recs = list.slice(0, 4).map(mapMangaToRec);
      if (recs.length > 0) {
        return {
          text: query
            ? `Нашёл вот такую мангу по запросу «${query}». Нажми «Манга» слева, чтобы открыть каталог.`
            : "Держи свежую подборку популярной манги:",
          recs,
          mood: "happy",
          consumedQuota: true,
        };
      }
    }

    // 2) Cartoons recommendation
    if (wantsCartoon) {
      const res = await fetchCinemaCatalog({
        category: "cartoons",
        kind: "all",
        page: 1,
        perPage: 10,
        sort: "popular",
        offlineMode: false,
      });
      const recs: ChibiRecCard[] = res.items.slice(0, 4).map((it) => ({
        kind: "cartoons",
        id: `cartoons:${it.id}`,
        title: it.name,
        subtitle: [it.releaseInfo, it.kind === "series" ? "Мультсериал" : "Мультфильм"].filter(Boolean).join(" · "),
        cover: it.poster,
        score: (it.imdbRating || it.kpRating) ? `★ ${it.imdbRating || it.kpRating}` : null,
      }));
      if (recs.length > 0) {
        return {
          text: "Вот хорошие мультфильмы и мультсериалы на вечер:",
          recs,
          mood: "happy",
          consumedQuota: true,
        };
      }
    }

    // 3) Cinema / series recommendation
    if (wantsCinema) {
      const res = await fetchCinemaCatalog({
        category: "cinema",
        kind: /сериал/i.test(low) ? "series" : /фильм|кино/i.test(low) ? "movie" : "all",
        page: 1,
        perPage: 10,
        sort: "rating",
        offlineMode: false,
      });
      const recs: ChibiRecCard[] = res.items.slice(0, 4).map((it) => ({
        kind: "cinema",
        id: `cinema:${it.id}`,
        title: it.name,
        subtitle: [it.releaseInfo, it.kind === "series" ? "Сериал" : "Фильм"].filter(Boolean).join(" · "),
        cover: it.poster,
        score: (it.imdbRating || it.kpRating) ? `★ ${it.imdbRating || it.kpRating}` : null,
      }));
      if (recs.length > 0) {
        return {
          text: "Подобрал сильное кино и сериалы с высоким рейтингом:",
          recs,
          mood: "happy",
          consumedQuota: true,
        };
      }
    }

    // 4) "Similar to <title>" live anime lookup
    if (refTitle && refTitle.length >= 2) {
      const refRes = await fetchCatalog(
        makeBaseFilter({ search: refTitle, minScore: undefined, sort: "POPULARITY_DESC", perPage: 5, includeAdult })
      );
      const refItem = refRes.items[0];
      if (refItem && refItem.genres.length > 0) {
        // Prefer distinctive story genres over broad Action/Drama/Adventure
        const distinctGenres = refItem.genres.filter(
          (g) => !["Action", "Adventure", "Drama", "Fantasy", "Comedy"].includes(g)
        );
        const primaryGenre = distinctGenres[0] ?? refItem.genres[0];
        const simRes = await fetchCatalog(
          makeBaseFilter({
            genre: primaryGenre,
            sort: "SCORE_DESC",
            minScore: 76,
            perPage: 20,
            includeAdult,
          })
        );
        // Deduplicate sequels/seasons of the same franchise so user sees 4 distinct titles
        const refBase = refItem.title.romaji.toLowerCase().split(/[:\-\s]/).slice(0, 2).join(" ");
        const seenRoots = new Set<string>([refBase]);
        const filtered: typeof simRes.items = [];
        for (const it of simRes.items) {
          if (it.id === refItem.id) continue;
          if (it.format === "SPECIAL" || it.format === "MUSIC") continue;
          const display = pickDisplayTitle(it.title, lang).toLowerCase();
          const root = display.replace(/\s*(tv-?\d+|\d+\s*сезон|\d+|ii+|iii|iv|финал|part.*|season.*)$/i, "").split(":")[0].trim();
          const romajiRoot = it.title.romaji.toLowerCase().split(":")[0].replace(/\s*(2nd|3rd|4th|season|part|\d+|s\d+).*$/i, "").trim();
          const key = romajiRoot || root;
          if (seenRoots.has(key) || seenRoots.has(root)) continue;
          seenRoots.add(key);
          seenRoots.add(root);
          filtered.push(it);
          if (filtered.length >= 4) break;
        }
        if (filtered.length > 0) {
          const refName = pickDisplayTitle(refItem.title, lang);
          return {
            text: `Если зашёл «${refName}», посмотри эти тайтлы в похожем духе:`,
            recs: filtered.map((it) => ({
              kind: "anime",
              id: `anime:${it.id}`,
              animeId: it.id,
              title: pickDisplayTitle(it.title, lang),
              subtitle: [it.seasonYear, it.episodes ? `${it.episodes} сер.` : null].filter(Boolean).join(" · ") || "Аниме",
              cover: it.coverImage,
              score: it.averageScore ? `${it.averageScore}/100` : null,
            })),
            mood: "happy",
            consumedQuota: true,
          };
        }
      }
    }

    // 5) Mood / genre / isekai / short anime recommendation
    const matchedGenre = GENRE_RULES.find((r) => r.re.test(low));
    const isTop = /(топ|лучш|шедевр|классик|10 из 10|годнот)/i.test(low);
    const filter = makeBaseFilter({
      genre: matchedGenre?.genre,
      search: wantsIsekai && !matchedGenre ? "isekai" : "",
      minScore: isTop ? 82 : 74,
      sort: isTop ? "SCORE_DESC" : wantsShort ? "POPULARITY_DESC" : "TRENDING_DESC",
      format: /полнометр|фильм/i.test(low) ? "MOVIE" : undefined,
      perPage: 16,
      includeAdult,
    });
    const res = await fetchCatalog(filter);
    let pool = res.items;
    if (wantsShort) {
      const shortOnes = pool.filter((x) => x.episodes && x.episodes <= 13);
      if (shortOnes.length >= 3) pool = shortOnes;
    }
    const seenRoots = new Set<string>();
    const picked: typeof pool = [];
    for (const it of pool) {
      if (it.format === "SPECIAL" || it.format === "MUSIC") continue;
      const romajiRoot = it.title.romaji.toLowerCase().split(":")[0].replace(/\s*(2nd|3rd|4th|season|part|\d+|s\d+).*$/i, "").trim();
      if (seenRoots.has(romajiRoot)) continue;
      seenRoots.add(romajiRoot);
      picked.push(it);
      if (picked.length >= 4) break;
    }
    if (picked.length > 0) {
      const label = wantsIsekai
        ? "в стиле исекай"
        : matchedGenre
          ? `в жанре «${matchedGenre.label}»`
          : wantsShort
            ? "на один вечер"
            : "из проверенного топа";
      return {
        text: `Подобрал ${label}. Жми на любую карточку, сразу откроется:`,
        recs: picked.map((it) => ({
          kind: "anime",
          id: `anime:${it.id}`,
          animeId: it.id,
          title: pickDisplayTitle(it.title, lang),
          subtitle: [it.seasonYear, it.episodes ? `${it.episodes} сер.` : null].filter(Boolean).join(" · ") || "Аниме",
          cover: it.coverImage,
          score: it.averageScore ? `${it.averageScore}/100` : null,
        })),
        mood: "happy",
        consumedQuota: true,
      };
    }

    return {
      text: "Ничего точного не нашлось. Попробуй написать проще: например «мрачный триллер», «уютное фэнтези» или «как Берсерк».",
      recs: [],
      mood: "idle",
      consumedQuota: true,
    };
  } catch {
    return {
      text: "Каталог сейчас отвечает медленно. Попробуй через пару секунд или выбери жанр слева.",
      recs: [],
      mood: "idle",
      consumedQuota: true,
    };
  }
}
