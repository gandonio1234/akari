export interface AnimeTitle {
  romaji: string;
  native: string | null;
  english: string | null;
  russian: string | null;
}

export interface NextAiringEpisode {
  airingAt: number;
  timeUntilAiring: number;
  episode: number;
}

export interface CharacterSummary {
  id: number;
  name: string;
  nativeName: string | null;
  imageUrl: string | null;
  role: string;
  voiceActor: string | null;
}

export interface AnimeSummary {
  id: number;
  idMal: number | null;
  title: AnimeTitle;
  coverImage: string | null;
  bannerImage: string | null;
  averageScore: number | null;
  starRating: number;
  genres: string[];
  seasonYear: number | null;
  season: string | null;
  status: string | null;
  format: string | null;
  episodes: number | null;
  nextAiringEpisode: NextAiringEpisode | null;
  descriptionShort: string | null;
  isAdult: boolean;
  isEcchi: boolean;
  mainCharacters: CharacterSummary[];
  apiSource: string;
}

export interface GenreChampion {
  genre: string;
  anime: AnimeSummary;
}

export interface HomeShowcase {
  hero: AnimeSummary[];
  topRanked: AnimeSummary[];
  trending: AnimeSummary[];
  airingSoon: AnimeSummary[];
  genreChampions: GenreChampion[];
  fromCache: boolean;
  offlineFallback: boolean;
  refreshedAt: number;
}

export interface AiringScheduleEntry {
  scheduleId: number;
  airingAt: number;
  timeUntilAiring: number;
  episode: number;
  animeId: number;
  idMal: number | null;
  title: AnimeTitle;
  coverImage: string | null;
  averageScore: number | null;
  format: string | null;
  episodes: number | null;
  genres: string[];
}

export interface FrameSearchMatch {
  anilistId: number;
  idMal: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  titleRussian: string | null;
  coverImage: string | null;
  isAdult: boolean;
  episode: number | null;
  fromSec: number;
  toSec: number;
  similarity: number;
  imageUrl: string | null;
  videoUrl: string | null;
  matchedPass: string;
}

export interface SafeGifItem {
  url: string;
  title: string;
  category: string;
  width: number;
  height: number;
}

export interface AniSkipIntervals {
  opening: SkipInterval | null;
  ending: SkipInterval | null;
}

export interface AnimeRelation {
  id: number;
  idMal: number | null;
  relationType: string;
  title: AnimeTitle;
  format: string | null;
  status: string | null;
  seasonYear: number | null;
  episodes: number | null;
  coverImage: string | null;
  averageScore: number | null;
  isAdult: boolean;
  isEcchi: boolean;
}

export interface AnimeDetail {
  id: number;
  idMal: number | null;
  title: AnimeTitle;
  description: string;
  descriptionRussian: string | null;
  coverImage: string | null;
  bannerImage: string | null;
  averageScore: number | null;
  starRating: number;
  genres: string[];
  seasonYear: number | null;
  season: string | null;
  status: string | null;
  format: string | null;
  episodes: number | null;
  duration: number | null;
  nextAiringEpisode: NextAiringEpisode | null;
  studios: string[];
  isAdult: boolean;
  isEcchi: boolean;
  relations: AnimeRelation[];
  franchiseSeasons: AnimeRelation[];
  mainCharacters: CharacterSummary[];
  apiSource: string;
}

export interface CatalogFilter {
  search?: string;
  genre?: string;
  year?: number;
  season?: string;
  status?: string;
  minScore?: number;
  format?: string;
  sort?: string;
  includeAdult: boolean;
  offlineMode: boolean;
  page: number;
  perPage: number;
}

export interface CatalogResponse {
  items: AnimeSummary[];
  currentPage: number;
  hasNextPage: boolean;
  total: number | null;
  fromCache: boolean;
  apiSource: string;
}

export interface SearchSuggestion {
  id: number;
  title: AnimeTitle;
  seasonYear: number | null;
  format: string | null;
  averageScore: number | null;
  coverImage: string | null;
  isAdult: boolean;
  isEcchi: boolean;
}

