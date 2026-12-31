import { invoke } from "@tauri-apps/api/core";
import type {
  AiringScheduleEntry,
  AniSkipIntervals,
  AnimeDetail,
  AnimeLookup,
  AppIconId,
  CatalogFilter,
  CatalogResponse,
  CharacterSummary,
  CinemaAddonConfig,
  CinemaCatalogFilter,
  CinemaCatalogResponse,
  CinemaDetail,
  CinemaStreamOption,
  CinemaSuggestion,
  CustomSourceConfig,
  DiscordPresenceInput,
  DiscordRpcConfig,
  DiscordRpcStatus,
  DownloadTask,
  EnqueueDownloadRequest,
  EpisodeProgress,
  ExternalImportResult,
  FrameSearchMatch,
  HomeShowcase,
  LocalMediaItem,
  MangaDetail,
  MangaProgress,
  MangaSummary,
  MpvCommand,
  PlayEpisodeRequest,
  PlayerKind,
  PlayerLaunchResult,
  SafeGifItem,
  SearchSuggestion,
  TrackedEpisodeAlert,
  UpdateDownloadResult,
  UpdateInfo,
  UpdateProgress,
  UpdaterConfig,
  UserListItem,
  VoiceoverInfo,
  WatchProgress,
} from "../types/anime";

export async function fetchHomeShowcase(
  includeAdult: boolean,
  offlineMode: boolean,
  forceRefresh = false
): Promise<HomeShowcase> {
  return invoke<HomeShowcase>("get_home_showcase", {
    includeAdult,
    offlineMode,
    forceRefresh,
  });
}

export async function fetchCatalog(filter: CatalogFilter): Promise<CatalogResponse> {
  return invoke<CatalogResponse>("get_catalog", { filter });
}

export async function fetchSearchSuggestions(
  query: string,
  includeAdult: boolean,
  offlineMode: boolean
): Promise<SearchSuggestion[]> {
  return invoke<SearchSuggestion[]>("search_suggestions", {
    query,
    includeAdult,
    offlineMode,
  });
}

export async function fetchAnimeDetail(
  animeId: number,
  includeAdult: boolean,
  offlineMode: boolean
): Promise<AnimeDetail> {
  return invoke<AnimeDetail>("get_anime_detail", {
    animeId,
    includeAdult,
    offlineMode,
  });
}

export async function fetchSeasonCharacters(
  animeId: number,
  offlineMode: boolean
): Promise<CharacterSummary[]> {
  return invoke<CharacterSummary[]>("get_season_characters", {
    animeId,
    offlineMode,
  });
}

export async function fetchVoiceovers(
  lookup: AnimeLookup,
  forceRefresh = false
): Promise<VoiceoverInfo[]> {
  return invoke<VoiceoverInfo[]>("get_voiceovers", { lookup, forceRefresh });
}

export async function launchEpisodePlayer(
  request: PlayEpisodeRequest
): Promise<PlayerLaunchResult> {
  return invoke<PlayerLaunchResult>("play_episode", { request });
}

export async function launchLocalFilePlayer(
  path: string,
  title: string,
  player: PlayerKind
): Promise<PlayerLaunchResult> {
  return invoke<PlayerLaunchResult>("play_local_file", {
    path,
    title,
    player,
  });
}

export async function sendMpvCommand(command: MpvCommand): Promise<string> {
  return invoke<string>("mpv_ipc_control", { command });
}

export async function saveWatchProgress(progress: WatchProgress): Promise<void> {
  return invoke<void>("save_watch_progress", { progress });
}

export async function loadWatchProgress(): Promise<WatchProgress[]> {
  return invoke<WatchProgress[]>("get_watch_progress");
}

export async function loadAnimeEpisodesProgress(
  anilistId: number
): Promise<EpisodeProgress[]> {
  return invoke<EpisodeProgress[]>("get_anime_episodes_progress", { anilistId });
}

export async function removeWatchProgress(anilistId: number): Promise<void> {
  return invoke<void>("remove_watch_progress", { anilistId });
}

