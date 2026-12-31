import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Loader2,
  Rows3,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  fetchMangaChapterPages,
  fetchMangaDetail,
  loadMangaProgress,
  saveMangaProgress,
  searchManga,
} from "../api/tauri";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import type { AkariUserProfile } from "../cloud/types";
import { ContextualSearchInput, type ContextualSuggestion } from "./ContextualSearchInput";
import { ReviewsSection } from "./ReviewsSection";
import { SafeImage } from "./SafeImage";
import type {
  MangaChapter,
  MangaDetail,
  MangaProgress,
  MangaSummary,
} from "../types/anime";

interface MangaViewProps {
  lang: LangCode;
  includeAdult: boolean;
  offlineMode: boolean;
  profile?: AkariUserProfile | null;
  onRequestAuth?: () => void;
  onOpenWebDownload?: () => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

const MANGA_STATUS_RU: Record<string, string> = {
  ongoing: "Выходит",
  releasing: "Выходит",
  completed: "Завершена",
  finished: "Завершена",
  hiatus: "На паузе",
  cancelled: "Отменена",
  canceled: "Отменена",
  upcoming: "Анонс",
};

const MANGA_TAG_RU: Record<string, string> = {
  manga: "Манга",
  manhwa: "Манхва",
  manhua: "Маньхуа",
  oneshot: "Ваншот",
  "one-shot": "Ваншот",
  novel: "Ранобэ",
  action: "Экшен",
  adventure: "Приключения",
  comedy: "Комедия",
  drama: "Драма",
  fantasy: "Фэнтези",
  horror: "Ужасы",
  mystery: "Детектив",
  psychological: "Психология",
  romance: "Романтика",
  "sci-fi": "Фантастика",
  "slice of life": "Повседневность",
  sports: "Спорт",
  supernatural: "Сверхъестественное",
  thriller: "Триллер",
  tragedy: "Трагедия",
  historical: "Историческое",
  mecha: "Меха",
  "school life": "Школа",
  school: "Школа",
  ecchi: "Этти",
  seinen: "Сэйнэн",
  shounen: "Сёнэн",
  shoujo: "Сёдзё",
  josei: "Дзёсэй",
  isekai: "Исекай",
  martial: "Боевые искусства",
  "martial arts": "Боевые искусства",
  gore: "Жестокость",
  award: "Лауреат",
  "award winning": "Лауреат",
};

function localizeMangaStatus(raw: string, lang: LangCode): string {
  if (lang !== "ru") return raw;
  return MANGA_STATUS_RU[raw.trim().toLowerCase()] ?? raw;
}

function localizeMangaTag(raw: string, lang: LangCode): string {
  if (lang !== "ru") return raw;
  return MANGA_TAG_RU[raw.trim().toLowerCase()] ?? raw;
}

type ReadMode = "vertical" | "single" | "rtl";

export function MangaView({
  lang,
  includeAdult,
  offlineMode,
  profile,
  onRequestAuth,
  onOpenWebDownload,
  onNotify,
}: MangaViewProps) {
  const t = DICTIONARIES[lang];
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<MangaSummary[]>([]);
  const [history, setHistory] = useState<MangaProgress[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Selected Manga Detail
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MangaDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Active Built-in Manga Reader
  const [activeChapter, setActiveChapter] = useState<MangaChapter | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [pagesLoading, setPagesLoading] = useState(false);
  const [readMode, setReadMode] = useState<ReadMode>("vertical");
  const [pageIdx, setPageIdx] = useState(0);
  const [zoomPct, setZoomPct] = useState(100);
  const detailReqIdRef = useRef(0);
  const chapterReqIdRef = useRef(0);
  const listReqIdRef = useRef(0);
  const readerScrollRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    const reqId = ++listReqIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const list = await searchManga(
        query || null,
        lang,
        includeAdult,
        page,
        offlineMode
      );
      if (reqId === listReqIdRef.current) setItems(list);
    } catch (e) {
      if (reqId === listReqIdRef.current) setError(String(e));
    } finally {
      if (reqId === listReqIdRef.current) setLoading(false);
    }
  }, [query, lang, includeAdult, page, offlineMode]);

  const handleMangaSuggestions = useCallback(
    async (q: string): Promise<ContextualSuggestion[]> => {
      const list = await searchManga(q, lang, includeAdult, 1, offlineMode);
      return list.slice(0, 6).map((m) => ({
        id: m.id,
        title: m.title,
        meta: m.year ? String(m.year) : null,
        badge: "Манга",
        poster: m.coverUrl ?? null,
      }));
    },
    [lang, includeAdult, offlineMode]
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void loadMangaProgress()
      .then(setHistory)
      .catch(() => {});
  }, [selectedId, activeChapter]);

  // Android Back button support inside Manga Reader / Manga Detail
  useEffect(() => {
    const win = window as unknown as { __akariSubBack?: () => boolean };
    win.__akariSubBack = () => {
      if (activeChapter) {
        chapterReqIdRef.current += 1;
        setActiveChapter(null);
        return true;
      }
      if (selectedId) {
        detailReqIdRef.current += 1;
        chapterReqIdRef.current += 1;
        setSelectedId(null);
        setDetail(null);
        return true;
      }
      return false;
    };
    return () => {
      delete win.__akariSubBack;
    };
  }, [activeChapter, selectedId]);

  async function openManga(
    id: string,
    resumeChapterId?: string,
    resumePage?: number
  ) {
    const reqId = ++detailReqIdRef.current;
    chapterReqIdRef.current += 1;
    setSelectedId(id);
    setDetail(null);
    setActiveChapter(null);
    setPages([]);
    setDetailLoading(true);
    try {
      const d = await fetchMangaDetail(id, lang, includeAdult, offlineMode);
      if (reqId !== detailReqIdRef.current) return;
      setDetail(d);
      if (resumeChapterId) {
        const savedCh = d.chapters.find((c) => c.id === resumeChapterId);
        if (savedCh) {
          void openChapter(savedCh, resumePage ?? 0, d);
        }
      }
    } catch (e) {
      if (reqId !== detailReqIdRef.current) return;
      onNotify(String(e), "error");
    } finally {
      if (reqId === detailReqIdRef.current) {
        setDetailLoading(false);
      }
    }
  }

  async function openChapter(
    ch: MangaChapter,
    startPage = 0,
    detailOverride?: MangaDetail
  ) {
    const currentDetail = detailOverride ?? detail;
    if (!currentDetail) return;
    const reqId = ++chapterReqIdRef.current;
    setActiveChapter(ch);
    setPages([]);
    setPageIdx(startPage);
    setPagesLoading(true);
    readerScrollRef.current?.scrollTo({ top: 0 });
    try {
      const imgs = await fetchMangaChapterPages(ch.id);
      if (reqId !== chapterReqIdRef.current) return;
      setPages(imgs);
      const clampedPage = Math.max(0, Math.min(startPage, Math.max(0, imgs.length - 1)));
      setPageIdx(clampedPage);
      if (imgs.length > 0) {
        void saveMangaProgress({
          mangaId: currentDetail.summary.id,
          title: currentDetail.summary.title,
          coverUrl: currentDetail.summary.coverUrl,
          chapterId: ch.id,
          chapterNumber: ch.chapter,
          pageIndex: clampedPage,
          totalPages: imgs.length,
          updatedAt: Math.floor(Date.now() / 1000),
        }).catch(() => {});
      }
    } catch (e) {
      if (reqId !== chapterReqIdRef.current) return;
      onNotify(String(e), "error");
      setActiveChapter(null);
    } finally {
      if (reqId === chapterReqIdRef.current) {
        setPagesLoading(false);
      }
    }
  }

  // Keyboard navigation in Reader (Escape works in all modes, arrows in Single / RTL)
  useEffect(() => {
    if (!activeChapter) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        chapterReqIdRef.current += 1;
        setActiveChapter(null);
        return;
      }
      if (readMode === "vertical" || pages.length === 0) return;
      const nextStep = readMode === "rtl" ? -1 : 1;
      if (e.key === "ArrowRight") {
        setPageIdx((p) => Math.max(0, Math.min(pages.length - 1, p + nextStep)));
      } else if (e.key === "ArrowLeft") {
        setPageIdx((p) => Math.max(0, Math.min(pages.length - 1, p - nextStep)));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeChapter, readMode, pages.length]);

  useEffect(() => {
    if (!activeChapter || !detail || pages.length === 0) return;
    void saveMangaProgress({
      mangaId: detail.summary.id,
      title: detail.summary.title,
      coverUrl: detail.summary.coverUrl,
      chapterId: activeChapter.id,
      chapterNumber: activeChapter.chapter,
      pageIndex: pageIdx,
      totalPages: pages.length,
      updatedAt: Math.floor(Date.now() / 1000),
    }).catch(() => {});
  }, [activeChapter, detail, pages.length, pageIdx]);

  // =================== BUILT-IN MANGA READER ===================
  if (activeChapter && detail) {
    const chIdx = detail.chapters.findIndex((c) => c.id === activeChapter.id);
    const prevCh = chIdx > 0 ? detail.chapters[chIdx - 1] : null;
    const nextCh =
      chIdx >= 0 && chIdx + 1 < detail.chapters.length
        ? detail.chapters[chIdx + 1]
        : null;

    return (
      <div className="flex flex-1 flex-col overflow-hidden bg-canvas">
        {/* Reader Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                chapterReqIdRef.current += 1;
                setActiveChapter(null);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-line bg-elevated px-2.5 py-1 text-xs font-medium text-ink hover:border-accent"
            >
              <ArrowLeft size={14} />
              <span>{t.backToCatalog}</span>
            </button>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink">
                {detail.summary.title}
              </p>
              <p className="text-xs text-muted">
                {t.chShort} {activeChapter.chapter}
                {activeChapter.title ? ` — ${activeChapter.title}` : ""}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Mode switch */}
            {(
              [
                { id: "vertical", label: t.mangaModeVertical, icon: Rows3 },
                { id: "single", label: t.mangaModeSingle, icon: Columns2 },
                { id: "rtl", label: t.mangaModeRtl, icon: Columns2 },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setReadMode(m.id)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs ${
                    readMode === m.id
                      ? "border-accent bg-accent/15 font-medium text-accent"
                      : "border-line bg-elevated text-muted hover:text-ink"
                  }`}
                >
                  <Icon size={13} />
                  <span>{m.label}</span>
                </button>
              );
            })}

            {/* Zoom */}
            <button
              type="button"
              onClick={() => setZoomPct((z) => Math.max(60, z - 10))}
              className="rounded border border-line bg-elevated p-1.5 text-ink hover:border-accent"
            >
              <ZoomOut size={13} />
            </button>
            <span className="w-10 text-center text-xs tabular-nums text-muted">
              {zoomPct}%
            </span>
            <button
              type="button"
              onClick={() => setZoomPct((z) => Math.min(140, z + 10))}
              className="rounded border border-line bg-elevated p-1.5 text-ink hover:border-accent"
            >
              <ZoomIn size={13} />
            </button>

            {/* Chapter prev/next */}
            <button
              type="button"
              disabled={!prevCh}
              onClick={() => prevCh && void openChapter(prevCh)}
              className="rounded-md border border-line bg-elevated px-2.5 py-1 text-xs text-ink hover:border-accent disabled:opacity-40"
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              disabled={!nextCh}
              onClick={() => nextCh && void openChapter(nextCh)}
              className="rounded-md border border-line bg-elevated px-2.5 py-1 text-xs text-ink hover:border-accent disabled:opacity-40"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        {/* Pages canvas (edge-to-edge on mobile phones, centered on desktop) */}
        <div
          ref={readerScrollRef}
          onScroll={(e) => {
            if (readMode !== "vertical" || pages.length <= 1) return;
            const el = e.currentTarget;
            const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
            const approxIdx = Math.min(
              pages.length - 1,
              Math.max(0, Math.round((el.scrollTop / maxScroll) * (pages.length - 1)))
            );
            setPageIdx((prev) => (prev === approxIdx ? prev : approxIdx));
          }}
          className="flex-1 overflow-y-auto bg-[#07080b] px-0 py-3 sm:px-4 sm:py-6"
        >
          {pagesLoading ? (
            <div className="flex h-full items-center justify-center">
              <Loader2 size={28} className="animate-spin text-accent" />
            </div>
          ) : pages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-16 text-center text-white/80">
              <BookOpen size={28} className="text-muted" />
              <p className="text-sm font-medium">
                Страницы этой главы не найдены или не загрузились.
              </p>
              <button
                type="button"
                onClick={() => void openChapter(activeChapter, pageIdx)}
                className="rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
              >
                {t.retry}
              </button>
            </div>
          ) : readMode === "vertical" ? (
            <div
              className="mx-auto flex flex-col items-center gap-1"
              style={{ maxWidth: `${Math.round(820 * (zoomPct / 100))}px` }}
            >
              {pages.map((src, i) => (
                <SafeImage
                  key={`${activeChapter.id}-${i}`}
                  src={src}
                  alt={`Page ${i + 1}`}
                  loading="lazy"
                  showRetry
                  fallbackClassName="flex min-h-[260px] w-full flex-col items-center justify-center gap-2 rounded-sm border border-line/50 bg-elevated text-muted"
                  className="w-full select-none rounded-sm bg-elevated"
                />
              ))}
              {nextCh && (
                <button
                  type="button"
                  onClick={() => void openChapter(nextCh)}
                  className="mt-6 rounded-lg bg-accent px-6 py-2.5 text-sm font-semibold text-accent-ink hover:bg-accent-strong"
                >
                  {t.playNext}: {t.chShort} {nextCh.chapter}
                </button>
              )}
            </div>
          ) : (
            <div className="mx-auto flex h-full flex-col items-center justify-center gap-4">
              {pages[pageIdx] && (
                <SafeImage
                  key={`${activeChapter.id}-single-${pageIdx}`}
                  src={pages[pageIdx]}
                  alt={`Page ${pageIdx + 1}`}
                  showRetry
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const rel = (e.clientX - rect.left) / rect.width;
                    const goPrev = readMode === "rtl" ? rel > 0.65 : rel < 0.35;
                    setPageIdx((p) =>
                      goPrev
                        ? Math.max(0, p - 1)
                        : p + 1 < pages.length
                          ? p + 1
                          : p
                    );
                  }}
                  style={{ maxHeight: `${Math.round(76 * (zoomPct / 100))}vh` }}
                  fallbackClassName="flex h-[55vh] w-full max-w-md flex-col items-center justify-center gap-2 rounded border border-line/50 bg-elevated text-muted"
                  className="cursor-pointer select-none rounded object-contain"
                />
              )}
              <div className="flex items-center gap-3 text-xs text-white">
                <button
                  type="button"
                  disabled={pageIdx <= 0}
                  onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
                  className="rounded border border-white/20 bg-white/10 px-3 py-1 disabled:opacity-40"
                >
                  {t.prevPage}
                </button>
                <span className="tabular-nums">
                  {pageIdx + 1} / {pages.length}
                </span>
                <button
                  type="button"
                  disabled={pageIdx >= pages.length - 1}
                  onClick={() =>
                    setPageIdx((p) => Math.min(pages.length - 1, p + 1))
                  }
                  className="rounded border border-white/20 bg-white/10 px-3 py-1 disabled:opacity-40"
                >
                  {t.nextPage}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // =================== MANGA DETAIL VIEW ===================
  if (selectedId) {
    return (
      <main className="flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-5xl space-y-6">
          <button
            type="button"
            onClick={() => {
              detailReqIdRef.current += 1;
              chapterReqIdRef.current += 1;
              setSelectedId(null);
              setDetail(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink hover:border-accent"
          >
            <ArrowLeft size={14} />
            <span>{t.backToCatalog}</span>
          </button>

          {detailLoading || !detail ? (
            <div className="flex items-center justify-center py-20">
              <Loader2 size={26} className="animate-spin text-accent" />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-6 rounded-lg border border-line bg-surface p-5 sm:flex-row">
                <div className="w-40 shrink-0 self-start overflow-hidden rounded-lg border border-line bg-elevated">
                  <SafeImage
                    src={detail.summary.coverUrl}
                    alt={detail.summary.title}
                    className="aspect-[2/3] w-full rounded-[7px] object-cover"
                  />
                </div>

                <div className="min-w-0 flex-1 space-y-3">
                  <div>
                    <h1 className="text-2xl font-bold tracking-tight text-ink">
                      {detail.summary.title}
                    </h1>
                    {detail.summary.altTitle && (
                      <p className="mt-0.5 text-xs text-muted">
                        {detail.summary.altTitle}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    {detail.summary.year && (
                      <span className="rounded bg-elevated px-2 py-0.5 text-ink">
                        {detail.summary.year}
                      </span>
                    )}
                    {detail.summary.status && (
                      <span className="rounded bg-elevated px-2 py-0.5 text-accent">
                        {localizeMangaStatus(detail.summary.status, lang)}
                      </span>
                    )}
                    {detail.authors.length > 0 && (
                      <span>{detail.authors.slice(0, 2).join(", ")}</span>
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {detail.summary.tags.slice(0, 8).map((tag) => (
                      <span
                        key={tag}
                        className="rounded border border-line bg-canvas/60 px-2 py-0.5 text-[11px] text-muted"
                      >
                        {localizeMangaTag(tag, lang)}
                      </span>
                    ))}
                  </div>

                  <p className="max-w-3xl text-sm leading-relaxed text-ink/85">
                    {detail.summary.description || t.noDescription}
                  </p>

                  {detail.chapters.length > 0 && (() => {
                    const saved = history.find((h) => h.mangaId === detail.summary.id);
                    const resumeCh = saved
                      ? detail.chapters.find((c) => c.id === saved.chapterId)
                      : undefined;
                    return (
                      <div className="flex flex-wrap items-center gap-2">
                        {resumeCh && saved && (
                          <button
                            type="button"
                            onClick={() => void openChapter(resumeCh, saved.pageIndex)}
                            className="inline-flex items-center gap-2 rounded-lg bg-accent px-5 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                          >
                            <BookOpen size={15} />
                            <span>
                              Продолжить · {t.chShort} {resumeCh.chapter} (стр. {saved.pageIndex + 1})
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void openChapter(detail.chapters[0])}
                          className={`inline-flex items-center gap-2 rounded-lg px-5 py-2 text-xs font-semibold ${
                            resumeCh
                              ? "border border-line bg-elevated text-ink hover:border-accent"
                              : "bg-accent text-accent-ink hover:bg-accent-strong"
                          }`}
                        >
                          <BookOpen size={15} />
                          <span>
                            {t.mangaRead} · {t.chShort} {detail.chapters[0].chapter}
                          </span>
                        </button>
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Chapters list */}
              <section className="space-y-3">
                <div className="flex items-center gap-2">
                  <BookOpen size={17} className="text-accent" />
                  <h2 className="text-lg font-semibold tracking-tight text-ink">
                    {t.mangaChapters}
                  </h2>
                  <span className="rounded bg-elevated px-2 py-0.5 text-xs tabular-nums text-muted">
                    {detail.chapters.length}
                  </span>
                </div>

                {detail.chapters.length === 0 ? (
                  typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window) ? (
                    <div className="flex flex-col items-center justify-between gap-3 rounded-lg border border-line bg-surface p-5 text-center sm:flex-row sm:text-left">
                      <div className="space-y-1">
                        <p className="text-sm font-semibold text-ink">
                          Чтение сканов глав в браузере ограничено источниками
                        </p>
                        <p className="text-xs text-muted">
                          Каталог, описания и отзывы работают прямо на сайте, а полное чтение глав MangaDex и MangaLib без ограничений доступно в лаунчере Akari.
                        </p>
                      </div>
                      {onOpenWebDownload ? (
                        <button
                          type="button"
                          onClick={onOpenWebDownload}
                          className="shrink-0 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-strong"
                        >
                          Скачать лаунчер
                        </button>
                      ) : (
                        <a
                          href="/download.html"
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink transition-colors hover:bg-accent-strong"
                        >
                          Скачать лаунчер
                        </a>
                      )}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-line p-6 text-center text-xs text-muted">
                      {t.mangaNoChapters}
                    </p>
                  )
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {detail.chapters.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => void openChapter(ch)}
                        className="flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-accent"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-semibold text-ink">
                              {ch.volume ? `Т.${ch.volume} ` : ""}
                              {t.chShort} {ch.chapter}
                            </span>
                            <span className="rounded bg-elevated px-1.5 py-0.5 text-[10px] uppercase text-accent">
                              {ch.language}
                            </span>
                          </div>
                          {(ch.title || ch.groupName) && (
                            <p className="mt-0.5 truncate text-[11px] text-muted">
                              {ch.title || ch.groupName}
                            </p>
                          )}
                        </div>
                        {ch.pages > 0 && (
                          <span className="shrink-0 text-[11px] tabular-nums text-muted">
                            {ch.pages}p
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </section>

              <ReviewsSection
                targetType="manga"
                targetId={detail.summary.id}
                targetTitle={detail.summary.title}
                targetCover={detail.summary.coverUrl}
                profile={profile ?? null}
                onRequestAuth={onRequestAuth}
                onNotify={onNotify}
              />
            </>
          )}
        </div>
      </main>
    );
  }

  // =================== MANGA CATALOG ===================
  return (
    <main className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-5">
      <div className="mx-auto max-w-[1440px] space-y-4 sm:space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BookOpen size={20} className="text-accent" />
            <h1 className="text-2xl font-bold tracking-tight text-ink">
              {t.navManga}
            </h1>
          </div>

          <ContextualSearchInput
            value={query}
            onChange={(next) => {
              setQuery(next);
              setPage(1);
            }}
            onSubmit={(q) => {
              setQuery(q);
              setPage(1);
            }}
            fetchSuggestions={handleMangaSuggestions}
            onSelectSuggestion={(s) => void openManga(s.id)}
            placeholder={t.mangaSearchPlaceholder}
            shortcutTarget
            className="w-full max-w-md"
          />
        </div>

        {/* Instant Quick-Launch Hits (horizontal swipe on phones, wrap on desktop) */}
        {!query && (
          <div className="no-scrollbar -mx-3.5 flex flex-nowrap gap-1.5 overflow-x-auto px-3.5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
            {[
              { label: "Ван Пис", id: "ml:206--one-piece" },
              { label: "Магическая битва", id: "ml:4464--jujutsu-kaisen" },
              { label: "ДжоДжо SBR (в цвете)", id: "ml:7881--jojo-no-kimyou-na-bouken-part-7-steel-ball-run-solored" },
              { label: "ДжоДжо Stone Ocean (в цвете)", id: "ml:7884--jojo-no-kimyou-na-bouken-part-6-stone-ocean-solored" },
              { label: "Ванпанчмен", id: "ml:706--onepunchman" },
              { label: "Токийские мстители", id: "ml:5400--toukyou-revengers" },
              { label: "Моя геройская академия", id: "ml:733--boku_no_hero_academia" },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void openManga(item.id)}
                className="shrink-0 whitespace-nowrap rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {/* Continue Reading strip */}
        {history.length > 0 && !query.trim() && (
          <section className="space-y-2.5">
            <h2 className="text-lg font-semibold tracking-tight text-ink">
              {t.continueWatching}
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {history.slice(0, 4).map((h) => (
                <button
                  key={h.mangaId}
                  type="button"
                  onClick={() => void openManga(h.mangaId, h.chapterId, h.pageIndex)}
                  className="flex items-center gap-3 rounded-lg border border-line bg-surface p-2.5 text-left transition-colors hover:border-accent"
                >
                  <div className="h-14 w-10 shrink-0 overflow-hidden rounded bg-elevated">
                    <SafeImage
                      src={h.coverUrl}
                      alt={h.title}
                      iconSize={16}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-ink">
                      {h.title}
                    </p>
                    <p className="mt-0.5 text-[11px] text-accent">
                      {t.chShort} {h.chapterNumber} · стр. {h.pageIndex + 1}/
                      {Math.max(1, h.totalPages)}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {error && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rosewarn/40 bg-surface p-4 text-xs text-ink">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void loadList()}
              className="rounded border border-line bg-elevated px-3 py-1 text-ink hover:border-accent"
            >
              {t.retry}
            </button>
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="rounded-lg border border-line/60 bg-surface">
                <div className="aspect-[2/3] animate-pulse rounded-t-[7px] bg-elevated" />
                <div className="space-y-2 p-3">
                  <div className="h-4 w-4/5 animate-pulse rounded bg-elevated" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          error ? null : (
            <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-line py-20 text-center">
              <BookOpen size={26} className="text-muted/60" />
              <p className="text-sm font-medium text-ink">{t.noResults}</p>
              {query.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    setPage(1);
                  }}
                  className="rounded-md bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                >
                  {t.reset}
                </button>
              )}
            </div>
          )
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
              {items.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void openManga(m.id)}
                  className="akari-card group flex flex-col rounded-lg border border-line/80 bg-surface text-left transition-colors hover:border-accent"
                >
                  <div className="relative aspect-[2/3] w-full overflow-hidden rounded-t-[7px] bg-elevated">
                    <SafeImage
                      src={m.coverUrl}
                      alt={m.title}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover"
                    />
                    {m.year && (
                      <span className="absolute right-2 top-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white">
                        {m.year}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col justify-between gap-2 p-3">
                    <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-ink group-hover:text-accent">
                      {m.title}
                    </h3>
                    <div className="flex flex-wrap gap-1">
                      {m.tags.slice(0, 2).map((tag) => (
                        <span
                          key={tag}
                          className="rounded bg-elevated px-1.5 py-0.5 text-[11px] text-muted"
                        >
                          {localizeMangaTag(tag, lang)}
                        </span>
                      ))}
                    </div>
                  </div>
                </button>
              ))}
            </div>

            <nav className="flex items-center justify-center gap-3 pb-4 pt-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink hover:border-accent disabled:opacity-40"
              >
                <ChevronLeft size={14} />
                <span>{t.prevPage}</span>
              </button>
              <span className="text-xs tabular-nums text-muted">
                {t.page} {page}
              </span>
              <button
                type="button"
                disabled={loading || items.length === 0}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-3 py-1.5 text-xs text-ink hover:border-accent disabled:opacity-40"
              >
                <span>{t.nextPage}</span>
                <ChevronRight size={14} />
              </button>
            </nav>
          </>
        )}
      </div>
    </main>
  );
}
