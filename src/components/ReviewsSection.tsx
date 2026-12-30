import { useEffect, useRef, useState } from "react";
import {
  Clock,
  Eye,
  EyeOff,
  Loader2,
  MessageSquare,
  Pin,
  Send,
  SmilePlus,
  Star,
  ThumbsUp,
  Trash2,
  X,
} from "lucide-react";
import { RoleBadge, UserAvatar } from "../cloud/avatars";
import { isValidSafeGifUrl } from "../cloud/cosmetics";
import { formatTimecode } from "../types/anime";
import { GifPickerPopover } from "./GifPickerPopover";
import {
  deleteReview,
  moderateReview,
  submitReview,
  subscribeTargetReviews,
  toggleReviewLike,
} from "../cloud/cloudService";
import type { AkariReview, AkariUserProfile } from "../cloud/types";

interface ReviewsSectionProps {
  targetType: "anime" | "cinema" | "manga";
  targetId: string;
  targetTitle: string;
  targetCover: string | null;
  profile: AkariUserProfile | null;
  /** Currently selected / playing episode (enables per-episode timecode comments). */
  currentEpisode?: number;
  totalEpisodes?: number | null;
  /** Live player playback position in seconds for 1-click timecode insertion. */
  currentPlayerSec?: number;
  /** Signal from CinemaPlayer "Comment at current timecode" button. */
  draftTimecodeSignal?: { sec: number; episode: number; nonce: number } | null;
  /** Callback when user clicks a clickable timecode pill (e.g., 12:40). */
  onJumpToTimecode?: (sec: number, episode?: number) => void;
  onRequestAuth?: () => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

const TIMECODE_RE = /\b(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)\b/g;

function parseTimecodeToSec(hStr: string | undefined, mStr: string, sStr: string): number {
  const h = hStr ? Number(hStr) : 0;
  const m = Number(mStr);
  const s = Number(sStr);
  return h * 3600 + m * 60 + s;
}

function renderTextWithTimecodes(
  text: string,
  onJump?: (sec: number) => void
): React.ReactNode {
  if (!onJump) return text;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  TIMECODE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TIMECODE_RE.exec(text)) !== null) {
    const start = match.index;
    const raw = match[0];
    const sec = parseTimecodeToSec(match[1], match[2], match[3]);
    if (start > lastIndex) {
      parts.push(text.slice(lastIndex, start));
    }
    parts.push(
      <button
        key={`${start}-${raw}`}
        type="button"
        onClick={() => onJump(sec)}
        title={`Перейти к ${raw}`}
        className="mx-0.5 inline-flex items-center gap-0.5 rounded border border-accent/45 bg-accent/15 px-1.5 py-0.5 align-baseline font-mono text-[11px] font-semibold tabular-nums text-accent transition-colors hover:bg-accent hover:text-accent-ink"
      >
        <Clock size={10} />
        <span>{raw}</span>
      </button>
    );
    lastIndex = start + raw.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts.length > 0 ? parts : text;
}

