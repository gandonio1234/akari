/**
 * Akari Web Browser Engine (`webBridge.ts`):
 * - If a Rust `akari-web` Axum server is active (same-origin `/api/health` or user `?api=` / `localStorage`),
 *   forwards RPC commands straight to Rust (`POST /api/rpc/{cmd}`) for 100% desktop parity.
 * - Otherwise (static Firebase Hosting Spark — free forever, 24/7 uptime, zero server required),
 *   runs live CORS APIs directly in the browser + compiled Rust WebAssembly (`akari_core.wasm`)!
 */

import type {
  AiringScheduleEntry,
  AniSkipIntervals as _UnusedAniSkip,
  AnimeDetail,
  AnimeLookup,
  AnimeRelation,
  AnimeSummary,
  CatalogFilter,
  CatalogResponse,
  CharacterSummary,
  CinemaAddonConfig,
  CinemaCatalogFilter,
  CinemaCatalogResponse,
  CinemaDetail,
  CinemaEpisode,
  CinemaStreamOption,
  CinemaSuggestion,
  CinemaSummary,
  CustomSourceConfig,
  EpisodeProgress,
  EpisodeSummary,
  ExternalImportResult,
  FrameSearchMatch,
  GenreChampion,
  HomeShowcase,
  MangaChapter,
  MangaDetail,
  MangaProgress,
  MangaSummary,
  PlayEpisodeRequest,
  PlayerLaunchResult,
  SafeGifItem,
  SearchSuggestion,
  SubtitleTrack,
  UpdateInfo,
  UserListItem,
  VoiceoverInfo,
  WatchProgress,
} from "../types/anime";
import { markWebApiBaseFailed, resolveActiveWebApiBase } from "../utils/runtime";
import {
  classifyTrackWasm,
  compareSemverWasm,
  ensureAkariWasm,
  rewriteCollapsM3u8Wasm,
  srtToVttWasm,
} from "../web/wasmCore";

const ANILIST_URL = "https://graphql.anilist.co";
const ANILIBRIA_V1 = "https://anilibria.top/api/v1";
const SHIKIMORI_API = "https://shikimori.io/api";
const CINEMETA_CATALOGS = "https://cinemeta-catalogs.strem.io/top";
const CINEMETA_BASE = "https://v3-cinemeta.strem.io";
const TVMAZE_BASE = "https://api.tvmaze.com";
const ALLOHA_API = "https://api.apbugall.org";
// Public client fallback for static Firebase Hosting Spark; when akari-web Rust RPC is active,
// requests always go through tryRustRpc on the server side.
// TODO: move token server-side if static mode is retired.
const ALLOHA_TOKEN = "04941a9a3ca3ac16e2b4327347bbc1";
const COLLAPS_API = "https://api.embess.ws";
const OPENSUBTITLES_V3 = "https://opensubtitles-v3.strem.io/subtitles";
const MANGADEX_API = "https://api.mangadex.org";
const TRACE_MOE = "https://api.trace.moe/search";

const LS_PROGRESS = "akari_web_watch_progress_v1";
const LS_EP_PROGRESS = "akari_web_ep_progress_v1";
const LS_LISTS = "akari_web_user_lists_v1";
const LS_MANGA_PROGRESS = "akari_web_manga_progress_v1";
const LS_ADDONS = "akari_web_cinema_addons_v1";
const LS_SOURCES = "akari_web_custom_sources_v1";
const LS_CACHE_PREFIX = "akari_web_cache_";

const WEB_APP_VERSION = "6.1.0";

