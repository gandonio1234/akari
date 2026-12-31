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
import { resolveActiveWebApiBase } from "../utils/runtime";
import {
  classifyTrackWasm,
  compareSemverWasm,
  ensureAkariWasm,
  rewriteCollapsM3u8Wasm,
} from "../web/wasmCore";

const ANILIST_URL = "https://graphql.anilist.co";
const ANILIBRIA_V1 = "https://anilibria.top/api/v1";
const SHIKIMORI_API = "https://shikimori.io/api";
const CINEMETA_CATALOGS = "https://cinemeta-catalogs.strem.io/top";
const CINEMETA_BASE = "https://v3-cinemeta.strem.io";
const TVMAZE_BASE = "https://api.tvmaze.com";
const ALLOHA_API = "https://api.apbugall.org";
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

// Ring buffer of active Collaps Blob playlist URLs so weak devices never leak memory
const blobUrls: string[] = [];
function createPlaylistBlobUrl(manifest: string): string {
  const url = URL.createObjectURL(new Blob([manifest], { type: "application/vnd.apple.mpegurl" }));
  blobUrls.push(url);
  while (blobUrls.length > 64) {
    const old = blobUrls.shift();
    if (old) URL.revokeObjectURL(old);
  }
  return url;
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
    const resp = await fetch(`${base}/api/rpc/${encodeURIComponent(cmd)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!resp.ok) return { ok: false };
    return { ok: true, value: (await resp.json()) as T };
  } catch {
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
  const resp = await fetch(ANILIST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!resp.ok) throw new Error(`AniList HTTP ${resp.status}`);
  const payload = (await resp.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (!payload.data) throw new Error(payload.errors?.[0]?.message || "Empty AniList response");
  return payload.data;
}

async function enrichRussianTitles(items: AnimeSummary[]): Promise<AnimeSummary[]> {
  const need = items
    .map((x) => x.idMal)
    .filter((id): id is number => typeof id === "number" && id > 0 && !ruTitleCache.has(id))
    .slice(0, 40);
  if (need.length > 0) {
    try {
      const resp = await fetch(`${SHIKIMORI_API}/animes?ids=${need.join(",")}&limit=${need.length}`, {
        headers: { Accept: "application/json" },
      });
      if (resp.ok) {
        const list = (await resp.json()) as Array<{ id: number; russian?: string | null }>;
        for (const row of list) {
          if (row.id && row.russian && row.russian.trim()) {
            ruTitleCache.set(row.id, row.russian.trim());
          }
        }
      }
    } catch {
      // Optional localization
    }
  }
  return items.map((it) => {
    if (it.idMal && !it.title.russian && ruTitleCache.has(it.idMal)) {
      return { ...it, title: { ...it.title, russian: ruTitleCache.get(it.idMal) ?? null } };
    }
    return it;
  });
}

async function fetchShikimoriRussianDetail(malId: number): Promise<{ russian?: string; description?: string } | null> {
  try {
    const resp = await fetch(`${SHIKIMORI_API}/animes/${malId}`, { headers: { Accept: "application/json" } });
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

  const all = [...trending, ...topRanked, ...airingSoon];
  await enrichRussianTitles(all);
  const patch = (arr: AnimeSummary[]) =>
    arr.map((it) => ({
      ...it,
      title: { ...it.title, russian: it.idMal ? ruTitleCache.get(it.idMal) ?? it.title.russian : it.title.russian },
    }));

  const championsRaw: Array<[string, RawAniListMedia[]]> = [
    ["Action", data.action.media],
    ["Fantasy", data.fantasy.media],
    ["Drama", data.drama.media],
    ["Sci-Fi", data.scifi.media],
  ];
  const genreChampions: GenreChampion[] = championsRaw
    .filter(([, m]) => m.length > 0)
    .map(([genre, m]) => {
      const s = mapAniListSummary(m[0]);
      if (s.idMal && ruTitleCache.has(s.idMal)) s.title.russian = ruTitleCache.get(s.idMal) ?? null;
      return { genre, anime: s };
    });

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

  // Resolve Cyrillic query via Shikimori first so AniList gets the accurate MAL/English title!
  let resolvedSearch = filter.search?.trim() || "";
  if (resolvedSearch && hasCyrillic(resolvedSearch)) {
    try {
      const sr = await fetch(`${SHIKIMORI_API}/animes?search=${encodeURIComponent(resolvedSearch)}&limit=12`);
      if (sr.ok) {
        const list = (await sr.json()) as Array<{ id: number; name: string; russian?: string | null }>;
        if (list[0]?.name) {
          for (const row of list) {
            if (row.id && row.russian) ruTitleCache.set(row.id, row.russian);
          }
          resolvedSearch = list[0].name;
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
  if (resolvedSearch) {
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
  const { Media: m } = await queryAniList<{ Media: RawAniListMedia }>(gql, { id: animeId });
  const shiki = m.idMal ? await fetchShikimoriRussianDetail(m.idMal) : null;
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

  return {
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

  const nowSec = Math.floor(Date.now() / 1000);
  const weekSec = nowSec + 7 * 86_400;
  const gql = `query ($start: Int, $end: Int) {
    Page(page: 1, perPage: 50) {
      airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
        id airingAt timeUntilAiring episode
        media { id idMal title { romaji english native } coverImage { large } averageScore format episodes genres isAdult }
      }
    }
  }`;
  const data = await queryAniList<{
    Page: {
      airingSchedules: Array<{
        id: number;
        airingAt: number;
        timeUntilAiring: number;
        episode: number;
        media: RawAniListMedia;
      }>;
    };
  }>(gql, { start: nowSec - 3600, end: weekSec });

  return data.Page.airingSchedules
    .filter((s) => includeAdult || !s.media.isAdult)
    .map((s) => ({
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

  const queries = [lookup.titleRussian, lookup.titleEnglish, lookup.titleRomaji]
    .filter((s): s is string => Boolean(s && s.trim().length >= 2));

  let best: AnilibriaRelease | null = null;
  for (const q of queries) {
    try {
      const resp = await fetch(`${ANILIBRIA_V1}/app/search/releases?query=${encodeURIComponent(q.trim())}`);
      if (!resp.ok) continue;
      const list = (await resp.json()) as AnilibriaRelease[];
      if (!Array.isArray(list) || list.length === 0) continue;
      const ql = q.trim().toLowerCase();
      best =
        list.find((r) => {
          const m = (r.name?.main || "").toLowerCase();
          const e = (r.name?.english || "").toLowerCase();
          const yrOk = !lookup.seasonYear || !r.year || r.year === lookup.seasonYear;
          return yrOk && (m === ql || e === ql || m.includes(ql) || e.includes(ql));
        }) ?? list[0];
      if (best) break;
    } catch {
      // try next query
    }
  }

  if (best) {
    try {
      const detResp = await fetch(`${ANILIBRIA_V1}/anime/releases/${best.id}`);
      if (detResp.ok) {
        best = (await detResp.json()) as AnilibriaRelease;
      }
    } catch {
      // keep search result
    }
  }

  anilibriaReleaseCache.set(key, best);
  return best;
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

  // Add Alloha Anime voiceovers (works directly via CORS in browser!)
  try {
    const q = lookup.titleRussian || lookup.titleEnglish || lookup.titleRomaji;
    const resp = await fetch(
      `${ALLOHA_API}/?token=${ALLOHA_TOKEN}&list=anime&name=${encodeURIComponent(q)}&page=1`
    );
    if (resp.ok) {
      const json = (await resp.json()) as {
        data?: Array<{ name?: string; original_name?: string; year?: number; id_imdb?: string }>;
      };
      const match = (json.data ?? []).find((it) => {
        if (!it.id_imdb) return false;
        const yrOk = !lookup.seasonYear || !it.year || Math.abs(it.year - lookup.seasonYear) <= 1;
        return yrOk;
      });
      if (match?.id_imdb) {
        const det = await fetchAllohaDetail(match.id_imdb);
        if (det) {
          const trs = det.translation_iframe ?? {};
          const maxEp = countAllohaEpisodes(det);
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
            if (!tr.iframe) continue;
            const rawName = tr.name || `Озвучка #${trId}`;
            const cls = classifyTrackWasm(rawName);
            out.push({
              id: `alloha_anime:${match.id_imdb}:${trId}`,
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
    const epIframe =
      det?.seasons?.["1"]?.episodes?.[String(request.episode)]?.translation?.[trId]?.iframe ||
      det?.translation_iframe?.[trId]?.iframe;
    if (!epIframe) throw new Error("Не удалось получить ссылку на серию Alloha.");
    const finalUrl = epIframe.includes("episode=")
      ? epIframe
      : `${epIframe}${epIframe.includes("?") ? "&" : "?"}season=1&episode=${request.episode}`;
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
        voiceoverName: request.voiceoverId,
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
    const sr = await fetch(`${SHIKIMORI_API}/mangas?limit=24&page=${Math.max(1, page)}${q}`);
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
            ? rawImg.startsWith("http")
              ? rawImg
              : `https://shikimori.io${rawImg}`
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
  const resp = await fetch(ANILIST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: gql,
      variables: query?.trim() ? { page: Math.max(1, page), search: query.trim() } : { page: Math.max(1, page) },
    }),
  });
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
    coverUrl: m.coverImage?.extraLarge || m.coverImage?.large || null,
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

  const limit = 24;
  const offset = Math.max(0, (page - 1) * limit);
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  params.append("includes[]", "cover_art");
  params.append("contentRating[]", "safe");
  params.append("contentRating[]", "suggestive");
  if (includeAdult) params.append("contentRating[]", "erotica");
  if (query && query.trim()) {
    params.set("title", query.trim());
  } else {
    params.set("order[followedCount]", "desc");
  }

  try {
    const resp = await fetch(`${MANGADEX_API}/manga?${params.toString()}`);
    if (!resp.ok) {
      return await searchMangaFallback(query, lang, page);
    }
    const data = (await resp.json()) as {
      data?: Array<{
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
        relationships?: Array<{ type: string; attributes?: { fileName?: string } }>;
      }>;
    };

    const list = (data.data ?? []).map((m) => {
      const a = m.attributes ?? {};
      const title = a.title?.ru || a.title?.en || Object.values(a.title ?? {})[0] || "Manga";
      const altObj = (a.altTitles ?? []).find((t) => t.ru || t.en);
      const altTitle = altObj?.ru || altObj?.en || null;
      const coverRel = (m.relationships ?? []).find((r) => r.type === "cover_art");
      const fileName = coverRel?.attributes?.fileName;
      const coverUrl = fileName
        ? `https://uploads.mangadex.org/covers/${m.id}/${fileName}.512.jpg`
        : null;
      return {
        id: m.id,
        title,
        altTitle,
        description: stripHtml(a.description?.ru || a.description?.en || ""),
        coverUrl,
        year: a.year ?? null,
        status: a.status ?? null,
        tags: (a.tags ?? []).map((t) => t.attributes?.name?.en || "").filter(Boolean).slice(0, 6),
        contentRating: a.contentRating || "safe",
        availableLanguages: a.availableTranslatedLanguages ?? [],
      };
    });
    return list.length > 0 ? list : await searchMangaFallback(query, lang, page);
  } catch {
    return await searchMangaFallback(query, lang, page);
  }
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
    const resp = await fetch(`${SHIKIMORI_API}/mangas/${encodeURIComponent(id)}`);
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
      ? rawImg.startsWith("http")
        ? rawImg
        : `https://shikimori.io${rawImg}`
      : null;
    return {
      summary: {
        id: mangaId,
        title: (lang === "ru" && m.russian) || m.name,
        altTitle: m.name !== m.russian ? m.name : null,
        description:
          stripHtml(m.description || "") +
          "\n\nПримечание: для чтения сканов глав без ограничений браузера используйте лаунчер Akari или подключите Rust-сервер akari-web.",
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
    const resp = await fetch(ANILIST_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: `query($id: Int) { Media(id: $id, type: MANGA) { id title { romaji english native } description(asHtml: false) coverImage { extraLarge large } startDate { year } status genres } }`,
        variables: { id },
      }),
    });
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
        description:
          stripHtml(m.description || "") +
          "\n\nПримечание: для чтения сканов глав без ограничений браузера используйте лаунчер Akari или подключите Rust-сервер akari-web.",
        coverUrl: m.coverImage?.extraLarge || m.coverImage?.large || null,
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

  const [mResp, cResp] = await Promise.all([
    fetch(`${MANGADEX_API}/manga/${encodeURIComponent(mangaId)}?includes[]=cover_art&includes[]=author`),
    fetch(
      `${MANGADEX_API}/manga/${encodeURIComponent(mangaId)}/feed?limit=300&order[chapter]=asc&translatedLanguage[]=ru&translatedLanguage[]=uk&translatedLanguage[]=en&includes[]=scanlation_group`
    ),
  ]);
  if (!mResp.ok) throw new Error(`MangaDex HTTP ${mResp.status}`);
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

  const resp = await fetch(`${MANGADEX_API}/at-home/server/${encodeURIComponent(chapterId)}`);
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

