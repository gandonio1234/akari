import { Star } from "lucide-react";

interface StarRatingProps {
  /** Rating in 0..=5 with 0.5 step (averageScore / 20) */
  stars: number;
  /** Raw AniList averageScore (0..=100) */
  averageScore?: number | null;
  showNumeric?: boolean;
  size?: "sm" | "md";
}

export function StarRating({
  stars,
  averageScore,
  showNumeric = false,
  size = "sm",
}: StarRatingProps) {
  const iconPx = size === "sm" ? 13 : 16;
  const clamped = Math.max(0, Math.min(5, stars));

  return (
    <div
      className="inline-flex items-center gap-1.5"
      aria-label={
        averageScore != null
          ? `Рейтинг ${clamped.toFixed(1)} из 5 (${averageScore} из 100)`
          : "Нет оценки"
      }
    >
      <div className="inline-flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map((index) => {
          const filled = clamped >= index;
          const half = !filled && clamped >= index - 0.5;

          return (
            <span
              key={index}
              className="relative inline-flex"
              style={{ width: iconPx, height: iconPx }}
            >
              <Star
                size={iconPx}
                className="text-line"
                strokeWidth={1.75}
              />
              {(filled || half) && (
                <span
                  className="absolute inset-0 overflow-hidden"
                  style={{ width: filled ? "100%" : "50%" }}
                >
                  <Star
                    size={iconPx}
                    className="fill-gold text-gold"
                    strokeWidth={1.75}
                  />
                </span>
              )}
            </span>
          );
        })}
      </div>

      {showNumeric && averageScore != null && (
        <span className="text-xs font-medium tabular-nums text-muted">
          {averageScore}/100
        </span>
      )}
    </div>
  );
}
