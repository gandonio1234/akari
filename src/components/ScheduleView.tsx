import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookmarkCheck,
  Calendar,
  Clock,
  Loader2,
  RefreshCw,
  Star,
} from "lucide-react";
import { fetchWeeklySchedule } from "../api/tauri";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import { ContextualSearchInput } from "./ContextualSearchInput";
import {
  formatCountdown,
  pickDisplayTitle,
  type AiringScheduleEntry,
  type UserListItem,
} from "../types/anime";

interface ScheduleViewProps {
  lang: LangCode;
  includeAdult: boolean;
  offlineMode: boolean;
  userLists: UserListItem[];
  onSelectAnime: (animeId: number) => void;
}

const WEEKDAYS_RU = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const WEEKDAYS_FULL_RU = [
  "Воскресенье",
  "Понедельник",
  "Вторник",
  "Среда",
  "Четверг",
  "Пятница",
  "Суббота",
];

function localDateKey(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatClock(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function pluralReleasesRu(count: number): string {
  const abs = Math.abs(count) % 100;
  const last = abs % 10;
  if (abs >= 11 && abs <= 14) return `${count} релизов`;
  if (last === 1) return `${count} релиз`;
  if (last >= 2 && last <= 4) return `${count} релиза`;
  return `${count} релизов`;
}

export function ScheduleView({
  lang,
  includeAdult,
  offlineMode,
  userLists,
  onSelectAnime,
}: ScheduleViewProps) {
  const t = DICTIONARIES[lang];
  const [entries, setEntries] = useState<AiringScheduleEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [onlyMyList, setOnlyMyList] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const reqIdRef = useRef(0);
  const todayKey = localDateKey(nowSec);

  const days = useMemo(() => {
    const out: {
      key: string;
      shortLabel: string;
      mobileLabel: string;
      fullLabel: string;
      dateNum: string;
    }[] = [];
    const base = new Date(nowSec * 1000);
    base.setHours(0, 0, 0, 0);
    for (let i = 0; i < 7; i++) {
      const d = new Date(base.getTime() + i * 86400 * 1000);
      const key = localDateKey(Math.floor(d.getTime() / 1000));
      const wd = d.getDay();
      const shortLabel = i === 0 ? "Сегодня" : i === 1 ? "Завтра" : WEEKDAYS_RU[wd];
      const mobileLabel = i === 0 ? "Сег." : i === 1 ? "Зав." : WEEKDAYS_RU[wd];
      const fullLabel =
        i === 0
          ? `Сегодня, ${WEEKDAYS_FULL_RU[wd]}`
          : i === 1
          ? `Завтра, ${WEEKDAYS_FULL_RU[wd]}`
          : WEEKDAYS_FULL_RU[wd];
      const dateNum = `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
      out.push({ key, shortLabel, mobileLabel, fullLabel, dateNum });
    }
    return out;
  }, [todayKey]);

  const [selectedDay, setSelectedDay] = useState<string>(() => days[0]?.key ?? "");

  // Keep selectedDay valid if midnight passes while app runs in tray
  useEffect(() => {
    if (!days.some((d) => d.key === selectedDay) && days[0]) {
      setSelectedDay(days[0].key);
    }
  }, [days, selectedDay]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNowSec(Math.floor(Date.now() / 1000));
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  async function load(force = false) {
    const reqId = ++reqIdRef.current;
    if (force) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const data = await fetchWeeklySchedule(includeAdult, offlineMode, force);
      if (reqId === reqIdRef.current) setEntries(data);
    } catch (e) {
      if (reqId === reqIdRef.current) setError(String(e));
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }

  useEffect(() => {
    void load(false);
  }, [includeAdult, offlineMode]);

  const trackedIds = useMemo(() => {
    const set = new Set<number>();
    for (const item of userLists) {
      if (item.status === "watching" || item.status === "planned" || item.trackEpisodes) {
        set.add(item.anilistId);
      }
    }
    return set;
  }, [userLists]);

  const qNorm = searchQuery.trim().toLowerCase();

  const matchesSearch = (e: AiringScheduleEntry) => {
    if (!qNorm) return true;
    return [e.title.russian, e.title.romaji, e.title.english, e.title.native]
      .filter(Boolean)
      .some((t) => String(t).toLowerCase().includes(qNorm));
  };

  const countsByDay = useMemo(() => {
    const map: Record<string, number> = {};
    for (const e of entries) {
      if (onlyMyList && !trackedIds.has(e.animeId)) continue;
      if (qNorm && !matchesSearch(e)) continue;
      const k = localDateKey(e.airingAt);
      map[k] = (map[k] ?? 0) + 1;
    }
    return map;
  }, [entries, onlyMyList, trackedIds, qNorm]);

  const dayEntries = useMemo(() => {
    return entries
      .filter((e) => {
        if (localDateKey(e.airingAt) !== selectedDay) return false;
        if (onlyMyList && !trackedIds.has(e.animeId)) return false;
        if (qNorm && !matchesSearch(e)) return false;
        return true;
      })
      .sort((a, b) => a.airingAt - b.airingAt);
  }, [entries, selectedDay, onlyMyList, trackedIds, qNorm]);

  const activeDayMeta = days.find((d) => d.key === selectedDay) ?? days[0];

  return (
    <main className="flex-1 overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Calendar size={20} className="text-accent" />
            <div>
              <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">
                Расписание онгоингов
              </h1>
              <p className="text-xs text-muted">
                Точное время выхода новых серий по вашему часовому поясу
              </p>
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <ContextualSearchInput
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Поиск в расписании"
              shortcutTarget
              className="w-full sm:w-64"
              debounceMs={150}
            />
            <button
              type="button"
              onClick={() => setOnlyMyList((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                onlyMyList
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-line bg-surface text-muted hover:border-accent/60 hover:text-ink"
              }`}
            >
              <BookmarkCheck size={14} />
              <span>Из моих списков</span>
            </button>
            <button
              type="button"
              disabled={refreshing || offlineMode}
              onClick={() => void load(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent/60 disabled:opacity-40"
            >
              <RefreshCw size={13} className={refreshing ? "animate-spin text-accent" : ""} />
              <span className="hidden sm:inline">Обновить</span>
            </button>
          </div>
        </div>

        {/* 7-day strip */}
        <div className="grid grid-cols-7 gap-1.5 sm:gap-2">
          {days.map((day) => {
            const active = day.key === selectedDay;
            const count = countsByDay[day.key] ?? 0;
            return (
              <button
                key={day.key}
                type="button"
                onClick={() => setSelectedDay(day.key)}
                className={`flex flex-col items-center rounded-lg border px-1.5 py-2 text-center transition-colors sm:px-3 sm:py-2.5 ${
                  active
                    ? "border-accent bg-accent/15 text-ink"
                    : "border-line bg-surface text-muted hover:border-accent/50 hover:text-ink"
                }`}
              >
                <span className={`text-[11px] font-semibold sm:text-xs ${active ? "text-accent" : ""}`}>
                  <span className="sm:hidden">{day.mobileLabel}</span>
                  <span className="hidden sm:inline">{day.shortLabel}</span>
                </span>
                <span className="mt-0.5 text-[10px] tabular-nums opacity-75">
                  {day.dateNum}
                </span>
                <span
                  className={`mt-1 rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                    active
                      ? "bg-accent text-accent-ink"
                      : count > 0
                      ? "bg-elevated text-ink"
                      : "text-muted/50"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between border-b border-line pb-2">
          <h2 className="text-sm font-semibold text-ink">
            {activeDayMeta?.fullLabel} · {activeDayMeta?.dateNum}
          </h2>
          <span className="text-xs text-muted tabular-nums">
            {pluralReleasesRu(dayEntries.length)}
          </span>
        </div>

        {loading && entries.length === 0 ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-accent" />
          </div>
        ) : error && entries.length === 0 ? (
          <div className="rounded-xl border border-line bg-surface p-8 text-center">
            <p className="text-sm text-ink">{error}</p>
            <button
              type="button"
              onClick={() => void load(true)}
              className="mt-3 rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-accent-ink"
            >
              Повторить
            </button>
          </div>
        ) : dayEntries.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-surface/40 p-10 text-center text-sm text-muted">
            {onlyMyList
              ? "В этот день нет новых серий из ваших списков «Смотрю» или «Запланировано»."
              : "На выбранный день релизов не найдено."}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {dayEntries.map((item) => {
              const released = item.airingAt <= nowSec;
              const inMyList = trackedIds.has(item.animeId);
              const title = pickDisplayTitle(item.title, lang);
              return (
                <button
                  key={item.scheduleId}
                  type="button"
                  onClick={() => onSelectAnime(item.animeId)}
                  className={`group flex items-center gap-3.5 rounded-xl border p-2.5 text-left transition-colors ${
                    inMyList
                      ? "border-accent/55 bg-accent/[0.06] hover:border-accent"
                      : "border-line bg-surface hover:border-accent/55 hover:bg-elevated/60"
                  }`}
                >
                  <div className="flex w-14 shrink-0 flex-col items-center justify-center rounded-lg bg-elevated py-2 text-center">
                    <span className="text-sm font-bold tabular-nums text-ink">
                      {formatClock(item.airingAt)}
                    </span>
                    <span
                      className={`mt-0.5 text-[10px] font-semibold ${
                        released ? "text-ink/75" : "text-accent"
                      }`}
                    >
                      {released ? "Вышла" : formatCountdown(item.airingAt, nowSec)}
                    </span>
                  </div>

                  <div className="h-16 w-11 shrink-0 overflow-hidden rounded-md bg-elevated">
                    {item.coverImage ? (
                      <img
                        src={item.coverImage}
                        alt=""
                        loading="lazy"
                        className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-muted">
                        <Clock size={14} />
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate text-sm font-semibold text-ink group-hover:text-accent">
                        {title}
                      </p>
                      {inMyList && (
                        <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold text-accent-ink">
                          В списке
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                      <span className="font-semibold text-ink">
                        Серия {item.episode}
                        {item.episodes ? ` / ${item.episodes}` : ""}
                      </span>
                      {item.averageScore && (
                        <span className="inline-flex items-center gap-0.5 tabular-nums text-accent">
                          <Star size={11} className="fill-accent" />
                          {(item.averageScore / 10).toFixed(1)}
                        </span>
                      )}
                      {item.format && (
                        <span className="opacity-75">
                          {t.formats[item.format] ?? item.format}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