export interface AnimeLookup {
  anilistId: number;
  malId: number | null;
  titleRomaji: string;
  titleEnglish: string | null;
  titleNative: string | null;
  titleRussian: string | null;
  seasonYear?: number | null;
}

export interface SkipInterval {
  start: number;
  end: number;
}

export type StreamKind = "directVideo" | "embedIframe";

export interface EpisodeSummary {
  number: number;
  title: string | null;
  durationSec: number | null;
  previewUrl: string | null;
  qualities: string[];
  opening: SkipInterval | null;
  ending: SkipInterval | null;
}

export interface VoiceoverInfo {
  id: string;
  providerId: string;
  providerName: string;
  name: string;
  language: string;
  kind: string;
  episodeCount: number;
  episodes: EpisodeSummary[];
  castNote: string | null;
  streamKind: StreamKind;
  downloadable: boolean;
}

export interface SubtitleTrack {
  id: string;
  label: string;
  language: string;
  url: string;
  proxyUrl?: string | null;
  default?: boolean;
}

export interface StreamResult {
  url: string;
  proxyUrl: string | null;
  quality: string;
  mimeType: string;
  headers: Record<string, string>;
  episode: number;
  title: string;
  providerId: string;
  voiceoverName: string;
  streamKind: StreamKind;
  opening: SkipInterval | null;
  ending: SkipInterval | null;
  isLocal: boolean;
  subtitles?: SubtitleTrack[];
  sandboxStrict?: boolean;
}

export type PlayerKind =
  | "webView"
  | "mpvEmbeddedIpc"
  | "mpvExternal"
  | "vlcExternal";

export interface PlayEpisodeRequest {
  anime: AnimeLookup;
  providerId: string;
  voiceoverId: string;
  episode: number;
  preferredQuality?: string;
  player: PlayerKind;
}

export interface PlayerLaunchResult {
  mode: PlayerKind;
  launched: boolean;
  ipcEndpoint: string | null;
  stream: StreamResult;
  message: string;
}

export type MpvCommand =
  | { action: "togglePause" }
  | { action: "seek"; seconds: number }
  | { action: "setVolume"; level: number }
  | { action: "stop" };

export interface CustomSourceConfig {
  id: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  headers: Record<string, string>;
}

export interface WatchProgress {
  anilistId: number;
  titleRomaji: string;
  titleRussian: string | null;
  coverImage: string | null;
  episode: number;
  positionSec: number;
  durationSec: number;
  providerId: string;
  voiceoverId: string;
  voiceoverName: string;
  updatedAt: number;
}

export interface EpisodeProgress {
  anilistId: number;
  episode: number;
  positionSec: number;
  durationSec: number;
  completed: boolean;
  providerId: string;
  voiceoverId: string;
  voiceoverName: string;
  updatedAt: number;
}

export interface DownloadTask {
  id: number;
  anilistId: number;
  animeTitle: string;
  coverImage: string | null;
  providerId: string;
  voiceoverId: string;
  voiceoverName: string;
  episode: number;
  quality: string;
  status: "queued" | "downloading" | "completed" | "failed" | string;
  progressPct: number;
  localPath: string | null;
  fileSizeBytes: number;
  errorMsg: string | null;
  createdAt: number;
}

export interface EnqueueDownloadRequest {
  anime: AnimeLookup;
  coverImage: string | null;
  providerId: string;
  voiceoverId: string;
  voiceoverName: string;
  episode: number;
  preferredQuality?: string;
}

export interface LocalMediaItem {
  path: string;
  fileName: string;
  folderName: string;
  sizeBytes: number;
  proxyUrl: string;
  mimeType: string;
}

export interface WatchQueueItem {
  id: string;
  anime: AnimeLookup;
  coverImage: string | null;
  providerId: string;
  voiceoverId: string;
  voiceoverName: string;
  episode: number;
  quality: string;
}

// --- Manga ---

export interface MangaSummary {
  id: string;
  title: string;
  altTitle: string | null;
  description: string;
  coverUrl: string | null;
  year: number | null;
  status: string | null;
  tags: string[];
  contentRating: string;
  availableLanguages: string[];
}

export interface MangaChapter {
  id: string;
  volume: string | null;
  chapter: string;
  title: string | null;
  language: string;
  pages: number;
  groupName: string | null;
  publishedAt: string | null;
}