// --- Manga ---

export async function searchManga(
  query: string | null,
  lang: string,
  includeAdult: boolean,
  page: number,
  offlineMode: boolean
): Promise<MangaSummary[]> {
  return invoke<MangaSummary[]>("search_manga", {
    query,
    lang,
    includeAdult,
    page,
    offlineMode,
  });
}

export async function fetchMangaDetail(
  mangaId: string,
  lang: string,
  includeAdult: boolean,
  offlineMode: boolean
): Promise<MangaDetail> {
  return invoke<MangaDetail>("get_manga_detail", {
    mangaId,
    lang,
    includeAdult,
    offlineMode,
  });
}

export async function fetchMangaChapterPages(chapterId: string): Promise<string[]> {
  return invoke<string[]>("get_manga_chapter_pages", { chapterId });
}

export async function saveMangaProgress(progress: MangaProgress): Promise<void> {
  return invoke<void>("save_manga_progress", { progress });
}

export async function loadMangaProgress(): Promise<MangaProgress[]> {
  return invoke<MangaProgress[]>("get_manga_progress");
}

// --- Movies & Live-Action Series (100K+ catalog) ---

export async function fetchCinemaCatalog(
  filter: CinemaCatalogFilter
): Promise<CinemaCatalogResponse> {
  return invoke<CinemaCatalogResponse>("get_cinema_catalog", { filter });
}

export async function fetchCinemaSuggestions(
  query: string,
  kind: "all" | "movie" | "series",
  offlineMode: boolean,
  category?: "cinema" | "cartoons"
): Promise<CinemaSuggestion[]> {
  return invoke<CinemaSuggestion[]>("search_cinema_suggestions", {
    query,
    kind,
    category: category ?? null,
    offlineMode,
  });
}

export async function fetchCinemaDetail(
  kind: string,
  imdbId: string,
  offlineMode: boolean
): Promise<CinemaDetail> {
  return invoke<CinemaDetail>("get_cinema_detail", {
    kind,
    imdbId,
    offlineMode,
  });
}

export async function fetchCinemaStreams(
  kind: string,
  imdbId: string,
  season?: number,
  episode?: number
): Promise<CinemaStreamOption[]> {
  return invoke<CinemaStreamOption[]>("get_cinema_streams", {
    kind,
    imdbId,
    season: season ?? null,
    episode: episode ?? null,
  });
}

export async function loadCinemaAddons(): Promise<CinemaAddonConfig[]> {
  return invoke<CinemaAddonConfig[]>("get_cinema_addons");
}

export async function saveCinemaAddons(
  addons: CinemaAddonConfig[]
): Promise<number> {
  return invoke<number>("save_cinema_addons", { addons });
}

// --- Offline & Sources ---

export async function enqueueDownload(
  request: EnqueueDownloadRequest
): Promise<DownloadTask> {
  return invoke<DownloadTask>("enqueue_download", { request });
}

export async function listDownloads(): Promise<DownloadTask[]> {
  return invoke<DownloadTask[]>("list_downloads");
}

export async function deleteDownload(
  id: number,
  deleteFile: boolean
): Promise<void> {
  return invoke<void>("delete_download", { id, deleteFile });
}

export async function scanLocalLibrary(
  extraDir?: string
): Promise<LocalMediaItem[]> {
  return invoke<LocalMediaItem[]>("scan_local_library", {
    extraDir: extraDir || null,
  });
}

export async function getDownloadDir(): Promise<string> {
  return invoke<string>("get_download_dir");
}

export async function loadCustomSources(): Promise<CustomSourceConfig[]> {
  return invoke<CustomSourceConfig[]>("get_custom_sources");
}

export async function saveCustomSources(
  sources: CustomSourceConfig[]
): Promise<number> {
  return invoke<number>("save_custom_sources", { sources });
}

export async function clearApiCache(): Promise<number> {
  return invoke<number>("clear_cache");
}

// --- Updater & Backup ---