const FETCH_TIMEOUT_DEFAULT_MS = 12_000;
const FETCH_TIMEOUT_RPC_MS = 6_000;
const FETCH_TIMEOUT_HEAVY_MS = 20_000;
const FETCH_TIMEOUT_SHIKI_MS = 8_000;
const FETCH_TIMEOUT_SUB_MS = 7_000;

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = FETCH_TIMEOUT_DEFAULT_MS
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (init.signal) {
    if (init.signal.aborted) {
      ctrl.abort();
    } else {
      init.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    }
  }
  try {
    return await fetch(input, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Episode-grouped Blob playlist cache so switching tracks/episodes never revokes an active stream
const MAX_CACHED_EPISODE_GROUPS = 6;
const playlistGroupOrder: string[] = [];
const playlistGroups = new Map<string, Map<string, string>>();

function getOrCreatePlaylistBlobUrl(groupKey: string, trackKey: string, manifest: string): string {
  let group = playlistGroups.get(groupKey);
  if (!group) {
    group = new Map<string, string>();
    playlistGroups.set(groupKey, group);
  } else {
    const existing = group.get(trackKey);
    if (existing) {
      // Refresh group recency
      const idx = playlistGroupOrder.indexOf(groupKey);
      if (idx !== -1) playlistGroupOrder.splice(idx, 1);
      playlistGroupOrder.push(groupKey);
      return existing;
    }
  }
  const url = URL.createObjectURL(new Blob([manifest], { type: "application/vnd.apple.mpegurl" }));
  group.set(trackKey, url);
  const idx = playlistGroupOrder.indexOf(groupKey);
  if (idx !== -1) playlistGroupOrder.splice(idx, 1);
  playlistGroupOrder.push(groupKey);

  while (playlistGroupOrder.length > MAX_CACHED_EPISODE_GROUPS) {
    const oldKey = playlistGroupOrder.shift();
    if (!oldKey) break;
    const oldGroup = playlistGroups.get(oldKey);
    if (oldGroup) {
      for (const oldUrl of oldGroup.values()) {
        URL.revokeObjectURL(oldUrl);
      }
      playlistGroups.delete(oldKey);
    }
  }
  return url;
}

// LRU Blob cache for converted WebVTT subtitle tracks (SRT -> WebVTT via Rust WASM)
const MAX_CACHED_VTT_BLOBS = 64;
const vttBlobCache = new Map<string, string>();

function getOrCreateVttBlobUrl(sourceUrl: string, vttText: string): string {
  const existing = vttBlobCache.get(sourceUrl);
  if (existing) {
    vttBlobCache.delete(sourceUrl);
    vttBlobCache.set(sourceUrl, existing);
    return existing;
  }
  const url = URL.createObjectURL(new Blob([vttText], { type: "text/vtt;charset=utf-8" }));
  vttBlobCache.set(sourceUrl, url);
  while (vttBlobCache.size > MAX_CACHED_VTT_BLOBS) {
    const oldestKey = vttBlobCache.keys().next().value;
    if (!oldestKey) break;
    const oldUrl = vttBlobCache.get(oldestKey);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    vttBlobCache.delete(oldestKey);
  }
  return url;
}

async function resolveSubtitleToVtt(sub: SubtitleTrack): Promise<SubtitleTrack> {
  if (sub.proxyUrl) return sub;
  const cached = vttBlobCache.get(sub.url);
  if (cached) return { ...sub, proxyUrl: cached };
  const lowUrl = sub.url.toLowerCase();
  const isVtt = lowUrl.includes(".vtt");
  if (isVtt) return sub;
  try {
    const resp = await fetchWithTimeout(sub.url, {}, FETCH_TIMEOUT_SUB_MS);
    if (!resp.ok) return sub;
    const ct = (resp.headers.get("content-type") || "").toLowerCase();
    const rawText = await resp.text();
    if (!rawText || rawText.length < 10) return sub;
    if (rawText.trimStart().startsWith("WEBVTT") && ct.includes("vtt")) {
      return sub;
    }
    const vtt = srtToVttWasm(rawText);
    if (!vtt.startsWith("WEBVTT")) return sub;
    return { ...sub, proxyUrl: getOrCreateVttBlobUrl(sub.url, vtt) };
  } catch {
    return sub;
  }
}

function toEpochSec(ts: number | undefined | null): number {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return Math.floor(Date.now() / 1000);
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

function upgradeHttps(url: string | null | undefined): string | null {
  if (!url) return null;
  const s = url.trim();
  if (!s) return null;
  if (s.startsWith("//")) return `https:${s}`;
  if (s.startsWith("http://")) return `https://${s.slice("http://".length)}`;
  return s;
}

function normalizeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const s = url.trim();
  if (!s) return null;
  if (s.startsWith("//")) return `https:${s}`;
  if (s.startsWith("http://")) return `https://${s.slice("http://".length)}`;
  if (s.startsWith("https://")) return s;
  return null;
}

function formatRating(val: unknown): string | null {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n.toFixed(1) : null;
}

function splitCsv(val: unknown, limit: number): string[] {
  if (typeof val !== "string") {
    if (Array.isArray(val)) {
      return val.map((x) => String(x).trim()).filter(Boolean).slice(0, limit);
    }
    return [];
  }
  return val.split(",").map((s) => s.trim()).filter(Boolean).slice(0, limit);
}

const TITLE_STOP_WORDS = new Set([
  "the", "of", "to", "in", "on", "at", "by", "for", "and", "or", "an",
  "no", "wa", "ga", "wo", "ni", "de", "na", "he", "ka", "mo", "ya",
  "san", "kun", "chan", "sama", "tv", "season", "ova", "ona",
  "на", "по", "за", "из", "от", "до", "не", "во", "со", "ко", "об",
]);

function tokenizeTitle(s: string): string[] {
  const all = s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const meaningful = all.filter((w) => !TITLE_STOP_WORDS.has(w));
  return meaningful.length > 0 ? meaningful : all;
}

function titleTokenScore(candidate: string, query: string): number {
  const cClean = candidate.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").trim();
  const qClean = query.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").trim();
  if (!cClean || !qClean) return 0;
  if (cClean === qClean) return 1.0;
  const cToks = tokenizeTitle(cClean);
  const qToks = tokenizeTitle(qClean);
  if (cToks.length === 0 || qToks.length === 0) return 0;
  const cSet = new Set(cToks);
  const hits = qToks.filter((t) => cSet.has(t)).length;
  const coverage = hits / qToks.length;
  const precision = hits / Math.max(cToks.length, 1);
  if (hits === qToks.length && cClean.includes(qClean)) {
    return 0.85 + 0.14 * precision;
  }
  if (cClean.includes(qClean) && qClean.length >= 5) {
    return 0.72 + 0.15 * precision;
  }
  return coverage * 0.65 + precision * 0.3;
}

// Memory caches for fast instant back/forward navigation in browser
const anilibriaReleaseCache = new Map<string, AnilibriaRelease | null>();
const anilibriaStreamCache = new Map<string, Map<number, EpisodeSummary>>();
const allohaDetailCache = new Map<string, { ts: number; data: AllohaDetailData | null }>();
const ruTitleCache = new Map<number, string>();

// Kick off Rust WASM initialization immediately on module import
void ensureAkariWasm();

export async function tryRustRpc<T>(cmd: string, args: Record<string, unknown>): Promise<{ ok: true; value: T } | { ok: false }> {
  const base = await resolveActiveWebApiBase();
  if (!base) return { ok: false };
  try {
    const resp = await fetchWithTimeout(
      `${base}/api/rpc/${encodeURIComponent(cmd)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args),
      },
      FETCH_TIMEOUT_RPC_MS
    );
    if (!resp.ok) {
      if (resp.status >= 500) markWebApiBaseFailed(base);
      return { ok: false };
    }
    return { ok: true, value: (await resp.json()) as T };
  } catch {
    markWebApiBaseFailed(base);
    return { ok: false };
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, val: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // ignore quota on tiny devices
  }
}

function cacheGet<T>(key: string, maxAgeMs: number): T | null {
  try {
    const raw = sessionStorage.getItem(LS_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { ts: number; data: T };
    if (Date.now() - parsed.ts < maxAgeMs) return parsed.data;
  } catch {
    // ignore
  }
  return null;
}

function cacheSet(key: string, data: unknown): void {
  try {
    sessionStorage.setItem(LS_CACHE_PREFIX + key, JSON.stringify({ ts: Date.now(), data }));
  } catch {
    // ignore
  }
}

function stripHtml(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

function hasCyrillic(s: string): boolean {
  return /[\u0400-\u04FF]/.test(s);
}

// ============================================================
// AniList GraphQL + Shikimori Russian localization
// ============================================================

const MEDIA_CARD_FIELDS = `
  id
  idMal
  title { romaji english native }
  coverImage { extraLarge large }
  bannerImage
  averageScore
  genres
  seasonYear
  season
  status
  format
  episodes
  isAdult
  description(asHtml: false)
  nextAiringEpisode { airingAt timeUntilAiring episode }
`;

interface RawAniListMedia {
  id: number;
  idMal?: number | null;
  title?: { romaji?: string; english?: string | null; native?: string | null };
  coverImage?: { extraLarge?: string | null; large?: string | null };
  bannerImage?: string | null;
  averageScore?: number | null;
  genres?: string[];
  seasonYear?: number | null;
  season?: string | null;
  status?: string | null;
  format?: string | null;
  episodes?: number | null;
  duration?: number | null;
  isAdult?: boolean;
  description?: string | null;
  nextAiringEpisode?: { airingAt: number; timeUntilAiring: number; episode: number } | null;
  studios?: { nodes?: { name: string }[] };
  relations?: {
    edges?: Array<{
      relationType: string;
      node?: RawAniListMedia;
    }>;
  };
  characters?: {
    edges?: Array<{
      role?: string;
      node?: { id: number; name?: { full?: string; native?: string | null }; image?: { large?: string | null } };
      voiceActors?: Array<{ name?: { full?: string } }>;
    }>;
  };
}

function mapAniListSummary(m: RawAniListMedia): AnimeSummary {
  const genres = m.genres ?? [];
  const score = typeof m.averageScore === "number" ? m.averageScore : null;
  const cachedRu = m.idMal ? ruTitleCache.get(m.idMal) ?? null : null;
  return {
    id: m.id,
    idMal: m.idMal ?? null,
    title: {
      romaji: m.title?.romaji || m.title?.english || "Anime",
      english: m.title?.english ?? null,
      native: m.title?.native ?? null,
      russian: cachedRu,
    },
    coverImage: m.coverImage?.extraLarge || m.coverImage?.large || null,
    bannerImage: m.bannerImage ?? null,
    averageScore: score,
    starRating: score ? Math.round((score / 20) * 2) / 2 : 0,
    genres,
    seasonYear: m.seasonYear ?? null,
    season: m.season ?? null,
    status: m.status ?? null,
    format: m.format ?? null,
    episodes: m.episodes ?? null,
    nextAiringEpisode: m.nextAiringEpisode ?? null,
    descriptionShort: m.description ? stripHtml(m.description).slice(0, 240) : null,
    isAdult: Boolean(m.isAdult),
    isEcchi: genres.some((g) => g.toLowerCase() === "ecchi"),
    mainCharacters: [],
    apiSource: "AniList (Web)",
  };
}

async function queryAniList<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const resp = await fetchWithTimeout(
    ANILIST_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
    },
    FETCH_TIMEOUT_DEFAULT_MS
  );
  if (!resp.ok) throw new Error(`AniList HTTP ${resp.status}`);
  const payload = (await resp.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (!payload.data) throw new Error(payload.errors?.[0]?.message || "Empty AniList response");
  return payload.data;
}

async function fetchShikimoriRuTitlesByMalIds(malIds: number[]): Promise<void> {
  const need = Array.from(
    new Set(malIds.filter((id) => typeof id === "number" && id > 0 && !ruTitleCache.has(id)))
  );
  if (need.length === 0) return;

  const chunks: number[][] = [];
  for (let i = 0; i < need.length && i < 120; i += 40) {
    chunks.push(need.slice(i, i + 40));
  }
  await Promise.allSettled(
    chunks.map(async (chunk) => {
      try {
        const resp = await fetchWithTimeout(
          `${SHIKIMORI_API}/animes?ids=${chunk.join(",")}&limit=${chunk.length}`,
          { headers: { Accept: "application/json" } },
          FETCH_TIMEOUT_SHIKI_MS
        );
        if (!resp.ok) return;
        const list = (await resp.json()) as Array<{ id: number; russian?: string | null }>;
        for (const row of list) {
          if (row.id && row.russian && row.russian.trim()) {
            ruTitleCache.set(row.id, row.russian.trim());
          }
        }
      } catch {
        // Optional localization
      }
    })
  );
}

async function enrichRussianTitles(items: AnimeSummary[]): Promise<AnimeSummary[]> {
  const malIds = items
    .map((x) => x.idMal)
    .filter((id): id is number => typeof id === "number" && id > 0);
  await fetchShikimoriRuTitlesByMalIds(malIds);
  return items.map((it) => {
    if (it.idMal && !it.title.russian && ruTitleCache.has(it.idMal)) {
      return { ...it, title: { ...it.title, russian: ruTitleCache.get(it.idMal) ?? null } };
    }
    return it;
  });
}

async function fetchShikimoriRussianDetail(malId: number): Promise<{ russian?: string; description?: string } | null> {
  try {
    const resp = await fetchWithTimeout(
      `${SHIKIMORI_API}/animes/${malId}`,
      { headers: { Accept: "application/json" } },
      FETCH_TIMEOUT_SHIKI_MS
    );
    if (!resp.ok) return null;
    const d = (await resp.json()) as { russian?: string | null; description?: string | null };
    if (d.russian) ruTitleCache.set(malId, d.russian.trim());
    return {
      russian: d.russian?.trim() || undefined,
      description: d.description ? stripHtml(d.description.replace(/\[[^\]]+\]/g, "")) : undefined,
    };
  } catch {
    return null;
  }
}

export async function webFetchHomeShowcase(
  includeAdult: boolean,
  _offlineMode: boolean,
  forceRefresh = false
): Promise<HomeShowcase> {
  const rpc = await tryRustRpc<HomeShowcase>("get_home_showcase", {
    includeAdult,
    offlineMode: _offlineMode,
    forceRefresh,
  });
  if (rpc.ok) return rpc.value;

  const ck = `home_${includeAdult}`;
  if (!forceRefresh) {
    const hit = cacheGet<HomeShowcase>(ck, 10 * 60_000);
    if (hit) return { ...hit, fromCache: true };
  }

  const adultFilter = includeAdult ? "" : ", isAdult: false";
  const gql = `query {
    trending: Page(page: 1, perPage: 16) { media(type: ANIME, sort: TRENDING_DESC${adultFilter}) { ${MEDIA_CARD_FIELDS} } }
    top: Page(page: 1, perPage: 16) { media(type: ANIME, sort: SCORE_DESC${adultFilter}) { ${MEDIA_CARD_FIELDS} } }
    airing: Page(page: 1, perPage: 16) { media(type: ANIME, status: RELEASING, sort: POPULARITY_DESC${adultFilter}) { ${MEDIA_CARD_FIELDS} } }
    action: Page(page: 1, perPage: 1) { media(type: ANIME, genre: "Action", sort: SCORE_DESC${adultFilter}) { ${MEDIA_CARD_FIELDS} } }
    fantasy: Page(page: 1, perPage: 1) { media(type: ANIME, genre: "Fantasy", sort: SCORE_DESC${adultFilter}) { ${MEDIA_CARD_FIELDS} } }
    drama: Page(page: 1, perPage: 1) { media(type: ANIME, genre: "Drama", sort: SCORE_DESC${adultFilter}) { ${MEDIA_CARD_FIELDS} } }
    scifi: Page(page: 1, perPage: 1) { media(type: ANIME, genre: "Sci-Fi", sort: SCORE_DESC${adultFilter}) { ${MEDIA_CARD_FIELDS} } }
  }`;

  const data = await queryAniList<{
    trending: { media: RawAniListMedia[] };
    top: { media: RawAniListMedia[] };
    airing: { media: RawAniListMedia[] };
    action: { media: RawAniListMedia[] };
    fantasy: { media: RawAniListMedia[] };
    drama: { media: RawAniListMedia[] };
    scifi: { media: RawAniListMedia[] };
  }>(gql);

  const trending = data.trending.media.map(mapAniListSummary);
  const topRanked = data.top.media.map(mapAniListSummary);
  const airingSoon = data.airing.media.map(mapAniListSummary);
  const hero = topRanked.slice(0, 6);

  const championsRaw: Array<[string, RawAniListMedia[]]> = [
    ["Action", data.action.media],
    ["Fantasy", data.fantasy.media],
    ["Drama", data.drama.media],
    ["Sci-Fi", data.scifi.media],
  ];
  const championSummaries = championsRaw
    .filter(([, m]) => m.length > 0)
    .map(([genre, m]) => ({ genre, anime: mapAniListSummary(m[0]) }));

  const all = [...trending, ...topRanked, ...airingSoon, ...championSummaries.map((c) => c.anime)];
  await enrichRussianTitles(all);
  const patch = (arr: AnimeSummary[]) =>
    arr.map((it) => ({
      ...it,
      title: { ...it.title, russian: it.idMal ? ruTitleCache.get(it.idMal) ?? it.title.russian : it.title.russian },
    }));

  const genreChampions: GenreChampion[] = championSummaries.map(({ genre, anime }) => ({
    genre,
    anime: {
      ...anime,
      title: {
        ...anime.title,
        russian: anime.idMal ? ruTitleCache.get(anime.idMal) ?? anime.title.russian : anime.title.russian,
      },
    },
  }));

  const out: HomeShowcase = {
    hero: patch(hero),
    topRanked: patch(topRanked),
    trending: patch(trending),
    airingSoon: patch(airingSoon),
    genreChampions,
    fromCache: false,
    offlineFallback: false,
    refreshedAt: Math.floor(Date.now() / 1000),
  };
  cacheSet(ck, out);
  return out;
}

export async function webFetchCatalog(filter: CatalogFilter): Promise<CatalogResponse> {
  const rpc = await tryRustRpc<CatalogResponse>("get_catalog", { filter });
  if (rpc.ok) return rpc.value;

  const sortMap: Record<string, string> = {
    rating: "SCORE_DESC",
    score: "SCORE_DESC",
    popularity: "POPULARITY_DESC",
    popular: "POPULARITY_DESC",
    trending: "TRENDING_DESC",
    newest: "START_DATE_DESC",
    year: "START_DATE_DESC",
  };
  const sortEnum = sortMap[(filter.sort || "").toLowerCase()] || "POPULARITY_DESC";

  // Resolve Cyrillic query via Shikimori MAL IDs so AniList ranks the whole matching franchise
  // by popularity/score (e.g. "Клинок" -> Kimetsu no Yaiba #1 instead of Queen's Blade).
  const rawSearch = filter.search?.trim() || "";
  let resolvedSearch = rawSearch;
  let resolvedMalIds: number[] = [];
  if (rawSearch && hasCyrillic(rawSearch)) {
    try {
      const sr = await fetchWithTimeout(
        `${SHIKIMORI_API}/animes?search=${encodeURIComponent(rawSearch)}&limit=50`,
        { headers: { Accept: "application/json" } },
        FETCH_TIMEOUT_SHIKI_MS
      );
      if (sr.ok) {
        const list = (await sr.json()) as Array<{ id: number; name: string; russian?: string | null }>;
        if (Array.isArray(list) && list.length > 0) {
          const ids: number[] = [];
          for (const row of list) {
            if (row.id && row.id > 0) {
              ids.push(row.id);
              if (row.russian && row.russian.trim()) ruTitleCache.set(row.id, row.russian.trim());
            }
          }
          resolvedMalIds = Array.from(new Set(ids)).slice(0, 50);
          if (resolvedMalIds.length > 0) {
            resolvedSearch = "";
          } else if (list[0]?.name) {
            resolvedSearch = list[0].name;
          }
        }
      }
    } catch {
      // Fallback to raw search
    }
  }

  const varDefs: string[] = ["$page: Int", "$perPage: Int"];
  const args: string[] = ["type: ANIME", `sort: [${sortEnum}]`];
  const vars: Record<string, unknown> = { page: filter.page || 1, perPage: filter.perPage || 24 };
  if (!filter.includeAdult) args.push("isAdult: false");
  if (resolvedMalIds.length > 0) {
    varDefs.push("$malIds: [Int]");
    args.push("idMal_in: $malIds");
    vars.malIds = resolvedMalIds;
  } else if (resolvedSearch) {
    varDefs.push("$search: String");
    args.push("search: $search");
    vars.search = resolvedSearch;
  }
  if (filter.genre) {
    varDefs.push("$genre: String");
    args.push("genre: $genre");
    vars.genre = filter.genre;
  }
  if (filter.year) {
    varDefs.push("$year: Int");
    args.push("seasonYear: $year");
    vars.year = filter.year;
  }
  if (filter.season) {
    varDefs.push("$season: MediaSeason");
    args.push("season: $season");
    vars.season = filter.season.toUpperCase();
  }
  if (filter.status) {
    varDefs.push("$status: MediaStatus");
    args.push("status: $status");
    vars.status = filter.status.toUpperCase();
  }
  if (filter.format) {
    varDefs.push("$format: MediaFormat");
    args.push("format: $format");
    vars.format = filter.format.toUpperCase();
  }
  if (filter.minScore && filter.minScore > 0) {
    args.push(`averageScore_greater: ${Math.max(0, Math.round(filter.minScore) - 1)}`);
  }

  const gql = `query (${varDefs.join(", ")}) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { currentPage hasNextPage total }
      media(${args.join(", ")}) { ${MEDIA_CARD_FIELDS} }
    }
  }`;

  const data = await queryAniList<{
    Page: {
      pageInfo: { currentPage: number; hasNextPage: boolean; total: number | null };
      media: RawAniListMedia[];
    };
  }>(gql, vars);

  const items = await enrichRussianTitles(data.Page.media.map(mapAniListSummary));
  return {
    items,
    currentPage: data.Page.pageInfo.currentPage,
    hasNextPage: data.Page.pageInfo.hasNextPage,
    total: data.Page.pageInfo.total ?? null,
    fromCache: false,
    apiSource: "AniList (Web)",
  };
}

export async function webFetchSearchSuggestions(
  query: string,
  includeAdult: boolean,
  offlineMode: boolean
): Promise<SearchSuggestion[]> {
  const rpc = await tryRustRpc<SearchSuggestion[]>("search_suggestions", {
    query,
    includeAdult,
    offlineMode,
  });
  if (rpc.ok) return rpc.value;
  if (query.trim().length < 2) return [];
  const res = await webFetchCatalog({
    search: query.trim(),
    includeAdult,
    offlineMode,
    page: 1,
    perPage: 8,
  });
  return res.items.map((it) => ({
    id: it.id,
    title: it.title,
    seasonYear: it.seasonYear,
    format: it.format,
    averageScore: it.averageScore,
    coverImage: it.coverImage,
    isAdult: it.isAdult,
    isEcchi: it.isEcchi,
  }));
}

export async function webFetchAnimeDetail(
  animeId: number,
  includeAdult: boolean,
  offlineMode: boolean
): Promise<AnimeDetail> {
  const rpc = await tryRustRpc<AnimeDetail>("get_anime_detail", {
    animeId,
    includeAdult,
    offlineMode,
  });
  if (rpc.ok) return rpc.value;

  const ck = `anime_detail_${animeId}_${includeAdult}`;
  const cached = cacheGet<AnimeDetail>(ck, 10 * 60_000);
  if (cached) return cached;

  const gql = `query ($id: Int) {
    Media(id: $id, type: ANIME) {
      ${MEDIA_CARD_FIELDS}
      duration
      studios(isMain: true) { nodes { name } }
      relations {
        edges {
          relationType
          node {
            id idMal title { romaji english native }
            format status seasonYear episodes isAdult averageScore
            coverImage { large } genres
          }
        }
      }
      characters(page: 1, perPage: 12, sort: [ROLE, RELEVANCE]) {
        edges {
          role
          node { id name { full native } image { large } }
          voiceActors(language: JAPANESE) { name { full } }
        }
      }
    }
  }`;
  const { Media: m } = await queryAniList<{ Media: RawAniListMedia | null }>(gql, { id: animeId });
  if (!m) throw new Error("Аниме не найдено.");
  const relationMalIds = (m.relations?.edges ?? [])
    .map((e) => e.node?.idMal)
    .filter((id): id is number => typeof id === "number" && id > 0);
  const [shiki] = await Promise.all([
    m.idMal ? fetchShikimoriRussianDetail(m.idMal) : Promise.resolve(null),
    fetchShikimoriRuTitlesByMalIds(relationMalIds),
  ]);
  const score = typeof m.averageScore === "number" ? m.averageScore : null;
  const genres = m.genres ?? [];

  const relations: AnimeRelation[] = (m.relations?.edges ?? [])
    .filter((e) => e.node && e.node.id && (includeAdult || !e.node.isAdult))
    .map((e) => {
      const n = e.node!;
      const ng = n.genres ?? [];
      return {
        id: n.id,
        idMal: n.idMal ?? null,
        relationType: e.relationType,
        title: {
          romaji: n.title?.romaji || "Anime",
          english: n.title?.english ?? null,
          native: n.title?.native ?? null,
          russian: n.idMal ? ruTitleCache.get(n.idMal) ?? null : null,
        },
        format: n.format ?? null,
        status: n.status ?? null,
        seasonYear: n.seasonYear ?? null,
        episodes: n.episodes ?? null,
        coverImage: n.coverImage?.large ?? null,
        averageScore: n.averageScore ?? null,
        isAdult: Boolean(n.isAdult),
        isEcchi: ng.some((g) => g.toLowerCase() === "ecchi"),
      };
    });

  const franchiseSeasons = relations.filter((r) =>
    ["PREQUEL", "SEQUEL", "PARENT", "SIDE_STORY", "ALTERNATIVE"].includes(r.relationType)
  );

  const mainCharacters: CharacterSummary[] = (m.characters?.edges ?? [])
    .filter((e) => e.node)
    .map((e) => ({
      id: e.node!.id,
      name: e.node!.name?.full || "Character",
      nativeName: e.node!.name?.native ?? null,
      imageUrl: e.node!.image?.large ?? null,
      role: e.role || "SUPPORTING",
      voiceActor: e.voiceActors?.[0]?.name?.full ?? null,
    }));

  const detail: AnimeDetail = {
    id: m.id,
    idMal: m.idMal ?? null,
    title: {
      romaji: m.title?.romaji || "Anime",
      english: m.title?.english ?? null,
      native: m.title?.native ?? null,
      russian: shiki?.russian || (m.idMal ? ruTitleCache.get(m.idMal) ?? null : null),
    },
    description: stripHtml(m.description),
    descriptionRussian: shiki?.description ?? null,
    coverImage: m.coverImage?.extraLarge || m.coverImage?.large || null,
    bannerImage: m.bannerImage ?? null,
    averageScore: score,
    starRating: score ? Math.round((score / 20) * 2) / 2 : 0,
    genres,
    seasonYear: m.seasonYear ?? null,
    season: m.season ?? null,
    status: m.status ?? null,
    format: m.format ?? null,
    episodes: m.episodes ?? null,
    duration: m.duration ?? null,
    nextAiringEpisode: m.nextAiringEpisode ?? null,
    studios: (m.studios?.nodes ?? []).map((s) => s.name),
    isAdult: Boolean(m.isAdult),
    isEcchi: genres.some((g) => g.toLowerCase() === "ecchi"),
    relations,
    franchiseSeasons,
    mainCharacters,
    apiSource: "AniList + Shikimori (Web)",
  };
  cacheSet(ck, detail);
  return detail;
}

export async function webFetchSeasonCharacters(
  animeId: number,
  offlineMode: boolean
): Promise<CharacterSummary[]> {
  const rpc = await tryRustRpc<CharacterSummary[]>("get_season_characters", { animeId, offlineMode });
  if (rpc.ok) return rpc.value;
  const d = await webFetchAnimeDetail(animeId, true, offlineMode);
  return d.mainCharacters;
}

export async function webFetchWeeklySchedule(
  includeAdult: boolean,
  offlineMode: boolean,
  forceRefresh = false
): Promise<AiringScheduleEntry[]> {
  const rpc = await tryRustRpc<AiringScheduleEntry[]>("get_weekly_schedule", {
    includeAdult,
    offlineMode,
    forceRefresh,
  });
  if (rpc.ok) return rpc.value;

  const ck = `schedule_${includeAdult}`;
  if (!forceRefresh) {
    const cached = cacheGet<AiringScheduleEntry[]>(ck, 10 * 60_000);
    if (cached) return cached;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const weekSec = nowSec + 7 * 86_400;
  const gql = `query ($page: Int, $start: Int, $end: Int) {
    Page(page: $page, perPage: 50) {
      pageInfo { hasNextPage }
      airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
        id airingAt timeUntilAiring episode
        media { id idMal title { romaji english native } coverImage { large } averageScore format episodes genres isAdult }
      }
    }
  }`;
  type SchedulePageResp = {
    Page: {
      pageInfo?: { hasNextPage?: boolean };
      airingSchedules: Array<{
        id: number;
        airingAt: number;
        timeUntilAiring: number;
        episode: number;
        media: RawAniListMedia;
      }>;
    };
  };
  const page1 = await queryAniList<SchedulePageResp>(gql, { page: 1, start: nowSec - 3600, end: weekSec });
  const rawSchedules = [...page1.Page.airingSchedules];
  if (page1.Page.pageInfo?.hasNextPage) {
    try {
      const page2 = await queryAniList<SchedulePageResp>(gql, { page: 2, start: nowSec - 3600, end: weekSec });
      rawSchedules.push(...page2.Page.airingSchedules);
    } catch {
      // keep page 1
    }
  }

  const filtered = rawSchedules.filter((s) => includeAdult || !s.media.isAdult);
  await fetchShikimoriRuTitlesByMalIds(
    filtered.map((s) => s.media.idMal).filter((id): id is number => typeof id === "number" && id > 0)
  );

  const out: AiringScheduleEntry[] = filtered.map((s) => ({
    scheduleId: s.id,
    airingAt: s.airingAt,
    timeUntilAiring: s.timeUntilAiring,
    episode: s.episode,
    animeId: s.media.id,
    idMal: s.media.idMal ?? null,
    title: {
      romaji: s.media.title?.romaji || "Anime",
      english: s.media.title?.english ?? null,
      native: s.media.title?.native ?? null,
      russian: s.media.idMal ? ruTitleCache.get(s.media.idMal) ?? null : null,
    },
    coverImage: s.media.coverImage?.large ?? null,
    averageScore: s.media.averageScore ?? null,
    format: s.media.format ?? null,
    episodes: s.media.episodes ?? null,
    genres: s.media.genres ?? [],
  }));
  cacheSet(ck, out);
  return out;
}

// ============================================================
// Anime Voiceovers & Playback (AniLibria v1 Direct HLS + Alloha Anime)
// ============================================================

interface AnilibriaEpisode {
  ordinal: number;
  name?: string | null;
  duration?: number | null;
  hls_1080?: string | null;
  hls_720?: string | null;
  hls_480?: string | null;
  opening?: { start?: number | null; stop?: number | null } | null;
  ending?: { start?: number | null; stop?: number | null } | null;
}

interface AnilibriaRelease {
  id: number;
  name?: { main?: string; english?: string };
  year?: number;
  episodes?: AnilibriaEpisode[];
}

async function findAnilibriaRelease(lookup: AnimeLookup): Promise<AnilibriaRelease | null> {
  const key = `${lookup.anilistId}`;
  if (anilibriaReleaseCache.has(key)) return anilibriaReleaseCache.get(key) ?? null;

  const queries = Array.from(
    new Set(
      [lookup.titleRussian, lookup.titleEnglish, lookup.titleRomaji]
        .map((s) => s?.trim() || "")
        .filter((s) => s.length >= 2)
    )
  );

  let best: AnilibriaRelease | null = null;
  let bestScore = 0;
  let hadNetworkError = false;

  for (const q of queries) {
    try {
      const resp = await fetchWithTimeout(
        `${ANILIBRIA_V1}/app/search/releases?query=${encodeURIComponent(q)}`,
        {},
        FETCH_TIMEOUT_DEFAULT_MS
      );
      if (!resp.ok) {
        hadNetworkError = true;
        continue;
      }
      const list = (await resp.json()) as AnilibriaRelease[];
      if (!Array.isArray(list) || list.length === 0) continue;
      for (const r of list) {
        const scoreMain = titleTokenScore(r.name?.main || "", q);
        const scoreEng = titleTokenScore(r.name?.english || "", q);
        const rawScore = Math.max(scoreMain, scoreEng);
        if (rawScore < 0.78) continue;
        // Require a strong year match too so unrelated releases never hijack playback
        if (lookup.seasonYear && r.year && Math.abs(r.year - lookup.seasonYear) > 1) continue;
        const yearBonus = lookup.seasonYear && r.year && r.year === lookup.seasonYear ? 0.08 : 0;
        const score = rawScore + yearBonus;
        if (score > bestScore) {
          bestScore = score;
          best = r;
        }
      }
      if (best && bestScore >= 0.85) break;
    } catch {
      hadNetworkError = true;
    }
  }

  if (best) {
    try {
      const detResp = await fetchWithTimeout(
        `${ANILIBRIA_V1}/anime/releases/${best.id}`,
        {},
        FETCH_TIMEOUT_DEFAULT_MS
      );
      if (detResp.ok) {
        best = (await detResp.json()) as AnilibriaRelease;
      }
    } catch {
      // keep search result
    }
    anilibriaReleaseCache.set(key, best);
    return best;
  }

  // Never poison cache on transient network errors
  if (!hadNetworkError) {
    anilibriaReleaseCache.set(key, null);
  }
  return null;
}

export async function webFetchVoiceovers(
  lookup: AnimeLookup,
  forceRefresh = false
): Promise<VoiceoverInfo[]> {
  const rpc = await tryRustRpc<VoiceoverInfo[]>("get_voiceovers", { lookup, forceRefresh });
  if (rpc.ok) return rpc.value;
  if (forceRefresh) anilibriaReleaseCache.delete(`${lookup.anilistId}`);

  const out: VoiceoverInfo[] = [];
  const rel = await findAnilibriaRelease(lookup);
  if (rel?.episodes && rel.episodes.length > 0) {
    const epMap = new Map<number, EpisodeSummary>();
    const eps: EpisodeSummary[] = [];
    for (const ep of rel.episodes) {
      const quals: string[] = [];
      if (ep.hls_1080) quals.push("1080p");
      if (ep.hls_720) quals.push("720p");
      if (ep.hls_480) quals.push("480p");
      if (quals.length === 0) continue;
      const item: EpisodeSummary = {
        number: ep.ordinal,
        title: ep.name ?? null,
        durationSec: ep.duration ?? null,
        previewUrl: null,
        qualities: quals,
        opening:
          ep.opening && typeof ep.opening.start === "number" && typeof ep.opening.stop === "number"
            ? { start: ep.opening.start, end: ep.opening.stop }
            : null,
        ending:
          ep.ending && typeof ep.ending.start === "number" && typeof ep.ending.stop === "number"
            ? { start: ep.ending.start, end: ep.ending.stop }
            : null,
      };
      epMap.set(ep.ordinal, item);
      eps.push(item);
    }
    eps.sort((a, b) => a.number - b.number);
    anilibriaStreamCache.set(`${rel.id}`, epMap);
    if (eps.length > 0) {
      out.push({
        id: `anilibria:${rel.id}`,
        providerId: "anilibria",
        providerName: "AniLibria",
        name: "AniLibria [RU · Прямой 1080p]",
        language: "RU",
        kind: "dub",
        episodeCount: eps.length,
        episodes: eps,
        castNote: "Прямой поток без рекламы",
        streamKind: "directVideo",
        downloadable: false,
      });
    }
  }

  // Add Alloha Anime voiceovers (works directly via CORS in browser; note: Alloha list=anime
  // covers anime movies reliably, while some TV anime return status:"error" / "not movies").
  try {
    const queries = Array.from(
      new Set(
        [lookup.titleRussian, lookup.titleEnglish, lookup.titleRomaji]
          .map((s) => s?.trim() || "")
          .filter((s) => s.length >= 2)
      )
    );
    let matchedImdbId: string | null = null;
    let bestScore = 0;

    for (const q of queries) {
      try {
        const resp = await fetchWithTimeout(
          `${ALLOHA_API}/?token=${ALLOHA_TOKEN}&list=anime&name=${encodeURIComponent(q)}&page=1`,
          {},
          FETCH_TIMEOUT_HEAVY_MS
        );
        if (!resp.ok) continue;
        const json = (await resp.json()) as {
          status?: string;
          data?: Array<{
            name?: string;
            original_name?: string;
            alternative_name?: string;
            category?: string;
            year?: number;
            id_imdb?: string;
          }>;
        };
        if (json.status === "error" || !Array.isArray(json.data)) continue;
        const hasSeriesMatch = out.some((v) => v.episodeCount > 1);
        for (const it of json.data) {
          if (!it.id_imdb?.startsWith("tt")) continue;
          const catLow = String(it.category || "").toLowerCase();
          if (hasSeriesMatch && catLow.includes("фильм")) continue;
          const yrDiff =
            lookup.seasonYear && it.year ? Math.abs(it.year - lookup.seasonYear) : 0;
          if (yrDiff > 1) continue;
          const s = Math.max(
            titleTokenScore(it.name || "", q),
            titleTokenScore(it.original_name || "", q),
            titleTokenScore(it.alternative_name || "", q)
          );
          if (s >= 0.78 && s > bestScore) {
            bestScore = s;
            matchedImdbId = it.id_imdb;
          }
        }
        if (matchedImdbId) break;
      } catch {
        // try next query
      }
    }

    if (matchedImdbId) {
      const det = await fetchAllohaDetail(matchedImdbId);
      if (det) {
        const trs = det.translation_iframe ?? {};
        const maxEp = countAllohaEpisodes(det);
        const hasSeriesMatch = out.some((v) => v.episodeCount > 1);
        if (!hasSeriesMatch || maxEp > 1) {
          const epsList: EpisodeSummary[] = Array.from({ length: Math.max(1, maxEp) }, (_, i) => ({
            number: i + 1,
            title: null,
            durationSec: null,
            previewUrl: null,
            qualities: ["1080p"],
            opening: null,
            ending: null,
          }));
          for (const [trId, tr] of Object.entries(trs)) {
            if (!normalizeHttpUrl(tr.iframe)) continue;
            const rawName = tr.name || `Озвучка #${trId}`;
            const cls = classifyTrackWasm(rawName);
            out.push({
              id: `alloha_anime:${matchedImdbId}:${trId}`,
              providerId: "alloha_anime",
              providerName: `Alloha ${cls.tag}`,
              name: `${rawName} ${cls.tag}`,
              language: cls.language,
              kind: cls.kind,
              episodeCount: epsList.length,
              episodes: epsList,
              castNote: tr.uhd ? "4K UHD" : null,
              streamKind: "embedIframe",
              downloadable: false,
            });
          }
        }
      }
    }
  } catch {
    // Optional fallback
  }

  return out;
}

