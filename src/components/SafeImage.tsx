import { useEffect, useState, type ImgHTMLAttributes } from "react";
import { Film, RefreshCw } from "lucide-react";

interface SafeImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> {
  src: string | null | undefined;
  fallbackSrc?: string | null;
  fallbackClassName?: string;
  showRetry?: boolean;
  hideOnError?: boolean;
  iconSize?: number;
}

/**
 * Resilient image component with automatic fallback src, clean placeholder on CDN failure,
 * and optional 1-click cache-busting retry (used for Manga pages, posters, banners & avatars).
 */
export function SafeImage({
  src,
  fallbackSrc,
  alt = "",
  className = "",
  fallbackClassName,
  showRetry = false,
  hideOnError = false,
  iconSize = 24,
  onError,
  ...rest
}: SafeImageProps) {
  const [stage, setStage] = useState<"primary" | "fallback" | "error">(
    src ? "primary" : fallbackSrc ? "fallback" : "error"
  );
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setRetryCount(0);
    setStage(src ? "primary" : fallbackSrc ? "fallback" : "error");
  }, [src, fallbackSrc]);

  const rawUrl = stage === "primary" ? src : stage === "fallback" ? fallbackSrc : null;
  const resolvedUrl =
    rawUrl && retryCount > 0
      ? `${rawUrl}${rawUrl.includes("?") ? "&" : "?"}_r=${retryCount}`
      : rawUrl;

  if (stage === "error" || !resolvedUrl) {
    if (hideOnError) return null;
    return (
      <div
        className={
          fallbackClassName ||
          `flex flex-col items-center justify-center gap-2 bg-elevated/90 text-muted ${className}`
        }
      >
        <Film size={iconSize} className="opacity-50" />
        {showRetry && src && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setRetryCount((n) => n + 1);
              setStage("primary");
            }}
            className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-[11px] font-medium text-ink hover:border-accent"
          >
            <RefreshCw size={11} />
            <span>Повторить загрузку</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      className={className}
      onError={(e) => {
        onError?.(e);
        if (stage === "primary" && fallbackSrc && fallbackSrc !== src) {
          setStage("fallback");
        } else {
          setStage("error");
        }
      }}
      {...rest}
    />
  );
}