function countAllohaEpisodes(det: AllohaDetailData): number {
  const s1 = det.seasons?.["1"]?.episodes;
  return s1 ? Object.keys(s1).length : 1;
}

async function fetchAllohaDetail(imdbId: string): Promise<AllohaDetailData | null> {
  const cached = allohaDetailCache.get(imdbId);
  if (cached && Date.now() - cached.ts < 10 * 60_000) return cached.data;
  try {
    const resp = await fetch(`${ALLOHA_API}/?token=${ALLOHA_TOKEN}&imdb=${encodeURIComponent(imdbId)}`);
    if (!resp.ok) return null;
    const j = (await resp.json()) as { data?: AllohaDetailData | null };
    allohaDetailCache.set(imdbId, { ts: Date.now(), data: j.data ?? null });
    return j.data ?? null;
  } catch {
    return null;
  }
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
    if (!prev.imdbRating && it.imdbRating) prev.imdbRating = it.imdbRating;
    if (!prev.kpRating && it.kpRating) prev.kpRating = it.kpRating;
    if (!prev.description && it.description) prev.description = it.description;
  };

  if (q) {
    const [alRes, cmM, cmS] = await Promise.allSettled([
      fetch(`${ALLOHA_API}/?token=${ALLOHA_TOKEN}&list&name=${encodeURIComponent(q)}&page=${page}`).then((r) =>
        r.ok ? r.json() : null
      ),
      filter.kind !== "series"
        ? fetch(`${CINEMETA_BASE}/catalog/movie/top/search=${encodeURIComponent(q)}.json`).then((r) =>
            r.ok ? r.json() : null
          )
        : Promise.resolve(null),
      filter.kind !== "movie"
        ? fetch(`${CINEMETA_BASE}/catalog/series/top/search=${encodeURIComponent(q)}.json`).then((r) =>
            r.ok ? r.json() : null
          )
        : Promise.resolve(null),
    ]);

    if (alRes.status === "fulfilled" && alRes.value?.data) {
      sources.push("Alloha RU");
      hasNextPage = Boolean(alRes.value.next_page);
      for (const item of alRes.value.data as Array<{
        id_imdb?: string;
        name: string;
        original_name?: string;
        category?: string;
        genre?: string;
        year?: number;
        poster?: string;
        rating_imdb?: number;
        rating_kp?: number;
        description?: string;
        last_season?: number;
      }>) {
        if (!item.id_imdb?.startsWith("tt")) continue;
        const catLow = (item.category || "").toLowerCase();
        const gLow = (item.genre || "").toLowerCase();
        if (isCartoons && !catLow.includes("мульт") && !gLow.includes("мульт") && !gLow.includes("анимац") && !gLow.includes("animation")) {
          continue;
        }
        const k = catLow.includes("сериал") || (item.last_season ?? 0) > 0 ? "series" : "movie";
        if (filter.kind !== "all" && k !== filter.kind) continue;
        mergeItem(
          {
            id: item.id_imdb,
            kind: k,
            name: item.name,
            originalName: item.original_name ?? null,
            poster: item.poster || `https://images.metahub.space/poster/medium/${item.id_imdb}/img`,
            background: null,
            imdbRating: item.rating_imdb ? item.rating_imdb.toFixed(1) : null,
            kpRating: item.rating_kp ? item.rating_kp.toFixed(1) : null,
            releaseInfo: item.year ? String(item.year) : null,
            genres: (item.genre || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 4),
            description: item.description ?? null,
            source: "Alloha",
          },
          true
        );
      }
    }

    const pushCm = (val: { metas?: Array<{ id: string; name: string; poster?: string; background?: string; imdbRating?: string; releaseInfo?: string; year?: string; genres?: string[]; description?: string }> } | null, kind: string) => {
      if (!val?.metas?.length) return;
      if (!sources.includes("Cinemeta")) sources.push("Cinemeta");
      for (const m of val.metas) {
        if (!m.id.startsWith("tt") || !m.poster) continue;
        mergeItem({
          id: m.id,
          kind,
          name: m.name,
          poster: m.poster,
          background: m.background ?? null,
          imdbRating: m.imdbRating || null,
          releaseInfo: m.releaseInfo || m.year || null,
          genres: m.genres ?? [],
          description: m.description ?? null,
          source: "Cinemeta",
        });
      }
    };
    if (cmM.status === "fulfilled") pushCm(cmM.value, "movie");
    if (cmS.status === "fulfilled") pushCm(cmS.value, "series");
  } else {
    const cmGenre = isCartoons ? "Animation" : filter.genre || "";
    const catId = filter.sort === "rating" ? "imdbRating" : "top";
    const buildCmUrl = (mt: "movie" | "series") => {
      if (filter.year) {
        const extra = skip > 0 ? `genre=${filter.year}&skip=${skip}` : `genre=${filter.year}`;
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
      filter.kind !== "series" ? fetch(buildCmUrl("movie")).then((r) => (r.ok ? r.json() : null)) : Promise.resolve(null),
      filter.kind !== "movie" ? fetch(buildCmUrl("series")).then((r) => (r.ok ? r.json() : null)) : Promise.resolve(null),
    ]);
    const pushList = (val: { metas?: Array<{ id: string; name: string; poster?: string; background?: string; imdbRating?: string; releaseInfo?: string; year?: string; genres?: string[]; description?: string }> } | null, kind: string) => {
      if (!val?.metas?.length) return;
      if (!sources.includes("Cinemeta")) sources.push("Cinemeta");
      if (val.metas.length >= 40) hasNextPage = true;
      for (const m of val.metas) {
        if (!m.id.startsWith("tt") || !m.poster) continue;
        if (isCartoons && filter.genre && !(m.genres ?? []).some((g) => g.toLowerCase() === filter.genre!.toLowerCase())) {
          continue;
        }
        mergeItem({
          id: m.id,
          kind,
          name: m.name,
          poster: m.poster,
          background: m.background ?? null,
          imdbRating: m.imdbRating || null,
          releaseInfo: m.releaseInfo || m.year || null,
          genres: m.genres ?? [],
          description: m.description ?? null,
          source: "Cinemeta",
        });
      }
    };
    if (mRes.status === "fulfilled") pushList(mRes.value, "movie");
    if (sRes.status === "fulfilled") pushList(sRes.value, "series");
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
    fetch(`${CINEMETA_BASE}/meta/${mt}/${encodeURIComponent(imdbId)}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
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

  const episodes: CinemaEpisode[] = [];
  const seasonSet = new Set<number>();
  for (const v of m?.videos ?? []) {
    const s = v.season;
    const ep = v.episode ?? v.number;
    if (!s || !ep || s <= 0 || ep <= 0) continue;
    seasonSet.add(s);
    episodes.push({
      id: v.id,
      season: s,
      episode: ep,
      title: v.name || v.title || `Серия ${ep}`,
      overview: v.overview || v.description || null,
      thumbnail: v.thumbnail ?? null,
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
        if (epNum > 0 && !episodes.some((e) => e.season === sNum && e.episode === epNum)) {
          episodes.push({
            id: `${imdbId}:${sNum}:${epNum}`,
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
      const show = await fetch(`${TVMAZE_BASE}/lookup/shows?imdb=${encodeURIComponent(imdbId)}`).then((r) =>
        r.ok ? r.json() : null
      );
      if (show?.id) {
        const tveps = (await fetch(`${TVMAZE_BASE}/shows/${show.id}/episodes`).then((r) =>
          r.ok ? r.json() : []
        )) as Array<{ season?: number; number?: number; name?: string; summary?: string; airdate?: string; image?: { medium?: string } }>;
        for (const e of tveps) {
          if (!e.season || !e.number) continue;
          seasonSet.add(e.season);
          episodes.push({
            id: `${imdbId}:${e.season}:${e.number}`,
            season: e.season,
            episode: e.number,
            title: e.name || `Серия ${e.number}`,
            overview: e.summary ? stripHtml(e.summary) : null,
            thumbnail: e.image?.medium ?? null,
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
      poster: m?.poster || al?.poster || `https://images.metahub.space/poster/medium/${imdbId}/img`,
      background: m?.background ?? null,
      imdbRating: m?.imdbRating || (al?.rating_imdb ? al.rating_imdb.toFixed(1) : null),
      kpRating: al?.rating_kp ? al.rating_kp.toFixed(1) : null,
      releaseInfo: m?.releaseInfo || m?.year || (al?.year ? String(al.year) : null),
      genres: m?.genres ?? (al?.genre || "").split(",").map((s) => s.trim()).filter(Boolean),
      description: al?.description || m?.description || null,
      originalName: origName,
      lastSeason: al?.last_season ?? null,
      country: al?.country ?? null,
      source: m ? "Cinemeta" : "Alloha",
    },
    runtime: m?.runtime || al?.time || null,
    cast: m?.cast?.length ? m.cast : (al?.actors || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12),
    director: m?.director?.length ? m.director : (al?.directors || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 8),
    trailerYoutubeId: m?.trailers?.[0]?.source ?? null,
    trailerIframeUrl: al?.iframe_trailer || null,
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

  const resp = await fetch(embedUrl);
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
    const seasons = JSON.parse(sJson) as Array<{
      season: number;
      episodes: Array<{
        episode: string;
        hls?: string;
        audio?: { names?: string[] };
        cc?: Array<{ url?: string; name?: string }>;
      }>;
    }>;
    const ep = seasons.find((s) => s.season === season)?.episodes.find((e) => e.episode === String(episode));
    if (!ep?.hls) return [];
    hlsUrl = ep.hls;
    voiceNames = ep.audio?.names ?? [];
    ccTracks = ep.cc ?? [];
  } else {
    const m = scope.match(/hls:\s*"(https?:\/\/[^"]+\.m3u8[^"]*)"/);
    if (!m) return [];
    hlsUrl = m[1].replace(/\\\//g, "/");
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

  const mResp = await fetch(hlsUrl);
  if (!mResp.ok) return [];
  const masterText = await mResp.text();
  if (!masterText.includes("#EXTM3U")) return [];

  const maxH = Array.from(masterText.matchAll(/RESOLUTION=\d+x(\d+)/g)).reduce(
    (mx, m) => Math.max(mx, parseInt(m[1], 10) || 0),
    0
  );
  const quality = maxH >= 1900 ? "4K" : maxH >= 1000 ? "1080p" : maxH >= 700 ? "720p" : "HD";

  const subtitles: SubtitleTrack[] = [];
  for (let idx = 0; idx < ccTracks.length; idx++) {
    const cc = ccTracks[idx];
    if (!cc.url || !cc.url.startsWith("http")) continue;
    const lbl = cc.name || `Субтитры #${idx + 1}`;
    if (lbl.toLowerCase() === "delete") continue;
    const low = lbl.toLowerCase();
    subtitles.push({
      id: `collaps:cc:${idx}`,
      label: lbl,
      language: low.includes("укр") || low.includes("ukr") ? "uk" : low.includes("рус") ? "ru" : low.includes("eng") ? "en" : "und",
      url: cc.url,
      proxyUrl: null,
      default: false,
    });
  }

  const audio0Count = masterText
    .split(/\r?\n/)
    .filter((ln) => ln.startsWith("#EXT-X-MEDIA:") && ln.includes('GROUP-ID="audio0"')).length;

  const opts: CinemaStreamOption[] = [];
  if (audio0Count === 0) {
    const rewritten = rewriteCollapsM3u8Wasm(masterText, hlsUrl, [], -1);
    opts.push({
      id: `collaps:default:${season}:${episode}`,
      sourceName: `Collaps ${quality}`,
      label: `Основная озвучка [RU/UA · Прямой ${quality}]`,
      quality,
      url: hlsUrl,
      proxyUrl: createPlaylistBlobUrl(rewritten),
      streamKind: "directVideo",
      mimeType: "application/x-mpegURL",
      language: "RU",
      kind: "dub",
      adFree: true,
      sandboxStrict: false,
      subtitles,
    });
    return opts;
  }

  for (let i = 0; i < audio0Count; i++) {
    const rawName = (voiceNames[i] || `Озвучка #${i + 1}`).trim();
    if (rawName.toLowerCase() === "delete") continue;
    const cls = classifyTrackWasm(rawName);
    const rewritten = rewriteCollapsM3u8Wasm(masterText, hlsUrl, voiceNames, i);
    opts.push({
      id: `collaps:${i}:${season}:${episode}`,
      sourceName: `Collaps ${cls.tag}`,
      label: `${rawName} ${cls.tag} · Прямой ${quality}`,
      quality,
      url: hlsUrl,
      proxyUrl: createPlaylistBlobUrl(rewritten),
      streamKind: "directVideo",
      mimeType: "application/x-mpegURL",
      language: cls.language,
      kind: cls.kind,
      adFree: true,
      sandboxStrict: false,
      subtitles,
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
    fetch(`${OPENSUBTITLES_V3}/${mt}/${mt === "series" ? `${imdbId}:${s}:${e}` : imdbId}.json`).then((r) =>
      r.ok ? r.json() : null
    ),
  ]);

  const opts: CinemaStreamOption[] = [];
  let hasCollapsDirect = false;
  if (collapsRes.status === "fulfilled" && collapsRes.value.length > 0) {
    hasCollapsDirect = true;
    opts.push(...collapsRes.value);
  }

  const osSubs: SubtitleTrack[] = [];
  if (osRes.status === "fulfilled" && Array.isArray(osRes.value?.subtitles)) {
    for (const [osLang, iso, title] of [
      ["rus", "ru", "Русские"],
      ["ukr", "uk", "Українські"],
      ["eng", "en", "English"],
    ] as const) {
      let count = 0;
      for (const sub of osRes.value.subtitles as Array<{ id?: string; url?: string; lang?: string }>) {
        if (sub.lang?.toLowerCase() !== osLang || !sub.url?.startsWith("http")) continue;
        count += 1;
        osSubs.push({
          id: `os:${iso}:${sub.id || count}`,
          label: count === 1 ? title : `${title} #${count}`,
          language: iso,
          url: sub.url,
          proxyUrl: null,
          default: osSubs.length === 0,
        });
        if (count >= 2) break;
      }
    }
  }

  // Alloha embed backups (work directly over HTTPS on https://akari-anime-cloud.web.app!)
  if (allohaDet.status === "fulfilled" && allohaDet.value) {
    const det = allohaDet.value;
    const seen = new Set<string>();
    const addTr = (trId: string, rawName: string, iframe: string, quality?: string, uhd?: boolean, adv?: boolean) => {
      if (!iframe.startsWith("http")) return;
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
        const iframe = tr.iframe.includes("season=")
          ? tr.iframe
          : `${tr.iframe}${tr.iframe.includes("?") ? "&" : "?"}season=${s}&episode=${e}`;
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
      subtitles: osSubs,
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
    subtitles: osSubs,
  });

  // Merge OpenSubtitles onto direct HLS options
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

  const url = imageUrl
    ? `${TRACE_MOE}?anilistInfo&url=${encodeURIComponent(imageUrl)}`
    : `${TRACE_MOE}?anilistInfo`;
  const resp = await fetch(
    url,
    imageUrl
      ? { method: "GET" }
      : {
          method: "POST",
          headers: { "Content-Type": mimeType || "image/jpeg" },
          body: new Uint8Array(imageBytes),
        }
  );
  if (!resp.ok) throw new Error(`trace.moe HTTP ${resp.status}`);
  const data = (await resp.json()) as {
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
      matchedPass: "trace.moe (Web)",
    }));
}