export async function getAppVersion(): Promise<string> {
  return invoke<string>("get_app_version");
}

export async function getUpdaterConfig(): Promise<UpdaterConfig> {
  return invoke<UpdaterConfig>("get_updater_config");
}

export async function saveUpdaterConfig(config: UpdaterConfig): Promise<UpdaterConfig> {
  return invoke<UpdaterConfig>("save_updater_config", { config });
}

export async function checkForUpdate(): Promise<UpdateInfo> {
  return invoke<UpdateInfo>("check_for_update");
}

export async function downloadAndInstallUpdate(
  assetUrl: string,
  assetName: string,
  expectedSize: number
): Promise<UpdateDownloadResult> {
  return invoke<UpdateDownloadResult>("download_and_install_update", {
    assetUrl,
    assetName,
    expectedSize,
  });
}

export async function getUpdateProgress(): Promise<UpdateProgress> {
  return invoke<UpdateProgress>("get_update_progress");
}

export async function restartApp(): Promise<void> {
  return invoke<void>("restart_app");
}

export async function toggleWindowFullscreen(): Promise<boolean> {
  return invoke<boolean>("toggle_window_fullscreen");
}

export async function exportUserBackup(extraJson?: string): Promise<string> {
  return invoke<string>("export_user_backup", { extraJson: extraJson ?? null });
}

export async function importUserBackup(jsonContent: string): Promise<number> {
  return invoke<number>("import_user_backup", { jsonContent });
}

// --- Bookmarks / Lists / Ongoing Tracker ---

export async function loadUserLists(status?: string | null): Promise<UserListItem[]> {
  return invoke<UserListItem[]>("get_user_lists", { status: status ?? null });
}

export async function upsertUserListItem(item: UserListItem): Promise<void> {
  return invoke<void>("upsert_user_list", { item });
}

export async function removeUserListItem(anilistId: number): Promise<void> {
  return invoke<void>("remove_user_list", { anilistId });
}

export async function markTrackedEpisodeSeen(anilistId: number, episode: number): Promise<void> {
  return invoke<void>("mark_tracked_episode_seen", { anilistId, episode });
}

export async function importExternalList(
  source: "shikimori" | "anilist" | "hikka",
  username: string
): Promise<ExternalImportResult> {
  return invoke<ExternalImportResult>("import_external_list", { source, username });
}

export async function checkTrackedUpdates(): Promise<TrackedEpisodeAlert[]> {
  return invoke<TrackedEpisodeAlert[]>("check_tracked_updates");
}

// --- Discord Rich Presence Studio ---

export async function getDiscordRpcConfig(): Promise<DiscordRpcConfig> {
  return invoke<DiscordRpcConfig>("get_discord_rpc_config");
}

export async function saveDiscordRpcConfig(
  config: DiscordRpcConfig
): Promise<DiscordRpcConfig> {
  return invoke<DiscordRpcConfig>("save_discord_rpc_config", { config });
}

export async function getDiscordRpcStatus(): Promise<DiscordRpcStatus> {
  return invoke<DiscordRpcStatus>("get_discord_rpc_status");
}

export async function setDiscordPresence(
  input: DiscordPresenceInput
): Promise<DiscordRpcStatus> {
  return invoke<DiscordRpcStatus>("set_discord_presence", { input });
}

export async function applyDiscordCustomNow(): Promise<DiscordRpcStatus> {
  return invoke<DiscordRpcStatus>("apply_discord_custom_now");
}

export async function clearDiscordPresence(): Promise<DiscordRpcStatus> {
  return invoke<DiscordRpcStatus>("clear_discord_presence");
}

// --- Custom App Icon ---

export async function getAppIcon(): Promise<AppIconId> {
  return invoke<AppIconId>("get_app_icon");
}

export async function setAppIconNative(iconId: AppIconId): Promise<AppIconId> {
  return invoke<AppIconId>("set_app_icon", { iconId });
}

