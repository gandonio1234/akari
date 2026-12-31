export type LangCode = "ru" | "uk" | "en" | "ja";

export type ThemeId = "akari" | "lelouch" | "jojo" | "emerald" | "sakura" | "paper";

export interface ThemeMeta {
  id: ThemeId;
  name: string;
  swatch: string;
  bg: string;
}

export const THEMES: ThemeMeta[] = [
  { id: "akari", name: "Akari Gold", swatch: "#EEAC48", bg: "#0B0D13" },
  { id: "lelouch", name: "Lelouch Noir", swatch: "#E24F6E", bg: "#09090D" },
  { id: "jojo", name: "Bizarre Royal", swatch: "#F2B84B", bg: "#0A0915" },
  { id: "emerald", name: "C.C. Emerald", swatch: "#5ED09C", bg: "#090E0D" },
  { id: "sakura", name: "Sakura Dusk", swatch: "#F090AE", bg: "#0F0B12" },
  { id: "paper", name: "Manga Paper", swatch: "#C94C38", bg: "#F4F1EA" },
];

export const LANGUAGES: { code: LangCode; label: string; short: string }[] = [
  { code: "ru", label: "Русский", short: "RU" },
  { code: "uk", label: "Українська", short: "UA" },
  { code: "en", label: "English", short: "EN" },
  { code: "ja", label: "日本語", short: "JA" },
];

type Dict = {
  navHome: string;
  navCatalog: string;
  navManga: string;
  navCinema: string;
  navCartoons: string;
  navTopGenres: string;
  navOffline: string;
  searchPlaceholder: string;
  noSearchMatches: string;
  filters: string;
  reset: string;
  refreshNow: string;
  sort: string;
  format: string;
  status: string;
  year: string;
  season: string;
  minRating: string;
  genre: string;
  any: string;
  adultTitle: string;
  adultDesc: string;
  customSources: string;
  clearCache: string;
  onlineMode: string;
  offlineMode: string;
  heroTopLabel: string;
  watchNow: string;
  continueEp: string;
  details: string;
  continueWatching: string;
  airingSchedule: string;
  nextEpCountdown: string;
  topByGenre: string;
  topGenreBadge: string;
  topRanked: string;
  trendingNow: string;
  openAll: string;
  backToCatalog: string;
  description: string;
  noDescription: string;
  allSeasonsFranchise: string;
  seasonsRelations: string;
  mainCharacters: string;
  currentTitle: string;
  voiceActor: string;
  studios: string;
  episodes: string;
  ongoing: string;
  voiceoversTitle: string;
  studioFilterAll: string;
  studioFilterDub: string;
  studioFilterSub: string;
  searchStudioPlaceholder: string;
  searchingVoiceovers: string;
  quality: string;
  playerBuiltIn: string;
  playerMpvIpc: string;
  playerMpv: string;
  playerVlc: string;
  skipOpening: string;
  skipEnding: string;
  autoSkipOpEd: string;
  resumedAt: string;
  nextEpisodeIn: string;
  cancelAutoNext: string;
  playNext: string;
  addToQueue: string;
  downloadOffline: string;
  watchQueueTitle: string;
  downloadQueueTitle: string;
  localFilesTitle: string;
  localFolderPlaceholder: string;
  scanFolder: string;
  playQueueSequential: string;
  emptyQueue: string;
  emptyDownloads: string;
  emptyLocal: string;
  // Manga
  mangaSearchPlaceholder: string;
  mangaChapters: string;
  mangaRead: string;
  mangaModeVertical: string;
  mangaModeSingle: string;
  mangaModeRtl: string;
  mangaNoChapters: string;
  // Cinema (Movies & Live Series)
  cinemaSeries: string;
  cinemaMovies: string;
  cinemaSearchPlaceholder: string;
  cinemaAddons: string;
  cinemaSeason: string;
  cinemaEpisode: string;
  cinemaServers: string;
  cinemaCast: string;
  prevPage: string;
  nextPage: string;
  page: string;
  noResults: string;
  retry: string;
  streamUnavailable: string;
  epShort: string;
  chShort: string;
  statuses: Record<string, string>;
  seasons: Record<string, string>;
  formats: Record<string, string>;
  relations: Record<string, string>;
  sorts: Record<string, string>;
  genres: Record<string, string>;
};