export async function webSearchSafeGifs(query: string, category?: string): Promise<SafeGifItem[]> {
  const rpc = await tryRustRpc<SafeGifItem[]>("search_safe_gifs", { query, category: category ?? null });
  if (rpc.ok) return rpc.value;
  // Safe static SFW fallback when nekos.best blocks direct browser Origin without proxy
  return [
    { url: "https://nekos.best/api/v2/hug/2c6d4558-59e3-446c-8114-d8d19e5b9a22.gif", title: "Обнимашки", category: "hug", width: 498, height: 280 },
    { url: "https://nekos.best/api/v2/wave/f30c2cc3-b5a5-4d9d-9a4e-b46a203e8969.gif", title: "Привет", category: "wave", width: 498, height: 280 },
    { url: "https://nekos.best/api/v2/smile/34354728-1f90-4a84-9b70-06ef74f9d956.gif", title: "Улыбка", category: "smile", width: 498, height: 280 },
    { url: "https://nekos.best/api/v2/thumbsup/c2243d7b-e90f-41f8-b29b-2c2e13c403a3.gif", title: "Класс", category: "thumbsup", width: 498, height: 280 },
  ].filter((g) => !query || g.title.toLowerCase().includes(query.toLowerCase()) || g.category.includes(query.toLowerCase()));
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
    const resp = await fetch("/version.json");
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

// LocalStorage persistence synced with Firestore by App.tsx
export function webLoadWatchProgress(): WatchProgress[] {
  return readJson<WatchProgress[]>(LS_PROGRESS, []).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function webSaveWatchProgress(progress: WatchProgress): void {
  const list = readJson<WatchProgress[]>(LS_PROGRESS, []).filter((x) => x.anilistId !== progress.anilistId);
  list.unshift({ ...progress, updatedAt: progress.updatedAt || Date.now() });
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
    updatedAt: progress.updatedAt || Date.now(),
  });
  eps[key] = arr;
  writeJson(LS_EP_PROGRESS, eps);
}

