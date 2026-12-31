import { useCallback, useEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import { detectLowEndDevice, detectSlowNetwork } from "../utils/perfMode";
import {
  AlertTriangle,
  Camera,
  ExternalLink,
  FastForward,
  Keyboard,
  ListVideo,
  Loader2,
  Maximize,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Settings2,
  SkipForward,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { fetchAniSkipIntervals } from "../api/tauri";
import { DICTIONARIES, type LangCode } from "../i18n/translations";
import { formatTimecode, type SkipInterval, type StreamResult } from "../types/anime";

export interface PlayerEpisodeItem {
  number: number;
  label?: string;
}

interface CinemaPlayerProps {
  stream: StreamResult;
  lang: LangCode;
  initialTimeSec?: number;
  hasNextEpisode?: boolean;
  qualities?: string[];
  selectedQuality?: string;
  episodesList?: PlayerEpisodeItem[];
  currentEpisode?: number;
  malId?: number | null;
  externalSeek?: { sec: number; nonce: number } | null;
  onCommentAtTimecode?: (sec: number) => void;
  nextVoiceoverLabel?: string;
  onSelectEpisode?: (epNumber: number) => void;
  onSelectQuality?: (q: string, resumeSec: number) => void;
  onProgress?: (positionSec: number, durationSec: number) => void;
  onPlayNext?: () => void;
  onTryNextVoiceover?: () => void;
  onFallbackToMpv?: () => void;
  onClose?: () => void;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const BOOSTS = [1, 1.5, 2];

type FilterPreset = "normal" | "vivid" | "cinema" | "night";

const FILTER_CSS: Record<FilterPreset, string> = {
  normal: "none",
  vivid: "contrast(1.08) saturate(1.22) brightness(1.03)",
  cinema: "contrast(1.12) saturate(0.95) brightness(0.97)",
  night: "brightness(0.88) contrast(1.02) sepia(0.14)",
};

const FILTER_LABELS: Record<FilterPreset, string> = {
  normal: "Стандарт",
  vivid: "Аниме Яркий",
  cinema: "Кино",
  night: "Ночной",
};

/**
 * Akari IMBA Built-in Cinema Player (hls.js + Native HTML5 <video> + Embed Iframe)
 * - Auto-hide controls on mouse idle + click/double-click gestures (-10s / +10s / fullscreen)
 * - Exact Resume + Highlighted AniSkip/AniLibria OP/ED timeline + Instant +85s OP skip + Auto-Skip OP/ED
 * - Hover timeline timestamp & OP/ED preview tooltip
 * - Web Audio API Volume Boost (100% / 150% / 200%)
 * - Picture-in-Picture, PNG Frame Screenshot, Video Filter Presets, Fill/Fit Zoom
 * - Built-in Fullscreen Episode Drawer + Hotkeys overlay (`?`)
 */
export function CinemaPlayer({
  stream,
  lang,
  initialTimeSec = 0,
  hasNextEpisode = false,
  qualities,
  selectedQuality,
  episodesList,
  currentEpisode,
  malId,
  externalSeek,
  onCommentAtTimecode,
  nextVoiceoverLabel,
  onSelectEpisode,
  onSelectQuality,
  onProgress,
  onPlayNext,
  onTryNextVoiceover,
  onFallbackToMpv,
  onClose,
}: CinemaPlayerProps) {
  const t = DICTIONARIES[lang];
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const lastSavedRef = useRef<number>(0);
  const autoSkippedRef = useRef<string | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const seekDebounceRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const waitingRecoveryRef = useRef<number | null>(null);
  const userPausedRef = useRef<boolean>(false);

  const [expanded, setExpanded] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [hlsLevels, setHlsLevels] = useState<{ index: number; label: string }[]>([]);
  const [selectedHlsLevel, setSelectedHlsLevel] = useState<number>(-1); // -1 = Auto ABR
  const [activeAbrLabel, setActiveAbrLabel] = useState<string | null>(null);
  const [hlsSubTracks, setHlsSubTracks] = useState<
    { id: string; index: number; label: string; language: string }[]
  >([]);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<
    { index: number; label: string; language: string }[]
  >([]);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState<number>(-1);
  const [activeSubId, setActiveSubId] = useState<string>("off");
  const lastSubIdRef = useRef<string>("");
  const [buffering, setBuffering] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState<number>(() => {
    const saved = Number(localStorage.getItem("akari_volume") ?? "1");
    return Number.isFinite(saved) ? Math.min(1, Math.max(0, saved)) : 1;
  });
  const [volumeBoost, setVolumeBoost] = useState<number>(() => {
    const saved = Number(localStorage.getItem("akari_boost") ?? "1");
    return BOOSTS.includes(saved) ? saved : 1;
  });
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [filterPreset, setFilterPreset] = useState<FilterPreset>("normal");
  const [fillZoom, setFillZoom] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [hotkeysOpen, setHotkeysOpen] = useState(false);

  const [autoSkip, setAutoSkip] = useState<boolean>(
    () => localStorage.getItem("akari_auto_skip") === "1"
  );
  const [resumeBanner, setResumeBanner] = useState<string | null>(null);
  const [hudToast, setHudToast] = useState<string | null>(null);
  const [hoverSeek, setHoverSeek] = useState<{
    pct: number;
    time: number;
    tag?: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [skipAction, setSkipAction] = useState<{
    kind: "op" | "ed";
    label: string;
    targetSec: number;
  } | null>(null);
  const [fetchedSkip, setFetchedSkip] = useState<{
    opening: SkipInterval | null;
    ending: SkipInterval | null;
  }>({ opening: null, ending: null });
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(
    null
  );

  const effectiveOpening = stream.opening ?? fetchedSkip.opening;
  const effectiveEnding = stream.ending ?? fetchedSkip.ending;

  const autoSkipRef = useRef(autoSkip);
  autoSkipRef.current = autoSkip;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onPlayNextRef = useRef(onPlayNext);
  onPlayNextRef.current = onPlayNext;
  const hasNextEpisodeRef = useRef(hasNextEpisode);
  hasNextEpisodeRef.current = hasNextEpisode;
  const openingRef = useRef(effectiveOpening);
  openingRef.current = effectiveOpening;
  const endingRef = useRef(effectiveEnding);
  endingRef.current = effectiveEnding;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const isTouchDraggingRef = useRef(false);
  const hudTimerRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);

  const isMobile =
    typeof navigator !== "undefined" &&
    /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const androidBridge =
    typeof window !== "undefined"
      ? (
          window as unknown as {
            AkariAndroid?: {
              setFullscreen?: (enabled: boolean) => void;
              setKeepScreenOn?: (enabled: boolean) => void;
            };
          }
        ).AkariAndroid
      : undefined;
  const isEmbed = stream.streamKind === "embedIframe";
  const playableSrc = stream.proxyUrl || stream.url;
  const isHls =
    !isEmbed &&
    (stream.mimeType.toLowerCase().includes("mpegurl") ||
      playableSrc.includes(".m3u8"));

  function flashHud(msg: string) {
    if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    setHudToast(msg);
    hudTimerRef.current = window.setTimeout(() => {
      hudTimerRef.current = null;
      setHudToast((cur) => (cur === msg ? null : cur));
    }, 1100);
  }

  const bumpControlsVisible = useCallback(() => {
    setControlsVisible(true);
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(() => {
      setControlsVisible((v) =>
        playing && !settingsOpen && !episodesOpen && !hotkeysOpen ? false : v
      );
    }, 2800);
  }, [playing, settingsOpen, episodesOpen, hotkeysOpen]);

  useEffect(() => {
    if (!playing || hotkeysOpen) {
      setControlsVisible(true);
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    } else {
      bumpControlsVisible();
    }
  }, [playing, settingsOpen, episodesOpen, hotkeysOpen, bumpControlsVisible]);

  useEffect(() => {
    localStorage.setItem("akari_auto_skip", autoSkip ? "1" : "0");
  }, [autoSkip]);

  // Apply Web Audio API volume boost (>100%) safely when boost > 1
  function applyGainBoost(nextBoost: number) {
    setVolumeBoost(nextBoost);
    localStorage.setItem("akari_boost", String(nextBoost));
    const v = videoRef.current;
    if (!v) return;
    if (nextBoost > 1 && !gainNodeRef.current) {
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        const src = ctx.createMediaElementSource(v);
        const gain = ctx.createGain();
        src.connect(gain);
        gain.connect(ctx.destination);
        audioCtxRef.current = ctx;
        gainNodeRef.current = gain;
      } catch {
        // Fallback silently if audio element already bound
      }
    }
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = nextBoost;
      if (audioCtxRef.current?.state === "suspended") {
        void audioCtxRef.current.resume();
      }
    }
    flashHud(`Звук ${Math.round(nextBoost * 100)}%`);
  }

  // Mount / attach stream to <video> (hls.js for HLS, direct native src for MP4/local)
  useEffect(() => {
    setErrorMsg(null);
    setSkipAction(null);
    setAutoNextCountdown(null);
    setBuffering(!isEmbed);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    autoSkippedRef.current = null;
    lastSavedRef.current = 0;
    userPausedRef.current = false;
    pendingSeekRef.current = null;
    if (seekDebounceRef.current) {
      window.clearTimeout(seekDebounceRef.current);
      seekDebounceRef.current = null;
    }
    if (waitingRecoveryRef.current) {
      window.clearTimeout(waitingRecoveryRef.current);
      waitingRecoveryRef.current = null;
    }
    setHlsLevels([]);
    setSelectedHlsLevel(-1);
    setActiveAbrLabel(null);
    setHlsSubTracks([]);
    setHlsAudioTracks([]);
    setSelectedAudioTrack(-1);
    const defaultExtSub =
      stream.subtitles && stream.subtitles.length > 0
        ? (stream.subtitles.find((s) => s.default) ?? stream.subtitles[0]).id
        : null;
    const prefSubOn = localStorage.getItem("akari_subs_enabled") === "1";
    if (defaultExtSub) {
      lastSubIdRef.current = defaultExtSub;
      setActiveSubId(prefSubOn ? defaultExtSub : "off");
    } else {
      lastSubIdRef.current = "";
      setActiveSubId("off");
    }

    if (isEmbed) return;
    const video = videoRef.current;
    if (!video) return;

    video.volume = volume;
    video.muted = mutedRef.current;
    video.playbackRate = speed;

    let hls: Hls | null = null;
    let disposed = false;
    let appliedResume = false;
    let networkRetries = 0;

    const tryApplyResume = () => {
      if (appliedResume || initialTimeSec < 5) return;
      const dur = video.duration;
      if (Number.isFinite(dur) && dur > initialTimeSec + 8) {
        appliedResume = true;
        video.currentTime = initialTimeSec;
        setResumeBanner(`${t.resumedAt} ${formatTimecode(initialTimeSec)}`);
        if (resumeTimerRef.current) window.clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = window.setTimeout(() => {
          resumeTimerRef.current = null;
          setResumeBanner(null);
        }, 3500);
      }
    };

    const startPlay = () => {
      if (userPausedRef.current || disposed) return;
      void video.play().catch(() => {});
    };

    const slowNet = detectSlowNetwork();
    const lowEnd = detectLowEndDevice();

    if (volumeBoost > 1) {
      // Apply saved boost lazily on first user-gesture / playback
      const applyInitial = () => {
        if (gainNodeRef.current) {
          gainNodeRef.current.gain.value = volumeBoost;
          return;
        }
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const ctx = new AudioCtx();
          const src = ctx.createMediaElementSource(video);
          const gain = ctx.createGain();
          gain.gain.value = volumeBoost;
          src.connect(gain);
          gain.connect(ctx.destination);
          audioCtxRef.current = ctx;
          gainNodeRef.current = gain;
        } catch {
          // ignore if element already bound or unsupported
        }
      };
      video.addEventListener("play", applyInitial, { once: true });
    }

    if (isHls) {
      void import("hls.js")
        .then(({ default: HlsLib }) => {
        if (disposed) return;
        if (!HlsLib.isSupported()) {
          hlsRef.current = null;
          video.src = playableSrc;
          video.load();
          startPlay();
          return;
        }
        hls = new HlsLib({
          enableWorker: true,
          lowLatencyMode: false,
          startFragPrefetch: false,
          startLevel: -1,
          // Adaptive for weak internet & potato phones: starts fast at 650 Kbps on 2G/3G/SaveData,
          // caps resolution to actual player size on weak devices, and keeps RAM buffer lean!
          abrEwmaDefaultEstimate: slowNet ? 650_000 : 2_400_000,
          abrBandWidthFactor: slowNet ? 0.72 : 0.85,
          abrBandWidthUpFactor: slowNet ? 0.55 : 0.7,
          capLevelToPlayerSize: lowEnd || slowNet,
          backBufferLength: lowEnd ? 12 : 25,
          maxBufferLength: lowEnd ? 14 : slowNet ? 18 : 22,
          maxMaxBufferLength: lowEnd ? 28 : 45,
          maxBufferHole: 2.5,
          nudgeOffset: 0.25,
          nudgeMaxRetry: 12,
          maxStarvationDelay: 2,
          maxLoadingDelay: 2,
          fragLoadingMaxRetry: 10,
          fragLoadingRetryDelay: slowNet ? 250 : 400,
          fragLoadingTimeOut: 45000,
          manifestLoadingMaxRetry: 6,
          manifestLoadingTimeOut: 18000,
          levelLoadingMaxRetry: 6,
          levelLoadingTimeOut: 18000,
        });
        hlsRef.current = hls;
        hls.loadSource(playableSrc);
        hls.attachMedia(video);
        hls.on(HlsLib.Events.MANIFEST_PARSED, (_evt, data) => {
          if (disposed) return;
          if (hls?.subtitleTracks && hls.subtitleTracks.length > 0) {
            const subs = hls.subtitleTracks.map((st, index) => ({
              id: `hls-sub:${index}`,
              index,
              label: st.name || st.lang || `Субтитры #${index + 1}`,
              language: st.lang || "und",
            }));
            setHlsSubTracks(subs);
            if (!lastSubIdRef.current && subs[0]) {
              lastSubIdRef.current = subs[0].id;
            }
          }
          if (hls?.audioTracks && hls.audioTracks.length > 1) {
            const auds = hls.audioTracks.map((at, index) => ({
              index,
              label: at.name || at.lang || `Дорожка #${index + 1}`,
              language: at.lang || "und",
            }));
            setHlsAudioTracks(auds);
            setSelectedAudioTrack(hls.audioTrack);
          }
          if (data.levels && data.levels.length > 1) {
            const parsed = data.levels.map((lvl, index) => ({
              index,
              label:
                lvl.name ||
                (lvl.height ? `${lvl.height}p` : `L${index + 1}`),
            }));
            setHlsLevels(parsed);
            const prefQ =
              (selectedQuality && selectedQuality !== "auto"
                ? selectedQuality
                : localStorage.getItem("akari_preferred_quality")) || "auto";
            const matchedLvl =
              !slowNet && prefQ !== "auto"
                ? parsed.find((l) => l.label.toLowerCase() === prefQ.toLowerCase())
                : undefined;
            if (matchedLvl && hls) {
              hls.currentLevel = matchedLvl.index;
              setSelectedHlsLevel(matchedLvl.index);
              setActiveAbrLabel(matchedLvl.label);
            } else {
              setSelectedHlsLevel(-1);
            }
          }
          tryApplyResume();
          startPlay();
        });
        hls.on(HlsLib.Events.LEVEL_SWITCHED, (_evt, data) => {
          if (disposed) return;
          const lvl = hls?.levels?.[data.level];
          if (lvl) {
            setActiveAbrLabel(
              lvl.name || (lvl.height ? `${lvl.height}p` : null)
            );
          }
        });
        hls.on(HlsLib.Events.ERROR, (_evt, data) => {
          if (disposed) return;
          if (!data.fatal) {
            if (
              data.details === HlsLib.ErrorDetails.BUFFER_STALLED_ERROR ||
              data.details === HlsLib.ErrorDetails.BUFFER_NUDGE_ON_STALL ||
              data.details === HlsLib.ErrorDetails.FRAG_LOAD_ERROR ||
              data.details === HlsLib.ErrorDetails.FRAG_LOAD_TIMEOUT
            ) {
              if (hls && hls.autoLevelEnabled && hls.levels.length > 1) {
                hls.nextLoadLevel = 0;
              }
            }
            return;
          }
          if (data.type === HlsLib.ErrorTypes.NETWORK_ERROR && networkRetries < 10) {
            networkRetries += 1;
            if (hls && hls.levels.length > 1) {
              hls.nextLoadLevel = 0;
            }
            hls?.startLoad(video.currentTime > 0 ? video.currentTime : -1);
          } else if (data.type === HlsLib.ErrorTypes.MEDIA_ERROR) {
            hls?.recoverMediaError();
          } else {
            hls?.destroy();
            hls = null;
            hlsRef.current = null;
            video.src = playableSrc;
            video.load();
            startPlay();
          }
        });
      })
      .catch(() => {
        if (disposed) return;
        setBuffering(false);
        setErrorMsg("Не удалось загрузить модуль видеоплеера (HLS). Проверьте подключение и нажмите «Повторить».");
      });
    } else {
      hlsRef.current = null;
      video.src = playableSrc;
      video.load();
      startPlay();
    }

    const clearWaitingRecovery = () => {
      if (waitingRecoveryRef.current) {
        window.clearTimeout(waitingRecoveryRef.current);
        waitingRecoveryRef.current = null;
      }
    };

    const onLoadedMeta = () => {
      if (Number.isFinite(video.duration)) setDuration(video.duration);
      tryApplyResume();
    };
    const onCanPlay = () => {
      clearWaitingRecovery();
      setErrorMsg(null);
      setBuffering(false);
      tryApplyResume();
      if (!userPausedRef.current && video.paused && video.currentTime === 0) {
        startPlay();
      }
    };
    const onWaiting = () => {
      setBuffering(true);
      clearWaitingRecovery();
      // If video stalls > 3.5s after a seek or on terrible internet, jump tiny PTS holes
      // or drop to lightest 360p level and restart loading at currentTime!
      waitingRecoveryRef.current = window.setTimeout(() => {
        if (userPausedRef.current || !video) return;
        const cur = video.currentTime;
        for (let i = 0; i < video.buffered.length; i++) {
          const s = video.buffered.start(i);
          const e = video.buffered.end(i);
          if (s > cur && s - cur <= 3.0 && e > s + 0.5) {
            video.currentTime = s + 0.1;
            startPlay();
            return;
          }
        }
        if (hls) {
          if (hls.autoLevelEnabled && hls.levels.length > 1) {
            hls.nextLoadLevel = 0;
          }
          hls.startLoad(cur);
          startPlay();
        }
      }, 3500);
    };
    const onPlaying = () => {
      clearWaitingRecovery();
      networkRetries = 0;
      setErrorMsg(null);
      setBuffering(false);
      setPlaying(true);
    };
    const onPause = () => {
      setPlaying(false);
      const cb = onProgressRef.current;
      if (
        cb &&
        video.currentTime > 3 &&
        Number.isFinite(video.duration) &&
        video.duration > 20
      ) {
        lastSavedRef.current = video.currentTime;
        cb(video.currentTime, video.duration);
      }
    };
    const onTimeUpdate = () => {
      const cur = video.currentTime;
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      if (cur > 0) setErrorMsg((prev) => (prev ? null : prev));
      if (!isTouchDraggingRef.current) {
        // Quantize to whole seconds so CinemaPlayer doesn't re-render 1,950 lines 4x/sec!
        const wholeSec = Math.floor(cur);
        setCurrentTime((prev) => (Math.floor(prev) === wholeSec ? prev : wholeSec));
      }
      if (dur > 0) {
        const wholeDur = Math.floor(dur);
        setDuration((prev) => (Math.floor(prev) === wholeDur ? prev : dur));
      }

      if (video.buffered.length > 0 && dur > 0) {
        const bEnd = video.buffered.end(video.buffered.length - 1);
        setBufferedEnd((prev) => (Math.abs(bEnd - prev) >= 1.5 ? bEnd : prev));
      }

      const op = openingRef.current;
      const ed = endingRef.current;
      const shouldAutoSkip = autoSkipRef.current;

      if (op && cur >= op.start && cur < op.end) {
        if (shouldAutoSkip && autoSkippedRef.current !== "op") {
          autoSkippedRef.current = "op";
          if (hls && !isTimeBuffered(video, op.end)) {
            hls.stopLoad();
            if (hls.autoLevelEnabled && hls.levels.length > 1) {
              hls.nextLoadLevel = 0;
            }
            video.currentTime = op.end;
            hls.startLoad(op.end);
          } else {
            video.currentTime = op.end;
          }
          setSkipAction((prev) => (prev ? null : prev));
          flashHud("Опенинг пропущен");
        } else {
          setSkipAction((prev) =>
            prev?.kind === "op" && prev.targetSec === op.end
              ? prev
              : { kind: "op", label: t.skipOpening, targetSec: op.end }
          );
        }
      } else if (ed && cur >= ed.start && cur < ed.end) {
        if (shouldAutoSkip && autoSkippedRef.current !== "ed") {
          autoSkippedRef.current = "ed";
          video.currentTime = ed.end;
          setSkipAction((prev) => (prev ? null : prev));
          flashHud("Эндинг пропущен");
        } else {
          setSkipAction((prev) =>
            prev?.kind === "ed" && prev.targetSec === ed.end
              ? prev
              : { kind: "ed", label: t.skipEnding, targetSec: ed.end }
          );
        }
      } else {
        setSkipAction((prev) => (prev ? null : prev));
      }

      const cb = onProgressRef.current;
      if (cb && dur > 20 && Math.abs(cur - lastSavedRef.current) >= 5) {
        lastSavedRef.current = cur;
        cb(cur, dur);
      }
    };
    const onEnded = () => {
      setPlaying(false);
      const cb = onProgressRef.current;
      if (cb && Number.isFinite(video.duration) && video.duration > 20) {
        cb(video.duration, video.duration);
      }
      if (hasNextEpisodeRef.current && onPlayNextRef.current) {
        setAutoNextCountdown(5);
      }
    };
    let retriedNoCors = false;
    const onError = () => {
      if (!retriedNoCors && video.hasAttribute("crossorigin") && !hls) {
        const curSrc = video.currentSrc || video.src;
        if (curSrc && !curSrc.includes("127.0.0.1") && !curSrc.includes("localhost")) {
          retriedNoCors = true;
          video.removeAttribute("crossorigin");
          video.src = curSrc;
          video.load();
          startPlay();
          return;
        }
      }
      clearWaitingRecovery();
      setBuffering(false);
      setErrorMsg(
        typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
          ? "Поток временно не ответил во встроенном плеере. Нажмите «Повторить», выберите другую студию озвучки или откройте в mpv."
          : "Поток временно не ответил. Нажмите «Повторить» или выберите другую студию озвучки."
      );
    };

    // Smart stall recovery: nudge HLS at 10s; only show error at 22s if truly zero data arrived
    const softNudge = window.setTimeout(() => {
      if (
        !userPausedRef.current &&
        video.readyState < 2 &&
        video.currentTime === 0
      ) {
        hls?.startLoad();
        startPlay();
      }
    }, 10000);

    const stallWatchdog = window.setTimeout(() => {
      if (
        !userPausedRef.current &&
        video.readyState < 2 &&
        video.currentTime === 0 &&
        video.buffered.length === 0
      ) {
        setBuffering(false);
        setErrorMsg(
          typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
            ? "Медиа-сервер долго отвечает. Нажмите «Повторить», выберите другую озвучку (например AnimeVost или Alloha) или откройте в mpv."
            : "Медиа-сервер долго отвечает. Нажмите «Повторить» или выберите другую студию озвучки."
        );
      }
    }, 22000);

    video.addEventListener("loadedmetadata", onLoadedMeta);
    video.addEventListener("canplay", onCanPlay);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("playing", onPlaying);
    video.addEventListener("pause", onPause);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("ended", onEnded);
    video.addEventListener("error", onError);

    return () => {
      disposed = true;
      window.clearTimeout(softNudge);
      window.clearTimeout(stallWatchdog);
      clearWaitingRecovery();
      if (seekDebounceRef.current) {
        window.clearTimeout(seekDebounceRef.current);
        seekDebounceRef.current = null;
      }
      const cb = onProgressRef.current;
      if (
        cb &&
        video.currentTime > 3 &&
        Number.isFinite(video.duration) &&
        video.duration > 20
      ) {
        cb(video.currentTime, video.duration);
      }
      video.removeEventListener("loadedmetadata", onLoadedMeta);
      video.removeEventListener("canplay", onCanPlay);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("error", onError);
      if (hls) hls.destroy();
      hlsRef.current = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [playableSrc, isEmbed, isHls, reloadNonce]);

  // Countdown tick for auto-next episode
  useEffect(() => {
    if (autoNextCountdown === null) return;
    if (autoNextCountdown <= 0) {
      setAutoNextCountdown(null);
      onPlayNext?.();
      return;
    }
    const timer = window.setTimeout(
      () => setAutoNextCountdown((c) => (c !== null ? c - 1 : null)),
      1000
    );
    return () => window.clearTimeout(timer);
  }, [autoNextCountdown, onPlayNext]);

  // Rich Keyboard Shortcuts
  useEffect(() => {
    if (isEmbed) return;
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) return;
      const v = videoRef.current;
      if (!v) return;
      const key = e.key.toLowerCase();

      if (e.key === "Escape") {
        if (hotkeysOpen) {
          e.stopPropagation();
          setHotkeysOpen(false);
          return;
        }
        if (settingsOpen) {
          e.stopPropagation();
          setSettingsOpen(false);
          return;
        }
        if (episodesOpen) {
          e.stopPropagation();
          setEpisodesOpen(false);
          return;
        }
        if (expandedRef.current) {
          e.stopPropagation();
          setExpanded(false);
          return;
        }
        return;
      }

      if (e.code === "Space" || key === "k") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekBy(5);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekBy(-5);
      } else if (key === "l") {
        seekBy(10);
      } else if (key === "j") {
        seekBy(-10);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        handleVolume(Math.min(1, volume + 0.05));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        handleVolume(Math.max(0, volume - 0.05));
      } else if (key === "m") {
        v.muted = !v.muted;
        setMuted(v.muted);
        flashHud(v.muted ? "Звук выкл" : "Звук вкл");
      } else if (key === "f") {
        toggleFullscreen();
      } else if (key === "t") {
        setExpanded((x) => !x);
      } else if (key === "p") {
        void togglePiP();
      } else if (key === "s") {
        handleSmartSkipOp();
      } else if (key === "c") {
        toggleSubtitlesQuick();
      } else if (key === "n" && hasNextEpisodeRef.current && onPlayNextRef.current) {
        onPlayNextRef.current();
      } else if (e.key === "[") {
        stepSpeed(-1);
      } else if (e.key === "]") {
        stepSpeed(1);
      } else if (e.key === "?") {
        setHotkeysOpen((x) => !x);
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isEmbed, volume, speed, skipAction, hotkeysOpen, settingsOpen, episodesOpen, activeSubId, hlsSubTracks, stream.subtitles]);

  const externalSubs = stream.subtitles ?? [];
  const allSubTracks = [
    ...externalSubs.map((s) => ({
      id: s.id,
      label: s.label,
      language: s.language,
      isHls: false,
      hlsIndex: -1,
    })),
    ...hlsSubTracks.map((s) => ({
      id: s.id,
      label: s.label,
      language: s.language,
      isHls: true,
      hlsIndex: s.index,
    })),
  ];

  // Apply chosen subtitle track to native <video>.textTracks and hls.js
  useEffect(() => {
    const v = videoRef.current;
    const hls = hlsRef.current;
    if (hls) {
      if (activeSubId.startsWith("hls-sub:")) {
        const idx = Number(activeSubId.slice("hls-sub:".length));
        if (Number.isFinite(idx)) hls.subtitleTrack = idx;
      } else {
        hls.subtitleTrack = -1;
      }
    }
    if (v && v.textTracks) {
      for (let i = 0; i < v.textTracks.length; i++) {
        const track = v.textTracks[i];
        const extMatch = externalSubs[i];
        const matchId = extMatch?.id ?? track.id;
        if (activeSubId !== "off" && !activeSubId.startsWith("hls-sub:") && matchId === activeSubId) {
          track.mode = "showing";
        } else {
          track.mode = "disabled";
        }
      }
    }
  }, [activeSubId, externalSubs, hlsSubTracks]);

  function selectSubtitleTrack(id: string) {
    setActiveSubId(id);
    if (id === "off") {
      localStorage.setItem("akari_subs_enabled", "0");
      flashHud("Субтитры: Выкл");
    } else {
      lastSubIdRef.current = id;
      localStorage.setItem("akari_subs_enabled", "1");
      const found = allSubTracks.find((x) => x.id === id);
      flashHud(`Субтитры: ${found?.label ?? "Вкл"}`);
    }
  }

  function toggleSubtitlesQuick() {
    if (allSubTracks.length === 0) {
      flashHud("Субтитров нет для этого потока");
      return;
    }
    if (activeSubId !== "off") {
      selectSubtitleTrack("off");
    } else {
      const target =
        (lastSubIdRef.current && allSubTracks.some((x) => x.id === lastSubIdRef.current)
          ? lastSubIdRef.current
          : allSubTracks[0].id);
      selectSubtitleTrack(target);
    }
  }

  function selectAudioTrack(idx: number) {
    const hls = hlsRef.current;
    if (!hls) return;
    hls.audioTrack = idx;
    setSelectedAudioTrack(idx);
    const lbl = hlsAudioTracks.find((a) => a.index === idx)?.label ?? `#${idx + 1}`;
    flashHud(`Аудио: ${lbl}`);
  }

  function togglePlay() {
    const v = videoRef.current;
    if (!v) return;
    bumpControlsVisible();
    if (v.paused) {
      userPausedRef.current = false;
      setErrorMsg(null);
      void v.play();
      flashHud("▶");
    } else {
      userPausedRef.current = true;
      v.pause();
      flashHud("⏸");
    }
  }

  function isTimeBuffered(v: HTMLVideoElement, sec: number): boolean {
    for (let i = 0; i < v.buffered.length; i++) {
      if (sec >= v.buffered.start(i) && sec <= v.buffered.end(i) - 0.5) {
        return true;
      }
    }
    return false;
  }

  function commitSeek(targetSec: number) {
    const v = videoRef.current;
    if (!v) return;
    const maxT = Number.isFinite(v.duration) && v.duration > 1 ? v.duration - 0.4 : 99999;
    const clamped = Math.max(0, Math.min(maxT, targetSec));
    pendingSeekRef.current = null;
    setCurrentTime(clamped);

    const hls = hlsRef.current;
    if (hls && !isTimeBuffered(v, clamped)) {
      // Cancel in-flight stale segments immediately so weak networks give 100% bandwidth
      // to the exact target segment! In Auto ABR mode, fetch the first 6s landing segment
      // at the lightest level (~450KB -> <1s start), then ABR ramps right back up to HD.
      setBuffering(true);
      hls.stopLoad();
      if (hls.autoLevelEnabled && hls.levels.length > 1) {
        hls.nextLoadLevel = 0;
      }
      v.currentTime = clamped;
      hls.startLoad(clamped);
      if (!userPausedRef.current && v.paused) {
        void v.play().catch(() => {});
      }
    } else {
      v.currentTime = clamped;
    }
  }

  function seekTo(targetSec: number, immediate = true) {
    const v = videoRef.current;
    if (!v) return;
    bumpControlsVisible();
    const maxT = Number.isFinite(v.duration) && v.duration > 1 ? v.duration - 0.4 : 99999;
    const clamped = Math.max(0, Math.min(maxT, targetSec));

    if (seekDebounceRef.current) {
      window.clearTimeout(seekDebounceRef.current);
      seekDebounceRef.current = null;
    }

    // Inside already-buffered range or explicit single jump (+85s / click): seek instantly!
    if (immediate || isTimeBuffered(v, clamped)) {
      commitSeek(clamped);
      return;
    }

    // Rapid repeated taps (+5s / +10s outside buffer): accumulate for 170ms then jump ONCE!
    pendingSeekRef.current = clamped;
    setCurrentTime(clamped);
    seekDebounceRef.current = window.setTimeout(() => {
      seekDebounceRef.current = null;
      if (pendingSeekRef.current !== null) {
        commitSeek(pendingSeekRef.current);
      }
    }, 170);
  }

  function seekBy(delta: number) {
    const v = videoRef.current;
    if (!v) return;
    const base = pendingSeekRef.current ?? v.currentTime;
    const target = Math.max(0, Math.min((v.duration || 99999) - 0.4, base + delta));
    // Big skip (+85s) jumps immediately; rapid small skips (±5s/±10s) debounce if unbuffered
    const immediate = Math.abs(delta) >= 30 || isTimeBuffered(v, target);
    seekTo(target, immediate);
    flashHud(
      delta > 0
        ? `+${delta}с (${formatTimecode(target)})`
        : `${delta}с (${formatTimecode(target)})`
    );
  }

  function handleSelectAbrLevel(levelIdx: number) {
    const hls = hlsRef.current;
    if (!hls) return;
    setSelectedHlsLevel(levelIdx);
    if (levelIdx === -1) {
      hls.currentLevel = -1;
      hls.nextLevel = -1;
      localStorage.setItem("akari_preferred_quality", "auto");
      flashHud("Качество: Авто");
    } else {
      hls.nextLevel = levelIdx;
      hls.currentLevel = levelIdx;
      const lbl = hlsLevels.find((l) => l.index === levelIdx)?.label ?? "";
      if (lbl) localStorage.setItem("akari_preferred_quality", lbl);
      flashHud(`Качество: ${lbl}`);
    }
  }

  function handleSmartSkipOp() {
    const v = videoRef.current;
    if (!v) return;
    if (skipAction) {
      seekTo(skipAction.targetSec, true);
      setSkipAction(null);
      flashHud(skipAction.kind === "op" ? "Опенинг пропущен" : "Эндинг пропущен");
    } else {
      seekBy(85);
    }
  }

  function handleVideoStageClick(e: React.MouseEvent<HTMLVideoElement>) {
    // Distinguish single click (Play/Pause) vs double click (Left=-10s, Right=+10s, Center=Fullscreen)
    if (clickTimerRef.current) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
      const rect = e.currentTarget.getBoundingClientRect();
      const rel = (e.clientX - rect.left) / rect.width;
      if (rel < 0.35) seekBy(-10);
      else if (rel > 0.65) seekBy(10);
      else toggleFullscreen();
    } else {
      clickTimerRef.current = window.setTimeout(() => {
        clickTimerRef.current = null;
        togglePlay();
      }, 210);
    }
  }

  function handleVolume(val: number) {
    const clamped = Math.min(1, Math.max(0, Number(val.toFixed(2))));
    setVolume(clamped);
    setMuted(clamped === 0);
    localStorage.setItem("akari_volume", String(clamped));
    if (videoRef.current) {
      videoRef.current.volume = clamped;
      videoRef.current.muted = clamped === 0;
    }
    flashHud(`Громкость ${Math.round(clamped * 100)}%`);
  }

  function stepSpeed(dir: number) {
    const idx = SPEEDS.indexOf(speed);
    const nextIdx = Math.max(0, Math.min(SPEEDS.length - 1, idx + dir));
    const next = SPEEDS[nextIdx];
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
    flashHud(`Скорость ${next}x`);
  }

  function cycleSpeed() {
    const idx = SPEEDS.indexOf(speed);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
    flashHud(`Скорость ${next}x`);
  }

  async function togglePiP() {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await v.requestPictureInPicture();
      }
    } catch {
      flashHud("PiP недоступен");
    }
  }

  function captureScreenshot() {
    const v = videoRef.current;
    if (!v || v.videoWidth === 0) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = url;
      a.download = `akari-${Math.round(v.currentTime)}s.png`;
      a.click();
      flashHud("Кадр сохранён (PNG)");
    } catch {
      flashHud("Снимок кадра недоступен");
    }
  }

  useEffect(() => {
    const onFsChange = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const fs = Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
      setIsFullscreen(fs);
      if (fs) {
        bumpControlsVisible();
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      document.removeEventListener("webkitfullscreenchange", onFsChange);
    };
  }, [bumpControlsVisible]);

  // Keep screen awake on Android while video is actively playing
  useEffect(() => {
    if (!androidBridge?.setKeepScreenOn) return;
    androidBridge.setKeepScreenOn(playing || expanded);
    return () => {
      androidBridge.setKeepScreenOn?.(false);
    };
  }, [playing, expanded]);

  // Clear transient UI timers and ensure Android exits native landscape fullscreen on unmount
  useEffect(() => {
    return () => {
      if (hudTimerRef.current) {
        window.clearTimeout(hudTimerRef.current);
        hudTimerRef.current = null;
      }
      if (resumeTimerRef.current) {
        window.clearTimeout(resumeTimerRef.current);
        resumeTimerRef.current = null;
      }
      if (clickTimerRef.current) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      if (idleTimerRef.current) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
        gainNodeRef.current = null;
      }
      androidBridge?.setFullscreen?.(false);
    };
  }, []);

  // Let Android hardware Back button exit fullscreen/theater player cleanly first
  useEffect(() => {
    const win = window as unknown as { __akariPlayerBack?: () => boolean };
    if (expanded || isFullscreen) {
      win.__akariPlayerBack = () => {
        if (expanded) {
          setExpanded(false);
          androidBridge?.setFullscreen?.(false);
        }
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        }
        return true;
      };
    } else {
      delete win.__akariPlayerBack;
    }
    return () => {
      delete win.__akariPlayerBack;
    };
  }, [expanded, isFullscreen]);

  function toggleFullscreen() {
    // On Android WebView, native bridge gives true edge-to-edge sensor-landscape fullscreen
    // with hidden status/nav bars and full custom Akari controls!
    if (androidBridge?.setFullscreen) {
      const next = !expanded;
      setExpanded(next);
      androidBridge.setFullscreen(next);
      bumpControlsVisible();
      return;
    }

    const el = containerRef.current as (HTMLDivElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    }) | null;
    if (!el) return;
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const orient = screen.orientation as unknown as {
      lock?: (mode: string) => Promise<void>;
      unlock?: () => void;
    };
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      const exitFn = doc.exitFullscreen
        ? doc.exitFullscreen()
        : Promise.resolve(doc.webkitExitFullscreen?.());
      void exitFn.finally(() => {
        try {
          orient?.unlock?.();
        } catch {}
      });
    } else {
      const reqFn = el.requestFullscreen
        ? el.requestFullscreen()
        : el.webkitRequestFullscreen
        ? Promise.resolve(el.webkitRequestFullscreen())
        : Promise.reject(new Error("no fullscreen"));
      void reqFn
        .then(() => {
          if (isMobile) {
            void orient?.lock?.("landscape")?.catch(() => {});
          }
        })
        .catch(() => setExpanded((v) => !v));
    }
  }

  useEffect(() => {
    setFetchedSkip({ opening: null, ending: null });
    if (
      stream.streamKind === "embedIframe" ||
      !malId ||
      !currentEpisode ||
      (stream.opening && stream.ending)
    ) {
      return;
    }
    let cancelled = false;
    void fetchAniSkipIntervals(malId, currentEpisode).then((res) => {
      if (!cancelled && (res.opening || res.ending)) {
        setFetchedSkip(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [malId, currentEpisode, stream.url, stream.streamKind, stream.opening, stream.ending]);

  useEffect(() => {
    if (!externalSeek) return;
    const v = videoRef.current;
    if (!v) return;
    const target = Math.max(0, externalSeek.sec);
    seekTo(target, true);
    flashHud(`Переход к ${formatTimecode(target)}`);
    v.play().catch(() => {});
  }, [externalSeek?.nonce]);

  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;
  const opLeft =
    effectiveOpening && duration > 0 ? (effectiveOpening.start / duration) * 100 : null;
  const opWidth =
    effectiveOpening && duration > 0
      ? ((effectiveOpening.end - effectiveOpening.start) / duration) * 100
      : null;
  const edLeft =
    effectiveEnding && duration > 0 ? (effectiveEnding.start / duration) * 100 : null;
  const edWidth =
    effectiveEnding && duration > 0
      ? ((effectiveEnding.end - effectiveEnding.start) / duration) * 100
      : null;

  const fullViewport = expanded || isFullscreen;
  const overlayHeader = fullViewport && !isEmbed;

  return (
    <div
      ref={containerRef}
      onMouseMove={bumpControlsVisible}
      onTouchStart={bumpControlsVisible}
      className={
        isFullscreen
          ? "akari-player-root akari-player-fs relative flex h-screen w-screen flex-col overflow-hidden bg-black"
          : expanded
          ? "akari-player-root fixed inset-0 z-50 flex h-screen w-screen flex-col overflow-hidden bg-black"
          : "akari-player-root relative flex flex-col overflow-hidden rounded-lg border border-line bg-black"
      }
    >
      {/* Top cinema header — compact single-row on phones, auto-hiding floating overlay in Fullscreen/Theater */}
      <div
        className={
          overlayHeader
            ? `absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/90 via-black/60 to-transparent px-3 pb-8 pt-3 text-white transition-opacity duration-200 sm:px-4 ${
                controlsVisible ? "opacity-100" : "pointer-events-none opacity-0"
              }`
            : "flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#0a0c12] px-3 py-2 text-white sm:px-4"
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
          <span className="truncate text-xs font-semibold sm:text-sm">{stream.title}</span>
          <button
            type="button"
            onClick={() => {
              if (hlsLevels.length > 1 || (qualities && qualities.length > 1)) {
                setSettingsOpen((v) => !v);
                setEpisodesOpen(false);
              }
            }}
            title="Переключить качество"
            className="shrink-0 rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-semibold text-accent transition-colors hover:bg-accent/30 sm:text-[11px]"
          >
            <span className="hidden sm:inline">{stream.voiceoverName} · </span>
            {hlsLevels.length > 1
              ? selectedHlsLevel === -1
                ? activeAbrLabel
                  ? `Авто ${activeAbrLabel}`
                  : "Авто"
                : hlsLevels.find((l) => l.index === selectedHlsLevel)?.label ??
                  stream.quality
              : stream.quality}
          </button>
          {resumeBanner && (
            <span className="hidden rounded bg-white/10 px-2 py-0.5 text-[11px] text-white/90 sm:inline">
              {resumeBanner}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {!isEmbed && (
            <>
              <button
                type="button"
                onClick={handleSmartSkipOp}
                title="Пропустить опенинг (S)"
                className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-1.5 py-1 text-[11px] font-medium text-white/85 transition-colors hover:border-accent hover:text-accent sm:px-2"
              >
                <FastForward size={12} />
                <span>{skipAction ? "OP" : "+85с"}</span>
              </button>

              {(effectiveOpening || effectiveEnding) && (
                <button
                  type="button"
                  onClick={() => setAutoSkip((v) => !v)}
                  title={
                    effectiveOpening
                      ? `AniSkip · OP ${formatTimecode(effectiveOpening.start)}–${formatTimecode(effectiveOpening.end)}`
                      : "AniSkip автопропуск"
                  }
                  className={`hidden items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors sm:inline-flex ${
                    autoSkip
                      ? "border-accent bg-accent/20 text-accent"
                      : "border-white/15 bg-white/5 text-white/75 hover:text-white"
                  }`}
                >
                  <span>AniSkip</span>
                  <span className="text-[10px] opacity-80">{autoSkip ? "Авто" : "Ручн."}</span>
                </button>
              )}

              {onCommentAtTimecode && (
                <button
                  type="button"
                  onClick={() => onCommentAtTimecode(Math.floor(currentTime))}
                  title={`Написать коммент с таймкодом ${formatTimecode(currentTime)}`}
                  className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-1.5 py-1 text-[11px] font-medium text-white/85 transition-colors hover:border-accent hover:text-accent sm:px-2"
                >
                  <MessageSquarePlus size={12} />
                  <span className="hidden md:inline tabular-nums">
                    {formatTimecode(currentTime)}
                  </span>
                </button>
              )}
            </>
          )}

          {isEmbed && onTryNextVoiceover && (
            <button
              type="button"
              onClick={onTryNextVoiceover}
              className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2 py-1 text-[11px] font-medium text-white/85 transition-colors hover:border-accent hover:text-accent"
              title="Если плеер не грузит, переключиться на другую озвучку"
            >
              <RefreshCw size={11} />
              <span>{nextVoiceoverLabel ? `→ ${nextVoiceoverLabel}` : "Другая озвучка"}</span>
            </button>
          )}

          {episodesList && episodesList.length > 1 && onSelectEpisode && (
            <button
              type="button"
              onClick={() => {
                setEpisodesOpen((v) => !v);
                setSettingsOpen(false);
              }}
              aria-label={lang === "ru" ? "Серии" : t.episodes}
              className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-xs transition-colors sm:px-2 ${
                episodesOpen
                  ? "border-accent bg-accent/20 text-accent"
                  : "border-white/15 bg-white/5 text-white/80 hover:text-white"
              }`}
            >
              <ListVideo size={13} />
              <span className="hidden sm:inline">{lang === "ru" ? "Серии" : t.episodes}</span>
            </button>
          )}

          {hasNextEpisode && onPlayNext && (
            <button
              type="button"
              onClick={onPlayNext}
              aria-label={t.playNext}
              className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-1.5 py-1 text-xs text-white transition-colors hover:border-accent hover:text-accent sm:px-2.5"
            >
              <SkipForward size={13} />
              <span className="hidden sm:inline">{t.playNext}</span>
            </button>
          )}

          {!isEmbed &&
            !isMobile &&
            typeof window !== "undefined" &&
            "__TAURI_INTERNALS__" in window &&
            onFallbackToMpv && (
            <button
              type="button"
              onClick={onFallbackToMpv}
              className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2.5 py-1 text-xs text-white/80 hover:border-accent hover:text-white"
            >
              <ExternalLink size={12} />
              <span>mpv</span>
            </button>
          )}

          {!isMobile && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label="Theater mode"
              className="rounded-md p-1.5 text-white/75 hover:bg-white/10 hover:text-white"
            >
              {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          )}

          {onClose && (
            <button
              type="button"
              onClick={() => {
                androidBridge?.setFullscreen?.(false);
                onClose();
              }}
              aria-label="Close player"
              className="rounded-md p-1.5 text-white/75 hover:bg-white/10 hover:text-white"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Video / Embed stage */}
      <div
        className={`akari-player-stage relative w-full overflow-hidden bg-black ${
          fullViewport ? "h-full min-h-0 flex-1" : "aspect-video max-h-[70vh]"
        } ${!controlsVisible && playing && !isEmbed ? "cursor-none" : ""}`}
      >
        {isEmbed ? (
          <iframe
            key={playableSrc}
            src={playableSrc}
            title={stream.title}
            allowFullScreen
            sandbox={
              stream.sandboxStrict === true
                ? "allow-scripts allow-same-origin allow-forms allow-presentation"
                : undefined
            }
            referrerPolicy="origin"
            allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
            className="h-full w-full border-0"
          />
        ) : (
          <>
            <video
              ref={videoRef}
              crossOrigin="anonymous"
              onClick={handleVideoStageClick}
              playsInline
              style={{ filter: FILTER_CSS[filterPreset] }}
              className={`h-full w-full cursor-pointer ${
                fillZoom ? "object-cover" : "object-contain"
              }`}
            >
              {externalSubs.map((sub) => (
                <track
                  key={sub.id}
                  id={sub.id}
                  kind="subtitles"
                  src={sub.proxyUrl || sub.url}
                  srcLang={sub.language}
                  label={sub.label}
                  default={activeSubId === sub.id}
                />
              ))}
            </video>

            {/* Center buffering spinner */}
            {buffering && !errorMsg && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="rounded-full bg-black/65 p-3">
                  <Loader2 size={28} className="animate-spin text-accent" />
                </div>
              </div>
            )}

            {/* Quick action HUD pill (Seek, Volume, Speed, Screenshot) */}
            {hudToast && (
              <div className="pointer-events-none absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2 rounded-lg border border-white/15 bg-black/80 px-4 py-2 text-sm font-semibold text-white">
                {hudToast}
              </div>
            )}

            {/* Fullscreen Quick Episode Switcher Drawer */}
            {episodesOpen && episodesList && onSelectEpisode && (
              <div className="absolute bottom-20 right-4 top-4 z-30 flex w-60 flex-col rounded-lg border border-white/15 bg-[#0b0d14]/95 p-3 text-white shadow-xl">
                <div className="mb-2 flex items-center justify-between border-b border-white/10 pb-2 text-xs font-semibold">
                  <span>{lang === "ru" ? "Серии" : t.episodes}</span>
                  <button
                    type="button"
                    onClick={() => setEpisodesOpen(false)}
                    className="text-white/60 hover:text-white"
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="grid flex-1 grid-cols-4 content-start gap-1.5 overflow-y-auto pr-1">
                  {episodesList.map((ep) => (
                    <button
                      key={ep.number}
                      type="button"
                      onClick={() => {
                        setEpisodesOpen(false);
                        onSelectEpisode(ep.number);
                      }}
                      className={`rounded border py-1.5 text-center text-xs tabular-nums transition-colors ${
                        currentEpisode === ep.number
                          ? "border-accent bg-accent font-semibold text-accent-ink"
                          : "border-white/15 bg-white/5 text-white hover:border-accent"
                      }`}
                    >
                      {ep.label ?? ep.number}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Settings Popover (Quality, Volume Boost 200%, Picture Presets, Zoom 21:9) */}
            {settingsOpen && (
              <div className="absolute bottom-14 right-2 top-2 z-30 w-64 max-w-[calc(100%-1rem)] space-y-2.5 overflow-y-auto overscroll-contain rounded-lg border border-white/15 bg-[#0b0d14]/95 p-3 text-xs text-white shadow-xl sm:bottom-20 sm:right-4 sm:top-auto sm:max-h-[calc(100%-6rem)] sm:space-y-3 sm:p-3.5">
                <div className="flex items-center justify-between border-b border-white/10 pb-2 font-semibold">
                  <span>Настройки плеера</span>
                  <button
                    type="button"
                    onClick={() => setSettingsOpen(false)}
                    className="text-white/60 hover:text-white"
                  >
                    <X size={13} />
                  </button>
                </div>

                {hlsLevels.length > 1 ? (
                  <div>
                    <p className="mb-1.5 text-[11px] text-white/60">
                      Качество {selectedHlsLevel === -1 && activeAbrLabel ? `(Авто · ${activeAbrLabel})` : ""}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          handleSelectAbrLevel(-1);
                          setSettingsOpen(false);
                        }}
                        className={`rounded border px-2 py-1 font-semibold ${
                          selectedHlsLevel === -1
                            ? "border-accent bg-accent text-accent-ink"
                            : "border-white/15 bg-white/5 text-white/80 hover:border-accent"
                        }`}
                      >
                        Авто
                      </button>
                      {[...hlsLevels].reverse().map((lvl) => (
                        <button
                          key={lvl.index}
                          type="button"
                          onClick={() => {
                            handleSelectAbrLevel(lvl.index);
                            setSettingsOpen(false);
                          }}
                          className={`rounded border px-2 py-1 font-semibold tabular-nums ${
                            selectedHlsLevel === lvl.index
                              ? "border-accent bg-accent text-accent-ink"
                              : "border-white/15 bg-white/5 text-white/80 hover:border-accent"
                          }`}
                        >
                          {lvl.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : qualities && qualities.length > 1 && onSelectQuality ? (
                  <div>
                    <p className="mb-1.5 text-[11px] text-white/60">Качество</p>
                    <div className="flex flex-wrap gap-1">
                      {qualities.map((q) => (
                        <button
                          key={q}
                          type="button"
                          onClick={() => {
                            onSelectQuality(q, currentTime);
                            setSettingsOpen(false);
                          }}
                          className={`rounded border px-2 py-1 font-semibold tabular-nums ${
                            selectedQuality === q
                              ? "border-accent bg-accent text-accent-ink"
                              : "border-white/15 bg-white/5 text-white/80 hover:border-accent"
                          }`}
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                {allSubTracks.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-[11px] text-white/60">Субтитры (C)</p>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => selectSubtitleTrack("off")}
                        className={`rounded border px-2 py-1 font-semibold ${
                          activeSubId === "off"
                            ? "border-accent bg-accent text-accent-ink"
                            : "border-white/15 bg-white/5 text-white/80 hover:border-accent"
                        }`}
                      >
                        Выкл
                      </button>
                      {allSubTracks.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => selectSubtitleTrack(st.id)}
                          className={`rounded border px-2 py-1 font-medium ${
                            activeSubId === st.id
                              ? "border-accent bg-accent text-accent-ink"
                              : "border-white/15 bg-white/5 text-white/80 hover:border-accent"
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {hlsAudioTracks.length > 1 && (
                  <div>
                    <p className="mb-1.5 text-[11px] text-white/60">Аудиодорожка</p>
                    <div className="flex flex-wrap gap-1">
                      {hlsAudioTracks.map((at) => (
                        <button
                          key={at.index}
                          type="button"
                          onClick={() => selectAudioTrack(at.index)}
                          className={`rounded border px-2 py-1 font-medium ${
                            selectedAudioTrack === at.index
                              ? "border-accent bg-accent text-accent-ink"
                              : "border-white/15 bg-white/5 text-white/80 hover:border-accent"
                          }`}
                        >
                          {at.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {(effectiveOpening || effectiveEnding) && (
                  <div className="flex items-center justify-between pt-0.5">
                    <span className="text-white/75">AniSkip · Автопропуск</span>
                    <button
                      type="button"
                      onClick={() => setAutoSkip((v) => !v)}
                      className={`rounded border px-2.5 py-0.5 font-medium ${
                        autoSkip
                          ? "border-accent bg-accent text-accent-ink"
                          : "border-white/15 bg-white/5 text-white/70"
                      }`}
                    >
                      {autoSkip ? "Вкл" : "Выкл"}
                    </button>
                  </div>
                )}

                <div>
                  <p className="mb-1.5 text-[11px] text-white/60">Усиление громкости</p>
                  <div className="grid grid-cols-3 gap-1">
                    {BOOSTS.map((b) => (
                      <button
                        key={b}
                        type="button"
                        onClick={() => applyGainBoost(b)}
                        className={`rounded border py-1 font-semibold tabular-nums ${
                          volumeBoost === b
                            ? "border-accent bg-accent text-accent-ink"
                            : "border-white/15 bg-white/5 text-white/80 hover:border-accent"
                        }`}
                      >
                        {Math.round(b * 100)}%
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="mb-1.5 text-[11px] text-white/60">Цветопрофиль</p>
                  <div className="grid grid-cols-2 gap-1">
                    {(Object.keys(FILTER_LABELS) as FilterPreset[]).map((key) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setFilterPreset(key)}
                        className={`rounded border px-2 py-1 text-left ${
                          filterPreset === key
                            ? "border-accent bg-accent/20 text-accent"
                            : "border-white/15 bg-white/5 text-white/80 hover:text-white"
                        }`}
                      >
                        {FILTER_LABELS[key]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-white/75">Заполнить экран (21:9)</span>
                  <button
                    type="button"
                    onClick={() => setFillZoom((z) => !z)}
                    className={`rounded border px-2.5 py-0.5 font-medium ${
                      fillZoom
                        ? "border-accent bg-accent text-accent-ink"
                        : "border-white/15 bg-white/5 text-white/70"
                    }`}
                  >
                    {fillZoom ? "Вкл" : "Выкл"}
                  </button>
                </div>
              </div>
            )}

            {/* Hotkeys Cheatsheet Overlay */}
            {hotkeysOpen && (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/80 p-4">
                <div className="w-full max-w-sm space-y-2.5 rounded-lg border border-white/15 bg-[#0b0d14] p-4 text-xs text-white">
                  <div className="flex items-center justify-between border-b border-white/10 pb-2 font-semibold">
                    <span>Горячие клавиши плеера</span>
                    <button
                      type="button"
                      onClick={() => setHotkeysOpen(false)}
                      className="text-white/60 hover:text-white"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  {[
                    ["Space / K", "Пауза / Воспроизведение"],
                    ["← / →", "Перемотка ±5 сек"],
                    ["J / L / 2×клик", "Перемотка ±10 сек"],
                    ["↑ / ↓", "Громкость ±5%"],
                    ["S", "Пропустить опенинг / +85 сек"],
                    ["C", "Субтитры (Вкл / Выкл)"],
                    ["N", "Следующая серия"],
                    ["[ / ]", "Скорость видео"],
                    ["F / T / P", "Полный экран / Театр / PiP"],
                  ].map(([k, desc]) => (
                    <div key={k} className="flex items-center justify-between">
                      <kbd className="rounded border border-white/20 bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-accent">
                        {k}
                      </kbd>
                      <span className="text-white/80">{desc}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Skip Opening / Ending floating button (AniSkip) */}
            {skipAction && (
              <button
                type="button"
                onClick={handleSmartSkipOp}
                className="absolute bottom-20 right-5 z-20 inline-flex items-center gap-2 rounded-lg border border-accent-strong/50 bg-accent px-4 py-2.5 text-xs font-bold text-accent-ink shadow-xl transition-transform hover:scale-[1.02] hover:bg-accent-strong"
              >
                <FastForward size={14} />
                <span>{skipAction.label}</span>
                <kbd className="rounded bg-black/15 px-1.5 py-0.5 font-mono text-[10px]">
                  S
                </kbd>
              </button>
            )}

            {/* Auto-next episode countdown */}
            {autoNextCountdown !== null && (
              <div className="absolute bottom-20 right-5 z-20 flex items-center gap-3 rounded-lg border border-accent/60 bg-[#0b0d13]/95 px-4 py-3 text-xs text-white shadow-md">
                <span>
                  {t.nextEpisodeIn}{" "}
                  <strong className="tabular-nums text-accent">
                    {autoNextCountdown}s
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setAutoNextCountdown(null);
                    onPlayNext?.();
                  }}
                  className="rounded bg-accent px-2.5 py-1 font-semibold text-accent-ink"
                >
                  {t.playNext}
                </button>
                <button
                  type="button"
                  onClick={() => setAutoNextCountdown(null)}
                  className="text-white/70 hover:text-white"
                >
                  {t.cancelAutoNext}
                </button>
              </div>
            )}

            {/* Custom Sleek Auto-Hiding Controls Bar */}
            <div
              className={`absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/95 via-black/75 to-transparent px-4 pb-3 pt-10 text-white transition-opacity duration-200 ${
                controlsVisible ? "opacity-100" : "pointer-events-none opacity-0"
              }`}
            >
              {/* Seek bar with buffered track + highlighted OP/ED markers + hover timecode tooltip */}
              <div
                role="slider"
                aria-label="Timeline"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration)}
                aria-valuenow={Math.round(currentTime)}
                tabIndex={0}
                onMouseMove={(e) => {
                  if (duration <= 0) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.min(
                    1,
                    Math.max(0, (e.clientX - rect.left) / rect.width)
                  );
                  const sec = ratio * duration;
                  let tag: string | undefined;
                  if (
                    effectiveOpening &&
                    sec >= effectiveOpening.start &&
                    sec <= effectiveOpening.end
                  ) {
                    tag = "Опенинг · AniSkip";
                  } else if (
                    effectiveEnding &&
                    sec >= effectiveEnding.start &&
                    sec <= effectiveEnding.end
                  ) {
                    tag = "Эндинг · AniSkip";
                  }
                  setHoverSeek({ pct: ratio * 100, time: sec, tag });
                }}
                onMouseLeave={() => setHoverSeek(null)}
                onClick={(e) => {
                  setHoverSeek(null);
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.min(
                    1,
                    Math.max(0, (e.clientX - rect.left) / rect.width)
                  );
                  if (videoRef.current && duration > 0) {
                    seekTo(ratio * duration, true);
                  }
                }}
                onTouchStart={() => {
                  isTouchDraggingRef.current = true;
                }}
                onTouchMove={(e) => {
                  const touch = e.touches[0];
                  if (!touch || duration <= 0) return;
                  isTouchDraggingRef.current = true;
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.min(
                    1,
                    Math.max(0, (touch.clientX - rect.left) / rect.width)
                  );
                  const sec = ratio * duration;
                  pendingSeekRef.current = sec;
                  setCurrentTime(sec);
                  setHoverSeek({ pct: ratio * 100, time: sec });
                }}
                onTouchEnd={() => {
                  isTouchDraggingRef.current = false;
                  setHoverSeek(null);
                  if (pendingSeekRef.current !== null) {
                    seekTo(pendingSeekRef.current, true);
                  }
                }}
                onTouchCancel={() => {
                  isTouchDraggingRef.current = false;
                  setHoverSeek(null);
                }}
                className="group relative mb-2.5 h-2.5 w-full cursor-pointer rounded-full bg-white/20 transition-[height] hover:h-3"
              >
                {hoverSeek && (
                  <div
                    className="pointer-events-none absolute -top-8 -translate-x-1/2 whitespace-nowrap rounded bg-[#0a0c12] px-2 py-0.5 text-[11px] font-medium tabular-nums text-white shadow"
                    style={{
                      left: `${Math.min(94, Math.max(6, hoverSeek.pct))}%`,
                    }}
                  >
                    {formatTimecode(hoverSeek.time)}
                    {hoverSeek.tag && (
                      <span className="ml-1.5 text-accent">{hoverSeek.tag}</span>
                    )}
                  </div>
                )}

                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-white/30"
                  style={{ width: `${bufPct}%` }}
                />
                {opLeft != null && opWidth != null && (
                  <div
                    title="Опенинг"
                    className="absolute inset-y-0 bg-gold/80"
                    style={{ left: `${opLeft}%`, width: `${opWidth}%` }}
                  />
                )}
                {edLeft != null && edWidth != null && (
                  <div
                    title="Эндинг"
                    className="absolute inset-y-0 bg-white/65"
                    style={{ left: `${edLeft}%`, width: `${edWidth}%` }}
                  />
                )}
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-accent"
                  style={{ width: `${pct}%` }}
                />
              </div>

              <div className="flex items-center justify-between gap-1.5 sm:gap-2">
                <div className="flex min-w-0 items-center gap-0.5 sm:gap-1.5">
                  <button
                    type="button"
                    onClick={togglePlay}
                    aria-label="Play or pause"
                    className="rounded-md p-1.5 hover:bg-white/15"
                  >
                    {playing ? (
                      <Pause size={17} />
                    ) : (
                      <Play size={17} className="fill-white" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => seekBy(-10)}
                    aria-label="-10s"
                    className="rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white"
                  >
                    <RotateCcw size={15} />
                  </button>
                  <button
                    type="button"
                    onClick={() => seekBy(10)}
                    aria-label="+10s"
                    className="rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white"
                  >
                    <RotateCw size={15} />
                  </button>

                  {/* Volume + Boost badge (desktop/tablet; phones use hardware volume keys) */}
                  <div className="hidden items-center gap-1.5 sm:flex">
                    <button
                      type="button"
                      onClick={() => {
                        const nextMuted = !muted;
                        setMuted(nextMuted);
                        if (videoRef.current) videoRef.current.muted = nextMuted;
                      }}
                      aria-label="Mute"
                      className="rounded-md p-1 text-white/80 hover:text-white"
                    >
                      {muted || volume === 0 ? (
                        <VolumeX size={16} />
                      ) : (
                        <Volume2 size={16} />
                      )}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={muted ? 0 : volume}
                      onChange={(e) => handleVolume(Number(e.target.value))}
                      className="h-1 w-16 cursor-pointer accent-accent"
                    />
                    {volumeBoost > 1 && (
                      <span className="rounded bg-accent/25 px-1 py-0.5 text-[10px] font-bold tabular-nums text-accent">
                        {Math.round(volumeBoost * 100)}%
                      </span>
                    )}
                  </div>

                  <span className="ml-1 shrink-0 whitespace-nowrap text-[11px] tabular-nums text-white/85 sm:text-xs">
                    {formatTimecode(currentTime)} / {formatTimecode(duration)}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
                  {hlsLevels.length > 1 ? (
                    <div className="hidden items-center gap-1 sm:flex">
                      <button
                        type="button"
                        onClick={() => handleSelectAbrLevel(-1)}
                        className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                          selectedHlsLevel === -1
                            ? "bg-accent text-accent-ink"
                            : "bg-white/10 text-white/80 hover:bg-white/20"
                        }`}
                      >
                        Авто
                      </button>
                      {[...hlsLevels].reverse().map((lvl) => (
                        <button
                          key={lvl.index}
                          type="button"
                          onClick={() => handleSelectAbrLevel(lvl.index)}
                          className={`rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                            selectedHlsLevel === lvl.index
                              ? "bg-accent text-accent-ink"
                              : "bg-white/10 text-white/80 hover:bg-white/20"
                          }`}
                        >
                          {lvl.label}
                        </button>
                      ))}
                    </div>
                  ) : qualities && qualities.length > 1 && onSelectQuality ? (
                    <div className="hidden items-center gap-1 sm:flex">
                      {qualities.map((q) => (
                        <button
                          key={q}
                          type="button"
                          onClick={() => onSelectQuality(q, currentTime)}
                          className={`rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                            selectedQuality === q
                              ? "bg-accent text-accent-ink"
                              : "bg-white/10 text-white/80 hover:bg-white/20"
                          }`}
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {allSubTracks.length > 0 && (
                    <button
                      type="button"
                      onClick={toggleSubtitlesQuick}
                      title={
                        activeSubId !== "off"
                          ? "Выключить субтитры (C)"
                          : "Включить субтитры (C)"
                      }
                      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-semibold transition-colors ${
                        activeSubId !== "off"
                          ? "bg-accent text-accent-ink"
                          : "bg-white/10 text-white/80 hover:bg-white/20 hover:text-white"
                      }`}
                    >
                      <Subtitles size={14} />
                      <span className="hidden sm:inline">CC</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={cycleSpeed}
                    title="Скорость воспроизведения ([ / ])"
                    className="rounded bg-white/10 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white hover:bg-white/20 sm:px-2 sm:text-xs"
                  >
                    {speed}x
                  </button>

                  {!isMobile && (
                    <button
                      type="button"
                      onClick={captureScreenshot}
                      title="Снимок кадра (PNG)"
                      className="hidden rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white sm:inline-flex"
                    >
                      <Camera size={14} />
                    </button>
                  )}

                  {!isMobile && (
                    <button
                      type="button"
                      onClick={() => void togglePiP()}
                      title="Картинка в картинке (P)"
                      className="hidden rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white sm:inline-flex"
                    >
                      <PictureInPicture2 size={14} />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen((v) => !v);
                      setEpisodesOpen(false);
                    }}
                    title="Настройки (Качество, Звук 200%, фильтры, 21:9)"
                    className={`rounded-md p-1.5 transition-colors ${
                      settingsOpen
                        ? "bg-accent/25 text-accent"
                        : "text-white/80 hover:bg-white/15 hover:text-white"
                    }`}
                  >
                    <Settings2 size={16} />
                  </button>

                  {!isMobile && (
                    <button
                      type="button"
                      onClick={() => setHotkeysOpen((v) => !v)}
                      title="Горячие клавиши (?)"
                      className="hidden rounded-md p-1.5 text-white/80 hover:bg-white/15 hover:text-white sm:inline-flex"
                    >
                      <Keyboard size={14} />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={toggleFullscreen}
                    aria-label="Fullscreen"
                    className="rounded-md p-1.5 text-white hover:bg-white/15"
                  >
                    {isFullscreen || expanded ? (
                      <Minimize2 size={16} />
                    ) : (
                      <Maximize size={16} />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Playback error overlay with instant Reload + Next Studio + mpv recovery */}
            {errorMsg && (
              <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/90 p-6 text-center">
                <AlertTriangle size={28} className="text-rosewarn" />
                <p className="max-w-md text-sm text-white">{errorMsg}</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReloadNonce((n) => n + 1)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-medium text-white hover:border-accent"
                  >
                    <RefreshCw size={13} />
                    <span>Повторить</span>
                  </button>
                  {onTryNextVoiceover && (
                    <button
                      type="button"
                      onClick={onTryNextVoiceover}
                      className="rounded-md bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                    >
                      {nextVoiceoverLabel
                        ? `Переключить: ${nextVoiceoverLabel}`
                        : "Другая озвучка"}
                    </button>
                  )}
                  {typeof window !== "undefined" &&
                    "__TAURI_INTERNALS__" in window &&
                    onFallbackToMpv && (
                    <button
                      type="button"
                      onClick={onFallbackToMpv}
                      className="rounded-md border border-white/20 bg-white/10 px-3.5 py-2 text-xs font-medium text-white hover:border-accent"
                    >
                      Открыть в mpv
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