const RU: Dict = {
  navHome: "Главная",
  navCatalog: "Аниме",
  navManga: "Манга",
  navCinema: "Фильмы и сериалы",
  navCartoons: "Мультфильмы",
  navTopGenres: "Топ-1 жанров",
  navOffline: "Офлайн и очередь",
  searchPlaceholder: "Поиск аниме (ДжоДжо, Фрирен, Code Geass)...",
  noSearchMatches: "Совпадений не найдено",
  filters: "Фильтры",
  reset: "Сбросить",
  refreshNow: "Обновить",
  sort: "Сортировка",
  format: "Формат",
  status: "Статус",
  year: "Год",
  season: "Сезон",
  minRating: "Рейтинг от",
  genre: "Жанр",
  any: "Любой",
  adultTitle: "Взрослый контент (18+)",
  adultDesc: "Открывает Ecchi и 18+ с явной маркировкой. Детские тайтлы исключены всегда.",
  customSources: "Свои источники (JSON)",
  clearCache: "Очистить кэш (24ч)",
  onlineMode: "Онлайн",
  offlineMode: "Офлайн",
  heroTopLabel: "Выбор сообщества",
  watchNow: "Смотреть",
  continueEp: "Продолжить",
  details: "Подробнее",
  continueWatching: "Продолжить просмотр",
  airingSchedule: "Онгоинги · Скоро выйдет",
  nextEpCountdown: "через",
  topByGenre: "Топ-1 по жанрам",
  topGenreBadge: "Топ-1",
  topRanked: "Топ рейтинга",
  trendingNow: "В тренде сейчас",
  openAll: "Все",
  backToCatalog: "Назад",
  description: "Описание",
  noDescription: "Описание пока отсутствует.",
  allSeasonsFranchise: "Все сезоны, OVA и спецвыпуски",
  seasonsRelations: "Связанные тайтлы",
  mainCharacters: "Главные герои",
  currentTitle: "Текущий сезон",
  voiceActor: "Сэйю",
  studios: "Студия",
  episodes: "Серий",
  ongoing: "Онгоинг",
  voiceoversTitle: "Озвучка и серии",
  studioFilterAll: "Все",
  studioFilterDub: "Озвучка",
  studioFilterSub: "Субтитры",
  searchStudioPlaceholder: "Фильтр студий...",
  searchingVoiceovers: "Подбор студий (AniLibria, AnimeVost, AnimeLib)...",
  quality: "Качество",
  playerBuiltIn: "Встроенный",
  playerMpvIpc: "mpv (IPC)",
  playerMpv: "mpv",
  playerVlc: "VLC",
  skipOpening: "Пропустить опенинг",
  skipEnding: "Пропустить эндинг",
  autoSkipOpEd: "Автопропуск OP/ED",
  resumedAt: "Продолжено с",
  nextEpisodeIn: "Следующая серия через",
  cancelAutoNext: "Отмена",
  playNext: "Следующая",
  addToQueue: "В очередь",
  downloadOffline: "Скачать офлайн",
  watchQueueTitle: "Очередь просмотра (по очереди)",
  downloadQueueTitle: "Очередь загрузок (офлайн)",
  localFilesTitle: "Локальная библиотека",
  localFolderPlaceholder: "Доп. папка с видео (например, /home/.../Видео)",
  scanFolder: "Сканировать",
  playQueueSequential: "Смотреть очередь",
  emptyQueue: "Очередь просмотра пуста — добавляйте серии со страницы аниме.",
  emptyDownloads: "Загрузок нет — скачанные серии автоматически открываются без интернета.",
  emptyLocal: "Локальные видеофайлы (.mp4, .mkv, .webm) пока не найдены.",
  mangaSearchPlaceholder: "Поиск манги (Berserk, JoJo, Chainsaw Man, Vagabond)...",
  mangaChapters: "Главы",
  mangaRead: "Читать",
  mangaModeVertical: "Лента",
  mangaModeSingle: "Страницы",
  mangaModeRtl: "Справа налево",
  mangaNoChapters: "Для этой манги пока нет доступных глав на сервере.",
  cinemaSeries: "Сериалы",
  cinemaMovies: "Фильмы",
  cinemaSearchPlaceholder: "Поиск фильмов и сериалов (The Boys, Breaking Bad, Dune)...",
  cinemaAddons: "Stremio-аддоны / озвучки",
  cinemaSeason: "Сезон",
  cinemaEpisode: "Серия",
  cinemaServers: "Плееры и озвучки",
  cinemaCast: "В ролях",
  prevPage: "Назад",
  nextPage: "Далее",
  page: "Страница",
  noResults: "По выбранным фильтрам ничего не найдено",
  retry: "Повторить",
  streamUnavailable: "Поток недоступен",
  epShort: "сер.",
  chShort: "гл.",
  statuses: {
    RELEASING: "Онгоинг",
    FINISHED: "Завершено",
    NOT_YET_RELEASED: "Анонс",
    HIATUS: "Пауза",
    CANCELLED: "Отменено",
  },
  seasons: {
    WINTER: "Зима",
    SPRING: "Весна",
    SUMMER: "Лето",
    FALL: "Осень",
  },
  formats: {
    TV: "TV-сериал",
    MOVIE: "Фильм",
    OVA: "OVA",
    ONA: "ONA",
    SPECIAL: "Спешл",
  },
  relations: {
    CURRENT: "Сейчас",
    PREQUEL: "Предыстория",
    SEQUEL: "Продолжение",
    PARENT: "Основной сюжет",
    SIDE_STORY: "Побочная история",
    ALTERNATIVE: "Альтернатива",
    SPIN_OFF: "Спин-офф",
    SUMMARY: "Краткий пересказ",
    CHARACTER: "Общие герои",
    OTHER: "Связано",
  },
  sorts: {
    POPULARITY_DESC: "По популярности",
    SCORE_DESC: "По рейтингу",
    TRENDING_DESC: "В тренде сейчас",
    START_DATE_DESC: "По дате выхода",
    TITLE_ROMAJI: "По названию (A–Z)",
  },
  genres: {
    Action: "Экшен",
    Adventure: "Приключения",
    Comedy: "Комедия",
    Drama: "Драма",
    Fantasy: "Фэнтези",
    Horror: "Ужасы",
    Mecha: "Меха",
    Music: "Музыка",
    Mystery: "Детектив",
    Psychological: "Психология",
    Romance: "Романтика",
    "Sci-Fi": "Фантастика",
    "Slice of Life": "Повседневность",
    Sports: "Спорт",
    Supernatural: "Сверхъестественное",
    Thriller: "Триллер",
    Ecchi: "Ecchi 16+",
  },
};

