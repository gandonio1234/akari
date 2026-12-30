import { useEffect, useState } from "react";
import {
  BookmarkPlus,
  CheckCircle2,
  ExternalLink,
  Gamepad2,
  HelpCircle,
  Loader2,
  Radio,
  Save,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import {
  applyDiscordCustomNow,
  clearDiscordPresence,
  getDiscordRpcConfig,
  getDiscordRpcStatus,
  saveDiscordRpcConfig,
} from "../api/tauri";
import { PRESET_AVATARS } from "../cloud/avatars";
import {
  deleteCustomDiscordPreset,
  loadCustomDiscordPresets,
  saveCustomDiscordPreset,
  type CustomDiscordPreset,
} from "../cloud/customMedia";
import { APP_ICONS, type DiscordRpcConfig, type DiscordRpcStatus } from "../types/anime";

const CDN_AVATARS_BASE = "https://akari-anime-cloud.web.app/avatars";

interface DiscordRpcModalProps {
  isCreator: boolean;
  appVersion?: string;
  onClose: () => void;
  onConfigSaved: (cfg: DiscordRpcConfig) => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

function makeDefaultCfg(appVersion: string): DiscordRpcConfig {
  return {
    enabled: true,
    mode: "custom",
    clientId: "",
    activityType: 3,
    details: "Создатель Akari",
    state: "В сети · Канеки Кен",
    largeImage: `${CDN_AVATARS_BASE}/anime-kaneki.jpg`,
    largeText: "Канеки Кен · Akari",
    smallImage: `${CDN_AVATARS_BASE}/icon-kaneki.png`,
    smallText: `Akari v${appVersion}`,
    showTimer: true,
    buttonLabel: "Скачать Akari",
    buttonUrl: "https://github.com/gandonio1234/akari",
  };
}

export function DiscordRpcModal({
  isCreator,
  appVersion = "5.4.0",
  onClose,
  onConfigSaved,
  onNotify,
}: DiscordRpcModalProps) {
  const [cfg, setCfg] = useState<DiscordRpcConfig>(() =>
    makeDefaultCfg(appVersion)
  );
  const [status, setStatus] = useState<DiscordRpcStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [smallImgBroken, setSmallImgBroken] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [customPresets, setCustomPresets] = useState<CustomDiscordPreset[]>(() =>
    loadCustomDiscordPresets()
  );
  const [newPresetName, setNewPresetName] = useState("");
  const [addingPreset, setAddingPreset] = useState(false);

  useEffect(() => {
    setSmallImgBroken(false);
  }, [cfg.smallImage]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getDiscordRpcConfig(), getDiscordRpcStatus()])
      .then(([c, st]) => {
        if (cancelled) return;
        setCfg(c);
        setStatus(st);
        setLoadError(null);
        if (!c.clientId) setGuideOpen(true);
      })
      .catch((e) => {
        if (cancelled) return;
        setLoadError(`Не удалось загрузить статус Discord: ${String(e)}`);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const presets: {
    id: string;
    label: string;
    patch: Partial<DiscordRpcConfig>;
  }[] = [
    {
      id: "kaneki-creator",
      label: isCreator ? "Канеки · Создатель Akari" : "Канеки · В сети",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 0,
        details: isCreator ? "Создатель Akari" : "В сети · Akari",
        state: "Канеки Кен · Онлайн",
        largeImage: `${CDN_AVATARS_BASE}/anime-kaneki.jpg`,
        largeText: "Канеки Кен",
        smallImage: `${CDN_AVATARS_BASE}/icon-kaneki.png`,
        smallText: `Akari v${appVersion}`,
        showTimer: true,
        buttonLabel: "Скачать Akari",
        buttonUrl: "https://akari-anime-cloud.web.app",
      },
    },
    {
      id: "auto-anime",
      label: "Авто (что смотрю в Akari)",
      patch: {
        enabled: true,
        mode: "auto",
        activityType: 3,
        largeImage: `${CDN_AVATARS_BASE}/icon-classic.png`,
        largeText: "Akari · Без рекламы",
        smallImage: `${CDN_AVATARS_BASE}/anime-kaneki.jpg`,
        smallText: `Akari v${appVersion}`,
        showTimer: true,
      },
    },
    {
      id: "frieren-journey",
      label: "Фрирен · Онгоинги 1080p",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 3,
        details: "Провожающая в последний путь",
        state: "Фрирен · 1080p HD без рекламы",
        largeImage: `${CDN_AVATARS_BASE}/anime-frieren.jpg`,
        largeText: "Фрирен · Akari",
        smallImage: `${CDN_AVATARS_BASE}/icon-frieren.png`,
        smallText: "Full HD",
        showTimer: true,
        buttonLabel: "Скачать Akari",
        buttonUrl: "https://akari-anime-cloud.web.app",
      },
    },
    {
      id: "gojo-infinity",
      label: "Годжо · Бесконечность",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 0,
        details: "В сети · Бесконечность",
        state: "Залетай смотреть аниме в Akari",
        largeImage: `${CDN_AVATARS_BASE}/anime-gojo.jpg`,
        largeText: "Сатору Годжо",
        smallImage: `${CDN_AVATARS_BASE}/icon-gojo.png`,
        smallText: "Онлайн",
        showTimer: true,
        buttonLabel: "Скачать Akari",
        buttonUrl: "https://akari-anime-cloud.web.app",
      },
    },
    {
      id: "sukuna-night",
      label: "Сукуна · Ночной марафон",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 3,
        details: "Ночной марафон аниме",
        state: "Рёмен Сукуна · Не беспокоить",
        largeImage: `${CDN_AVATARS_BASE}/anime-sukuna.jpg`,
        largeText: "Сукуна · Akari",
        smallImage: `${CDN_AVATARS_BASE}/icon-sukuna.png`,
        smallText: "Марафон",
        showTimer: true,
        buttonLabel: "",
        buttonUrl: "",
      },
    },
    {
      id: "jinwoo-solo",
      label: "Джин-Ву · Поднятие уровня",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 0,
        details: "Поднятие уровня в одиночку",
        state: "Сон Джин-Ву · В сети",
        largeImage: `${CDN_AVATARS_BASE}/anime-jinwoo.jpg`,
        largeText: "Сон Джин-Ву",
        smallImage: `${CDN_AVATARS_BASE}/icon-jinwoo.png`,
        smallText: `Akari v${appVersion}`,
        showTimer: true,
        buttonLabel: "Скачать Akari",
        buttonUrl: "https://akari-anime-cloud.web.app",
      },
    },
    {
      id: "makima-manga",
      label: "Макима · Читаю мангу",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 3,
        details: "Читаю мангу в Akari",
        state: "Макима · Тихий вечер",
        largeImage: `${CDN_AVATARS_BASE}/anime-makima.jpg`,
        largeText: "Макима · Манга",
        smallImage: `${CDN_AVATARS_BASE}/icon-makima.png`,
        smallText: "Манга",
        showTimer: true,
        buttonLabel: "",
        buttonUrl: "",
      },
    },
    {
      id: "luffy-together",
      label: "Луффи · Вместе с друзьями",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 3,
        details: "Комната «Смотреть вместе»",
        state: "Луффи · Заходи в голос!",
        largeImage: `${CDN_AVATARS_BASE}/anime-luffy.jpg`,
        largeText: "Вместе в Akari",
        smallImage: `${CDN_AVATARS_BASE}/icon-luffy.png`,
        smallText: "1080p HD",
        showTimer: true,
        buttonLabel: "Скачать Akari",
        buttonUrl: "https://akari-anime-cloud.web.app",
      },
    },
    {
      id: "zerotwo-chill",
      label: "Zero Two · Чилл и OST",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 2,
        details: "Аниме OST & Lo-Fi",
        state: "Zero Two · На расслабоне",
        largeImage: `${CDN_AVATARS_BASE}/anime-zerotwo.jpg`,
        largeText: "Zero Two",
        smallImage: `${CDN_AVATARS_BASE}/icon-zerotwo.png`,
        smallText: "Чилл",
        showTimer: true,
        buttonLabel: "",
        buttonUrl: "",
      },
    },
    {
      id: "itachi-stealth",
      label: "Итачи · Тихий режим",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 0,
        details: "В тени · Akari",
        state: "Итачи Учиха · Без лишнего шума",
        largeImage: `${CDN_AVATARS_BASE}/anime-itachi.jpg`,
        largeText: "Итачи",
        smallImage: `${CDN_AVATARS_BASE}/icon-kaneki.png`,
        smallText: "Ночь",
        showTimer: true,
        buttonLabel: "",
        buttonUrl: "",
      },
    },
    {
      id: "guts-cinema",
      label: "Гатс · Кино и сериалы",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 3,
        details: "Смотрю сериалы в Akari",
        state: "Гатс · Кинозал без рекламы",
        largeImage: `${CDN_AVATARS_BASE}/anime-guts.jpg`,
        largeText: "Гатс · Кино",
        smallImage: `${CDN_AVATARS_BASE}/icon-obsidian.png`,
        smallText: "Кинозал",
        showTimer: true,
        buttonLabel: "",
        buttonUrl: "",
      },
    },
    {
      id: "dev-work",
      label: "L · Разработка / Занят",
      patch: {
        enabled: true,
        mode: "custom",
        activityType: 0,
        details: isCreator ? "Пилю обнову Akari" : "Работаю над проектом",
        state: "В коде · Не беспокоить",
        largeImage: `${CDN_AVATARS_BASE}/anime-l.jpg`,
        largeText: "В работе",
        smallImage: `${CDN_AVATARS_BASE}/icon-obsidian.png`,
        smallText: "Akari Studio",
        showTimer: true,
        buttonLabel: "",
        buttonUrl: "",
      },
    },
  ];

  async function handleSaveAndApply() {
    setSaving(true);
    try {
      const saved = await saveDiscordRpcConfig(cfg);
      setCfg(saved);
      onConfigSaved(saved);
      const nextStatus = saved.enabled
        ? await applyDiscordCustomNow()
        : await getDiscordRpcStatus();
      setStatus(nextStatus);
      if (!saved.enabled) {
        onNotify("Статус Discord отключён");
      } else if (nextStatus.connected) {
        onNotify("Статус обновлён в Discord!");
      } else if (nextStatus.lastError) {
        onNotify(nextStatus.lastError, "error");
      } else {
        onNotify("Настройки Discord сохранены");
      }
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    setSaving(true);
    try {
      const st = await clearDiscordPresence();
      setStatus(st);
      onNotify("Активность в Discord очищена");
    } catch (e) {
      onNotify(String(e), "error");
    } finally {
      setSaving(false);
    }
  }

  const clientIdInvalid =
    cfg.clientId.length > 0 &&
    (cfg.clientId.length < 17 || cfg.clientId.length > 22);

  const activityVerb =
    cfg.activityType === 3
      ? "Смотрит"
      : cfg.activityType === 2
        ? "Слушает"
        : "Играет в";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-3.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Discord Rich Presence Студия"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/15 text-accent">
              <Gamepad2 size={17} />
            </div>
            <div>
              <h2 className="text-sm font-bold tracking-tight text-ink sm:text-base">
                Discord Статус (Rich Presence)
              </h2>
              <p className="text-[11px] text-muted">
                Показывай Канеки, статус «Создатель Akari», текущее аниме или любую активность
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

        {loading ? (
          <div className="flex items-center justify-center p-12 text-muted">
            <Loader2 size={22} className="animate-spin text-accent" />
          </div>
        ) : (
          <div className="space-y-4 overflow-y-auto p-4 sm:p-5">
            {/* Live Connection Status Banner */}
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                status?.connected
                  ? "border-emerald-500/40 bg-emerald-500/10 text-ink"
                  : !status?.supported
                    ? "border-line bg-canvas text-muted"
                    : "border-accent/40 bg-accent/10 text-ink"
              }`}
            >
              <div className="flex items-center gap-2">
                {status?.connected ? (
                  <CheckCircle2 size={15} className="shrink-0 text-emerald-400" />
                ) : !status?.supported ? (
                  <WifiOff size={15} className="shrink-0 text-muted" />
                ) : (
                  <Radio size={15} className="shrink-0 text-accent" />
                )}
                <span>
                  {status?.connected
                    ? "Подключено к Discord — статус активен на всех серверах"
                    : !status?.supported
                      ? "На телефоне настройки сохраняются, а отображение работает на ПК (Windows / Linux)"
                      : loadError ||
                        status?.lastError ||
                        "Включите переключатель и укажите Application ID Discord"}
                </span>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={cfg.enabled}
                  onChange={(e) => {
                    const nextEnabled = e.target.checked;
                    setCfg((prev) => ({ ...prev, enabled: nextEnabled }));
                    if (!nextEnabled) {
                      setLoadError(null);
                      setStatus((prev) =>
                        prev ? { ...prev, lastError: null } : prev
                      );
                    }
                  }}
                  className="h-4 w-4 accent-accent"
                />
                <span>{cfg.enabled ? "Включено" : "Выключено"}</span>
              </label>
            </div>

            {/* Live Discord Card Preview */}
            <div className="rounded-lg border border-line bg-[#111214] p-3.5 text-white">
              <p className="mb-2 text-[11px] font-medium text-zinc-400">
                Предпросмотр карточки в Discord · {activityVerb}
              </p>
              <div className="flex items-center gap-3.5">
                <div className="relative h-16 w-16 shrink-0">
                  <img
                    src={cfg.largeImage || `${CDN_AVATARS_BASE}/anime-kaneki.jpg`}
                    alt=""
                    className="h-16 w-16 rounded-lg object-cover"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = "/avatars/anime-kaneki.jpg";
                    }}
                  />
                  {cfg.smallImage && !smallImgBroken && (
                    <img
                      src={cfg.smallImage}
                      alt=""
                      className="absolute -bottom-1 -right-1 h-6 w-6 rounded-full border-2 border-[#111214] bg-[#111214] object-cover"
                      onError={() => setSmallImgBroken(true)}
                    />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-white">
                    {cfg.mode === "auto"
                      ? "Akari · Авто-статус"
                      : cfg.details || "В сети · Akari"}
                  </p>
                  <p className="truncate text-xs text-zinc-300">
                    {cfg.mode === "auto"
                      ? "Автоматически показывает текущее аниме, мангу или комнату"
                      : cfg.state || "Без рекламы"}
                  </p>
                  {cfg.showTimer && (
                    <p className="mt-0.5 text-[11px] tabular-nums text-emerald-400">
                      00:12 в сети
                    </p>
                  )}
                </div>
                {cfg.buttonLabel && cfg.buttonUrl && (
                  <span className="hidden shrink-0 rounded bg-zinc-700/80 px-2.5 py-1.5 text-[11px] font-medium text-zinc-100 sm:inline-block">
                    {cfg.buttonLabel}
                  </span>
                )}
              </div>
            </div>

            {/* 1-Click Presets + User's Saved Custom Activities */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium text-muted">
                  Активности с персонажами ({presets.length})
                </p>
                <button
                  type="button"
                  onClick={() => setAddingPreset((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-md border border-line bg-canvas px-2 py-1 text-[11px] font-medium text-accent hover:border-accent"
                >
                  <BookmarkPlus size={12} />
                  <span>Сохранить свой пресет</span>
                </button>
              </div>

              {addingPreset && (
                <div className="flex items-center gap-1.5 rounded-lg border border-accent/40 bg-canvas p-2">
                  <input
                    type="text"
                    maxLength={32}
                    value={newPresetName}
                    onChange={(e) => setNewPresetName(e.target.value)}
                    placeholder="Название активности (напр. Фрирен вечером)"
                    className="flex-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const next = saveCustomDiscordPreset(
                        newPresetName || cfg.details || "Мой статус",
                        cfg
                      );
                      setCustomPresets(next);
                      setNewPresetName("");
                      setAddingPreset(false);
                      onNotify("Своя активность сохранена — останется здесь пока не удалите!");
                    }}
                    className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                  >
                    Сохранить
                  </button>
                </div>
              )}

              {customPresets.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[10px] text-accent">Мои сохранённые активности</p>
                  <div className="flex flex-wrap gap-1.5">
                    {customPresets.map((cp) => (
                      <div
                        key={cp.id}
                        className="inline-flex items-center gap-1 rounded-lg border border-accent/40 bg-accent/10 px-2 py-1 text-xs text-ink"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCfg((prev) => ({ ...prev, ...cp.patch }))
                          }
                          className="font-medium hover:text-accent"
                        >
                          {cp.label}
                        </button>
                        <button
                          type="button"
                          title="Удалить пресет"
                          aria-label="Удалить пресет"
                          onClick={() => {
                            setCustomPresets(deleteCustomDiscordPreset(cp.id));
                            onNotify("Сохранённая активность удалена.");
                          }}
                          className="ml-0.5 text-muted hover:text-rosewarn"
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setCfg((prev) => ({ ...prev, ...p.patch }))}
                    className="rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink transition-colors hover:border-accent hover:text-accent"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Mode + Activity Type */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Режим статуса
                </label>
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-canvas p-1">
                  <button
                    type="button"
                    onClick={() => setCfg((prev) => ({ ...prev, mode: "custom" }))}
                    className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                      cfg.mode === "custom"
                        ? "bg-accent text-accent-ink"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    Свой статус
                  </button>
                  <button
                    type="button"
                    onClick={() => setCfg((prev) => ({ ...prev, mode: "auto" }))}
                    className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                      cfg.mode === "auto"
                        ? "bg-accent text-accent-ink"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    Авто (Akari)
                  </button>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Тип активности в Discord
                </label>
                <div className="grid grid-cols-3 gap-1 rounded-lg border border-line bg-canvas p-1">
                  {[
                    { id: 3, label: "Смотрит" },
                    { id: 0, label: "Играет" },
                    { id: 2, label: "Слушает" },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setCfg((prev) => ({ ...prev, activityType: opt.id }))
                      }
                      className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
                        cfg.activityType === opt.id
                          ? "bg-accent text-accent-ink"
                          : "text-muted hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Discord Application ID + 15-second setup guide */}
            <div className="space-y-2 rounded-lg border border-line bg-canvas/70 p-3">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-semibold text-ink">
                  Discord Application ID (название вашей активности)
                </label>
                <button
                  type="button"
                  onClick={() => setGuideOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline"
                >
                  <HelpCircle size={12} />
                  <span>{guideOpen ? "Скрыть инструкцию" : "Как получить за 15 сек"}</span>
                </button>
              </div>
              <input
                type="text"
                maxLength={22}
                value={cfg.clientId}
                onChange={(e) => {
                  const nextId = e.target.value.replace(/[^0-9]/g, "").slice(0, 22);
                  setCfg((prev) => ({
                    ...prev,
                    clientId: nextId,
                  }));
                  setLoadError(null);
                  setStatus((prev) =>
                    prev ? { ...prev, lastError: null } : prev
                  );
                }}
                placeholder="Вставьте 17–22 цифры Application ID (например: 1324567890123456789)"
                className={`w-full rounded-md border bg-surface px-3 py-2 font-mono text-xs text-ink placeholder:font-sans placeholder:text-muted/60 focus:outline-none ${
                  clientIdInvalid
                    ? "border-rosewarn focus:border-rosewarn"
                    : "border-line focus:border-accent"
                }`}
              />
              {clientIdInvalid && (
                <p className="text-[11px] text-rosewarn">
                  Application ID должен содержать от 17 до 22 цифр (сейчас: {cfg.clientId.length}).
                </p>
              )}
              {guideOpen && (
                <div className="space-y-1.5 rounded-md border border-line/70 bg-surface p-2.5 text-[11px] leading-relaxed text-muted">
                  <p className="font-semibold text-ink">
                    Discord показывает имя приложения в верхней строке (например, «Akari» или любой другой текст):
                  </p>
                  <ol className="list-decimal space-y-0.5 pl-4">
                    <li>
                      Откройте{" "}
                      <a
                        href="https://discord.com/developers/applications"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-accent underline"
                      >
                        discord.com/developers/applications
                        <ExternalLink size={10} />
                      </a>
                    </li>
                    <li>
                      Нажмите <strong>New Application</strong> и введите имя (например, <strong>Akari</strong>).
                    </li>
                    <li>
                      Скопируйте <strong>Application ID</strong>, вставьте выше и нажмите «Применить».
                    </li>
                  </ol>
                </div>
              )}
            </div>

            {/* Custom Text Fields */}
            <div className="space-y-1.5">
              {cfg.mode === "auto" && (
                <p className="text-[11px] text-muted">
                  В режиме «Авто» эти строки временно заменяются текущим аниме, мангой или комнатой.
                </p>
              )}
              <div
                className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${
                  cfg.mode === "auto" ? "opacity-60" : ""
                }`}
              >
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted">
                    Первая строка статуса
                  </label>
                  <input
                    type="text"
                    maxLength={128}
                    value={cfg.details}
                    onChange={(e) =>
                      setCfg((prev) => ({ ...prev, details: e.target.value }))
                    }
                    placeholder="Создатель Akari"
                    className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted">
                    Вторая строка (подробности)
                  </label>
                  <input
                    type="text"
                    maxLength={128}
                    value={cfg.state}
                    onChange={(e) =>
                      setCfg((prev) => ({ ...prev, state: e.target.value }))
                    }
                    placeholder="В сети · Канеки Кен"
                    className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {/* Large Image Picker (Kaneki + 24 Avatars + Icons + Custom HTTPS URL) */}
            <div className="space-y-2">
              <label className="block text-[11px] font-medium text-muted">
                Картинка в Discord (Канеки, любой персонаж или своя HTTPS-ссылка)
              </label>
              <div className="flex gap-2 overflow-x-auto pb-1">
                {PRESET_AVATARS.filter((a) => a.src).map((av) => {
                  const cdnUrl = `${CDN_AVATARS_BASE}/${av.id}.jpg`;
                  const selected = cfg.largeImage === cdnUrl;
                  return (
                    <button
                      key={av.id}
                      type="button"
                      title={av.label}
                      onClick={() =>
                        setCfg((prev) => ({
                          ...prev,
                          largeImage: cdnUrl,
                          largeText: `${av.label} · Akari`,
                        }))
                      }
                      className={`flex shrink-0 flex-col items-center gap-1 rounded-lg p-1 transition-colors ${
                        selected
                          ? "bg-accent/15 ring-2 ring-accent"
                          : "opacity-80 hover:bg-elevated hover:opacity-100"
                      }`}
                    >
                      <img
                        src={av.src}
                        alt={av.label}
                        className="h-10 w-10 rounded-md object-cover"
                      />
                      <span className="max-w-[52px] truncate text-[9px] text-muted">
                        {av.label}
                      </span>
                    </button>
                  );
                })}
              </div>
              <input
                type="url"
                value={cfg.largeImage}
                onChange={(e) =>
                  setCfg((prev) => ({ ...prev, largeImage: e.target.value }))
                }
                placeholder="https://... (ссылка на любую картинку или гифку)"
                className="w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>

            {/* Small Badge Icon + Button + Timer */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Мини-значок в углу
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {APP_ICONS.map((ic) => {
                    const url = `${CDN_AVATARS_BASE}/icon-${ic.id}.png`;
                    const selected = cfg.smallImage === url;
                    return (
                      <button
                        key={ic.id}
                        type="button"
                        title={ic.label}
                        onClick={() =>
                          setCfg((prev) => ({ ...prev, smallImage: url }))
                        }
                        className={`rounded-lg border p-1 ${
                          selected
                            ? "border-accent bg-accent/15"
                            : "border-line bg-canvas opacity-75 hover:opacity-100"
                        }`}
                      >
                        <img src={ic.src} alt={ic.label} className="h-6 w-6 rounded object-cover" />
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setCfg((prev) => ({ ...prev, smallImage: "" }))}
                    className="rounded-lg border border-line bg-canvas px-2 text-[11px] text-muted hover:text-ink"
                  >
                    Без
                  </button>
                </div>
              </div>

              <div className="flex flex-col justify-between gap-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={cfg.showTimer}
                    onChange={(e) =>
                      setCfg((prev) => ({ ...prev, showTimer: e.target.checked }))
                    }
                    className="accent-accent"
                  />
                  <span>Показывать таймер активности</span>
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    maxLength={32}
                    value={cfg.buttonLabel}
                    onChange={(e) =>
                      setCfg((prev) => ({ ...prev, buttonLabel: e.target.value }))
                    }
                    placeholder="Кнопка (до 32 симв.)"
                    className="rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[11px] text-ink focus:border-accent focus:outline-none"
                  />
                  <input
                    type="url"
                    value={cfg.buttonUrl}
                    onChange={(e) =>
                      setCfg((prev) => ({ ...prev, buttonUrl: e.target.value }))
                    }
                    placeholder="https://github.com/..."
                    className="rounded-md border border-line bg-canvas px-2.5 py-1.5 text-[11px] text-ink focus:border-accent focus:outline-none"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Always-visible pinned Footer Actions */}
        {!loading && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-3 sm:px-5">
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleClear()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-3 py-2 text-xs font-medium text-muted hover:border-rosewarn/50 hover:text-rosewarn disabled:opacity-50"
            >
              <Trash2 size={14} />
              <span>Очистить статус</span>
            </button>

            <button
              type="button"
              disabled={saving || (cfg.enabled && clientIdInvalid)}
              onClick={() => void handleSaveAndApply()}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-50"
            >
              {saving ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Save size={14} />
              )}
              <span>Применить в Discord</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