export interface MangaDetail {
  summary: MangaSummary;
  authors: string[];
  chapters: MangaChapter[];
}

export interface MangaProgress {
  mangaId: string;
  title: string;
  coverUrl: string | null;
  chapterId: string;
  chapterNumber: string;
  pageIndex: number;
  totalPages: number;
  updatedAt: number;
}

// --- Movies & Live-Action Series ---

export interface CinemaSummary {
  id: string;
  kind: "movie" | "series" | string;
  name: string;
  poster: string | null;
  background: string | null;
  imdbRating: string | null;
  releaseInfo: string | null;
  genres: string[];
  description: string | null;
  originalName?: string | null;
  kpRating?: string | null;
  lastSeason?: number | null;
  country?: string | null;
  source?: string | null;
}

export interface CinemaCatalogFilter {
  kind: "all" | "series" | "movie";
  category?: "cinema" | "cartoons";
  search?: string;
  genre?: string;
  year?: number;
  sort: "popular" | "rating" | "year" | "views";
  page: number;
  perPage: number;
  offlineMode: boolean;
}

export interface CinemaCatalogResponse {
  items: CinemaSummary[];
  currentPage: number;
  hasNextPage: boolean;
  sources: string[];
  fromCache: boolean;
}

export interface CinemaSuggestion {
  id: string;
  kind: string;
  name: string;
  year?: string | null;
  poster?: string | null;
  subtitle?: string | null;
}

export interface CinemaEpisode {
  id: string;
  season: number;
  episode: number;
  title: string;
  overview: string | null;
  thumbnail: string | null;
  released: string | null;
}

export interface CinemaDetail {
  summary: CinemaSummary;
  runtime: string | null;
  cast: string[];
  director: string[];
  trailerYoutubeId: string | null;
  trailerIframeUrl?: string | null;
  country?: string | null;
  ageRating?: string | null;
  seasons: number[];
  episodes: CinemaEpisode[];
}

export interface CinemaStreamOption {
  id: string;
  sourceName: string;
  label: string;
  quality: string;
  url: string;
  proxyUrl: string | null;
  streamKind: StreamKind;
  mimeType: string;
  language?: string;
  kind?: "dub" | "sub" | "orig" | string;
  uhd?: boolean;
  adFree?: boolean;
  sandboxStrict?: boolean;
  subtitles?: SubtitleTrack[];
}

export interface CinemaAddonConfig {
  id: string;
  name: string;
  manifestOrBaseUrl: string;
  enabled: boolean;
}

export interface UpdaterConfig {
  repo: string;
  token: string;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName: string;
  changelog: string;
  publishedAt: string | null;
  assetName: string | null;
  assetUrl: string | null;
  assetSize: number;
  platform: string;
  repo: string;
  htmlUrl: string | null;
}

export interface UpdateProgress {
  state: "idle" | "checking" | "downloading" | "installing" | "ready" | "error" | string;
  progressPct: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string | null;
  downloadedPath: string | null;
}

export interface UpdateDownloadResult {
  path: string;
  platform: string;
  action: "android_install" | "windows_replaced" | "windows_swap" | "linux_replaced" | "saved" | string;
  message: string;
}

export type UserListStatus = "watching" | "planned" | "completed" | "dropped";

export interface UserListItem {
  anilistId: number;
  malId?: number | null;
  titleRomaji: string;
  titleRussian: string | null;
  coverImage: string | null;
  status: UserListStatus;
  favorite: boolean;
  trackEpisodes: boolean;
  lastKnownEpisode: number;
  totalEpisodes: number | null;
  averageScore: number | null;
  updatedAt: number;
}

export interface TrackedEpisodeAlert {
  anilistId: number;
  titleRomaji: string;
  titleRussian: string | null;
  coverImage: string | null;
  latestReleasedEpisode: number;
  lastKnownEpisode: number;
  nextEpisode: number | null;
  nextAiringAt: number | null;
}

export interface ExternalImportResult {
  source: string;
  username: string;
  imported: number;
  totalFound: number;
  items: UserListItem[];
}

