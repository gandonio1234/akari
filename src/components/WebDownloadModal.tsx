import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Globe,
  Monitor,
  Server,
  Smartphone,
  X,
} from "lucide-react";
import {
  detectVisitorOs,
  getSavedWebApiBase,
  saveWebApiBase,
} from "../utils/runtime";
import { isWasmActive } from "../web/wasmCore";

interface VersionAsset {
  name: string;
  url: string;
  size: number;
  sha256?: string;
}

interface VersionManifest {
  version: string;
  releaseName?: string;
  htmlUrl?: string;
  assets?: {
    android?: VersionAsset;
    windows?: VersionAsset;
    linux?: VersionAsset;
  };
}

interface WebDownloadModalProps {
  open: boolean;
  onClose: () => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

function fmtMb(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function WebDownloadModal({ open, onClose, onNotify }: WebDownloadModalProps) {
  const [manifest, setManifest] = useState<VersionManifest | null>(null);
  const [apiInput, setApiInput] = useState(() => getSavedWebApiBase() || "");
  const [showServer, setShowServer] = useState(false);
  const visitorOs = detectVisitorOs();

  useEffect(() => {
    if (!open) return;
    let alive = true;
    fetch("/version.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: VersionManifest | null) => {
        if (alive && d) setManifest(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open]);

  if (!open) return null;

  const ver = manifest?.version || "6.0.0";
  const githubRelease = manifest?.htmlUrl || "https://github.com/gandonio1234/akari/releases/latest";

  const cards = [
    {
      id: "android" as const,
      title: "Android",
      subtitle: "APK для смартфонов и планшетов (arm64-v8a)",
      icon: Smartphone,
      href: manifest?.assets?.android?.url || githubRelease,
      meta: fmtMb(manifest?.assets?.android?.size),
      sha: manifest?.assets?.android?.sha256,
      actionLabel: "Скачать APK",
    },
    {
      id: "windows" as const,
      title: "Windows x64",
      subtitle: "Портативный .exe для Windows 10 / 11",
      icon: Monitor,
      href: manifest?.assets?.windows?.url || githubRelease,
      meta: fmtMb(manifest?.assets?.windows?.size),
      sha: manifest?.assets?.windows?.sha256,
      actionLabel: "Скачать .exe",
    },
    {
      id: "linux" as const,
      title: "Linux x86-64",
      subtitle: "Бинарник для Arch, Garuda, Ubuntu, Fedora",
      icon: Monitor,
      href: manifest?.assets?.linux?.url || githubRelease,
      meta: fmtMb(manifest?.assets?.linux?.size),
      sha: manifest?.assets?.linux?.sha256,
      actionLabel: "Скачать бинарник",
    },
    {
      id: "ios" as const,
      title: "iPhone / iPad (iOS)",
      subtitle: "На экране Домой в Safari (PWA) или .ipa на GitHub",
      icon: Smartphone,
      href: githubRelease,
      meta: "PWA / IPA",
      sha: undefined,
      actionLabel: "Открыть релиз",
    },
  ];

  // Put visitor's detected OS first
  cards.sort((a, b) => (a.id === visitorOs ? -1 : b.id === visitorOs ? 1 : 0));

  function handleSaveServer() {
    const val = apiInput.trim();
    if (val && !/^https?:\/\//i.test(val)) {
      onNotify("Укажите адрес, начинающийся с http:// или https://", "error");
      return;
    }
    saveWebApiBase(val || null);
    onNotify(val ? "Rust-сервер сохранён. Обновите страницу для применения." : "Подключение сброшено на режим браузера.");
    setShowServer(false);
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4" onClick={onClose}>
      <div
        className="w-full max-w-2xl overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div>
            <h2 className="text-lg font-bold text-ink">Скачать лаунчер Akari v{ver}</h2>
            <p className="mt-0.5 text-xs text-muted">
              Полный набор озвучек (45+), офлайн-загрузки, Discord-статус и синхронизация с сайтом.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="rounded-md p-1.5 text-muted hover:bg-canvas hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-4 overflow-y-auto p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {cards.map((c) => {
              const Icon = c.icon;
              const isMatch = c.id === visitorOs;
              return (
                <a
                  key={c.id}
                  href={c.href}
                  target="_blank"
                  rel="noreferrer"
                  className={`flex flex-col justify-between gap-3 rounded-lg border p-4 transition-colors ${
                    isMatch
                      ? "border-accent bg-accent/10 hover:bg-accent/15"
                      : "border-line bg-canvas hover:border-accent/60"
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 text-sm font-semibold text-ink">
                        <Icon size={16} className={isMatch ? "text-accent" : "text-muted"} />
                        {c.title}
                      </span>
                      {isMatch && (
                        <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold text-accent-ink">
                          Ваша ОС
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted">{c.subtitle}</p>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-accent">
                      <Download size={13} />
                      {c.actionLabel}
                    </span>
                    <div className="flex items-center gap-2">
                      {c.sha && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            void navigator.clipboard
                              ?.writeText(c.sha!)
                              .then(() => onNotify("SHA-256 скопирован!"))
                              .catch(() => onNotify(c.sha!));
                          }}
                          title="Скопировать SHA-256"
                          className="inline-flex items-center gap-1 rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] text-muted hover:border-accent/60 hover:text-ink"
                        >
                          <Copy size={10} />
                          <span>SHA-256</span>
                        </button>
                      )}
                      {c.meta && <span className="tabular-nums text-muted">{c.meta}</span>}
                    </div>
                  </div>
                </a>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-canvas px-4 py-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <a
                href="/download.html"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-medium text-ink hover:text-accent"
              >
                <Globe size={13} />
                Отдельная страница загрузок
              </a>
              <a
                href="https://github.com/gandonio1234/akari"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-medium text-ink hover:text-accent"
              >
                <ExternalLink size={13} />
                GitHub (исходный код)
              </a>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-muted">
              <Cpu size={12} className={isWasmActive() ? "text-emerald-400" : "text-muted"} />
              {isWasmActive() ? "Движок: Rust WASM активен" : "Движок: Web"}
            </span>
          </div>

          <div className="border-t border-line pt-3">
            <button
              type="button"
              onClick={() => setShowServer((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-ink"
            >
              <Server size={13} />
              <span>{showServer ? "Скрыть настройки для разработчиков" : "Для разработчиков: свой Rust-сервер akari-web"}</span>
            </button>
            {showServer && (
              <div className="mt-2 flex flex-wrap gap-2">
                <input
                  type="url"
                  value={apiInput}
                  onChange={(e) => setApiInput(e.target.value)}
                  placeholder="https://your-akari-web.example.com"
                  className="min-w-[220px] flex-1 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSaveServer}
                  className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                >
                  <CheckCircle2 size={13} />
                  Сохранить
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