export function webLoadAnimeEpisodesProgress(anilistId: number): EpisodeProgress[] {
  return readJson<Record<string, EpisodeProgress[]>>(LS_EP_PROGRESS, {})[String(anilistId)] ?? [];
}

export function webRemoveWatchProgress(anilistId: number): void {
  writeJson(
    LS_PROGRESS,
    readJson<WatchProgress[]>(LS_PROGRESS, []).filter((x) => x.anilistId !== anilistId)
  );
}

export function webLoadMangaProgress(): MangaProgress[] {
  return readJson<MangaProgress[]>(LS_MANGA_PROGRESS, []).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function webSaveMangaProgress(progress: MangaProgress): void {
  const list = readJson<MangaProgress[]>(LS_MANGA_PROGRESS, []).filter((x) => x.mangaId !== progress.mangaId);
  list.unshift({ ...progress, updatedAt: progress.updatedAt || Date.now() });
  writeJson(LS_MANGA_PROGRESS, list.slice(0, 200));
}

export function webLoadUserLists(status?: string | null): UserListItem[] {
  const all = readJson<UserListItem[]>(LS_LISTS, []);
  return status ? all.filter((x) => x.status === status) : all;
}

export function webUpsertUserListItem(item: UserListItem): void {
  const all = readJson<UserListItem[]>(LS_LISTS, []).filter((x) => x.anilistId !== item.anilistId);
  all.unshift(item);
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
  const payload = {
    app: "akari-web",
    version: WEB_APP_VERSION,
    exportedAt: Date.now(),
    watchProgress: webLoadWatchProgress(),
    userLists: webLoadUserLists(),
    mangaProgress: webLoadMangaProgress(),
    extra: extraJson ? JSON.parse(extraJson) : undefined,
  };
  return JSON.stringify(payload, null, 2);
}

export function webImportBackup(jsonContent: string): number {
  const data = JSON.parse(jsonContent) as {
    watchProgress?: WatchProgress[];
    userLists?: UserListItem[];
    mangaProgress?: MangaProgress[];
  };
  let count = 0;
  for (const wp of data.watchProgress ?? []) {
    webSaveWatchProgress(wp);
    count += 1;
  }
  for (const ul of data.userLists ?? []) {
    webUpsertUserListItem(ul);
    count += 1;
  }
  for (const mp of data.mangaProgress ?? []) {
    webSaveMangaProgress(mp);
    count += 1;
  }
  return count;
}

export { WEB_APP_VERSION };