export interface DiscordRpcConfig {
  enabled: boolean;
  mode: "auto" | "custom";
  clientId: string;
  activityType: number; // 0 = Playing, 2 = Listening, 3 = Watching
  details: string;
  state: string;
  largeImage: string;
  largeText: string;
  smallImage: string;
  smallText: string;
  showTimer: boolean;
  buttonLabel: string;
  buttonUrl: string;
}

export interface DiscordPresenceInput {
  details: string;
  state?: string | null;
  largeImage?: string | null;
  largeText?: string | null;
  smallImage?: string | null;
  smallText?: string | null;
  activityType?: number | null;
  startTimestamp?: number | null;
  buttonLabel?: string | null;
  buttonUrl?: string | null;
}

export interface DiscordRpcStatus {
  supported: boolean;
  enabled: boolean;
  connected: boolean;
  hasClientId: boolean;
  socketPath: string | null;
  lastError: string | null;
  activeDetails: string | null;
  activeState: string | null;
  lastUpdatedAt: number;
}

export type BuiltInAppIconId =
  | "classic"
  | "kaneki"
  | "gojo"
  | "emerald"
  | "sakura"
  | "obsidian"
  | "frieren"
  | "sukuna"
  | "jinwoo"
  | "makima"
  | "luffy"
  | "zerotwo";

export type AppIconId = BuiltInAppIconId | `custom:${string}`;

export const APP_ICONS: {
  id: BuiltInAppIconId;
  label: string;
  src: string;
  accent: string;
  group: "symbol" | "character";
}[] = [
  { id: "classic", label: "Akari Gold", src: "/icons/icon-classic.svg", accent: "#EEAC48", group: "symbol" },
  { id: "kaneki", label: "Канеки", src: "/icons/icon-kaneki.svg", accent: "#EF4444", group: "symbol" },
  { id: "gojo", label: "Годжо", src: "/icons/icon-gojo.svg", accent: "#60A5FA", group: "symbol" },
  { id: "emerald", label: "Изумруд", src: "/icons/icon-emerald.svg", accent: "#34D399", group: "symbol" },
  { id: "sakura", label: "Сакура", src: "/icons/icon-sakura.svg", accent: "#F472B6", group: "symbol" },
  { id: "obsidian", label: "Обсидиан", src: "/icons/icon-obsidian.svg", accent: "#E2E8F0", group: "symbol" },
  { id: "frieren", label: "Фрирен", src: "/icons/icon-frieren.png", accent: "#93C5FD", group: "character" },
  { id: "sukuna", label: "Сукуна", src: "/icons/icon-sukuna.png", accent: "#F43F5E", group: "character" },
  { id: "jinwoo", label: "Джин-Ву", src: "/icons/icon-jinwoo.png", accent: "#818CF8", group: "character" },
  { id: "makima", label: "Макима", src: "/icons/icon-makima.png", accent: "#FB7185", group: "character" },
  { id: "luffy", label: "Луффи", src: "/icons/icon-luffy.png", accent: "#FBBF24", group: "character" },
  { id: "zerotwo", label: "Zero Two", src: "/icons/icon-zerotwo.png", accent: "#F472B6", group: "character" },
];

export function pickDisplayTitle(
  title: AnimeTitle,
  lang: "ru" | "uk" | "en" | "ja"
): string {
  if ((lang === "ru" || lang === "uk") && title.russian) return title.russian;
  if (lang === "ja" && title.native) return title.native;
  if (lang === "en" && title.english) return title.english;
  return title.romaji;
}

export function pickSubTitle(
  title: AnimeTitle,
  lang: "ru" | "uk" | "en" | "ja"
): string | null {
  const primary = pickDisplayTitle(title, lang);
  if (primary !== title.romaji) return title.romaji;
  return title.native && title.native !== primary ? title.native : null;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export function formatCountdown(airingAtEpoch: number, nowEpochSec: number): string {
  const diff = Math.max(0, airingAtEpoch - nowEpochSec);
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  if (days > 0) return `${days}д ${hours}ч ${mins}м`;
  if (hours > 0) return `${hours}ч ${mins}м`;
  return `${Math.max(1, mins)}м`;
}
