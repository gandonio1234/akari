import { useEffect, useMemo, useState } from "react";
import {
  Bell,
  BellOff,
  Bookmark,
  Download,
  Heart,
  Loader2,
  Play,
  RefreshCw,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { importExternalList } from "../api/tauri";
import type { LangCode } from "../i18n/translations";
import { ContextualSearchInput } from "./ContextualSearchInput";
import type { UserListItem, UserListStatus } from "../types/anime";

interface ListsViewProps {
  items: UserListItem[];
  lang: LangCode;
  onSelectAnime: (id: number) => void;
  onUpsertItem: (item: UserListItem) => Promise<void>;
  onRemoveItem: (anilistId: number) => Promise<void>;
  onImported: (items: UserListItem[]) => Promise<void>;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

const STATUS_TABS: { id: "all" | UserListStatus | "favorite"; label: string }[] = [
  { id: "all", label: "Все" },
  { id: "watching", label: "Смотрю" },
  { id: "planned", label: "В планах" },
  { id: "completed", label: "Просмотрено" },
  { id: "favorite", label: "Избранное" },
  { id: "dropped", label: "Брошено" },
];

const STATUS_LABELS: Record<UserListStatus, string> = {
  watching: "Смотрю",
  planned: "В планах",
  completed: "Просмотрено",
  dropped: "Брошено",
};

type ExternalSource = "hikka" | "anilist" | "shikimori";

const LINKED_TRACKER_KEY = "akari_linked_tracker_v1";

interface LinkedTracker {
  source: ExternalSource;
  username: string;
  lastSyncAt: number;
}

function loadLinkedTracker(): LinkedTracker | null {
  try {
    const raw = JSON.parse(localStorage.getItem(LINKED_TRACKER_KEY) || "null");
    if (
      raw &&
      (raw.source === "hikka" || raw.source === "anilist" || raw.source === "shikimori") &&
      typeof raw.username === "string" &&
      raw.username.trim().length > 0
    ) {
      return raw as LinkedTracker;
    }
  } catch {
    // ignore
  }
  return null;
}

function sourceDisplayName(src: ExternalSource): string {
  if (src === "hikka") return "Hikka.io";
  if (src === "anilist") return "AniList";
  return "Shikimori";
}

export function ListsView({
  items,
  lang,
  onSelectAnime,
  onUpsertItem,
  onRemoveItem,
  onImported,
  onNotify,
}: ListsViewProps) {
  const [tab, setTab] = useState<"all" | UserListStatus | "favorite">("all");
  const [queryText, setQueryText] = useState("");
  const [linked, setLinked] = useState<LinkedTracker | null>(() => loadLinkedTracker());
  const [syncingLinked, setSyncingLinked] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importSource, setImportSource] = useState<ExternalSource>(
    () => loadLinkedTracker()?.source ?? "hikka"
  );
  const [importUser, setImportUser] = useState(() => loadLinkedTracker()?.username ?? "");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [openStatusId, setOpenStatusId] = useState<number | null>(null);

  useEffect(() => {
    if (!importOpen && openStatusId === null) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setImportOpen(false);
        setOpenStatusId(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [importOpen, openStatusId]);

  const counts = useMemo(() => {
    const map: Record<string, number> = {
      all: items.length,
      watching: 0,
      planned: 0,
      completed: 0,
      dropped: 0,
      favorite: 0,
    };
    for (const it of items) {
      if (map[it.status] !== undefined) map[it.status] += 1;
      if (it.favorite) map.favorite += 1;
    }
    return map;
  }, [items]);

  const matchingAcrossAll = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => {
      const hay = `${it.titleRussian || ""} ${it.titleRomaji} ${it.status}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, queryText]);

  const filtered = useMemo(() => {
    return matchingAcrossAll.filter((it) => {
      if (tab === "favorite" && !it.favorite) return false;
      if (tab !== "all" && tab !== "favorite" && it.status !== tab) return false;
      return true;
    });
  }, [matchingAcrossAll, tab]);

  async function syncFromSource(source: ExternalSource, username: string, closeModal: boolean) {
    const clean = username.trim();
    if (!clean) return;
    if (closeModal) setImporting(true);
    else setSyncingLinked(true);
    setImportError(null);
    try {
      const res = await importExternalList(source, clean);
      if (res.imported === 0) {
        const msg = `В открытом списке ${sourceDisplayName(source)} пользователя «${res.username}» тайтлы не найдены.`;
        if (closeModal) setImportError(msg);
        else onNotify(msg, "error");
        return;
      }
      await onImported(res.items);
      const nextLinked: LinkedTracker = {
        source,
        username: res.username,
        lastSyncAt: Date.now(),
      };
      setLinked(nextLinked);
      localStorage.setItem(LINKED_TRACKER_KEY, JSON.stringify(nextLinked));
      onNotify(
        `Синхронизировано ${res.imported} аниме с ${sourceDisplayName(source)} (${res.username})`
      );
      if (closeModal) {
        setImportOpen(false);
      }
    } catch (err) {
      if (closeModal) setImportError(String(err));
      else onNotify(String(err), "error");
    } finally {
      setImporting(false);
      setSyncingLinked(false);
    }
  }

  async function handleRunImport(e: React.FormEvent) {
    e.preventDefault();
    await syncFromSource(importSource, importUser, true);
  }

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-5">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">
              Мои списки и закладки
            </h1>
            <p className="mt-0.5 text-xs text-muted">
              Хранятся локально и автоматически синхронизируются с аккаунтом на всех устройствах
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {linked && (
              <button
                type="button"
                disabled={syncingLinked}
                onClick={() => void syncFromSource(linked.source, linked.username, false)}
                title={`Обновить список из ${sourceDisplayName(linked.source)} (${linked.username})`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-accent/50 bg-accent/10 px-3 py-2 text-xs font-semibold text-accent transition-colors hover:bg-accent/20 disabled:opacity-50"
              >
                <RefreshCw size={13} className={syncingLinked ? "animate-spin" : ""} />
                <span>
                  Синхр. {sourceDisplayName(linked.source)} ({linked.username})
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setImportError(null);
                setImportOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-strong"
            >
              <Download size={14} />
              <span>Hikka / AniList / Shikimori</span>
            </button>
          </div>
        </div>

        {/* Status Tabs + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-line pb-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_TABS.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-line bg-surface text-muted hover:text-ink"
                  }`}
                >
                  <span>{t.label}</span>
                  <span className="rounded bg-canvas/80 px-1.5 py-0.5 text-[10px] tabular-nums text-muted">
                    {counts[t.id] ?? 0}
                  </span>
                </button>
              );
            })}
          </div>

          <ContextualSearchInput
            value={queryText}
            onChange={setQueryText}
            placeholder="Поиск в моих списках..."
            shortcutTarget
            debounceMs={150}
            className="w-full sm:w-64"
          />
        </div>

        {/* Empty State */}
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-surface/40 px-6 py-16 text-center">
            <Bookmark size={28} className="mb-3 text-muted/60" />
            <h2 className="text-sm font-semibold text-ink">
              {items.length === 0
                ? "Список пока пуст"
                : "В этой категории ничего не найдено"}
            </h2>
            {queryText.trim() && matchingAcrossAll.length > 0 && tab !== "all" && (
              <button
                type="button"
                onClick={() => setTab("all")}
                className="mt-2 rounded-md border border-accent/50 bg-accent/10 px-3 py-1 text-xs font-medium text-accent hover:bg-accent/20"
              >
                Найдено в других вкладках: {matchingAcrossAll.length} — показать все
              </button>
            )}
            <p className="mt-1 max-w-sm text-xs text-muted">
              Откройте любое аниме и нажмите «В список» или перенесите всю коллекцию в
              один клик с Shikimori или AniList.
            </p>
            {items.length === 0 && (
              <button
                type="button"
                onClick={() => {
                  setImportError(null);
                  setImportOpen(true);
                }}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
              >
                <Download size={14} />
                <span>Импортировать список</span>
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((item) => {
              const title =
                (lang === "ru" || lang === "uk") && item.titleRussian
                  ? item.titleRussian
                  : item.titleRomaji;
              return (
                <article
                  key={item.anilistId}
                  className="flex gap-3 rounded-xl border border-line bg-surface p-3 transition-colors hover:border-accent/50"
                >
                  <button
                    type="button"
                    onClick={() => onSelectAnime(item.anilistId)}
                    className="relative h-28 w-20 shrink-0 overflow-hidden rounded-lg bg-elevated"
                  >
                    {item.coverImage ? (
                      <img
                        src={item.coverImage}
                        alt={title}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-muted">
                        <Play size={18} />
                      </div>
                    )}
                    {item.averageScore != null && item.averageScore > 0 && (
                      <span className="absolute bottom-1 left-1 inline-flex items-center gap-0.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-accent">
                        <Star size={9} className="fill-accent" />
                        {(item.averageScore / 10).toFixed(1)}
                      </span>
                    )}
                  </button>

                  <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
                    <div>
                      <button
                        type="button"
                        onClick={() => onSelectAnime(item.anilistId)}
                        className="line-clamp-2 text-left text-sm font-semibold leading-snug text-ink hover:text-accent"
                      >
                        {title}
                      </button>
                      <p className="mt-0.5 text-[11px] tabular-nums text-muted">
                        {item.lastKnownEpisode > 0
                          ? `Просмотрено серий: ${item.lastKnownEpisode}${
                              item.totalEpisodes ? ` / ${item.totalEpisodes}` : ""
                            }`
                          : item.totalEpisodes
                            ? `Всего серий: ${item.totalEpisodes}`
                            : STATUS_LABELS[item.status]}
                      </p>
                    </div>

                    <div className="relative flex flex-wrap items-center gap-1.5">
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() =>
                            setOpenStatusId((cur) =>
                              cur === item.anilistId ? null : item.anilistId
                            )
                          }
                          className="rounded-md border border-line bg-canvas px-2.5 py-1 text-[11px] font-medium text-ink transition-colors hover:border-accent"
                        >
                          {STATUS_LABELS[item.status]}
                        </button>
                        {openStatusId === item.anilistId && (
                          <>
                            <div
                              className="fixed inset-0 z-20"
                              onClick={() => setOpenStatusId(null)}
                            />
                            <div className="absolute left-0 top-full z-30 mt-1 w-36 rounded-lg border border-line bg-surface p-1 shadow-xl">
                              {(["watching", "planned", "completed", "dropped"] as const).map(
                                (st) => (
                                  <button
                                    key={st}
                                    type="button"
                                    onClick={() => {
                                      setOpenStatusId(null);
                                      void onUpsertItem({
                                        ...item,
                                        status: st,
                                        updatedAt: Math.floor(Date.now() / 1000),
                                      });
                                    }}
                                    className={`block w-full rounded px-2 py-1 text-left text-[11px] ${
                                      item.status === st
                                        ? "bg-accent/15 font-semibold text-accent"
                                        : "text-ink hover:bg-elevated"
                                    }`}
                                  >
                                    {STATUS_LABELS[st]}
                                  </button>
                                )
                              )}
                            </div>
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        title={
                          item.favorite ? "Убрать из избранного" : "В избранное"
                        }
                        onClick={() =>
                          void onUpsertItem({
                            ...item,
                            favorite: !item.favorite,
                            updatedAt: Math.floor(Date.now() / 1000),
                          })
                        }
                        className={`rounded-md border p-1.5 transition-colors ${
                          item.favorite
                            ? "border-rosewarn/60 bg-rosewarn/15 text-rosewarn"
                            : "border-line bg-canvas text-muted hover:text-ink"
                        }`}
                      >
                        <Heart
                          size={12}
                          className={item.favorite ? "fill-current" : ""}
                        />
                      </button>

                      <button
                        type="button"
                        title={
                          item.trackEpisodes
                            ? "Выключить уведомления о новых сериях"
                            : "Уведомлять о новых сериях онгоинга"
                        }
                        onClick={() =>
                          void onUpsertItem({
                            ...item,
                            trackEpisodes: !item.trackEpisodes,
                            updatedAt: Math.floor(Date.now() / 1000),
                          })
                        }
                        className={`rounded-md border p-1.5 transition-colors ${
                          item.trackEpisodes
                            ? "border-accent/60 bg-accent/15 text-accent"
                            : "border-line bg-canvas text-muted hover:text-ink"
                        }`}
                      >
                        {item.trackEpisodes ? (
                          <Bell size={12} />
                        ) : (
                          <BellOff size={12} />
                        )}
                      </button>

                      <button
                        type="button"
                        title="Удалить из списка"
                        onClick={() => void onRemoveItem(item.anilistId)}
                        className="ml-auto rounded-md border border-line bg-canvas p-1.5 text-muted hover:border-rosewarn/50 hover:text-rosewarn"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Shikimori / AniList Import Modal */}
      {importOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Импорт списка аниме"
          onClick={(e) => {
            if (e.target === e.currentTarget) setImportOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-line bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-3.5">
              <h2 className="text-sm font-bold text-ink">
                Синхронизация с Hikka, AniList или Shikimori
              </h2>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded p-1 text-muted hover:bg-elevated hover:text-ink"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={(e) => void handleRunImport(e)} className="space-y-4 p-4">
              <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-line bg-canvas p-1">
                {(
                  [
                    { id: "hikka", label: "Hikka.io" },
                    { id: "anilist", label: "AniList" },
                    { id: "shikimori", label: "Shikimori" },
                  ] as { id: ExternalSource; label: string }[]
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setImportSource(s.id)}
                    className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                      importSource === s.id
                        ? "bg-accent text-accent-ink"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Публичный никнейм (
                  {importSource === "hikka"
                    ? "hikka.io"
                    : importSource === "anilist"
                    ? "anilist.co"
                    : "shikimori.one"}
                  )
                </label>
                <input
                  type="text"
                  required
                  value={importUser}
                  onChange={(e) => setImportUser(e.target.value)}
                  placeholder="Например: your_nickname"
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-muted">
                  Пароль не нужен — загружаются только публичные списки «Смотрю»,
                  «В планах», «Просмотрено» и «Брошено».
                </p>
              </div>

              {importError && (
                <div className="rounded-lg border border-rosewarn/40 bg-rosewarn/10 px-3 py-2 text-xs text-rosewarn">
                  {importError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  className="rounded-lg border border-line bg-elevated px-3.5 py-2 text-xs font-medium text-ink"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={importing || !importUser.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-50"
                >
                  {importing ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Download size={14} />
                  )}
                  <span>{importing ? "Импорт..." : "Импортировать"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