const UK: Dict = {
  ...RU,
  navHome: "Головна",
  navCatalog: "Аніме",
  navManga: "Манґа",
  navCinema: "Фільми й серіали",
  navCartoons: "Мультфільми",
  navTopGenres: "Топ-1 жанрів",
  navOffline: "Офлайн і черга",
  filters: "Фільтри",
  reset: "Скинути",
  refreshNow: "Оновити",
  watchNow: "Дивитись",
  continueEp: "Продовжити",
  continueWatching: "Продовжити перегляд",
  airingSchedule: "Онґоїнґи · Скоро вийде",
  allSeasonsFranchise: "Усі сезони, OVA та спешли",
  description: "Опис",
  mainCharacters: "Головні герої",
  voiceoversTitle: "Озвучка та серії",
  cinemaSeries: "Серіали",
  cinemaMovies: "Фільми",
};

const EN: Dict = {
  ...RU,
  navHome: "Home",
  navCatalog: "Anime",
  navManga: "Manga",
  navCinema: "Movies & TV",
  navCartoons: "Cartoons",
  navTopGenres: "#1 by Genre",
  navOffline: "Offline & Queue",
  searchPlaceholder: "Search anime (JoJo, Frieren, Code Geass)...",
  noSearchMatches: "No matches found",
  filters: "Filters",
  reset: "Reset",
  refreshNow: "Refresh",
  sort: "Sort",
  format: "Format",
  status: "Status",
  year: "Year",
  season: "Season",
  minRating: "Min score",
  genre: "Genre",
  any: "Any",
  adultTitle: "Adult content (18+)",
  adultDesc: "Shows Ecchi & 18+ with explicit badges. Children-targeted titles are always excluded.",
  customSources: "Custom sources (JSON)",
  clearCache: "Clear cache (24h)",
  onlineMode: "Online",
  offlineMode: "Offline",
  heroTopLabel: "Community Spotlight",
  watchNow: "Watch",
  continueEp: "Resume",
  details: "Details",
  continueWatching: "Continue Watching",
  airingSchedule: "Airing · Next Episode Countdown",
  nextEpCountdown: "in",
  topByGenre: "#1 by Genre",
  topGenreBadge: "#1",
  topRanked: "Top Rated",
  trendingNow: "Trending Now",
  openAll: "All",
  backToCatalog: "Back",
  description: "Synopsis",
  noDescription: "No synopsis available.",
  allSeasonsFranchise: "All Seasons, OVAs & Specials",
  seasonsRelations: "Related Titles",
  mainCharacters: "Main Characters",
  currentTitle: "Current Season",
  voiceActor: "CV",
  studios: "Studio",
  episodes: "Episodes",
  ongoing: "Airing",
  voiceoversTitle: "Audio & Episodes",
  studioFilterAll: "All",
  studioFilterDub: "Dub",
  studioFilterSub: "Sub",
  searchStudioPlaceholder: "Filter studios...",
  searchingVoiceovers: "Finding voiceover studios...",
  quality: "Quality",
  playerBuiltIn: "Built-in",
  skipOpening: "Skip Opening",
  skipEnding: "Skip Ending",
  autoSkipOpEd: "Auto-skip OP/ED",
  resumedAt: "Resumed from",
  nextEpisodeIn: "Next episode in",
  cancelAutoNext: "Cancel",
  playNext: "Next",
  addToQueue: "Queue",
  downloadOffline: "Save Offline",
  watchQueueTitle: "Sequential Watch Queue",
  downloadQueueTitle: "Offline Download Queue",
  localFilesTitle: "Local Library",
  localFolderPlaceholder: "Extra video folder path",
  scanFolder: "Scan",
  playQueueSequential: "Play Queue",
  emptyQueue: "Watch queue is empty.",
  emptyDownloads: "No offline downloads yet.",
  emptyLocal: "No local video files found.",
  mangaSearchPlaceholder: "Search manga (Berserk, JoJo, Chainsaw Man, Vagabond)...",
  mangaChapters: "Chapters",
  mangaRead: "Read",
  mangaModeVertical: "Long Strip",
  mangaModeSingle: "Single Page",
  mangaModeRtl: "RTL",
  mangaNoChapters: "No readable chapters found on server.",
  cinemaSeries: "TV Series",
  cinemaMovies: "Movies",
  cinemaSearchPlaceholder: "Search movies & shows (The Boys, Breaking Bad, Dune)...",
  cinemaAddons: "Stremio Addons / Dubs",
  cinemaSeason: "Season",
  cinemaEpisode: "Episode",
  cinemaServers: "Players & Sources",
  cinemaCast: "Cast",
  prevPage: "Prev",
  nextPage: "Next",
  page: "Page",
  noResults: "No titles match these filters",
  retry: "Retry",
  streamUnavailable: "Stream unavailable",
  epShort: "ep.",
  chShort: "ch.",
  statuses: {
    RELEASING: "Airing",
    FINISHED: "Finished",
    NOT_YET_RELEASED: "Upcoming",
    HIATUS: "Hiatus",
    CANCELLED: "Cancelled",
  },
  seasons: { WINTER: "Winter", SPRING: "Spring", SUMMER: "Summer", FALL: "Fall" },
  formats: { TV: "TV Series", MOVIE: "Movie", OVA: "OVA", ONA: "ONA", SPECIAL: "Special" },
  relations: {
    CURRENT: "Current",
    PREQUEL: "Prequel",
    SEQUEL: "Sequel",
    PARENT: "Main",
    SIDE_STORY: "Side Story",
    ALTERNATIVE: "Alternative",
    SPIN_OFF: "Spin-Off",
    SUMMARY: "Summary",
    CHARACTER: "Shared Cast",
    OTHER: "Related",
  },
  sorts: {
    POPULARITY_DESC: "Most Popular",
    SCORE_DESC: "Highest Rated",
    TRENDING_DESC: "Trending Now",
    START_DATE_DESC: "Newest First",
    TITLE_ROMAJI: "Title (A–Z)",
  },
  genres: {
    Action: "Action",
    Adventure: "Adventure",
    Comedy: "Comedy",
    Drama: "Drama",
    Fantasy: "Fantasy",
    Horror: "Horror",
    Mecha: "Mecha",
    Music: "Music",
    Mystery: "Mystery",
    Psychological: "Psychological",
    Romance: "Romance",
    "Sci-Fi": "Sci-Fi",
    "Slice of Life": "Slice of Life",
    Sports: "Sports",
    Supernatural: "Supernatural",
    Thriller: "Thriller",
    Ecchi: "Ecchi 16+",
  },
};

const JA: Dict = {
  ...EN,
  navHome: "ホーム",
  navCatalog: "アニメ",
  navManga: "マンガ",
  navCinema: "映画・ドラマ",
  navCartoons: "カートゥーン",
  navTopGenres: "ジャンル1位",
  navOffline: "オフライン",
  watchNow: "再生",
  continueEp: "続きから",
  continueWatching: "視聴を再開",
  airingSchedule: "放送中・次回カウントダウン",
  topByGenre: "ジャンル別1位",
  topRanked: "高評価ランキング",
  trendingNow: "トレンド",
  allSeasonsFranchise: "全シーズン・OVA・特別編",
  description: "あらすじ",
  mainCharacters: "メインキャラクター",
  epShort: "話",
  chShort: "話",
};

export const DICTIONARIES: Record<LangCode, Dict> = { ru: RU, uk: UK, en: EN, ja: JA };
