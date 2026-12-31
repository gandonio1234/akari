import { useEffect, useMemo, useState } from "react";
import { ContextualSearchInput } from "./ContextualSearchInput";
import {
  CheckCircle2,
  Download,
  FolderOpen,
  HardDrive,
  ListVideo,
  Loader2,
  Play,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  deleteDownload,
  getDownloadDir,
  launchLocalFilePlayer,
  listDownloads,
  scanLocalLibrary,
} from "../api/tauri";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import type {
  DownloadTask,
  LocalMediaItem,
  StreamResult,
  WatchQueueItem,
} from "../types/anime";

interface OfflineQueueViewProps {
  lang: LangCode;
  watchQueue: WatchQueueItem[];
  onPlayQueueItem: (index: number) => void;
  onRemoveQueueItem: (id: string) => void;
  onClearQueue: () => void;
  onPlayLocalStream: (stream: StreamResult) => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export function OfflineQueueView({
  lang,
  watchQueue,
  onPlayQueueItem,
  onRemoveQueueItem,
  onClearQueue,
  onPlayLocalStream,
  onNotify,
}: OfflineQueueViewProps) {
  const t = DICTIONARIES[lang];
  const [downloads, setDownloads] = useState<DownloadTask[]>([]);
  const [localFiles, setLocalFiles] = useState<LocalMediaItem[]>([]);
  const [downloadDir, setDownloadDir] = useState<string>("");
  const [extraFolder, setExtraFolder] = useState<string>(
    () => localStorage.getItem("akari_extra_folder") ?? ""
  );
  const [scanning, setScanning] = useState(false);
  const [offlineQuery, setOfflineQuery] = useState("");

  async function refreshDownloads() {
    try {
      const list = await listDownloads();
      setDownloads(list);
    } catch {
      // ignore transient errors
    }
  }

  async function refreshLocal(folderOverride?: string) {
    setScanning(true);
    try {
      const target = folderOverride ?? extraFolder;
      localStorage.setItem("akari_extra_folder", target);
      const files = await scanLocalLibrary(target || undefined);
      setLocalFiles(files);
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setScanning(false);
    }
  }

  useEffect(() => {
    void getDownloadDir().then(setDownloadDir).catch(() => {});
    void refreshDownloads();
    void refreshLocal();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshDownloads();
    }, 3000);
    return () => window.clearInterval(timer);
  }, []);

  const qNorm = offlineQuery.trim().toLowerCase();
  const filteredQueue = useMemo(
    () =>
      qNorm
        ? watchQueue.filter((item) =>
            `${item.anime.titleRussian || ""} ${item.anime.titleRomaji} ${item.voiceoverName}`
              .toLowerCase()
              .includes(qNorm)
          )
        : watchQueue,
    [watchQueue, qNorm]
  );
  const filteredDownloads = useMemo(
    () =>
      qNorm
        ? downloads.filter((dl) =>
            `${dl.animeTitle} ${dl.voiceoverName} ${dl.status}`
              .toLowerCase()
              .includes(qNorm)
          )
        : downloads,
    [downloads, qNorm]
  );
  const filteredLocal = useMemo(
    () =>
      qNorm
        ? localFiles.filter((f) =>
            `${f.fileName} ${f.folderName}`.toLowerCase().includes(qNorm)
          )
        : localFiles,
    [localFiles, qNorm]
  );

  async function openLocalInCinema(path: string, title: string) {
    try {
      const res = await launchLocalFilePlayer(path, title, "webView");
      onPlayLocalStream(res.stream);
    } catch (e) {
      onNotify(String(e), "error");
    }
  }

  async function handleDeleteDownload(id: number) {
    try {
      await deleteDownload(id, true);
      await refreshDownloads();
      await refreshLocal();
    } catch (e) {
      onNotify(String(e), "error");
    }
  }

  return (
    <main className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto max-w-6xl space-y-6 sm:space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">
              Офлайн и очередь
            </h1>
            <p className="text-xs text-muted">
              Поиск одновременно по очереди, загрузкам и локальным файлам
            </p>
          </div>
          <ContextualSearchInput
            value={offlineQuery}
            onChange={setOfflineQuery}
            placeholder="Поиск по файлам, загрузкам..."
            shortcutTarget
            debounceMs={150}
            className="w-full sm:w-72"
          />
        </div>

        {/* 1. Sequential Watch Queue */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ListVideo size={18} className="text-accent" />
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {t.watchQueueTitle}
              </h2>
              <span className="rounded bg-elevated px-2 py-0.5 text-xs tabular-nums text-muted">
                {filteredQueue.length}
              </span>
            </div>

            {watchQueue.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onPlayQueueItem(0)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                >
                  <Play size={13} className="fill-current" />
                  <span>{t.playQueueSequential}</span>
                </button>
                <button
                  type="button"
                  onClick={onClearQueue}
                  className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-muted hover:text-ink"
                >
                  {t.reset}
                </button>
              </div>
            )}
          </div>

          {filteredQueue.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line bg-surface/50 px-5 py-7 text-center text-xs text-muted">
              {qNorm ? "В очереди совпадений нет" : t.emptyQueue}
            </div>
          ) : (
            <div className="divide-y divide-line/60 rounded-lg border border-line bg-surface">
              {filteredQueue.map((item, idx) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="w-5 text-center text-xs font-semibold tabular-nums text-muted">
                      {idx + 1}
                    </span>
                    {item.coverImage && (
                      <img
                        src={item.coverImage}
                        alt=""
                        className="h-10 w-7 shrink-0 rounded object-cover"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink">
                        {item.anime.titleRussian || item.anime.titleRomaji}
                      </p>
                      <p className="text-xs text-muted">
                        {t.epShort} {item.episode} · {item.voiceoverName} ·{" "}
                        {item.quality}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const realIdx = watchQueue.findIndex((w) => w.id === item.id);
                        if (realIdx >= 0) onPlayQueueItem(realIdx);
                      }}
                      className="rounded-md bg-accent/15 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/25"
                    >
                      {t.watchNow}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveQueueItem(item.id)}
                      aria-label="Remove from queue"
                      className="rounded p-1.5 text-muted hover:text-rosewarn"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 2. Sequential Offline Download Queue */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Download size={18} className="text-accent" />
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {t.downloadQueueTitle}
              </h2>
            </div>
            {downloadDir && (
              <span className="max-w-full truncate text-[11px] text-muted sm:text-xs">
                {downloadDir}
              </span>
            )}
          </div>

          {filteredDownloads.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line bg-surface/50 px-5 py-7 text-center text-xs text-muted">
              {qNorm ? "В загрузках совпадений нет" : t.emptyDownloads}
            </div>
          ) : (
            <div className="divide-y divide-line/60 rounded-lg border border-line bg-surface">
              {filteredDownloads.map((dl) => (
                <div
                  key={dl.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {dl.status === "completed" ? (
                      <CheckCircle2 size={16} className="shrink-0 text-accent" />
                    ) : dl.status === "downloading" ? (
                      <Loader2
                        size={16}
                        className="shrink-0 animate-spin text-accent"
                      />
                    ) : dl.status === "failed" ? (
                      <XCircle size={16} className="shrink-0 text-rosewarn" />
                    ) : (
                      <Download size={16} className="shrink-0 text-muted" />
                    )}

                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-ink">
                        {dl.animeTitle} — {t.epShort} {dl.episode}
                      </p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                        <span>
                          {dl.voiceoverName} · {dl.quality}
                        </span>
                        {dl.fileSizeBytes > 0 && (
                          <span>{formatBytes(dl.fileSizeBytes)}</span>
                        )}
                        {dl.errorMsg && (
                          <span className="text-rosewarn">{dl.errorMsg}</span>
                        )}
                      </div>
                      {dl.status === "downloading" && (
                        <div className="mt-1.5 h-1.5 w-48 overflow-hidden rounded bg-elevated">
                          <div
                            className="h-full bg-accent transition-[width] duration-200"
                            style={{ width: `${dl.progressPct}%` }}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {dl.status === "completed" && dl.localPath && (
                      <button
                        type="button"
                        onClick={() =>
                          void openLocalInCinema(
                            dl.localPath!,
                            `${dl.animeTitle} — ${t.epShort} ${dl.episode}`
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                      >
                        <Play size={12} className="fill-current" />
                        <span>{t.watchNow}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDeleteDownload(dl.id)}
                      aria-label="Delete download"
                      className="rounded p-1.5 text-muted hover:text-rosewarn"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 3. Local Library Folder Scanner */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <HardDrive size={18} className="text-accent" />
              <h2 className="text-lg font-semibold tracking-tight text-ink">
                {t.localFilesTitle}
              </h2>
            </div>

            <div className="flex w-full max-w-md items-center gap-2">
              <div className="relative flex-1">
                <FolderOpen
                  size={14}
                  className="pointer-events-none absolute left-2.5 top-2.5 text-muted"
                />
                <input
                  type="text"
                  value={extraFolder}
                  onChange={(e) => setExtraFolder(e.target.value)}
                  placeholder={t.localFolderPlaceholder}
                  className="w-full rounded-md border border-line bg-surface py-1.5 pl-8 pr-3 text-xs text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none"
                />
              </div>
              <button
                type="button"
                disabled={scanning}
                onClick={() => void refreshLocal(extraFolder)}
                className="inline-flex items-center gap-1.5 rounded-md border border-line bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:border-accent"
              >
                <RefreshCw
                  size={13}
                  className={scanning ? "animate-spin text-accent" : ""}
                />
                <span>{t.scanFolder}</span>
              </button>
            </div>
          </div>

          {filteredLocal.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line bg-surface/50 px-5 py-7 text-center text-xs text-muted">
              {qNorm ? "В локальных файлах совпадений нет" : t.emptyLocal}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredLocal.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => void openLocalInCinema(file.path, file.fileName)}
                  className="flex items-center justify-between gap-3 rounded-lg border border-line bg-surface px-3.5 py-3 text-left transition-colors hover:border-accent"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-ink">
                      {file.fileName}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-muted">
                      {file.folderName} · {formatBytes(file.sizeBytes)}
                    </p>
                  </div>
                  <Play size={15} className="shrink-0 text-accent" />
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