export async function webLaunchEpisodePlayer(
  request: PlayEpisodeRequest
): Promise<PlayerLaunchResult> {
  const rpc = await tryRustRpc<PlayerLaunchResult>("play_episode", { request });
  if (rpc.ok) return rpc.value;

  if (request.providerId === "anilibria") {
    const rel = await findAnilibriaRelease(request.anime);
    const ep = rel?.episodes?.find((e) => e.ordinal === request.episode);
    if (!ep) throw new Error("Серия не найдена в AniLibria. Выберите другую озвучку.");
    const pref = (request.preferredQuality || "1080p").toLowerCase();
    const picks: Array<[string, string | null | undefined]> =
      pref === "480p"
        ? [["480p", ep.hls_480], ["720p", ep.hls_720], ["1080p", ep.hls_1080]]
        : pref === "720p"
          ? [["720p", ep.hls_720], ["1080p", ep.hls_1080], ["480p", ep.hls_480]]
          : [["1080p", ep.hls_1080], ["720p", ep.hls_720], ["480p", ep.hls_480]];
    const chosen = picks.find(([, u]) => Boolean(u));
    if (!chosen || !chosen[1]) throw new Error("Поток недоступен.");
    return {
      mode: "webView",
      launched: true,
      ipcEndpoint: null,
      message: "ok",
      stream: {
        url: chosen[1],
        proxyUrl: null,
        quality: chosen[0],
        mimeType: "application/x-mpegURL",
        headers: {},
        episode: request.episode,
        title: `${request.anime.titleRussian || request.anime.titleRomaji} — Серия ${request.episode}`,
        providerId: "anilibria",
        voiceoverName: "AniLibria",
        streamKind: "directVideo",
        opening:
          ep.opening && typeof ep.opening.start === "number" && typeof ep.opening.stop === "number"
            ? { start: ep.opening.start, end: ep.opening.stop }
            : null,
        ending:
          ep.ending && typeof ep.ending.start === "number" && typeof ep.ending.stop === "number"
            ? { start: ep.ending.start, end: ep.ending.stop }
            : null,
        isLocal: false,
        subtitles: [],
        sandboxStrict: false,
      },
    };
  }

  if (request.providerId === "alloha_anime") {
    const [, imdbId, trId] = request.voiceoverId.split(":");
    const det = await fetchAllohaDetail(imdbId);
    const primarySeason = getAllohaPrimarySeasonKey(det);
    const epTr = det?.seasons?.[primarySeason]?.episodes?.[String(request.episode)]?.translation?.[trId];
    const topTr = det?.translation_iframe?.[trId];
    const epIframe = normalizeHttpUrl(epTr?.iframe || topTr?.iframe);
    if (!epIframe) throw new Error("Не удалось получить ссылку на серию Alloha.");
    const finalUrl = epIframe.includes("episode=")
      ? epIframe
      : `${epIframe}${epIframe.includes("?") ? "&" : "?"}season=${primarySeason}&episode=${request.episode}`;
    const resolvedName = topTr?.name || epTr?.translation || `Озвучка #${trId}`;
    return {
      mode: "webView",
      launched: true,
      ipcEndpoint: null,
      message: "ok",
      stream: {
        url: finalUrl,
        proxyUrl: null,
        quality: "1080p",
        mimeType: "text/html",
        headers: {},
        episode: request.episode,
        title: `${request.anime.titleRussian || request.anime.titleRomaji} — Серия ${request.episode}`,
        providerId: "alloha_anime",
        voiceoverName: resolvedName,
        streamKind: "embedIframe",
        opening: null,
        ending: null,
        isLocal: false,
        subtitles: [],
        sandboxStrict: false,
      },
    };
  }

  throw new Error("Эта озвучка требует десктопного лаунчера или подключённого Rust-сервера akari-web.");
}

