import { useEffect, useRef, useState } from "react";
import { EyeOff, Loader2, Send, X } from "lucide-react";
import type { LangCode } from "../i18n/translations";
import {
  CHIBI_CHARACTERS,
  MAX_DAILY_PROMPTS,
  askChibiCompanion,
  createChibiSession,
  getChibiById,
  getRemainingPrompts,
  loadChibiId,
  saveChibiId,
  type ChibiId,
  type ChibiMessage,
  type ChibiMood,
  type ChibiRecCard,
  type ChibiSessionState,
} from "../utils/chibiBrain";

interface ChibiCompanionProps {
  lang: LangCode;
  includeAdult: boolean;
  onHide: () => void;
  onOpenAnime: (animeId: number) => void;
  onOpenSection: (section: "manga" | "cinema" | "cartoons") => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

export function ChibiCompanion({
  lang,
  includeAdult,
  onHide,
  onOpenAnime,
  onOpenSection,
  onNotify,
}: ChibiCompanionProps) {
  const [charId, setCharId] = useState<ChibiId>(() => loadChibiId());
  const [open, setOpen] = useState(false);
  const [mood, setMood] = useState<ChibiMood>("idle");
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [remaining, setRemaining] = useState<number>(() => getRemainingPrompts());
  const [tilt, setTilt] = useState<{ rx: number; ry: number }>({ rx: 0, ry: 0 });
  const [messages, setMessages] = useState<ChibiMessage[]>(() => {
    const ch = getChibiById(loadChibiId());
    return [{ id: "greet-init", from: "bot", text: ch.greeting, mood: "idle" }];
  });

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const moodTimerRef = useRef<number | null>(null);
  const sessionRef = useRef<ChibiSessionState>(createChibiSession());
  const char = getChibiById(charId);

  useEffect(() => {
    return () => {
      if (moodTimerRef.current) window.clearTimeout(moodTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (open) {
      setRemaining(getRemainingPrompts());
      window.setTimeout(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
      }, 60);
    }
  }, [open, messages.length, busy]);

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [open]);

  function flashMood(next: ChibiMood, durationMs = 2000) {
    setMood(next);
    if (moodTimerRef.current) window.clearTimeout(moodTimerRef.current);
    if (next !== "idle" && next !== "thinking") {
      moodTimerRef.current = window.setTimeout(() => setMood("idle"), durationMs);
    }
  }

  function handleSelectChar(nextId: ChibiId) {
    if (nextId === charId) return;
    setCharId(nextId);
    saveChibiId(nextId);
    sessionRef.current = createChibiSession();
    const nextChar = getChibiById(nextId);
    setMessages([
      {
        id: `greet-${nextId}-${Date.now()}`,
        from: "bot",
        text: nextChar.greeting,
        mood: "happy",
      },
    ]);
    flashMood("happy", 1400);
  }

  function handleSpriteMove(e: React.PointerEvent<HTMLButtonElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = (e.clientX - cx) / (rect.width / 2);
    const dy = (e.clientY - cy) / (rect.height / 2);
    setTilt({
      rx: Math.max(-14, Math.min(14, -dy * 14)),
      ry: Math.max(-14, Math.min(14, dx * 14)),
    });
  }

  function handleSpriteLeave() {
    setTilt({ rx: 0, ry: 0 });
  }

  async function handleSend(textOverride?: string) {
    const text = (textOverride ?? input).trim();
    if (!text || busy) return;
    setInput("");
    setMessages((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, from: "user", text },
    ]);
    setBusy(true);
    setMood("thinking");
    try {
      const reply = await askChibiCompanion(text, char, lang, includeAdult, sessionRef.current);
      setMessages((prev) => [
        ...prev,
        {
          id: `b-${Date.now()}`,
          from: "bot",
          text: reply.text,
          recs: reply.recs.length > 0 ? reply.recs : undefined,
          mood: reply.mood,
          canShowMore: reply.canShowMore,
        },
      ]);
      setRemaining(getRemainingPrompts());
      flashMood(reply.mood, reply.mood === "refuse" ? 1200 : 1800);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          from: "bot",
          text: "Не вышло ответить, попробуй ещё раз чуть позже.",
          mood: "idle",
        },
      ]);
      setMood("idle");
    } finally {
      setBusy(false);
    }
  }

  function handleRecClick(rec: ChibiRecCard) {
    if (rec.kind === "anime" && rec.animeId) {
      onOpenAnime(rec.animeId);
      setOpen(false);
      return;
    }
    onOpenSection(rec.kind === "manga" ? "manga" : rec.kind === "cartoons" ? "cartoons" : "cinema");
    setOpen(false);
  }

  function handleHideClick() {
    setOpen(false);
    onHide();
    onNotify("Чиби скрыт. Вернуть можно в меню.");
  }

  const moodClass =
    mood === "thinking"
      ? "akari-chibi-thinking"
      : mood === "happy"
        ? "akari-chibi-happy"
        : mood === "refuse"
          ? "akari-chibi-refuse"
          : "akari-chibi-idle";

  return (
    <div className="pointer-events-none fixed bottom-[calc(68px+env(safe-area-inset-bottom,0px))] right-3 z-40 flex flex-col items-end gap-2 md:bottom-5 md:right-5">
      {/* Compact 2.5D Companion Chat Panel */}
      {open && (
        <section
          aria-label={`Чиби-помощник ${char.name}`}
          className="pointer-events-auto flex w-[calc(100vw-24px)] max-w-[348px] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
          style={{ maxHeight: "min(70vh, 520px)" }}
        >
          {/* Header + Character Picker */}
          <div className="border-b border-line px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <img
                  src={char.sprite}
                  alt={char.name}
                  className={`h-9 w-9 shrink-0 object-contain ${moodClass}`}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-bold text-ink">{char.name}</span>
                    <span
                      className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                      style={{
                        backgroundColor: `${char.accent}22`,
                        color: char.accent,
                      }}
                    >
                      {char.role}
                    </span>
                  </div>
                  <p className="truncate text-[10px] text-muted">
                    Советы по аниме и манге
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={handleHideClick}
                  title="Скрыть чиби-помощника"
                  aria-label="Скрыть чиби-помощника"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted transition-colors hover:bg-elevated hover:text-ink"
                >
                  <EyeOff size={13} />
                  <span className="hidden sm:inline">Скрыть</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Свернуть чат"
                  className="rounded-md p-1 text-muted transition-colors hover:bg-elevated hover:text-ink"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {/* 4 Character Selector Strip */}
            <div className="mt-2.5 grid grid-cols-4 gap-1.5">
              {CHIBI_CHARACTERS.map((c) => {
                const active = c.id === char.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleSelectChar(c.id)}
                    className={`flex flex-col items-center gap-0.5 rounded-lg border py-1 text-[10px] font-medium transition-colors ${
                      active
                        ? "border-accent/80 bg-elevated text-ink"
                        : "border-transparent bg-canvas/50 text-muted hover:border-line hover:text-ink"
                    }`}
                  >
                    <img
                      src={c.sprite}
                      alt={c.name}
                      className="h-8 w-8 object-contain"
                    />
                    <span className="truncate">{c.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Messages */}
          <div
            ref={scrollRef}
            className="flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3 text-xs"
          >
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex flex-col gap-1.5 ${
                  m.from === "user" ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`max-w-[90%] whitespace-pre-line rounded-xl px-3 py-2 leading-relaxed ${
                    m.from === "user"
                      ? "bg-accent font-medium text-accent-ink"
                      : "bg-elevated text-ink"
                  }`}
                >
                  {m.text}
                </div>

                {m.recs && m.recs.length > 0 && (
                  <div className="grid w-full grid-cols-1 gap-1.5 pt-0.5">
                    {m.recs.map((rec) => (
                      <button
                        key={rec.id}
                        type="button"
                        onClick={() => handleRecClick(rec)}
                        className="flex items-center gap-2.5 rounded-lg border border-line bg-canvas/80 p-1.5 text-left transition-colors hover:border-accent"
                      >
                        {rec.cover ? (
                          <img
                            src={rec.cover}
                            alt={rec.title}
                            className="h-12 w-9 shrink-0 rounded object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <div className="h-12 w-9 shrink-0 rounded bg-elevated" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold text-ink">
                            {rec.title}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-muted">
                            <span className="truncate">{rec.subtitle}</span>
                            {rec.score && (
                              <span className="shrink-0 font-semibold text-accent">
                                ★ {rec.score}
                              </span>
                            )}
                          </div>
                          {rec.reason && (
                            <div className="mt-0.5 truncate text-[10px] text-muted/80">
                              {rec.reason}
                            </div>
                          )}
                        </div>
                      </button>
                    ))}
                    {m.canShowMore && remaining > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSend("ещё")}
                        className="mt-0.5 self-start rounded-full border border-line bg-canvas/70 px-2.5 py-1 text-[10px] font-medium text-muted transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
                      >
                        Показать ещё 4 варианта
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}

            {busy && (
              <div className="flex items-center gap-2 text-[11px] text-muted">
                <Loader2 size={13} className="animate-spin text-accent" />
                <span>{char.name} ищет...</span>
              </div>
            )}
          </div>

          {/* Quick Prompt Chips */}
          {messages.length <= 2 && remaining > 0 && (
            <div className="flex flex-wrap gap-1.5 border-t border-line/70 px-3 py-2">
              {char.quickPrompts.map((qp) => (
                <button
                  key={qp}
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSend(qp)}
                  className="rounded-full border border-line bg-canvas/70 px-2.5 py-1 text-[11px] text-ink transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
                >
                  {qp}
                </button>
              ))}
            </div>
          )}

          {/* Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="border-t border-line px-3 py-2.5"
          >
            <div className="flex items-center gap-2">
              <input
                ref={inputRef}
                type="text"
                value={input}
                maxLength={240}
                disabled={busy || remaining <= 0}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  remaining <= 0
                    ? "Лимит на сегодня вышел, заходи завтра"
                    : "«как Наруто», «расскажи про…» или жанр"
                }
                className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-muted/70 focus:border-accent focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={busy || !input.trim() || remaining <= 0}
                aria-label="Отправить"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-ink transition-colors hover:bg-accent-strong disabled:opacity-40"
              >
                <Send size={14} />
              </button>
            </div>
            {remaining < MAX_DAILY_PROMPTS && (
              <p className="mt-1 px-0.5 text-[10px] text-muted">
                {remaining > 0 ? `Вопросов на сегодня осталось: ${remaining}` : "Лимит обновится завтра"}
              </p>
            )}
          </form>
        </section>
      )}

      {/* Floating 2.5D Transparent Chibi Mascot */}
      <div className="group pointer-events-auto relative flex items-end justify-end">
        {!open && (
          <button
            type="button"
            onClick={handleHideClick}
            title="Скрыть чиби-помощника"
            aria-label="Скрыть чиби-помощника"
            className="absolute -right-0.5 -top-0.5 z-10 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-surface text-muted opacity-0 shadow transition-opacity hover:border-rosewarn hover:text-rosewarn focus:opacity-100 group-hover:opacity-100"
          >
            <X size={11} />
          </button>
        )}

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          onPointerMove={handleSpriteMove}
          onPointerLeave={handleSpriteLeave}
          aria-label={open ? "Свернуть чиби-помощника" : `Открыть чиби-помощника ${char.name}`}
          className="relative flex h-[78px] w-[78px] items-end justify-center bg-transparent p-0 focus:outline-none sm:h-[108px] sm:w-[108px]"
          style={{
            perspective: "600px",
          }}
        >
          <img
            src={char.sprite}
            alt={char.name}
            draggable={false}
            className={`h-full w-full select-none object-contain transition-transform duration-150 ${moodClass}`}
            style={{
              transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
              filter: `drop-shadow(0 8px 14px rgba(0, 0, 0, 0.55)) drop-shadow(0 0 12px ${char.accent}33)`,
            }}
          />
        </button>
      </div>
    </div>
  );
}