export async function setCustomAppIconNative(
  customId: string,
  pngBytes: number[]
): Promise<AppIconId> {
  return invoke<AppIconId>("set_custom_app_icon", { customId, pngBytes });
}

export async function deleteCustomAppIconNative(
  customId: string
): Promise<AppIconId> {
  return invoke<AppIconId>("delete_custom_app_icon", { customId });
}

// --- Desktop System-Browser Google Sign-In ---

export interface DesktopGoogleAuthResult {
  idToken: string;
  email: string | null;
}

export async function startGoogleBrowserSignIn(
  mode: "login" | "register"
): Promise<DesktopGoogleAuthResult> {
  return invoke<DesktopGoogleAuthResult>("start_google_browser_sign_in", { mode });
}

export async function cancelGoogleBrowserSignIn(): Promise<void> {
  return invoke<void>("cancel_google_browser_sign_in");
}

// --- Weekly Schedule & Frame Search (v5.5.0) ---

export async function fetchWeeklySchedule(
  includeAdult: boolean,
  offlineMode: boolean,
  forceRefresh = false
): Promise<AiringScheduleEntry[]> {
  return invoke<AiringScheduleEntry[]>("get_weekly_schedule", {
    includeAdult,
    offlineMode,
    forceRefresh,
  });
}

export async function searchAnimeByFrame(
  imageBytes: number[],
  mimeType: string,
  includeAdult: boolean,
  altCropBytes?: number[] | null,
  imageUrl?: string | null
): Promise<FrameSearchMatch[]> {
  return invoke<FrameSearchMatch[]>("search_anime_by_frame", {
    imageBytes,
    mimeType,
    altCropBytes: altCropBytes ?? null,
    imageUrl: imageUrl ?? null,
    includeAdult,
  });
}

// --- Safe SFW GIFs & Desktop System Tray (v5.7.0) ---

export async function searchSafeGifs(
  query: string,
  category?: string
): Promise<SafeGifItem[]> {
  return invoke<SafeGifItem[]>("search_safe_gifs", {
    query,
    category: category ?? null,
  });
}

export async function getMinimizeToTray(): Promise<boolean> {
  return invoke<boolean>("get_minimize_to_tray");
}

export async function setMinimizeToTray(enabled: boolean): Promise<boolean> {
  return invoke<boolean>("set_minimize_to_tray", { enabled });
}

export async function fetchAniSkipIntervals(
  malId: number,
  episode: number
): Promise<AniSkipIntervals> {
  if (!Number.isFinite(malId) || malId <= 0 || !Number.isFinite(episode) || episode <= 0) {
    return { opening: null, ending: null };
  }
  try {
    return await invoke<AniSkipIntervals>("get_aniskip_intervals", {
      malId: Math.round(malId),
      episode,
    });
  } catch {
    // Web / fallback direct call to AniSkip open CORS API
    try {
      const epInt = Math.max(1, Math.round(episode));
      const resp = await fetch(
        `https://api.aniskip.com/v2/skip-times/${Math.round(malId)}/${epInt}?types=op&types=ed&types=mixed-op&types=mixed-ed&episodeLength=0`
      );
      if (!resp.ok) return { opening: null, ending: null };
      const data = (await resp.json()) as {
        results?: Array<{ skipType?: string; interval?: { startTime?: number; endTime?: number } }>;
      };
      let opening: AniSkipIntervals["opening"] = null;
      let ending: AniSkipIntervals["ending"] = null;
      for (const item of data.results || []) {
        const s = Number(item.interval?.startTime);
        const e = Number(item.interval?.endTime);
        if (!Number.isFinite(s) || !Number.isFinite(e) || e - s < 10) continue;
        if ((item.skipType === "op" || item.skipType === "mixed-op") && !opening) {
          opening = { start: s, end: e };
        } else if ((item.skipType === "ed" || item.skipType === "mixed-ed") && !ending) {
          ending = { start: s, end: e };
        }
      }
      return { opening, ending };
    } catch {
      return { opening: null, ending: null };
    }
  }
}