// ============================================================
// Manga (MangaDex direct browser API)
// ============================================================

async function searchMangaFallback(
  query: string | null,
  lang: string,
  page: number
): Promise<MangaSummary[]> {
  // 1) Try Shikimori (CORS *, Russian titles)
  try {
    const q = query?.trim() ? `&search=${encodeURIComponent(query.trim())}` : "&order=popularity";
    const sr = await fetchWithTimeout(
      `${SHIKIMORI_API}/mangas?limit=24&page=${Math.max(1, page)}${q}`,
      { headers: { Accept: "application/json" } },
      FETCH_TIMEOUT_SHIKI_MS
    );
    if (sr.ok) {
      const items = (await sr.json()) as Array<{
        id: number;
        name: string;
        russian?: string;
        image?: { original?: string; preview?: string };
        aired_on?: string | null;
        status?: string | null;
        score?: string;
        kind?: string;
      }>;
      if (items.length > 0) {
        return items.map((m) => {
          const rawImg = m.image?.original || m.image?.preview || "";
          const coverUrl = rawImg
            ? upgradeHttps(rawImg.startsWith("http") ? rawImg : `https://shikimori.io${rawImg}`)
            : null;
          const year = m.aired_on ? Number(m.aired_on.slice(0, 4)) || null : null;
          return {
            id: `shiki-manga:${m.id}`,
            title: (lang === "ru" && m.russian) || m.name,
            altTitle: m.name !== m.russian ? m.name : null,
            description: m.score && m.score !== "0.0" ? `Оценка Shikimori: ${m.score} · ${m.kind || "manga"}` : "",
            coverUrl,
            year,
            status: m.status ?? null,
            tags: m.kind ? [m.kind] : [],
            contentRating: "safe",
            availableLanguages: ["ru", "en"],
          };
        });
      }
    }
  } catch {
    // Fall through to AniList GraphQL
  }

  // 2) AniList GraphQL Manga fallback (CORS *)
  const searchArg = query?.trim() ? ", search: $search" : "";
  const varDef = query?.trim() ? ", $search: String" : "";
  const gql = `query($page: Int${varDef}) {
    Page(page: $page, perPage: 24) {
      media(type: MANGA, sort: POPULARITY_DESC${searchArg}) {
        id title { romaji english native } description(asHtml: false)
        coverImage { large extraLarge } startDate { year } status genres
      }
    }
  }`;
  const resp = await fetchWithTimeout(
    ANILIST_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: gql,
        variables: query?.trim() ? { page: Math.max(1, page), search: query.trim() } : { page: Math.max(1, page) },
      }),
    },
    FETCH_TIMEOUT_DEFAULT_MS
  );
  if (!resp.ok) throw new Error(`Manga catalog HTTP ${resp.status}`);
  const j = (await resp.json()) as {
    data?: {
      Page?: {
        media?: Array<{
          id: number;
          title?: { romaji?: string; english?: string; native?: string };
          description?: string | null;
          coverImage?: { extraLarge?: string; large?: string };
          startDate?: { year?: number | null };
          status?: string | null;
          genres?: string[];
        }>;
      };
    };
  };
  return (j.data?.Page?.media ?? []).map((m) => ({
    id: `al-manga:${m.id}`,
    title: m.title?.english || m.title?.romaji || m.title?.native || "Manga",
    altTitle: m.title?.romaji || null,
    description: stripHtml(m.description || ""),
    coverUrl: upgradeHttps(m.coverImage?.extraLarge || m.coverImage?.large || null),
    year: m.startDate?.year ?? null,
    status: m.status ?? null,
    tags: (m.genres ?? []).slice(0, 6),
    contentRating: "safe",
    availableLanguages: ["en"],
  }));
}

export async function webSearchManga(
  query: string | null,
  lang: string,
  includeAdult: boolean,
  page: number,
  offlineMode: boolean
): Promise<MangaSummary[]> {
  const rpc = await tryRustRpc<MangaSummary[]>("search_manga", {
    query,
    lang,
    includeAdult,
    page,
    offlineMode,
  });
  if (rpc.ok) return rpc.value;

  // MangaDex blocks direct browser Origin requests with a bot-challenge HTTP 403.
  // Use Shikimori RU + AniList GraphQL directly in static browser mode to avoid 403 console errors.
  return await searchMangaFallback(query, lang, page);
}

export async function webFetchMangaDetail(
  mangaId: string,
  lang: string,
  includeAdult: boolean,
  offlineMode: boolean
): Promise<MangaDetail> {
  const rpc = await tryRustRpc<MangaDetail>("get_manga_detail", {
    mangaId,
    lang,
    includeAdult,
    offlineMode,
  });
  if (rpc.ok) return rpc.value;

  if (mangaId.startsWith("shiki-manga:")) {
    const id = mangaId.slice("shiki-manga:".length);
    const resp = await fetchWithTimeout(
      `${SHIKIMORI_API}/mangas/${encodeURIComponent(id)}`,
      { headers: { Accept: "application/json" } },
      FETCH_TIMEOUT_SHIKI_MS
    );
    if (!resp.ok) throw new Error(`Shikimori Manga HTTP ${resp.status}`);
    const m = (await resp.json()) as {
      id: number;
      name: string;
      russian?: string;
      description?: string;
      image?: { original?: string };
      aired_on?: string | null;
      status?: string | null;
      genres?: Array<{ russian?: string; name?: string }>;
    };
    const rawImg = m.image?.original || "";
    const coverUrl = rawImg
      ? upgradeHttps(rawImg.startsWith("http") ? rawImg : `https://shikimori.io${rawImg}`)
      : null;
    return {
      summary: {
        id: mangaId,
        title: (lang === "ru" && m.russian) || m.name,
        altTitle: m.name !== m.russian ? m.name : null,
        description: stripHtml((m.description || "").replace(/\[[^\]]+\]/g, "")),
        coverUrl,
        year: m.aired_on ? Number(m.aired_on.slice(0, 4)) || null : null,
        status: m.status ?? null,
        tags: (m.genres ?? []).map((g) => (lang === "ru" ? g.russian || g.name || "" : g.name || "")).filter(Boolean).slice(0, 8),
        contentRating: "safe",
        availableLanguages: ["ru", "en"],
      },
      authors: [],
      chapters: [],
    };
  }

  if (mangaId.startsWith("al-manga:")) {
    const id = Number(mangaId.slice("al-manga:".length));
    const resp = await fetchWithTimeout(
      ANILIST_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: `query($id: Int) { Media(id: $id, type: MANGA) { id title { romaji english native } description(asHtml: false) coverImage { extraLarge large } startDate { year } status genres } }`,
          variables: { id },
        }),
      },
      FETCH_TIMEOUT_DEFAULT_MS
    );
    if (!resp.ok) throw new Error(`AniList Manga HTTP ${resp.status}`);
    const j = (await resp.json()) as {
      data?: {
        Media?: {
          title?: { romaji?: string; english?: string; native?: string };
          description?: string;
          coverImage?: { extraLarge?: string; large?: string };
          startDate?: { year?: number | null };
          status?: string | null;
          genres?: string[];
        };
      };
    };
    const m = j.data?.Media;
    if (!m) throw new Error("Манга не найдена");
    return {
      summary: {
        id: mangaId,
        title: m.title?.english || m.title?.romaji || m.title?.native || "Manga",
        altTitle: m.title?.romaji || null,
        description: stripHtml(m.description || ""),
        coverUrl: upgradeHttps(m.coverImage?.extraLarge || m.coverImage?.large || null),
        year: m.startDate?.year ?? null,
        status: m.status ?? null,
        tags: (m.genres ?? []).slice(0, 8),
        contentRating: "safe",
        availableLanguages: ["en"],
      },
      authors: [],
      chapters: [],
    };
  }

  // Raw MangaDex UUID only works when akari-web Rust server is connected
  const [mResp, cResp] = await Promise.all([
    fetchWithTimeout(
      `${MANGADEX_API}/manga/${encodeURIComponent(mangaId)}?includes[]=cover_art&includes[]=author`,
      {},
      FETCH_TIMEOUT_DEFAULT_MS
    ),
    fetchWithTimeout(
      `${MANGADEX_API}/manga/${encodeURIComponent(mangaId)}/feed?limit=300&order[chapter]=asc&translatedLanguage[]=ru&translatedLanguage[]=uk&translatedLanguage[]=en&includes[]=scanlation_group`,
      {},
      FETCH_TIMEOUT_DEFAULT_MS
    ),
  ]);
  if (!mResp.ok) {
    if (mResp.status === 403) {
      throw new Error("Чтение глав MangaDex в браузере ограничено защитой MangaDex — откройте мангу в лаунчере Akari.");
    }
    throw new Error(`MangaDex HTTP ${mResp.status}`);
  }
  const mJson = (await mResp.json()) as {
    data: {
      id: string;
      attributes?: {
        title?: Record<string, string>;
        altTitles?: Array<Record<string, string>>;
        description?: Record<string, string>;
        year?: number | null;
        status?: string | null;
        contentRating?: string;
        availableTranslatedLanguages?: string[];
        tags?: Array<{ attributes?: { name?: Record<string, string> } }>;
      };
      relationships?: Array<{ type: string; attributes?: { fileName?: string; name?: string } }>;
    };
  };
  const m = mJson.data;
  const a = m.attributes ?? {};
  const coverFile = (m.relationships ?? []).find((r) => r.type === "cover_art")?.attributes?.fileName;
  const authors = (m.relationships ?? [])
    .filter((r) => r.type === "author" && r.attributes?.name)
    .map((r) => r.attributes!.name!);

  const chapters: MangaChapter[] = [];
  if (cResp.ok) {
    const cJson = (await cResp.json()) as {
      data?: Array<{
        id: string;
        attributes?: {
          volume?: string | null;
          chapter?: string | null;
          title?: string | null;
          translatedLanguage?: string;
          pages?: number;
          publishAt?: string | null;
        };
        relationships?: Array<{ type: string; attributes?: { name?: string } }>;
      }>;
    };
    for (const ch of cJson.data ?? []) {
      const ca = ch.attributes ?? {};
      if (!ca.pages || ca.pages <= 0) continue;
      chapters.push({
        id: ch.id,
        volume: ca.volume ?? null,
        chapter: ca.chapter || "0",
        title: ca.title ?? null,
        language: ca.translatedLanguage || "en",
        pages: ca.pages,
        groupName:
          (ch.relationships ?? []).find((r) => r.type === "scanlation_group")?.attributes?.name ?? null,
        publishedAt: ca.publishAt ?? null,
      });
    }
  }

  return {
    summary: {
      id: m.id,
      title: a.title?.ru || a.title?.en || Object.values(a.title ?? {})[0] || "Manga",
      altTitle: (a.altTitles ?? []).find((t) => t.ru || t.en)?.ru ?? null,
      description: stripHtml(a.description?.ru || a.description?.en || ""),
      coverUrl: coverFile ? `https://uploads.mangadex.org/covers/${m.id}/${coverFile}.512.jpg` : null,
      year: a.year ?? null,
      status: a.status ?? null,
      tags: (a.tags ?? []).map((t) => t.attributes?.name?.en || "").filter(Boolean).slice(0, 8),
      contentRating: a.contentRating || "safe",
      availableLanguages: a.availableTranslatedLanguages ?? [],
    },
    authors,
    chapters,
  };
}