export function ReviewsSection({
  targetType,
  targetId,
  targetTitle,
  targetCover,
  profile,
  currentEpisode,
  totalEpisodes,
  currentPlayerSec,
  draftTimecodeSignal,
  onJumpToTimecode,
  onRequestAuth,
  onNotify,
}: ReviewsSectionProps) {
  const [scope, setScope] = useState<"all" | "episode">("all");
  const [commentEp, setCommentEp] = useState<number>(currentEpisode ?? 1);
  const [reviews, setReviews] = useState<AkariReview[]>([]);
  const [rating, setRating] = useState(5);
  const [text, setText] = useState("");
  const [gifUrl, setGifUrl] = useState<string | null>(null);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const [hasSpoiler, setHasSpoiler] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [revealedSpoilers, setRevealedSpoilers] = useState<Record<string, boolean>>({});
  const sectionRef = useRef<HTMLElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const isMod = profile?.role === "creator" || profile?.role === "moderator";
  const supportsEpisodes = targetType === "anime";
  const effectiveTargetId =
    supportsEpisodes && scope === "episode" ? `${targetId}:ep${commentEp}` : targetId;
  const effectiveTargetTitle =
    supportsEpisodes && scope === "episode"
      ? `${targetTitle} (серия ${commentEp})`.slice(0, 118)
      : targetTitle;

  useEffect(() => {
    if (currentEpisode && currentEpisode >= 1) {
      setCommentEp(Math.round(currentEpisode));
    }
  }, [currentEpisode]);

  useEffect(() => {
    if (!draftTimecodeSignal) return;
    setScope("episode");
    setCommentEp(Math.max(1, Math.round(draftTimecodeSignal.episode || 1)));
    const stamp = formatTimecode(draftTimecodeSignal.sec);
    setText((prev) => (prev.trim().length === 0 ? `${stamp} — ` : `${prev.trimEnd()} ${stamp} `));
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => textareaRef.current?.focus(), 250);
  }, [draftTimecodeSignal?.nonce]);

  useEffect(() => {
    setScope("all");
    setRevealedSpoilers({});
  }, [targetId]);

  useEffect(() => {
    const unsub = subscribeTargetReviews(targetType, effectiveTargetId, setReviews);
    return () => unsub();
  }, [targetType, effectiveTargetId]);

  function handleInsertTimecode() {
    const sec =
      typeof currentPlayerSec === "number" && currentPlayerSec > 0
        ? Math.floor(currentPlayerSec)
        : 0;
    const stamp = sec > 0 ? formatTimecode(sec) : "00:00";
    setText((prev) => (prev.trim().length === 0 ? `${stamp} — ` : `${prev.trimEnd()} ${stamp} `));
    textareaRef.current?.focus();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) {
      onRequestAuth?.();
      return;
    }
    if (text.trim().length < 3) {
      onNotify("Напишите хотя бы пару слов.", "error");
      return;
    }
    setSubmitting(true);
    try {
      await submitReview({
        author: profile,
        targetType,
        targetId: effectiveTargetId,
        targetTitle: effectiveTargetTitle,
        targetCover,
        rating,
        text,
        hasSpoiler,
        gifUrl,
      });
      setText("");
      setGifUrl(null);
      setGifPickerOpen(false);
      setHasSpoiler(false);
      onNotify(scope === "episode" ? `Комментарий к серии ${commentEp} опубликован!` : "Отзыв опубликован!");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setSubmitting(false);
    }
  }

  const avgRating =
    reviews.length > 0
      ? (reviews.reduce((s, r) => s + r.rating, 0) / reviews.length).toFixed(1)
      : null;

  return (
    <section
      ref={sectionRef}
      className="space-y-4 rounded-xl border border-line bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <MessageSquare size={18} className="text-accent" />
          <h2 className="text-base font-bold tracking-tight text-ink sm:text-lg">
            {scope === "episode" ? `Комментарии к серии ${commentEp}` : "Отзывы сообщества"}
          </h2>
          <span className="rounded bg-elevated px-2 py-0.5 text-xs tabular-nums text-muted">
            {reviews.length}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {supportsEpisodes && (
            <div className="inline-flex items-center rounded-lg border border-line bg-canvas p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setScope("all")}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  scope === "all"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                Все отзывы
              </button>
              <button
                type="button"
                onClick={() => setScope("episode")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                  scope === "episode"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Clock size={11} />
                <span>К серии {commentEp}</span>
              </button>
            </div>
          )}
          {supportsEpisodes && scope === "episode" && (
            <div className="inline-flex items-center gap-1 rounded-lg border border-line bg-canvas px-2 py-1 text-[11px] text-muted">
              <span>Серия</span>
              <input
                type="number"
                min={1}
                max={Math.max(999, totalEpisodes ?? 999)}
                value={commentEp}
                onChange={(e) => {
                  const v = Math.max(1, Math.min(9999, Number(e.target.value) || 1));
                  setCommentEp(v);
                }}
                className="w-12 rounded border border-line bg-surface px-1.5 py-0.5 text-center font-semibold tabular-nums text-ink focus:border-accent focus:outline-none"
              />
            </div>
          )}
          {avgRating && (
            <div className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-2.5 py-1 text-xs font-bold tabular-nums text-accent">
              <Star size={13} className="fill-accent" />
              <span>{avgRating} / 5</span>
            </div>
          )}
        </div>
      </div>

      {/* Write review form */}
      {profile ? (
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-2.5 rounded-lg border border-line bg-canvas/70 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setRating(n)}
                aria-label={`Оценка ${n}`}
                className="p-0.5 transition-transform hover:scale-110"
              >
                <Star
                  size={18}
                  className={
                    n <= rating
                      ? "fill-accent text-accent"
                      : "text-muted/50"
                  }
                />
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-muted">
            <input
              type="checkbox"
              checked={hasSpoiler}
              onChange={(e) => setHasSpoiler(e.target.checked)}
              className="accent-accent"
            />
            <span>Есть спойлер</span>
          </label>
        </div>

        <textarea
          ref={textareaRef}
          rows={2}
          maxLength={2000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            scope === "episode"
              ? "Например: 12:40 — вот тут мурашки! Таймкоды станут кликабельными..."
              : "Поделитесь впечатлением (таймкоды вроде 12:40 кликабельны)..."
          }
          className="w-full rounded-md border border-line bg-surface px-3 py-2 text-xs text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none sm:text-sm"
        />

        {gifUrl && (
          <div className="relative inline-block overflow-hidden rounded-lg border border-line bg-surface">
            <img src={gifUrl} alt="GIF" className="max-h-32 w-auto object-contain" />
            <button
              type="button"
              onClick={() => setGifUrl(null)}
              aria-label="Убрать GIF"
              className="absolute right-1 top-1 rounded-full bg-black/80 p-1 text-white hover:bg-rosewarn"
            >
              <X size={11} />
            </button>
          </div>
        )}

        <div className="relative flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setGifPickerOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                gifPickerOpen || gifUrl
                  ? "border-accent bg-accent/15 text-accent"
                  : "border-line bg-surface text-muted hover:border-accent/60 hover:text-ink"
              }`}
            >
              <SmilePlus size={13} />
              <span>GIF</span>
            </button>
            {supportsEpisodes && (
              <button
                type="button"
                onClick={handleInsertTimecode}
                title="Вставить таймкод в текст комментария"
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-muted transition-colors hover:border-accent/60 hover:text-accent"
              >
                <Clock size={12} />
                <span className="tabular-nums">
                  + Таймкод{" "}
                  {typeof currentPlayerSec === "number" && currentPlayerSec > 0
                    ? formatTimecode(currentPlayerSec)
                    : ""}
                </span>
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={submitting || text.trim().length < 3}
            className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-45"
          >
            {submitting ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Send size={13} />
            )}
            <span>Опубликовать</span>
          </button>

          {gifPickerOpen && (
            <div className="absolute bottom-full left-0 z-40 mb-2 w-full max-w-md">
              <GifPickerPopover
                title="Прикрепить SFW GIF к отзыву"
                onSelect={(url) => {
                  setGifUrl(url);
                  setGifPickerOpen(false);
                }}
                onClose={() => setGifPickerOpen(false)}
              />
            </div>
          )}
        </div>
      </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5 text-xs text-muted">
          <span>Войдите в аккаунт, чтобы оставлять отзывы и ставить лайки.</span>
          {onRequestAuth && (
            <button
              type="button"
              onClick={onRequestAuth}
              className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
            >
              Войти
            </button>
          )}
        </div>
      )}

      {/* Reviews list */}
      {!profile ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-xs text-muted">
          Войдите в аккаунт выше, чтобы читать и оставлять отзывы сообщества.
        </p>
      ) : reviews.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-6 text-center text-xs text-muted">
          Отзывов пока нет — будьте первым!
        </p>
      ) : (
        <div className="space-y-2.5">
          {reviews.map((rev) => {
            const isOwner = Boolean(profile && rev.uid === profile.uid);
            const liked = Boolean(profile && rev.likedBy?.includes(profile.uid));
            const spoilerHidden = rev.hasSpoiler && !revealedSpoilers[rev.id];
            return (
              <article
                key={rev.id}
                className={`rounded-lg border p-3 ${
                  rev.pinned
                    ? "border-accent/60 bg-accent/5"
                    : rev.hidden
                    ? "border-rosewarn/40 bg-rosewarn/5 opacity-70"
                    : "border-line bg-canvas/50"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <UserAvatar
                      avatarId={rev.avatarId}
                      avatarDataUrl={rev.avatarDataUrl}
                      avatarGifUrl={rev.avatarGifUrl}
                      decoration={rev.avatarDecoration}
                      displayName={rev.displayName}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-ink">
                          {rev.displayName}
                        </span>
                        <RoleBadge role={rev.authorRole} compact />
                        {rev.pinned && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-accent/20 px-1.5 py-0.5 text-[9px] font-semibold text-accent">
                            <Pin size={9} /> Закреплено
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <Star
                            key={n}
                            size={11}
                            className={
                              n <= rev.rating
                                ? "fill-accent text-accent"
                                : "text-muted/40"
                            }
                          />
                        ))}
                        <span className="ml-1.5 text-[10px] text-muted">
                          {new Date(rev.createdAt).toLocaleDateString("ru-RU")}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {isMod && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void moderateReview(rev.id, { pinned: !rev.pinned }).catch((e) =>
                              onNotify(String(e), "error")
                            )
                          }
                          title={rev.pinned ? "Открепить" : "Закрепить"}
                          className="rounded p-1 text-muted hover:text-accent"
                        >
                          <Pin size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void moderateReview(rev.id, { hidden: !rev.hidden }).catch((e) =>
                              onNotify(String(e), "error")
                            )
                          }
                          title={rev.hidden ? "Показать" : "Скрыть"}
                          className="rounded p-1 text-muted hover:text-accent"
                        >
                          {rev.hidden ? <Eye size={13} /> : <EyeOff size={13} />}
                        </button>
                      </>
                    )}
                    {(isOwner || isMod) && (
                      <button
                        type="button"
                        onClick={() =>
                          void deleteReview(rev.id).catch((e) => onNotify(String(e), "error"))
                        }
                        title="Удалить отзыв"
                        className="rounded p-1 text-muted hover:text-rosewarn"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {spoilerHidden ? (
                  <button
                    type="button"
                    onClick={() =>
                      setRevealedSpoilers((prev) => ({ ...prev, [rev.id]: true }))
                    }
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded border border-accent/40 bg-accent/10 px-2.5 py-1 text-[11px] font-medium text-accent"
                  >
                    <Eye size={12} />
                    <span>Отзыв содержит спойлер — нажмите, чтобы открыть</span>
                  </button>
                ) : (
                  <div className="mt-2 space-y-2">
                    <p className="whitespace-pre-wrap text-xs leading-relaxed text-ink/90 sm:text-sm">
                      {renderTextWithTimecodes(
                        rev.text,
                        onJumpToTimecode
                          ? (sec) =>
                              onJumpToTimecode(
                                sec,
                                scope === "episode" ? commentEp : undefined
                              )
                          : undefined
                      )}
                    </p>
                    {isValidSafeGifUrl(rev.gifUrl) && (
                      <img
                        src={rev.gifUrl!}
                        alt="GIF"
                        loading="lazy"
                        decoding="async"
                        className="max-h-44 rounded-lg border border-line object-contain"
                      />
                    )}
                  </div>
                )}

                <div className="mt-2 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (!profile) {
                        onRequestAuth?.();
                        return;
                      }
                      void toggleReviewLike(rev, profile.uid).catch((e) =>
                        onNotify(String(e), "error")
                      );
                    }}
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] transition-colors ${
                      liked
                        ? "bg-accent/20 font-semibold text-accent"
                        : "text-muted hover:bg-elevated hover:text-ink"
                    }`}
                  >
                    <ThumbsUp size={11} />
                    <span className="tabular-nums">{rev.likes || 0}</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
