import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FolderDown,
  FolderUp,
  Github,
  Loader2,
  RefreshCw,
  RotateCw,
  Save,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  checkForUpdate,
  downloadAndInstallUpdate,
  exportUserBackup,
  getAppVersion,
  getUpdaterConfig,
  getUpdateProgress,
  importUserBackup,
  restartApp,
  saveUpdaterConfig,
} from "../api/tauri";
import type {
  UpdateDownloadResult,
  UpdateInfo,
  UpdateProgress,
  UpdaterConfig,
} from "../types/anime";

interface UpdateModalProps {
  initialInfo: UpdateInfo | null;
  appVersion?: string;
  onClose: () => void;
  onUpdateFound: (info: UpdateInfo | null) => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
  onHistoryRestored: () => void;
}

function formatMb(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  return `${(bytes / 1_048_576).toFixed(1)} МБ`;
}

export function UpdateModal({
  initialInfo,
  appVersion = "5.9.0",
  onClose,
  onUpdateFound,
  onNotify,
  onHistoryRestored,
}: UpdateModalProps) {
  const [version, setVersion] = useState<string>(appVersion);
  const [info, setInfo] = useState<UpdateInfo | null>(initialInfo);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<UpdateDownloadResult | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [config, setConfig] = useState<UpdaterConfig>({
    repo: "gandonio1234/akari",
    token: "",
  });
  const [savingCfg, setSavingCfg] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);

  const androidBridge =
    typeof window !== "undefined"
      ? (
          window as unknown as {
            AkariAndroid?: {
              installApk?: (path: string) => boolean;
            };
          }
        ).AkariAndroid
      : undefined;

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    void getAppVersion()
      .then((v) => {
        if (!cancelled) setVersion(v);
      })
      .catch(() => {});
    void getUpdaterConfig()
      .then((cfg) => {
        if (!cancelled) setConfig(cfg);
      })
      .catch(() => {});
    const w = window as unknown as {
      __akariInstallError?: (msg: string) => void;
    };
    w.__akariInstallError = (msg: string) => {
      if (cancelled) return;
      setErrorMsg(msg);
      onNotify(msg, "error");
    };
    if (!initialInfo) {
      void handleCheck(() => cancelled);
    }
    return () => {
      cancelled = true;
      mountedRef.current = false;
      delete w.__akariInstallError;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!downloading) return;
    const id = window.setInterval(() => {
      void getUpdateProgress()
        .then((p) => {
          if (mountedRef.current) setProgress(p);
        })
        .catch(() => {});
    }, 300);
    return () => window.clearInterval(id);
  }, [downloading]);

  async function handleCheck(isCancelled?: () => boolean) {
    setChecking(true);
    setErrorMsg(null);
    setResult(null);
    try {
      const next = await checkForUpdate();
      if (isCancelled?.() || !mountedRef.current) return;
      setInfo(next);
      onUpdateFound(next.hasUpdate ? next : null);
      if (!next.hasUpdate) {
        onNotify(`У вас уже последняя версия (v${next.currentVersion})`);
      }
    } catch (e) {
      if (isCancelled?.() || !mountedRef.current) return;
      setErrorMsg(String(e));
    } finally {
      if (!isCancelled?.() && mountedRef.current) {
        setChecking(false);
      }
    }
  }

  async function handleDownloadAndInstall() {
    if (!info?.assetUrl || !info.assetName) {
      setErrorMsg("Для вашей платформы в этом релизе не найден установочный файл.");
      return;
    }
    setDownloading(true);
    setErrorMsg(null);
    setResult(null);
    try {
      const res = await downloadAndInstallUpdate(
        info.assetUrl,
        info.assetName,
        info.assetSize
      );
      setResult(res);
      setProgress(await getUpdateProgress().catch(() => null));
      if (res.action === "android_install" && androidBridge?.installApk) {
        const started = androidBridge.installApk(res.path);
        if (!started) {
          onNotify(
            "APK скачан. Разрешите установку из неизвестных источников для Akari и повторите.",
            "error"
          );
        }
      }
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setDownloading(false);
    }
  }

  async function handleSaveConfig() {
    setSavingCfg(true);
    setErrorMsg(null);
    try {
      const saved = await saveUpdaterConfig(config);
      setConfig(saved);
      onNotify(`Репозиторий сохранён: ${saved.repo}`);
      setSettingsOpen(false);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setSavingCfg(false);
    }
  }

  async function handleExportBackup() {
    setBackupBusy(true);
    try {
      const extra = JSON.stringify({
        theme: localStorage.getItem("akari_theme"),
        lang: localStorage.getItem("akari_lang"),
        autoSkip: localStorage.getItem("akari_auto_skip"),
        watchQueue: localStorage.getItem("akari_watch_queue"),
        watchStreak: localStorage.getItem("akari_watch_streak_v1"),
        favStudios: localStorage.getItem("akari_favorite_studios"),
        preferredQuality: localStorage.getItem("akari_preferred_quality"),
        appIcon: localStorage.getItem("akari_app_icon"),
        perfMode: localStorage.getItem("akari_perf_mode"),
      });
      const json = await exportUserBackup(extra);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `akari-backup-${stamp}.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify("Резервная копия истории и настроек сохранена");
    } catch (e) {
      onNotify(`Ошибка копии: ${String(e)}`, "error");
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleImportBackup(file: File | undefined) {
    if (!file) return;
    setBackupBusy(true);
    try {
      const text = await file.text();
      const restored = await importUserBackup(text);
      try {
        const parsed = JSON.parse(text);
        const fe = parsed?.frontendState;
        if (fe && typeof fe === "object") {
          const validStr = (v: unknown, maxLen: number) =>
            typeof v === "string" && v.length > 0 && v.length <= maxLen;
          if (validStr(fe.theme, 40)) localStorage.setItem("akari_theme", fe.theme);
          if (validStr(fe.lang, 8)) localStorage.setItem("akari_lang", fe.lang);
          if (fe.autoSkip === "0" || fe.autoSkip === "1") localStorage.setItem("akari_auto_skip", fe.autoSkip);
          if (validStr(fe.watchQueue, 200_000)) {
            JSON.parse(fe.watchQueue);
            localStorage.setItem("akari_watch_queue", fe.watchQueue);
          }
          if (validStr(fe.watchStreak, 200_000)) {
            JSON.parse(fe.watchStreak);
            localStorage.setItem("akari_watch_streak_v1", fe.watchStreak);
          }
          if (validStr(fe.favStudios, 20_000)) {
            JSON.parse(fe.favStudios);
            localStorage.setItem("akari_favorite_studios", fe.favStudios);
          }
          if (validStr(fe.preferredQuality, 20)) localStorage.setItem("akari_preferred_quality", fe.preferredQuality);
          if (validStr(fe.appIcon, 64)) localStorage.setItem("akari_app_icon", fe.appIcon);
          if (fe.perfMode === "auto" || fe.perfMode === "lite" || fe.perfMode === "full") {
            localStorage.setItem("akari_perf_mode", fe.perfMode);
          }
        }
      } catch {
        // ignore optional frontend state
      }
      onHistoryRestored();
      onNotify(`Восстановлено записей: ${restored}`);
    } catch (e) {
      onNotify(`Ошибка восстановления: ${String(e)}`, "error");
    } finally {
      setBackupBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const pct = progress?.progressPct ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-3.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Обновления Akari"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/15 text-accent">
              <ArrowDownToLine size={17} />
            </div>
            <div>
              <h2 className="text-sm font-bold tracking-tight text-ink sm:text-base">
                Обновления и резервная копия
              </h2>
              <p className="text-[11px] text-muted">
                Текущая версия:{" "}
                <span className="font-semibold tabular-nums text-ink">
                  v{version}
                </span>{" "}
                · {config.repo}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="space-y-4 overflow-y-auto p-4 sm:p-5">
          {/* Safety Guarantee */}
          <div className="flex items-start gap-2.5 rounded-lg border border-accent/30 bg-accent/10 px-3 py-2.5 text-xs text-ink">
            <ShieldCheck size={16} className="mt-0.5 shrink-0 text-accent" />
            <span>
              Все ваши серии, точное место просмотра, манга, очередь и настройки
              хранятся отдельно от приложения и сохраняются при обновлении.
            </span>
          </div>

          {/* Update Status Card */}
          <div className="space-y-3 rounded-lg border border-line bg-canvas/60 p-3.5">
            {info?.hasUpdate ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="inline-flex items-center gap-1 rounded bg-accent px-2 py-0.5 text-[10px] font-bold text-accent-ink">
                      Новая версия
                    </span>
                    <p className="mt-1 text-sm font-bold text-ink">
                      {info.releaseName || `Akari v${info.latestVersion}`}
                    </p>
                  </div>
                  {info.assetSize > 0 && (
                    <span className="shrink-0 rounded border border-line bg-surface px-2 py-1 text-[11px] tabular-nums text-muted">
                      {formatMb(info.assetSize)}
                    </span>
                  )}
                </div>
                {info.changelog.trim().length > 0 && (
                  <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded border border-line/70 bg-surface p-2.5 font-sans text-[11px] leading-relaxed text-muted">
                    {info.changelog}
                  </pre>
                )}
              </>
            ) : info ? (
              <div className="flex items-center gap-2 text-xs text-ink">
                <CheckCircle2 size={16} className="shrink-0 text-accent" />
                <span>
                  У вас установлена актуальная версия{" "}
                  <strong>v{info.currentVersion}</strong>.
                </span>
              </div>
            ) : (
              <p className="text-xs text-muted">
                Нажмите «Проверить обновления», чтобы сверить установленную
                версию с репозиторием GitHub.
              </p>
            )}

            {/* Download Progress */}
            {downloading && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>{progress?.message || "Скачивание..."}</span>
                  <span className="tabular-nums text-accent">{pct}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-elevated">
                  <div
                    className="h-full bg-accent transition-[width] duration-200"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            )}

            {/* Success Result */}
            {result && (
              <div className="space-y-2 rounded-md border border-accent/40 bg-accent/10 p-3 text-xs text-ink">
                <p>{result.message}</p>
                {result.action === "android_install" && androidBridge?.installApk && (
                  <button
                    type="button"
                    onClick={() => androidBridge.installApk?.(result.path)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink"
                  >
                    <Download size={13} />
                    <span>Открыть установщик APK</span>
                  </button>
                )}
                {(result.action === "linux_replaced" ||
                  result.action === "windows_replaced") && (
                  <button
                    type="button"
                    onClick={() => void restartApp()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink"
                  >
                    <RotateCw size={13} />
                    <span>Перезапустить Akari</span>
                  </button>
                )}
              </div>
            )}

            {errorMsg && (
              <div className="rounded-md border border-rosewarn/50 bg-rosewarn/10 px-3 py-2 text-xs text-rosewarn">
                {errorMsg}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <button
                type="button"
                disabled={checking || downloading}
                onClick={() => void handleCheck()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-accent disabled:opacity-50"
              >
                {checking ? (
                  <Loader2 size={14} className="animate-spin text-accent" />
                ) : (
                  <RefreshCw size={14} />
                )}
                <span>{checking ? "Проверка..." : "Проверить обновления"}</span>
              </button>

              {info?.hasUpdate && info.assetUrl && (
                <button
                  type="button"
                  disabled={downloading || checking}
                  onClick={() => void handleDownloadAndInstall()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-strong disabled:opacity-50"
                >
                  {downloading ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Download size={14} />
                  )}
                  <span>
                    {downloading ? "Загрузка..." : `Обновить до v${info.latestVersion}`}
                  </span>
                </button>
              )}

              {info?.htmlUrl && (
                <a
                  href={info.htmlUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-2 text-xs text-muted hover:text-ink"
                  title="Открыть релиз на GitHub"
                >
                  <ExternalLink size={13} />
                </a>
              )}
            </div>
          </div>

          {/* Progress Backup / Restore */}
          <div className="space-y-2.5 rounded-lg border border-line bg-canvas/60 p-3.5">
            <p className="text-xs font-semibold text-ink">
              Резервная копия прогресса
            </p>
            <p className="text-[11px] text-muted">
              Сохраните файл со всей историей аниме (включая «Клинок, рассекающий
              демонов» и др.), мангой, очередью и темой — его можно перенести на
              любое устройство.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => void handleExportBackup()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
              >
                {backupBusy ? (
                  <Loader2 size={14} className="shrink-0 animate-spin text-accent" />
                ) : (
                  <FolderDown size={14} className="shrink-0 text-accent" />
                )}
                <span>Сохранить</span>
              </button>
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
              >
                {backupBusy ? (
                  <Loader2 size={14} className="shrink-0 animate-spin text-accent" />
                ) : (
                  <FolderUp size={14} className="text-accent" />
                )}
                <span>Восстановить</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => void handleImportBackup(e.target.files?.[0])}
              />
            </div>
          </div>

          {/* Collapsible GitHub Repo Settings (for Private Repo read-only token) */}
          <div className="rounded-lg border border-line bg-canvas/40">
            <button
              type="button"
              onClick={() => setSettingsOpen((v) => !v)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-muted hover:text-ink"
            >
              <span className="inline-flex items-center gap-2">
                <Github size={14} />
                <span>Настройки репозитория GitHub</span>
              </span>
              {settingsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            {settingsOpen && (
              <div className="space-y-2.5 border-t border-line px-3.5 pb-3.5 pt-3 text-xs">
                <div>
                  <label className="mb-1 block text-[11px] text-muted">
                    Репозиторий (owner/repo)
                  </label>
                  <input
                    type="text"
                    value={config.repo}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, repo: e.target.value }))
                    }
                    placeholder="gandonio1234/akari"
                    className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-muted">
                    Токен чтения GitHub (только для закрытого репозитория)
                  </label>
                  <input
                    type="password"
                    value={config.token}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, token: e.target.value }))
                    }
                    placeholder="github_pat_... (хранится только локально)"
                    className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={savingCfg}
                  onClick={() => void handleSaveConfig()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-50"
                >
                  <Save size={13} />
                  <span>{savingCfg ? "Сохранение..." : "Сохранить настройки"}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