export async function webFetchMangaChapterPages(chapterId: string): Promise<string[]> {
  const rpc = await tryRustRpc<string[]>("get_manga_chapter_pages", { chapterId });
  if (rpc.ok) return rpc.value;

  const resp = await fetchWithTimeout(
    `${MANGADEX_API}/at-home/server/${encodeURIComponent(chapterId)}`,
    {},
    FETCH_TIMEOUT_DEFAULT_MS
  );
  if (!resp.ok) throw new Error(`MangaDex pages HTTP ${resp.status}`);
  const data = (await resp.json()) as {
    baseUrl: string;
    chapter: { hash: string; data: string[]; dataSaver?: string[] };
  };
  return (data.chapter.data ?? []).map((f) => `${data.baseUrl}/data/${data.chapter.hash}/${f}`);
}

// ============================================================
// Movies, Series & Cartoons (Cinemeta + TVMaze + Alloha + Collaps WASM HLS + OpenSubtitles)
// ============================================================

interface AllohaDetailData {
  name?: string;
  original_name?: string;
  year?: number;
  id_tmdb?: number;
  poster?: string;
  description?: string;
  genre?: string;
  actors?: string;
  directors?: string;
  country?: string;
  time?: string;
  iframe_trailer?: string;
  last_season?: number;
  rating_kp?: number;
  rating_imdb?: number;
  translation_iframe?: Record<string, { name?: string; iframe?: string; quality?: string; uhd?: boolean; adv?: boolean }>;
  seasons?: Record<
    string,
    { episodes?: Record<string, { translation?: Record<string, { translation?: string; iframe?: string; quality?: string; uhd?: boolean; adv?: boolean }> }> }
  >;
}

function getAllohaPrimarySeasonKey(det: AllohaDetailData | null | undefined): string {
  if (!det?.seasons) return "1";
  if (det.seasons["1"]?.episodes) return "1";
  const keys = Object.keys(det.seasons)
    .map((k) => Number(k))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  return keys.length > 0 ? String(keys[0]) : "1";
}

function countAllohaEpisodes(det: AllohaDetailData): number {
  const sKey = getAllohaPrimarySeasonKey(det);
  const sObj = det.seasons?.[sKey]?.episodes;
  return sObj ? Object.keys(sObj).length : 1;
}

async function fetchAllohaDetail(imdbId: string): Promise<AllohaDetailData | null> {
  const cached = allohaDetailCache.get(imdbId);
  if (cached && Date.now() - cached.ts < 10 * 60_000) return cached.data;
  try {
    const resp = await fetchWithTimeout(
      `${ALLOHA_API}/?token=${ALLOHA_TOKEN}&imdb=${encodeURIComponent(imdbId)}`,
      {},
      FETCH_TIMEOUT_HEAVY_MS
    );
    if (!resp.ok) return null;
    const j = (await resp.json()) as { status?: string; data?: AllohaDetailData | null };
    if (j.status === "error") return null;
    allohaDetailCache.set(imdbId, { ts: Date.now(), data: j.data ?? null });
    return j.data ?? null;
  } catch {
    return null;
  }
}

type RawAllohaListItem = {
  id_imdb?: string;
  name: string;
  original_name?: string;
  category?: string;
  genre?: string | string[];
  year?: number | string;
  poster?: string;
  rating_imdb?: number | string;
  rating_kp?: number | string;
  description?: string;
  last_season?: number;
};

type RawCinemetaMeta = {
  id: string;
  name: string;
  poster?: string;
  background?: string;
  imdbRating?: string;
  releaseInfo?: string;
  year?: string;
  genres?: string[];
  description?: string;
};

function isAnimatedAllohaItem(item: RawAllohaListItem): boolean {
  const catLow = String(item.category || "").toLowerCase();
  const gLow = splitCsv(item.genre, 12).join(" ").toLowerCase();
  return (
    catLow.includes("мульт") ||
    gLow.includes("мульт") ||
    gLow.includes("анимац") ||
    gLow.includes("animation")
  );
}

export async function webFetchCinemaCatalog(filter: CinemaCatalogFilter): Promise<CinemaCatalogResponse> {
  const rpc = await tryRustRpc<CinemaCatalogResponse>("get_cinema_catalog", { filter });
  if (rpc.ok) return rpc.value;

  const isCartoons = filter.category === "cartoons";
  const q = (filter.search || "").trim();
  const page = Math.max(1, filter.page || 1);
  const skip = (page - 1) * 50;
  const byId = new Map<string, CinemaSummary>();
  const sources: string[] = [];
  let hasNextPage = false;

  const mergeItem = (it: CinemaSummary, preferIncomingName = false) => {
    const prev = byId.get(it.id);
    if (!prev) {
      byId.set(it.id, it);
      return;
    }
    if (preferIncomingName && hasCyrillic(it.name) && !hasCyrillic(prev.name)) {
      prev.originalName = prev.originalName || prev.name;
      prev.name = it.name;
    }
    if (!prev.poster && it.poster) prev.poster = it.poster;
    if (!prev.background && it.background) prev.background = it.background;
    if (!prev.imdbRating && it.imdbRating) prev.imdbRating = it.imdbRating;
    if (!prev.kpRating && it.kpRating) prev.kpRating = it.kpRating;
    if (!prev.releaseInfo && it.releaseInfo) prev.releaseInfo = it.releaseInfo;
    if (!prev.originalName && it.originalName) prev.originalName = it.originalName;
    if ((!prev.genres || prev.genres.length === 0) && it.genres?.length) prev.genres = it.genres;
    if (!prev.description && it.description) prev.description = it.description;
  };

  const pushAllohaList = (list: RawAllohaListItem[]) => {
    for (const item of list) {
      if (!item.id_imdb?.startsWith("tt")) continue;
      if (isCartoons && !isAnimatedAllohaItem(item)) continue;
      const catLow = String(item.category || "").toLowerCase();
      const k = catLow.includes("сериал") || (Number(item.last_season) || 0) > 0 ? "series" : "movie";
      if (filter.kind !== "all" && k !== filter.kind) continue;
      const genres = splitCsv(item.genre, 4);
      if (isCartoons && filter.genre) {
        const gLow = genres.join(" ").toLowerCase();
        const want = filter.genre.toLowerCase();
        if (!gLow.includes(want)) {
          // Don't drop Alloha Russian-genre items blindly on English genre filter unless we know it differs
          const ruMap: Record<string, string> = {
            adventure: "приключ",
            comedy: "комед",
            fantasy: "фэнтез",
            family: "семейн",
            "sci-fi": "фантаст",
            action: "боевик",
            drama: "драм",
            mystery: "детект",
          };
          if (!ruMap[want] || !gLow.includes(ruMap[want])) continue;
        }
      }
      mergeItem(
        {
          id: item.id_imdb,
          kind: k,
          name: item.name,
          originalName: item.original_name ?? null,
          poster: upgradeHttps(item.poster) || `https://images.metahub.space/poster/medium/${item.id_imdb}/img`,
          background: null,
          imdbRating: formatRating(item.rating_imdb),
          kpRating: formatRating(item.rating_kp),
          releaseInfo: item.year ? String(item.year) : null,
          genres,
          description: item.description ? stripHtml(item.description) : null,
          source: "Alloha",
        },
        true
      );
    }
  };

  if (q) {
    const [alRes, cmM, cmS] = await Promise.allSettled([
      fetchWithTimeout(
        `${ALLOHA_API}/?token=${ALLOHA_TOKEN}&list&name=${encodeURIComponent(q)}&page=${page}`,
        {},
        FETCH_TIMEOUT_HEAVY_MS
      ).then((r) => (r.ok ? r.json() : null)),
      filter.kind !== "series"
        ? fetchWithTimeout(
            `${CINEMETA_BASE}/catalog/movie/top/search=${encodeURIComponent(q)}.json`,
            {},
            FETCH_TIMEOUT_DEFAULT_MS
          ).then((r) => (r.ok ? r.json() : null))
        : Promise.resolve(null),
      filter.kind !== "movie"
        ? fetchWithTimeout(
            `${CINEMETA_BASE}/catalog/series/top/search=${encodeURIComponent(q)}.json`,
            {},
            FETCH_TIMEOUT_DEFAULT_MS
          ).then((r) => (r.ok ? r.json() : null))
        : Promise.resolve(null),
    ]);

    let hasAllohaExactMatch = false;
    if (alRes.status === "fulfilled" && alRes.value?.status !== "error" && Array.isArray(alRes.value?.data)) {
      const alData = alRes.value.data as RawAllohaListItem[];
      pushAllohaList(alData);
      if (byId.size > 0) {
        sources.push("Alloha RU");
        hasNextPage = Boolean(alRes.value.next_page);
        hasAllohaExactMatch = Array.from(byId.values()).some(
          (it) =>
            titleTokenScore(it.name, q) >= 0.85 ||
            titleTokenScore(it.originalName || "", q) >= 0.85
        );
      }
    }

    const cmCandidates: Array<{ m: RawCinemetaMeta; kind: "movie" | "series" }> = [];
    const collectCm = (val: { metas?: RawCinemetaMeta[] } | null, kind: "movie" | "series") => {
      for (const m of val?.metas ?? []) {
        if (!m.id?.startsWith("tt")) continue;
        cmCandidates.push({ m, kind });
      }
    };
    if (cmM.status === "fulfilled") collectCm(cmM.value, "movie");
    if (cmS.status === "fulfilled") collectCm(cmS.value, "series");

    if (isCartoons) {
      // Cinemeta search omits genres, so merge metadata only for IDs already verified animated,
      // and only probe Cinemeta meta directly if Alloha returned zero animated matches.
      for (const { m, kind } of cmCandidates) {
        if (byId.has(m.id)) {
          mergeItem({
            id: m.id,
            kind,
            name: m.name,
            poster: upgradeHttps(m.poster) || null,
            background: upgradeHttps(m.background) || null,
            imdbRating: m.imdbRating || null,
            releaseInfo: m.releaseInfo || m.year || null,
            genres: m.genres ?? [],
            description: m.description ?? null,
            source: "Cinemeta",
          });
        }
      }
      if (byId.size === 0 && cmCandidates.length > 0) {
        const probe = await Promise.allSettled(
          cmCandidates
            .filter(({ m }) => Boolean(m.releaseInfo || m.year))
            .slice(0, 8)
            .map(({ m, kind }) =>
              fetchWithTimeout(
                `${CINEMETA_BASE}/meta/${kind}/${encodeURIComponent(m.id)}.json`,
                {},
                FETCH_TIMEOUT_DEFAULT_MS
              )
                .then((r) => (r.ok ? r.json() : null))
                .then((j) => ({ meta: j?.meta as RawCinemetaMeta | undefined, fallback: m, kind }))
            )
        );
        for (const res of probe) {
          if (res.status !== "fulfilled" || !res.value.meta) continue;
          const meta = res.value.meta;
          if (!(meta.genres ?? []).some((g) => g.toLowerCase() === "animation")) continue;
          if (!sources.includes("Cinemeta")) sources.push("Cinemeta");
          mergeItem({
            id: meta.id,
            kind: res.value.kind,
            name: meta.name || res.value.fallback.name,
            poster: upgradeHttps(meta.poster || res.value.fallback.poster) || null,
            background: upgradeHttps(meta.background || res.value.fallback.background) || null,
            imdbRating: meta.imdbRating || null,
            releaseInfo: meta.releaseInfo || meta.year || null,
            genres: meta.genres ?? [],
            description: meta.description ?? null,
            source: "Cinemeta",
          });
        }
      }
    } else {
      // Avoid piling obscure Cinemeta search items (many lacking metahub posters -> 404)
      // on top of an exact Cyrillic Alloha match.
      const skipExtraCm = hasCyrillic(q) && (hasAllohaExactMatch || byId.size >= 3);
      for (const { m, kind } of cmCandidates) {
        const exists = byId.has(m.id);
        if (!exists && (skipExtraCm || !m.poster || !(m.releaseInfo || m.year))) continue;
        if (!sources.includes("Cinemeta")) sources.push("Cinemeta");
        mergeItem({
          id: m.id,
          kind,
          name: m.name,
          poster: upgradeHttps(m.poster) || null,
          background: upgradeHttps(m.background) || null,
          imdbRating: m.imdbRating || null,
          releaseInfo: m.releaseInfo || m.year || null,
          genres: m.genres ?? [],
          description: m.description ?? null,
          source: "Cinemeta",
        });
      }
    }
  } else {
    const useAllohaBrowse = filter.sort === "views" || (filter.sort === "year" && !filter.year);
    if (useAllohaBrowse) {
      const order = filter.sort === "year" ? "year" : "views";
      const genreParam = isCartoons ? `&genre=${encodeURIComponent("мультфильм")}` : "";
      const listParam =
        filter.kind === "movie" ? "list=movie" : filter.kind === "series" ? "list=serial" : "list";
      try {
        const resp = await fetchWithTimeout(
          `${ALLOHA_API}/?token=${ALLOHA_TOKEN}&${listParam}${genreParam}&order=${order}&page=${page}`,
          {},
          FETCH_TIMEOUT_HEAVY_MS
        );
        if (resp.ok) {
          const j = (await resp.json()) as {
            status?: string;
            next_page?: boolean;
            data?: RawAllohaListItem[];
          };
          if (j.status !== "error" && Array.isArray(j.data)) {
            pushAllohaList(j.data);
            if (byId.size > 0) {
              sources.push("Alloha RU");
              hasNextPage = Boolean(j.next_page);
            }
          }
        }
      } catch {
        // fall through to Cinemeta browse
      }
    }

    if (byId.size === 0) {
      const targetYear = filter.year || (filter.sort === "year" ? new Date().getFullYear() : undefined);
      const cmGenre = isCartoons ? "Animation" : filter.genre || "";
      const catId = filter.sort === "rating" ? "imdbRating" : "top";
      const buildCmUrl = (mt: "movie" | "series") => {
        if (targetYear) {
          const extra = skip > 0 ? `genre=${targetYear}&skip=${skip}` : `genre=${targetYear}`;
          return `${CINEMETA_CATALOGS}/catalog/${mt}/year/${extra}.json`;
        }
        const parts: string[] = [];
        if (cmGenre) parts.push(`genre=${encodeURIComponent(cmGenre)}`);
        if (skip > 0) parts.push(`skip=${skip}`);
        return parts.length
          ? `${CINEMETA_CATALOGS}/catalog/${mt}/${catId}/${parts.join("&")}.json`
          : `${CINEMETA_CATALOGS}/catalog/${mt}/${catId}.json`;
      };
      const [mRes, sRes] = await Promise.allSettled([
        filter.kind !== "series"
          ? fetchWithTimeout(buildCmUrl("movie"), {}, FETCH_TIMEOUT_DEFAULT_MS).then((r) => (r.ok ? r.json() : null))
          : Promise.resolve(null),
        filter.kind !== "movie"
          ? fetchWithTimeout(buildCmUrl("series"), {}, FETCH_TIMEOUT_DEFAULT_MS).then((r) => (r.ok ? r.json() : null))
          : Promise.resolve(null),
      ]);
      const pushList = (val: { metas?: RawCinemetaMeta[] } | null, kind: string) => {
        if (!val?.metas?.length) return;
        if (!sources.includes("Cinemeta")) sources.push("Cinemeta");
        if (val.metas.length >= 40) hasNextPage = true;
        for (const m of val.metas) {
          if (!m.id?.startsWith("tt") || !m.poster) continue;
          const genres = m.genres ?? [];
          if (isCartoons && !genres.some((g) => g.toLowerCase() === "animation")) {
            continue;
          }
          if (isCartoons && filter.genre && !genres.some((g) => g.toLowerCase() === filter.genre!.toLowerCase())) {
            continue;
          }
          mergeItem({
            id: m.id,
            kind,
            name: m.name,
            poster: upgradeHttps(m.poster) || null,
            background: upgradeHttps(m.background) || null,
            imdbRating: m.imdbRating || null,
            releaseInfo: m.releaseInfo || m.year || null,
            genres,
            description: m.description ?? null,
            source: "Cinemeta",
          });
        }
      };
      if (mRes.status === "fulfilled") pushList(mRes.value, "movie");
      if (sRes.status === "fulfilled") pushList(sRes.value, "series");
    }
  }

  return {
    items: Array.from(byId.values()),
    currentPage: page,
    hasNextPage,
    sources,
    fromCache: false,
  };
}

export async function webFetchCinemaSuggestions(
  query: string,
  kind: "all" | "movie" | "series",
  offlineMode: boolean,
  category?: "cinema" | "cartoons"
): Promise<CinemaSuggestion[]> {
  const rpc = await tryRustRpc<CinemaSuggestion[]>("search_cinema_suggestions", {
    query,
    kind,
    offlineMode,
    category: category ?? null,
  });
  if (rpc.ok) return rpc.value;
  if (query.trim().length < 2) return [];
  const res = await webFetchCinemaCatalog({
    kind,
    category,
    search: query.trim(),
    sort: "views",
    page: 1,
    perPage: 10,
    offlineMode,
  });
  return res.items.slice(0, 10).map((it) => ({
    id: it.id,
    kind: it.kind,
    name: it.name,
    year: it.releaseInfo ?? null,
    poster: it.poster ?? null,
    subtitle: it.originalName ?? null,
  }));
}

export async function webFetchCinemaDetail(
  kind: string,
  imdbId: string,
  offlineMode: boolean
): Promise<CinemaDetail> {
  const rpc = await tryRustRpc<CinemaDetail>("get_cinema_detail", { kind, imdbId, offlineMode });
  if (rpc.ok) return rpc.value;

  const mt = kind === "movie" ? "movie" : "series";
  const [cmRes, al] = await Promise.all([
    fetchWithTimeout(
      `${CINEMETA_BASE}/meta/${mt}/${encodeURIComponent(imdbId)}.json`,
      {},
      FETCH_TIMEOUT_DEFAULT_MS
    )
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetchAllohaDetail(imdbId),
  ]);

  const m = cmRes?.meta as
    | {
        id: string;
        name: string;
        poster?: string;
        background?: string;
        imdbRating?: string;
        releaseInfo?: string;
        year?: string;
        genres?: string[];
        description?: string;
        runtime?: string;
        cast?: string[];
        director?: string[];
        trailers?: Array<{ source: string }>;
        videos?: Array<{
          id: string;
          season?: number;
          episode?: number;
          number?: number;
          name?: string;
          title?: string;
          overview?: string;
          description?: string;
          thumbnail?: string;
          released?: string;
          firstAired?: string;
        }>;
      }
    | undefined;

  if (!m && !al) {
    throw new Error("Не удалось загрузить данные о тайтле. Попробуйте позже.");
  }

  const episodes: CinemaEpisode[] = [];
  const episodeKeys = new Set<string>();
  const seasonSet = new Set<number>();
  for (const v of m?.videos ?? []) {
    const s = v.season;
    const ep = v.episode ?? v.number;
    if (!s || !ep || s <= 0 || ep <= 0) continue;
    seasonSet.add(s);
    episodeKeys.add(`${s}:${ep}`);
    episodes.push({
      id: v.id,
      season: s,
      episode: ep,
      title: v.name || v.title || `Серия ${ep}`,
      overview: v.overview || v.description || null,
      thumbnail: upgradeHttps(v.thumbnail) ?? null,
      released: v.released || v.firstAired || null,
    });
  }
  if (al?.seasons) {
    for (const [sStr, sObj] of Object.entries(al.seasons)) {
      const sNum = parseInt(sStr, 10);
      if (!sNum || sNum <= 0) continue;
      seasonSet.add(sNum);
      for (const epStr of Object.keys(sObj.episodes ?? {})) {
        const epNum = parseInt(epStr, 10);
        const key = `${sNum}:${epNum}`;
        if (epNum > 0 && !episodeKeys.has(key)) {
          episodeKeys.add(key);
          episodes.push({
            id: `${imdbId}:${key}`,
            season: sNum,
            episode: epNum,
            title: `Серия ${epNum}`,
            overview: null,
            thumbnail: null,
            released: null,
          });
        }
      }
    }
  }
  episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);

  if (mt === "series" && episodes.length === 0) {
    try {
      const show = await fetchWithTimeout(
        `${TVMAZE_BASE}/lookup/shows?imdb=${encodeURIComponent(imdbId)}`,
        {},
        FETCH_TIMEOUT_DEFAULT_MS
      ).then((r) => (r.ok ? r.json() : null));
      if (show?.id) {
        const tveps = (await fetchWithTimeout(
          `${TVMAZE_BASE}/shows/${show.id}/episodes`,
          {},
          FETCH_TIMEOUT_DEFAULT_MS
        ).then((r) => (r.ok ? r.json() : []))) as Array<{
          season?: number;
          number?: number;
          name?: string;
          summary?: string;
          airdate?: string;
          image?: { medium?: string };
        }>;
        for (const e of tveps) {
          if (!e.season || !e.number) continue;
          seasonSet.add(e.season);
          episodes.push({
            id: `${imdbId}:${e.season}:${e.number}`,
            season: e.season,
            episode: e.number,
            title: e.name || `Серия ${e.number}`,
            overview: e.summary ? stripHtml(e.summary) : null,
            thumbnail: upgradeHttps(e.image?.medium) ?? null,
            released: e.airdate ?? null,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  const origName = m?.name || al?.original_name || al?.name || imdbId;
  const ruName = al?.name?.trim() || "";
  const displayName = ruName && ruName.toLowerCase() !== origName.toLowerCase() ? `${ruName} (${origName})` : origName;

  return {
    summary: {
      id: imdbId,
      kind: mt,
      name: displayName,
      poster: upgradeHttps(m?.poster || al?.poster) || `https://images.metahub.space/poster/medium/${imdbId}/img`,
      background: upgradeHttps(m?.background) ?? null,
      imdbRating: m?.imdbRating || formatRating(al?.rating_imdb),
      kpRating: formatRating(al?.rating_kp),
      releaseInfo: m?.releaseInfo || m?.year || (al?.year ? String(al.year) : null),
      genres: m?.genres?.length ? m.genres : splitCsv(al?.genre, 8),
      description: al?.description ? stripHtml(al.description) : m?.description ? stripHtml(m.description) : null,
      originalName: origName,
      lastSeason: al?.last_season ?? null,
      country: al?.country ?? null,
      source: m ? "Cinemeta" : "Alloha",
    },
    runtime: m?.runtime || al?.time || null,
    cast: m?.cast?.length ? m.cast : splitCsv(al?.actors, 12),
    director: m?.director?.length ? m.director : splitCsv(al?.directors, 8),
    trailerYoutubeId: m?.trailers?.[0]?.source ?? null,
    trailerIframeUrl: normalizeHttpUrl(al?.iframe_trailer) ?? null,
    country: al?.country ?? null,
    seasons: Array.from(seasonSet).sort((a, b) => a - b),
    episodes,
  };
}

function extractBalancedJson(src: string, marker: string, openCh: string, closeCh: string): string | null {
  let from = 0;
  while (true) {
    const pos = src.indexOf(marker, from);
    if (pos === -1) return null;
    const after = pos + marker.length;
    const rest = src.slice(after).trimStart();
    if (rest.startsWith(openCh)) {
      const start = src.length - rest.length;
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = start; i < src.length; i++) {
        const ch = src[i];
        if (esc) {
          esc = false;
          continue;
        }
        if (inStr) {
          if (ch === "\\") esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === openCh) depth += 1;
        else if (ch === closeCh) {
          depth -= 1;
          if (depth === 0) return src.slice(start, i + 1);
        }
      }
    }
    from = after;
  }
}

async function fetchCollapsBrowserStreams(
  mt: "movie" | "series",
  imdbId: string,
  season: number,
  episode: number
): Promise<CinemaStreamOption[]> {
  await ensureAkariWasm();
  const embedUrl =
    mt === "series"
      ? `${COLLAPS_API}/embed/imdb/${encodeURIComponent(imdbId)}?season=${season}&episode=${episode}`
      : `${COLLAPS_API}/embed/imdb/${encodeURIComponent(imdbId)}`;

  const resp = await fetchWithTimeout(embedUrl, {}, FETCH_TIMEOUT_HEAVY_MS);
  if (!resp.ok) return [];
  const html = await resp.text();
  const mp = html.indexOf("makePlayer(");
  if (mp === -1) return [];
  const scope = html.slice(mp);

  let hlsUrl = "";
  let voiceNames: string[] = [];
  let ccTracks: Array<{ url?: string; name?: string }> = [];

  if (mt === "series") {
    const sJson = extractBalancedJson(scope, "seasons:", "[", "]");
    if (!sJson) return [];
    let seasons: Array<{
      season: number | string;
      episodes: Array<{
        episode: string | number;
        hls?: string;
        audio?: { names?: string[] };
        cc?: Array<{ url?: string; name?: string }>;
      }>;
    }>;
    try {
      seasons = JSON.parse(sJson);
    } catch {
      return [];
    }
    if (!Array.isArray(seasons)) return [];
    const ep = seasons
      .find((s) => Number(s.season) === season)
      ?.episodes?.find((e) => String(e.episode) === String(episode));
    if (!ep?.hls) return [];
    hlsUrl = normalizeHttpUrl(ep.hls.replace(/\\\//g, "/")) || "";
    voiceNames = Array.isArray(ep.audio?.names) ? ep.audio!.names! : [];
    ccTracks = Array.isArray(ep.cc) ? ep.cc : [];
  } else {
    const m = scope.match(/["']?hls["']?\s*:\s*["']((?:https?:)?\\?\/\\?\/[^"']+\.m3u8[^"']*)["']/i);
    if (!m) return [];
    hlsUrl = normalizeHttpUrl(m[1].replace(/\\\//g, "/")) || "";
    const aJson = extractBalancedJson(scope, "audio:", "{", "}");
    if (aJson) {
      try {
        voiceNames = (JSON.parse(aJson) as { names?: string[] }).names ?? [];
      } catch {
        voiceNames = [];
      }
    }
    const cJson = extractBalancedJson(scope, "cc:", "[", "]");
    if (cJson) {
      try {
        ccTracks = JSON.parse(cJson) as Array<{ url?: string; name?: string }>;
      } catch {
        ccTracks = [];
      }
    }
  }
  if (!hlsUrl) return [];

  const mResp = await fetchWithTimeout(hlsUrl, {}, 15_000);
  if (!mResp.ok) return [];
  const masterText = await mResp.text();
  if (!masterText.includes("#EXTM3U")) return [];

  let maxW = 0;
  let maxH = 0;
  for (const res of masterText.matchAll(/RESOLUTION=(\d+)x(\d+)/g)) {
    maxW = Math.max(maxW, parseInt(res[1], 10) || 0);
    maxH = Math.max(maxH, parseInt(res[2], 10) || 0);
  }
  const quality =
    maxW >= 3600 || maxH >= 1900
      ? "4K"
      : maxW >= 1800 || maxH >= 1000
        ? "1080p"
        : maxW >= 1200 || maxH >= 700
          ? "720p"
          : "HD";

  const subtitles: SubtitleTrack[] = [];
  for (let idx = 0; idx < ccTracks.length; idx++) {
    const cc = ccTracks[idx];
    const cleanUrl = normalizeHttpUrl(cc.url);
    if (!cleanUrl) continue;
    const lbl = cc.name || `Субтитры #${idx + 1}`;
    if (lbl.toLowerCase() === "delete") continue;
    const low = lbl.toLowerCase();
    subtitles.push({
      id: `collaps:cc:${idx}`,
      label: lbl,
      language: low.includes("укр") || low.includes("ukr") ? "uk" : low.includes("рус") ? "ru" : low.includes("eng") ? "en" : "und",
      url: cleanUrl,
      proxyUrl: null,
      default: false,
    });
  }

  const lines = masterText.split(/\r?\n/).map((ln) => ln.trim());
  let targetGroup = "audio0";
  const hasAudio0 = lines.some(
    (ln) => ln.startsWith("#EXT-X-MEDIA:") && ln.includes("TYPE=AUDIO") && ln.includes('GROUP-ID="audio0"')
  );
  if (!hasAudio0) {
    const firstAudio = lines.find((ln) => ln.startsWith("#EXT-X-MEDIA:") && ln.includes("TYPE=AUDIO"));
    const grpMatch = firstAudio?.match(/GROUP-ID="([^"]+)"/);
    if (grpMatch) targetGroup = grpMatch[1];
  }
  const audioLines = lines.filter(
    (ln) => ln.startsWith("#EXT-X-MEDIA:") && ln.includes("TYPE=AUDIO") && ln.includes(`GROUP-ID="${targetGroup}"`)
  );

  const groupKey = `${mt}:${imdbId}:${season}:${episode}`;
  const opts: CinemaStreamOption[] = [];
  if (audioLines.length === 0) {
    const rewritten = rewriteCollapsM3u8Wasm(masterText, hlsUrl, [], -1);
    const proxyUrl = rewritten.includes("#EXTM3U")
      ? getOrCreatePlaylistBlobUrl(groupKey, "default", rewritten)
      : null;
    opts.push({
      id: `collaps:default:${season}:${episode}`,
      sourceName: `Collaps ${quality}`,
      label: `Основная озвучка [RU/UA · Прямой ${quality}]`,
      quality,
      url: hlsUrl,
      proxyUrl,
      streamKind: "directVideo",
      mimeType: "application/x-mpegURL",
      language: "RU",
      kind: "dub",
      adFree: true,
      sandboxStrict: false,
      subtitles: subtitles.map((s) => ({ ...s })),
    });
    return opts;
  }

  for (let i = 0; i < audioLines.length; i++) {
    const m3u8Name = audioLines[i].match(/NAME="([^"]*)"/)?.[1]?.trim();
    const rawName = (voiceNames[i] || m3u8Name || `Озвучка #${i + 1}`).trim();
    if (rawName.toLowerCase() === "delete") continue;
    const cls = classifyTrackWasm(rawName);
    const rewritten = rewriteCollapsM3u8Wasm(masterText, hlsUrl, voiceNames, i);
    const proxyUrl = rewritten.includes("#EXTM3U")
      ? getOrCreatePlaylistBlobUrl(groupKey, `track:${i}`, rewritten)
      : null;
    opts.push({
      id: `collaps:${i}:${season}:${episode}`,
      sourceName: `Collaps ${cls.tag}`,
      label: `${rawName} ${cls.tag} · Прямой ${quality}`,
      quality,
      url: hlsUrl,
      proxyUrl,
      streamKind: "directVideo",
      mimeType: "application/x-mpegURL",
      language: cls.language,
      kind: cls.kind,
      adFree: true,
      sandboxStrict: false,
      subtitles: subtitles.map((s) => ({ ...s })),
    });
  }

  opts.sort((a, b) => {
    const score = (o: CinemaStreamOption) => {
      const l = o.label.toLowerCase();
      if (o.kind === "sub") return 5;
      if (o.kind === "orig") return l.includes("commentary") ? 8 : 7;
      if (o.language === "UA") return 1;
      if (l.includes("red head") || l.includes("дублирован") || l.includes("сыендук") || l.includes("кубик")) return 0;
      if (l.includes("lostfilm") || l.includes("hdrezka") || l.includes("tvshows") || l.includes("jaskier")) return 2;
      if (o.language === "KK") return 6;
      return 3;
    };
    return score(a) - score(b);
  });
  return opts;
}

export async function webFetchCinemaStreams(
  kind: string,
  imdbId: string,
  season?: number,
  episode?: number
): Promise<CinemaStreamOption[]> {
  const rpc = await tryRustRpc<CinemaStreamOption[]>("get_cinema_streams", {
    kind,
    imdbId,
    season: season ?? null,
    episode: episode ?? null,
  });
  if (rpc.ok) return rpc.value;

  const mt = kind === "movie" ? "movie" : "series";
  const s = season ?? 1;
  const e = episode ?? 1;

  const [collapsRes, allohaDet, osRes] = await Promise.allSettled([
    fetchCollapsBrowserStreams(mt, imdbId, s, e),
    fetchAllohaDetail(imdbId),
    fetchWithTimeout(
      `${OPENSUBTITLES_V3}/${mt}/${mt === "series" ? `${imdbId}:${s}:${e}` : imdbId}.json`,
      {},
      FETCH_TIMEOUT_DEFAULT_MS
    ).then((r) => (r.ok ? r.json() : null)),
  ]);

  const opts: CinemaStreamOption[] = [];
  let hasCollapsDirect = false;
  if (collapsRes.status === "fulfilled" && collapsRes.value.length > 0) {
    hasCollapsDirect = true;
    opts.push(...collapsRes.value);
  }

  const rawOsSubs: SubtitleTrack[] = [];
  if (osRes.status === "fulfilled" && Array.isArray(osRes.value?.subtitles)) {
    for (const [osLang, iso, title] of [
      ["rus", "ru", "Русские"],
      ["ukr", "uk", "Українські"],
      ["eng", "en", "English"],
    ] as const) {
      let count = 0;
      for (const sub of osRes.value.subtitles as Array<{ id?: string; url?: string; lang?: string }>) {
        const cleanUrl = normalizeHttpUrl(sub.url);
        if (sub.lang?.toLowerCase() !== osLang || !cleanUrl) continue;
        count += 1;
        rawOsSubs.push({
          id: `os:${iso}:${sub.id || count}`,
          label: count === 1 ? title : `${title} #${count}`,
          language: iso,
          url: cleanUrl,
          proxyUrl: null,
          default: rawOsSubs.length === 0,
        });
        if (count >= 2) break;
      }
    }
  }

  // Convert SRT subtitles from OpenSubtitles v3 into browser-native WebVTT Blob URLs using Rust WASM
  const osSubs: SubtitleTrack[] =
    rawOsSubs.length > 0
      ? await Promise.all(rawOsSubs.map((sub) => resolveSubtitleToVtt(sub)))
      : [];

  // Alloha embed backups (work directly over HTTPS on https://akari-anime-cloud.web.app!)
  if (allohaDet.status === "fulfilled" && allohaDet.value) {
    const det = allohaDet.value;
    const seen = new Set<string>();
    const addTr = (trId: string, rawName: string, rawIframe: string, quality?: string, uhd?: boolean, adv?: boolean) => {
      const iframe = normalizeHttpUrl(rawIframe);
      if (!iframe) return;
      const cls = classifyTrackWasm(rawName);
      opts.push({
        id: `alloha:${trId}`,
        sourceName: `Alloha ${cls.tag}`,
        label: `${rawName} ${cls.tag}`,
        quality: uhd ? "4K / 1080p" : quality || "1080p",
        url: iframe,
        proxyUrl: null,
        streamKind: "embedIframe",
        mimeType: "text/html",
        language: cls.language,
        kind: cls.kind,
        uhd: Boolean(uhd),
        adFree: !adv,
        sandboxStrict: false,
        subtitles: [],
      });
    };

    if (mt === "series") {
      const epTr = det.seasons?.[String(s)]?.episodes?.[String(e)]?.translation ?? {};
      for (const [id, tr] of Object.entries(epTr)) {
        if (tr.iframe) {
          seen.add(id);
          addTr(id, tr.translation || `Озвучка #${id}`, tr.iframe, tr.quality, tr.uhd, tr.adv);
        }
      }
      for (const [id, tr] of Object.entries(det.translation_iframe ?? {})) {
        if (seen.has(id) || !tr.iframe) continue;
        const normalized = normalizeHttpUrl(tr.iframe);
        if (!normalized) continue;
        const iframe = normalized.includes("season=")
          ? normalized
          : `${normalized}${normalized.includes("?") ? "&" : "?"}season=${s}&episode=${e}`;
        addTr(id, tr.name || `Озвучка #${id}`, iframe, tr.quality, tr.uhd, tr.adv);
      }
    } else {
      for (const [id, tr] of Object.entries(det.translation_iframe ?? {})) {
        if (tr.iframe) addTr(id, tr.name || `Озвучка #${id}`, tr.iframe, tr.quality, tr.uhd, tr.adv);
      }
    }
  }

  if (!hasCollapsDirect) {
    const collapsEmbed =
      mt === "series"
        ? `${COLLAPS_API}/embed/imdb/${encodeURIComponent(imdbId)}?season=${s}&episode=${e}`
        : `${COLLAPS_API}/embed/imdb/${encodeURIComponent(imdbId)}`;
    opts.push({
      id: "builtin:collaps-embed",
      sourceName: "Collaps HD",
      label: "Мультиозвучка RU/UA/Original (Collaps)",
      quality: "720p/1080p",
      url: collapsEmbed,
      proxyUrl: null,
      streamKind: "embedIframe",
      mimeType: "text/html",
      language: "RU",
      kind: "dub",
      adFree: false,
      sandboxStrict: false,
      subtitles: osSubs.map((x) => ({ ...x })),
    });
  }

  opts.push({
    id: "builtin:vidsrc-me",
    sourceName: "VidSrc.me",
    label: "Original + Субтитры RU/UA/EN (VidSrc.me)",
    quality: "1080p",
    url:
      mt === "series"
        ? `https://vidsrc.me/embed/tv?imdb=${encodeURIComponent(imdbId)}&season=${s}&episode=${e}`
        : `https://vidsrc.me/embed/movie?imdb=${encodeURIComponent(imdbId)}`,
    proxyUrl: null,
    streamKind: "embedIframe",
    mimeType: "text/html",
    language: "EN",
    kind: "orig",
    adFree: false,
    sandboxStrict: false,
    subtitles: osSubs.map((x) => ({ ...x })),
  });

  // Merge converted WebVTT OpenSubtitles onto direct HLS options
  if (osSubs.length > 0) {
    for (const opt of opts) {
      if (opt.streamKind === "directVideo") {
        const have = new Set((opt.subtitles ?? []).map((x) => x.url));
        opt.subtitles = [
          ...(opt.subtitles ?? []),
          ...osSubs.filter((x) => !have.has(x.url)).map((x) => ({ ...x, default: false })),
        ];
      }
    }
  }
  return opts;
}

// ============================================================
// Frame Search (trace.moe), GIFs, Local Persistence, Updates
// ============================================================

function isSafePublicImageUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "0.0.0.0" ||
      h === "::1" ||
      h === "[::1]" ||
      h.endsWith(".local") ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

type TraceMoePayload = {
  result?: Array<{
    anilist?: { id: number; idMal?: number; title?: { romaji?: string; english?: string; native?: string }; isAdult?: boolean };
    episode?: number | null;
    from?: number;
    to?: number;
    similarity?: number;
    image?: string;
    video?: string;
  }>;
};

async function runTraceMoePass(
  bytes: number[] | null,
  mimeType: string,
  imageUrl: string | null | undefined,
  includeAdult: boolean,
  matchedPass: string
): Promise<FrameSearchMatch[]> {
  const url = imageUrl
    ? `${TRACE_MOE}?anilistInfo&url=${encodeURIComponent(imageUrl.trim())}`
    : `${TRACE_MOE}?anilistInfo`;
  const resp = await fetchWithTimeout(
    url,
    imageUrl
      ? { method: "GET" }
      : {
          method: "POST",
          headers: { "Content-Type": mimeType || "image/jpeg" },
          body: new Uint8Array(bytes || []),
        },
    FETCH_TIMEOUT_HEAVY_MS
  );
  if (resp.status === 429) {
    throw new Error("Слишком много запросов к поиску по кадру. Подождите 10–15 секунд и попробуйте снова.");
  }
  if (resp.status === 400) {
    throw new Error("Не удалось распознать изображение. Попробуйте другой кадр (PNG/JPG).");
  }
  if (!resp.ok) throw new Error(`Поиск по кадру временно недоступен (HTTP ${resp.status}).`);
  const data = (await resp.json()) as TraceMoePayload;
  return (data.result ?? [])
    .filter((r) => r.anilist && (includeAdult || !r.anilist.isAdult))
    .slice(0, 8)
    .map((r) => ({
      anilistId: r.anilist!.id,
      idMal: r.anilist!.idMal ?? null,
      titleRomaji: r.anilist!.title?.romaji || "Anime",
      titleEnglish: r.anilist!.title?.english ?? null,
      titleNative: r.anilist!.title?.native ?? null,
      titleRussian: r.anilist!.idMal ? ruTitleCache.get(r.anilist!.idMal) ?? null : null,
      coverImage: r.image ?? null,
      isAdult: Boolean(r.anilist!.isAdult),
      episode: r.episode ?? null,
      fromSec: r.from ?? 0,
      toSec: r.to ?? 0,
      similarity: Math.round((r.similarity ?? 0) * 1000) / 10,
      imageUrl: r.image ?? null,
      videoUrl: r.video ?? null,
      matchedPass,
    }));
}

export async function webSearchAnimeByFrame(
  imageBytes: number[],
  mimeType: string,
  includeAdult: boolean,
  altCropBytes?: number[] | null,
  imageUrl?: string | null
): Promise<FrameSearchMatch[]> {
  const rpc = await tryRustRpc<FrameSearchMatch[]>("search_anime_by_frame", {
    imageBytes,
    mimeType,
    includeAdult,
    altCropBytes: altCropBytes ?? null,
    imageUrl: imageUrl ?? null,
  });
  if (rpc.ok) return rpc.value;

  if (imageUrl && !isSafePublicImageUrl(imageUrl)) {
    throw new Error("Укажите корректную публичную ссылку на изображение (http/https).");
  }

  let matches: FrameSearchMatch[] = [];
  if (!imageUrl && altCropBytes && altCropBytes.length > 0) {
    const [p1, p2] = await Promise.allSettled([
      runTraceMoePass(imageBytes, mimeType, null, includeAdult, "Авто (полный кадр)"),
      runTraceMoePass(altCropBytes, "image/jpeg", null, includeAdult, "Авто (центр 16:9)"),
    ]);
    const combined: FrameSearchMatch[] = [];
    if (p1.status === "fulfilled") combined.push(...p1.value);
    if (p2.status === "fulfilled") combined.push(...p2.value);
    if (combined.length === 0) {
      if (p1.status === "rejected") throw p1.reason;
      if (p2.status === "rejected") throw p2.reason;
    }
    const dedup = new Map<string, FrameSearchMatch>();
    for (const m of combined) {
      const k = `${m.anilistId}:${m.episode ?? 0}:${Math.round(m.fromSec / 5)}`;
      const prev = dedup.get(k);
      if (!prev || m.similarity > prev.similarity) {
        dedup.set(k, m);
      }
    }
    matches = Array.from(dedup.values())
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 8);
  } else {
    matches = await runTraceMoePass(imageBytes, mimeType, imageUrl, includeAdult, "trace.moe (Web)");
  }

  // Enrich Russian titles via Shikimori
  await fetchShikimoriRuTitlesByMalIds(
    matches.map((m) => m.idMal).filter((id): id is number => typeof id === "number" && id > 0)
  );
  return matches.map((m) => ({
    ...m,
    titleRussian: m.idMal ? ruTitleCache.get(m.idMal) ?? m.titleRussian : m.titleRussian,
  }));
}

export async function webSearchSafeGifs(query: string, category?: string): Promise<SafeGifItem[]> {
  const rpc = await tryRustRpc<SafeGifItem[]>("search_safe_gifs", { query, category: category ?? null });
  if (rpc.ok) return rpc.value;
  // nekos.best blocks direct browser Origin requests with HTTP 403.
  // Without an active akari-web Rust server, return empty cleanly so no 403 console errors fire.
  return [];
}

export async function webImportExternalList(
  source: "shikimori" | "anilist" | "hikka",
  username: string
): Promise<ExternalImportResult> {
  const rpc = await tryRustRpc<ExternalImportResult>("import_external_list", { source, username });
  if (rpc.ok) return rpc.value;
  throw new Error("Импорт списков на сайте доступен при подключении Rust-сервера akari-web или в десктопном/Android-лаунчере.");
}

export async function webCheckForUpdate(): Promise<UpdateInfo> {
  try {
    const resp = await fetchWithTimeout(
      `/version.json?_=${Date.now()}`,
      { cache: "no-store" },
      FETCH_TIMEOUT_RPC_MS
    );
    if (resp.ok) {
      const v = (await resp.json()) as {
        version: string;
        releaseName?: string;
        changelog?: string;
        publishedAt?: string;
        htmlUrl?: string;
        assets?: { android?: { name: string; url: string; size: number } };
      };
      return {
        currentVersion: WEB_APP_VERSION,
        latestVersion: v.version,
        hasUpdate: compareSemverWasm(WEB_APP_VERSION, v.version) < 0,
        releaseName: v.releaseName || `Akari v${v.version}`,
        changelog: v.changelog || "",
        publishedAt: v.publishedAt ?? null,
        assetName: v.assets?.android?.name ?? null,
        assetUrl: v.assets?.android?.url ?? null,
        assetSize: v.assets?.android?.size ?? 0,
        platform: "web",
        repo: "gandonio1234/akari",
        htmlUrl: v.htmlUrl ?? "https://github.com/gandonio1234/akari/releases/latest",
      };
    }
  } catch {
    // ignore
  }
  return {
    currentVersion: WEB_APP_VERSION,
    latestVersion: WEB_APP_VERSION,
    hasUpdate: false,
    releaseName: `Akari Web v${WEB_APP_VERSION}`,
    changelog: "",
    publishedAt: null,
    assetName: null,
    assetUrl: null,
    assetSize: 0,
    platform: "web",
    repo: "gandonio1234/akari",
    htmlUrl: "https://github.com/gandonio1234/akari/releases/latest",
  };
}

// LocalStorage persistence synced with Firestore by App.tsx (timestamps normalized to epoch seconds)
export function webLoadWatchProgress(): WatchProgress[] {
  return readJson<WatchProgress[]>(LS_PROGRESS, [])
    .map((x) => ({ ...x, updatedAt: toEpochSec(x.updatedAt) }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function webSaveWatchProgress(progress: WatchProgress): void {
  const ts = toEpochSec(progress.updatedAt);
  const list = readJson<WatchProgress[]>(LS_PROGRESS, []).filter((x) => x.anilistId !== progress.anilistId);
  list.unshift({ ...progress, updatedAt: ts });
  writeJson(LS_PROGRESS, list.slice(0, 200));

  const eps = readJson<Record<string, EpisodeProgress[]>>(LS_EP_PROGRESS, {});
  const key = String(progress.anilistId);
  const arr = (eps[key] ?? []).filter((x) => x.episode !== progress.episode);
  arr.push({
    anilistId: progress.anilistId,
    episode: progress.episode,
    positionSec: progress.positionSec,
    durationSec: progress.durationSec,
    completed: progress.durationSec > 30 && progress.positionSec / progress.durationSec >= 0.85,
    providerId: progress.providerId,
    voiceoverId: progress.voiceoverId,
    voiceoverName: progress.voiceoverName,
    updatedAt: ts,
  });
  eps[key] = arr;
  writeJson(LS_EP_PROGRESS, eps);
}

export function webLoadAnimeEpisodesProgress(anilistId: number): EpisodeProgress[] {
  return (readJson<Record<string, EpisodeProgress[]>>(LS_EP_PROGRESS, {})[String(anilistId)] ?? []).map(
    (x) => ({ ...x, updatedAt: toEpochSec(x.updatedAt) })
  );
}

export function webRemoveWatchProgress(anilistId: number): void {
  writeJson(
    LS_PROGRESS,
    readJson<WatchProgress[]>(LS_PROGRESS, []).filter((x) => x.anilistId !== anilistId)
  );
  const eps = readJson<Record<string, EpisodeProgress[]>>(LS_EP_PROGRESS, {});
  const key = String(anilistId);
  if (key in eps) {
    delete eps[key];
    writeJson(LS_EP_PROGRESS, eps);
  }
}

export function webLoadMangaProgress(): MangaProgress[] {
  return readJson<MangaProgress[]>(LS_MANGA_PROGRESS, [])
    .map((x) => ({ ...x, updatedAt: toEpochSec(x.updatedAt) }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function webSaveMangaProgress(progress: MangaProgress): void {
  const list = readJson<MangaProgress[]>(LS_MANGA_PROGRESS, []).filter((x) => x.mangaId !== progress.mangaId);
  list.unshift({ ...progress, updatedAt: toEpochSec(progress.updatedAt) });
  writeJson(LS_MANGA_PROGRESS, list.slice(0, 200));
}

export function webLoadUserLists(status?: string | null): UserListItem[] {
  const all = readJson<UserListItem[]>(LS_LISTS, []).map((x) => ({
    ...x,
    updatedAt: toEpochSec(x.updatedAt),
  }));
  return status ? all.filter((x) => x.status === status) : all;
}

export function webUpsertUserListItem(item: UserListItem): void {
  const all = readJson<UserListItem[]>(LS_LISTS, []).filter((x) => x.anilistId !== item.anilistId);
  all.unshift({ ...item, updatedAt: toEpochSec(item.updatedAt) });
  writeJson(LS_LISTS, all);
}

export function webRemoveUserListItem(anilistId: number): void {
  writeJson(
    LS_LISTS,
    readJson<UserListItem[]>(LS_LISTS, []).filter((x) => x.anilistId !== anilistId)
  );
}

export function webMarkTrackedEpisodeSeen(anilistId: number, episode: number): void {
  const all = readJson<UserListItem[]>(LS_LISTS, []).map((x) =>
    x.anilistId === anilistId ? { ...x, lastKnownEpisode: Math.max(x.lastKnownEpisode, episode) } : x
  );
  writeJson(LS_LISTS, all);
}

export function webLoadCinemaAddons(): CinemaAddonConfig[] {
  return readJson<CinemaAddonConfig[]>(LS_ADDONS, []);
}

export function webSaveCinemaAddons(addons: CinemaAddonConfig[]): number {
  writeJson(LS_ADDONS, addons);
  return addons.filter((a) => a.enabled).length;
}

export function webLoadCustomSources(): CustomSourceConfig[] {
  return readJson<CustomSourceConfig[]>(LS_SOURCES, []);
}

export function webSaveCustomSources(sources: CustomSourceConfig[]): number {
  writeJson(LS_SOURCES, sources);
  return sources.filter((s) => s.enabled).length;
}

export function webClearCache(): number {
  let cleared = 0;
  try {
    const keys = Object.keys(sessionStorage);
    for (const k of keys) {
      if (k.startsWith(LS_CACHE_PREFIX)) {
        sessionStorage.removeItem(k);
        cleared += 1;
      }
    }
  } catch {
    // ignore
  }
  return cleared;
}

export function webExportBackup(extraJson?: string): string {
  let extra: unknown = undefined;
  if (extraJson) {
    try {
      extra = JSON.parse(extraJson);
    } catch {
      extra = undefined;
    }
  }
  const payload = {
    app: "akari-web",
    version: WEB_APP_VERSION,
    exportedAt: Math.floor(Date.now() / 1000),
    watchProgress: webLoadWatchProgress(),
    userLists: webLoadUserLists(),
    mangaProgress: webLoadMangaProgress(),
    extra,
  };
  return JSON.stringify(payload, null, 2);
}

export function webImportBackup(jsonContent: string): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonContent);
  } catch {
    throw new Error("Файл резервной копии повреждён (некорректный JSON).");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Некорректный формат резервной копии.");
  }
  const data = parsed as {
    watchProgress?: unknown;
    userLists?: unknown;
    mangaProgress?: unknown;
  };
  let count = 0;
  if (Array.isArray(data.watchProgress)) {
    for (const wp of data.watchProgress) {
      if (
        wp &&
        typeof wp === "object" &&
        typeof (wp as WatchProgress).anilistId === "number" &&
        Number.isFinite((wp as WatchProgress).anilistId) &&
        typeof (wp as WatchProgress).episode === "number"
      ) {
        webSaveWatchProgress({ ...(wp as WatchProgress), updatedAt: toEpochSec((wp as WatchProgress).updatedAt) });
        count += 1;
      }
    }
  }
  if (Array.isArray(data.userLists)) {
    for (const ul of data.userLists) {
      if (
        ul &&
        typeof ul === "object" &&
        typeof (ul as UserListItem).anilistId === "number" &&
        Number.isFinite((ul as UserListItem).anilistId) &&
        typeof (ul as UserListItem).status === "string"
      ) {
        webUpsertUserListItem({ ...(ul as UserListItem), updatedAt: toEpochSec((ul as UserListItem).updatedAt) });
        count += 1;
      }
    }
  }
  if (Array.isArray(data.mangaProgress)) {
    for (const mp of data.mangaProgress) {
      if (
        mp &&
        typeof mp === "object" &&
        typeof (mp as MangaProgress).mangaId === "string" &&
        (mp as MangaProgress).mangaId.length > 0
      ) {
        webSaveMangaProgress({ ...(mp as MangaProgress), updatedAt: toEpochSec((mp as MangaProgress).updatedAt) });
        count += 1;
      }
    }
  }
  return count;
}

export { WEB_APP_VERSION };
