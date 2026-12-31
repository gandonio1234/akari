import { useCallback, useEffect, useRef, useState } from "react";
import type Hls from "hls.js";
import {
  ArrowLeft,
  Check,
  Copy,
  Crown,
  FastForward,
  Globe,
  Loader2,
  Lock,
  Maximize2,
  MessageCircle,
  Mic,
  MicOff,
  Minimize2,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Search,
  Send,
  Settings2,
  Shield,
  SkipBack,
  SkipForward,
  SmilePlus,
  Unlock,
  UserMinus,
  UserPlus,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  fetchSearchSuggestions,
  fetchVoiceovers,
  launchEpisodePlayer,
} from "../api/tauri";
import { RoleBadge, UserAvatar } from "../cloud/avatars";
import { isValidSafeGifUrl } from "../cloud/cosmetics";
import { GifPickerPopover } from "./GifPickerPopover";
import {
  addFriendByUsername,
  closeAndDeleteStream,
  createWatchRoom,
  fetchFriendsOnlineMap,
  findRoomByCode,
  getRoomById,
  hostKickMember,
  hostToggleMuteMember,
  hostUpdateRoom,
  joinWatchRoom,
  leaveWatchRoom,
  pingRoomMember,
  removeFriend,
  sendRoomInvite,
  sendRoomMessage,
  STREAM_MIN_ACCOUNT_AGE_DAYS,
  streamEligibility,
  subscribePublicRooms,
  subscribeRoom,
  subscribeRoomMembers,
  subscribeRoomMessages,
  updateRoomMedia,
  updateRoomPlayback,
} from "../cloud/cloudService";
import type {
  AkariFriend,
  AkariUserProfile,
  RoomMember,
  RoomMessage,
  WatchRoom,
} from "../cloud/types";
import { SelectMenu } from "./SelectMenu";
import { ContextualSearchInput } from "./ContextualSearchInput";
import { VoicePanel } from "./VoicePanel";
import { isUserActivelyMuted } from "../cloud/cloudService";
import {
  formatTimecode,
  type SearchSuggestion,
  type StreamResult,
  type VoiceoverInfo,
} from "../types/anime";

const REACTIONS = ["🔥", "😂", "❤️", "🤯", "👏", "😭"];

interface WatchTogetherViewProps {
  profile: AkariUserProfile;
  emailVerified?: boolean;
  friends?: AkariFriend[];
  pendingJoinRoomId?: string | null;
  onClearPendingJoin?: () => void;
  onPresenceHint?: (hint: {
    details: string;
    state?: string;
    largeImage?: string | null;
    activityType?: number;
  }) => void;
  initialRoomAnime?: {
    anilistId: number;
    malId: number | null;
    seasonYear: number | null;
    title: string;
    romaji: string;
    cover: string | null;
    providerId: string;
    voiceoverId: string;
    voiceoverName: string;
    episode: number;
    quality: string;
  } | null;
  onClearInitialAnime?: () => void;
  onNotify: (msg: string, kind?: "info" | "error") => void;
}

interface FloatingEmoji {
  id: string;
  emoji: string;
  leftPct: number;
}

export function WatchTogetherView({
  profile,
  emailVerified = false,
  friends = [],
  pendingJoinRoomId,
  onClearPendingJoin,
  onPresenceHint,
  initialRoomAnime,
  onClearInitialAnime,
  onNotify,
}: WatchTogetherViewProps) {
  const [lobbyTab, setLobbyTab] = useState<"rooms" | "streams" | "friends">("rooms");
  const [lobbyQuery, setLobbyQuery] = useState("");
  const [friendUsername, setFriendUsername] = useState("");
  const [addingFriend, setAddingFriend] = useState(false);
  const [friendsOnline, setFriendsOnline] = useState<
    Record<string, { online: boolean; lastSeenAt: number }>
  >({});
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invitedUids, setInvitedUids] = useState<Record<string, boolean>>({});
  const [createKind, setCreateKind] = useState<"room" | "stream">("room");
  const streamGate = streamEligibility(profile, emailVerified);
  const [publicRooms, setPublicRooms] = useState<WatchRoom[]>([]);
  const [joinCode, setJoinCode] = useState("");
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [room, setRoom] = useState<WatchRoom | null>(null);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [copied, setCopied] = useState(false);

  const [createOpen, setCreateOpen] = useState(Boolean(initialRoomAnime));
  const [roomTitle, setRoomTitle] = useState(
    initialRoomAnime ? `Смотрим ${initialRoomAnime.title}` : "Вечерний просмотр"
  );
  const [roomDesc, setRoomDesc] = useState("");
  const [roomPublic, setRoomPublic] = useState(true);
  const [controlMode, setControlMode] = useState<"host_only" | "everyone">("host_only");
  const [searchQ, setSearchQ] = useState(initialRoomAnime?.title || "");
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [pickedAnime, setPickedAnime] = useState<SearchSuggestion | null>(
    initialRoomAnime
      ? {
          id: initialRoomAnime.anilistId,
          title: {
            romaji: initialRoomAnime.romaji,
            russian: initialRoomAnime.title,
            english: null,
            native: null,
          },
          seasonYear: initialRoomAnime.seasonYear,
          format: "TV",
          averageScore: null,
          coverImage: initialRoomAnime.cover,
          isAdult: false,
          isEcchi: false,
        }
      : null
  );
  const [pickedVoices, setPickedVoices] = useState<VoiceoverInfo[]>([]);
  const [pickedVoiceId, setPickedVoiceId] = useState(initialRoomAnime?.voiceoverId || "");
  const [pickedEpisode, setPickedEpisode] = useState(initialRoomAnime?.episode || 1);
  const [pickedQuality, setPickedQuality] = useState<string>(() => {
    const saved = localStorage.getItem("akari_preferred_quality");
    return saved && ["1080p", "720p", "480p"].includes(saved) ? saved : "1080p";
  });
  const [creating, setCreating] = useState(false);
  const [loadingVoices, setLoadingVoices] = useState(false);

  // Room playback state
  const [stream, setStream] = useState<StreamResult | null>(null);
  const [streamLoading, setStreamLoading] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [localPlaying, setLocalPlaying] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [needsTapToPlay, setNeedsTapToPlay] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sideTab, setSideTab] = useState<"chat" | "members" | "voice" | "admin">("chat");
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const handleVoiceActiveChange = useCallback((active: boolean, isMuted: boolean) => {
    setVoiceActive(active);
    setVoiceMuted(isMuted);
  }, []);
  const [floating, setFloating] = useState<FloatingEmoji[]>([]);
  const [hostVoices, setHostVoices] = useState<VoiceoverInfo[]>([]);
  const [confirmCloseRoom, setConfirmCloseRoom] = useState(false);
  const [chatGifOpen, setChatGifOpen] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const roomRef = useRef<WatchRoom | null>(room);
  roomRef.current = room;
  const lastAppliedSeqRef = useRef<number>(0);
  const pendingSeekRef = useRef<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const lastChatSentRef = useRef<number>(0);
  const seenReactionRef = useRef<Set<string>>(new Set());
  const inviteWrapRef = useRef<HTMLDivElement | null>(null);
  const emojiTimersRef = useRef<Set<number>>(new Set());

  const resetActiveRoomState = useCallback(() => {
    lastAppliedSeqRef.current = 0;
    pendingSeekRef.current = null;
    setStream(null);
    setStreamError(null);
    setNeedsTapToPlay(false);
    setDuration(0);
    setLocalTime(0);
    setLocalPlaying(false);
    setInvitedUids({});
    setHostVoices([]);
    setInviteOpen(false);
    setConfirmCloseRoom(false);
    setMessages([]);
    setMembers([]);
    setFloating([]);
    seenReactionRef.current.clear();
  }, []);

  const isHost = Boolean(room && room.hostUid === profile.uid);
  const isStaff = profile.role === "creator" || profile.role === "moderator";
  const canControl = Boolean(
    room && (isHost || isStaff || room.controlMode === "everyone")
  );
  const canAdmin = isHost || isStaff;
  const amMuted = Boolean(room && room.mutedUids?.includes(profile.uid));
  const globallyMuted = isUserActivelyMuted(profile);
  const lobbyNeedle = lobbyQuery.trim().toLowerCase();
  const shownRooms = publicRooms.filter((r) => {
    if (lobbyTab === "streams" ? r.kind !== "stream" : r.kind === "stream") return false;
    if (!lobbyNeedle) return true;
    return (
      r.title.toLowerCase().includes(lobbyNeedle) ||
      r.animeTitle.toLowerCase().includes(lobbyNeedle) ||
      r.hostName.toLowerCase().includes(lobbyNeedle) ||
      r.code.toLowerCase().includes(lobbyNeedle) ||
      (r.voiceoverName || "").toLowerCase().includes(lobbyNeedle)
    );
  });
  const filteredFriends = lobbyNeedle
    ? friends.filter(
        (f) =>
          f.displayName.toLowerCase().includes(lobbyNeedle) ||
          f.username.toLowerCase().includes(lobbyNeedle)
      )
    : friends;
  const myActiveStream = publicRooms.find(
    (r) => r.kind === "stream" && r.hostUid === profile.uid && r.status === "active"
  );
  const chatBlocked = Boolean(room?.chatLocked && !canAdmin);
  const isStream = room?.kind === "stream";
  const currentHostVoice = hostVoices.find((v) => v.id === room?.voiceoverId);
  const maxKnownEpisode =
    currentHostVoice && currentHostVoice.episodeCount > 0
      ? currentHostVoice.episodeCount
      : null;
  const atLastKnownEpisode = Boolean(
    room && maxKnownEpisode != null && room.episode >= maxKnownEpisode
  );

  useEffect(() => {
    const unsub = subscribePublicRooms(setPublicRooms, (err) => {
      onNotify(`Не удалось загрузить список комнат: ${err}`, "error");
    });
    return () => unsub();
  }, [onNotify]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  // Ensure Android exits native fullscreen and clear pending emoji timers on unmount
  useEffect(() => {
    const timers = emojiTimersRef.current;
    return () => {
      for (const tid of timers) window.clearTimeout(tid);
      timers.clear();
      const androidBridge = (
        window as unknown as {
          AkariAndroid?: { setFullscreen?: (enabled: boolean) => void };
        }
      ).AkariAndroid;
      androidBridge?.setFullscreen?.(false);
    };
  }, []);

  // Close invite dropdown on outside click or Escape
  useEffect(() => {
    if (!inviteOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (inviteWrapRef.current && !inviteWrapRef.current.contains(e.target as Node)) {
        setInviteOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setInviteOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [inviteOpen]);

  // Close Create Room modal on Escape (let inner SelectMenu handle Escape first)
  useEffect(() => {
    if (!createOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector('[role="listbox"]')) return;
        setCreateOpen(false);
        onClearInitialAnime?.();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createOpen, onClearInitialAnime]);

  // Load voices when picking anime in create modal
  useEffect(() => {
    if (!createOpen || !pickedAnime) return;
    let cancelled = false;
    setLoadingVoices(true);
    void fetchVoiceovers({
      anilistId: pickedAnime.id,
      malId: initialRoomAnime?.anilistId === pickedAnime.id ? initialRoomAnime.malId : null,
      titleRomaji: pickedAnime.title.romaji,
      titleEnglish: pickedAnime.title.english,
      titleNative: pickedAnime.title.native,
      titleRussian: pickedAnime.title.russian,
      seasonYear: pickedAnime.seasonYear,
    })
      .then((list) => {
        if (cancelled) return;
        const direct = list.filter((v) => v.streamKind === "directVideo");
        const usable = direct.length > 0 ? direct : list;
        setPickedVoices(usable);
        if (usable.length > 0 && !usable.some((v) => v.id === pickedVoiceId)) {
          setPickedVoiceId(usable[0].id);
        }
      })
      .catch(() => {
        if (!cancelled) setPickedVoices([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingVoices(false);
      });
    return () => {
      cancelled = true;
    };
  }, [createOpen, pickedAnime]);

  // Search suggestions in create modal
  useEffect(() => {
    if (!createOpen || searchQ.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void fetchSearchSuggestions(searchQ.trim(), false, false)
        .then((res) => {
          if (!cancelled) setSuggestions(res);
        })
        .catch(() => {});
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [createOpen, searchQ]);

  // Subscribe active room state, members, and messages
  useEffect(() => {
    if (!activeRoomId) return;
    const u1 = subscribeRoom(activeRoomId, (next) => {
      if (!next || next.status === "closed") {
        onNotify("Комната была закрыта.");
        resetActiveRoomState();
        setActiveRoomId(null);
        setRoom(null);
        return;
      }
      if (next.kickedUids?.includes(profile.uid)) {
        onNotify("Вы были исключены из комнаты хостом.", "error");
        resetActiveRoomState();
        setActiveRoomId(null);
        setRoom(null);
        return;
      }
      setRoom(next);
    });
    const u2 = subscribeRoomMembers(activeRoomId, setMembers);
    const u3 = subscribeRoomMessages(activeRoomId, (msgs) => {
      setMessages(msgs);
      // Spawn floating emoji reactions for newly received reaction messages
      for (const m of msgs.slice(-6)) {
        if (
          m.kind === "reaction" &&
          !seenReactionRef.current.has(m.id) &&
          Date.now() - m.createdAt < 8000
        ) {
          seenReactionRef.current.add(m.id);
          const id = `${m.id}-${Math.random()}`;
          setFloating((prev) => [
            ...prev.slice(-12),
            { id, emoji: m.text, leftPct: 15 + Math.random() * 70 },
          ]);
          const tid = window.setTimeout(() => {
            emojiTimersRef.current.delete(tid);
            setFloating((prev) => prev.filter((f) => f.id !== id));
          }, 2600);
          emojiTimersRef.current.add(tid);
        }
      }
    });
    return () => {
      u1();
      u2();
      u3();
    };
  }, [activeRoomId, profile.uid, resetActiveRoomState]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distFromBottom < 140 || messages.length <= 2) {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length]);

  // Load host voiceovers for switching inside admin panel
  useEffect(() => {
    if (!room || !canAdmin) return;
    let cancelled = false;
    void fetchVoiceovers({
      anilistId: room.anilistId,
      malId: room.malId,
      titleRomaji: room.animeRomaji,
      titleEnglish: null,
      titleNative: null,
      titleRussian: room.animeTitle,
      seasonYear: room.seasonYear,
    })
      .then((list) => {
        if (!cancelled) setHostVoices(list.filter((v) => v.streamKind === "directVideo"));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [room?.anilistId, canAdmin]);

  // Fetch playable direct HLS stream whenever room anime/voiceover/episode changes
  const mediaKey = room
    ? `${room.anilistId}:${room.providerId}:${room.voiceoverId}:${room.episode}:${room.quality}:${reloadNonce}`
    : "";
  useEffect(() => {
    if (!room) {
      setStream(null);
      return;
    }
    let cancelled = false;
    setStreamLoading(true);
    setStreamError(null);
    setNeedsTapToPlay(false);
    void launchEpisodePlayer({
      anime: {
        anilistId: room.anilistId,
        malId: room.malId,
        titleRomaji: room.animeRomaji,
        titleEnglish: null,
        titleNative: null,
        titleRussian: room.animeTitle,
        seasonYear: room.seasonYear,
      },
      providerId: room.providerId,
      voiceoverId: room.voiceoverId,
      episode: room.episode,
      preferredQuality: room.quality,
      player: "webView",
    })
      .then((res) => {
        if (!cancelled) {
          setStream(res.stream);
          setStreamLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStreamError(String(err));
          setStreamLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mediaKey]);

  const computeLiveTargetSec = useCallback((r: WatchRoom): number => {
    const rawElapsed = (Date.now() - (r.updatedAt || Date.now())) / 1000;
    const safeElapsed = Number.isFinite(rawElapsed)
      ? Math.min(Math.max(0, rawElapsed), 6 * 3600)
      : 0;
    const elapsedSec = r.isPlaying ? safeElapsed * (r.playbackRate || 1) : 0;
    return Math.max(0, (r.positionSec || 0) + elapsedSec);
  }, []);

  const safePlayVideo = useCallback(async (v: HTMLVideoElement) => {
    try {
      await v.play();
      setNeedsTapToPlay(false);
    } catch {
      setNeedsTapToPlay(true);
    }
  }, []);

  // Attach stream to `<video>` via lazy hls.js with guaranteed mount & Linux solo-playback fix!
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream || streamLoading || stream.streamKind === "embedIframe") return;

    let disposed = false;
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const src = stream.proxyUrl || stream.url;
    const isHls =
      stream.mimeType.toLowerCase().includes("mpegurl") || src.includes(".m3u8");

    if (isHls) {
      void import("hls.js").then(({ default: HlsLib }) => {
        if (disposed) return;
        if (!HlsLib.isSupported()) {
          v.src = src;
          v.load();
          return;
        }
        let networkRetries = 0;
        const hls = new HlsLib({
          enableWorker: true,
          startLevel: -1,
          abrEwmaDefaultEstimate: 2_400_000,
          maxBufferLength: 20,
          maxMaxBufferLength: 45,
          maxBufferHole: 2.5,
        });
        hlsRef.current = hls;
        hls.loadSource(src);
        hls.attachMedia(v);
        hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
          if (disposed) return;
          networkRetries = 0;
          const curRoom = roomRef.current;
          if (curRoom) {
            const target = computeLiveTargetSec(curRoom);
            if (target > 2) {
              try {
                v.currentTime = target;
                setLocalTime(target);
              } catch {
                pendingSeekRef.current = target;
              }
            }
            if (curRoom.isPlaying) {
              void safePlayVideo(v);
            }
          }
        });
        hls.on(HlsLib.Events.FRAG_LOADED, () => {
          networkRetries = 0;
        });
        hls.on(HlsLib.Events.ERROR, (_ev, data) => {
          if (!data.fatal) return;
          if (data.type === HlsLib.ErrorTypes.NETWORK_ERROR && networkRetries < 8) {
            networkRetries += 1;
            hls.startLoad();
          } else if (data.type === HlsLib.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            setStreamError("Поток прервался. Нажмите «Обновить» или выберите другую озвучку.");
          }
        });
      });
    } else {
      v.src = src;
      v.load();
      const curRoom = roomRef.current;
      if (curRoom) {
        const target = computeLiveTargetSec(curRoom);
        if (target > 2) pendingSeekRef.current = target;
        if (curRoom.isPlaying) void safePlayVideo(v);
      }
    }

    return () => {
      disposed = true;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [stream, streamLoading, computeLiveTargetSec, safePlayVideo]);

  // Sync incoming room play/pause/seek commands with drift correction
  useEffect(() => {
    const v = videoRef.current;
    if (!room || !v || !stream || stream.streamKind === "embedIframe") return;
    if (room.syncSeq <= lastAppliedSeqRef.current) return;
    lastAppliedSeqRef.current = room.syncSeq;

    const targetSec = computeLiveTargetSec(room);

    if (Math.abs(v.currentTime - targetSec) > 2.2) {
      if (v.readyState >= 1) {
        try {
          v.currentTime = targetSec;
          setLocalTime(targetSec);
        } catch {
          pendingSeekRef.current = targetSec;
        }
      } else {
        pendingSeekRef.current = targetSec;
      }
    }
    v.playbackRate = room.playbackRate || 1;
    if (room.isPlaying && v.paused) {
      void safePlayVideo(v);
    } else if (!room.isPlaying && !v.paused) {
      v.pause();
      setNeedsTapToPlay(false);
    }
  }, [room?.syncSeq, room?.isPlaying, room?.positionSec, stream, computeLiveTargetSec, safePlayVideo]);

  // Periodic member ping (every 10s so host sees everyone's timestamp)
  useEffect(() => {
    if (!activeRoomId) return;
    const id = window.setInterval(() => {
      const cur = videoRef.current?.currentTime ?? 0;
      void pingRoomMember(activeRoomId, profile.uid, cur);
    }, 10000);
    return () => window.clearInterval(id);
  }, [activeRoomId, profile.uid]);

  // Refresh friends online status when opening Friends tab or Invite menu
  useEffect(() => {
    if (friends.length === 0) return;
    if (lobbyTab !== "friends" && !inviteOpen) return;
    void fetchFriendsOnlineMap(friends.map((f) => f.uid)).then(setFriendsOnline);
  }, [friends, lobbyTab, inviteOpen]);

  // Auto-join a room when the user clicked "Войти" on a live Room Invite banner!
  useEffect(() => {
    if (!pendingJoinRoomId) return;
    let cancelled = false;
    void getRoomById(pendingJoinRoomId)
      .then((found) => {
        if (cancelled) return;
        onClearPendingJoin?.();
        if (!found) {
          onNotify("Эта комната уже закрыта.", "error");
          return;
        }
        void handleJoinRoom(found);
      })
      .catch(() => {
        onClearPendingJoin?.();
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingJoinRoomId]);

  // Update Discord Rich Presence when inside a Watch Room or Stream
  useEffect(() => {
    if (!room || !onPresenceHint) return;
    onPresenceHint({
      details: `${room.kind === "stream" ? "Стрим" : "Комната"}: ${room.animeTitle}`,
      state: `Серия ${room.episode} · ${members.length || room.memberCount} зрит. · Код ${room.code}`,
      largeImage: room.animeCover,
      activityType: 3,
    });
  }, [room?.id, room?.animeTitle, room?.episode, room?.kind, members.length, onPresenceHint]);

  async function handleAddFriend(e: React.FormEvent) {
    e.preventDefault();
    if (!friendUsername.trim()) return;
    setAddingFriend(true);
    try {
      const added = await addFriendByUsername(profile.uid, friendUsername);
      setFriendUsername("");
      onNotify(`@${added.username} добавлен в друзья!`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setAddingFriend(false);
    }
  }

  async function handleSendInvite(friend: AkariFriend) {
    if (!room) return;
    try {
      await sendRoomInvite(friend.uid, room, profile);
      setInvitedUids((prev) => ({ ...prev, [friend.uid]: true }));
      onNotify(`Приглашение отправлено ${friend.displayName}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    }
  }

  async function handleCreateRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!pickedAnime) {
      onNotify("Выберите аниме для совместного просмотра.", "error");
      return;
    }
    if (createKind === "stream" && !streamGate.ok) {
      onNotify(streamGate.reason || "Стримы пока недоступны.", "error");
      return;
    }
    const voice = pickedVoices.find((v) => v.id === pickedVoiceId) || pickedVoices[0];
    if (!voice) {
      onNotify("Для этого аниме не найдена прямая озвучка.", "error");
      return;
    }
    setCreating(true);
    try {
      const created = await createWatchRoom({
        host: profile,
        title: roomTitle,
        description: roomDesc,
        isPublic: createKind === "stream" ? true : roomPublic,
        kind: createKind,
        voiceEnabled: true,
        controlMode,
        anilistId: pickedAnime.id,
        malId: initialRoomAnime?.anilistId === pickedAnime.id ? initialRoomAnime.malId : null,
        seasonYear: pickedAnime.seasonYear,
        animeTitle: pickedAnime.title.russian || pickedAnime.title.romaji,
        animeRomaji: pickedAnime.title.romaji,
        animeCover: pickedAnime.coverImage,
        providerId: voice.providerId,
        voiceoverId: voice.id,
        voiceoverName: voice.name,
        episode: pickedEpisode,
        quality: pickedQuality,
      });
      setCreateOpen(false);
      onClearInitialAnime?.();
      if (activeRoomId && activeRoomId !== created.id) {
        await leaveWatchRoom(activeRoomId, profile.uid).catch(() => {});
      }
      resetActiveRoomState();
      setActiveRoomId(created.id);
      setRoom(created);
      onNotify(
        createKind === "stream"
          ? `Стрим запущен! Код: ${created.code}`
          : `Комната создана! Код: ${created.code}`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setCreating(false);
    }
  }

  async function handleJoinRoom(target: WatchRoom) {
    try {
      if (activeRoomId && activeRoomId !== target.id) {
        await leaveWatchRoom(activeRoomId, profile.uid).catch(() => {});
      }
      await joinWatchRoom(target, profile);
      resetActiveRoomState();
      setActiveRoomId(target.id);
      setRoom(target);
      setSideTab("chat");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    }
  }

  async function handleJoinByCode(e: React.FormEvent) {
    e.preventDefault();
    if (!joinCode.trim()) return;
    try {
      const found = await findRoomByCode(joinCode);
      if (!found) {
        onNotify("Комната с таким кодом не найдена.", "error");
        return;
      }
      await handleJoinRoom(found);
      setJoinCode("");
    } catch (err) {
      onNotify(String(err), "error");
    }
  }

  async function handleLeaveRoom() {
    try {
      if (activeRoomId) {
        await leaveWatchRoom(activeRoomId, profile.uid);
      }
    } finally {
      resetActiveRoomState();
      setActiveRoomId(null);
      setRoom(null);
    }
  }

  async function handleSyncedPlayPause() {
    const v = videoRef.current;
    if (!room || !v || !canControl) return;
    if (streamLoading) return;
    const nextPlay = v.paused;
    const cur = Number.isFinite(v.currentTime) ? v.currentTime : 0;
    if (nextPlay) {
      if (v.readyState === 0 && hlsRef.current) {
        hlsRef.current.startLoad(cur > 0 ? cur : -1);
      }
      void safePlayVideo(v);
    } else {
      v.pause();
    }
    try {
      await updateRoomPlayback(room.id, profile.uid, {
        isPlaying: nextPlay,
        positionSec: cur,
        syncSeq: (room.syncSeq || 0) + 1,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    }
  }

  async function handleSyncedSeek(targetSec: number) {
    const v = videoRef.current;
    if (!room || !v || !canControl) return;
    const clamped = Math.max(0, Math.min(duration || 99999, targetSec));
    v.currentTime = clamped;
    setLocalTime(clamped);
    try {
      await updateRoomPlayback(room.id, profile.uid, {
        isPlaying: !v.paused,
        positionSec: clamped,
        syncSeq: (room.syncSeq || 0) + 1,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    }
  }

  function handleResyncNow() {
    const v = videoRef.current;
    if (!room || !v) return;
    const target = computeLiveTargetSec(room);
    if (v.readyState >= 1) {
      try {
        v.currentTime = target;
        setLocalTime(target);
      } catch {
        pendingSeekRef.current = target;
      }
    } else {
      pendingSeekRef.current = target;
    }
    if (room.isPlaying) {
      void safePlayVideo(v);
    } else {
      v.pause();
      setNeedsTapToPlay(false);
    }
    onNotify(`Синхронизировано (${formatTimecode(target)})`);
  }

  async function handleToggleStageFullscreen() {
    const androidBridge = (
      window as unknown as {
        AkariAndroid?: { setFullscreen?: (enabled: boolean) => void };
      }
    ).AkariAndroid;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        androidBridge?.setFullscreen?.(false);
      } else if (stageRef.current?.requestFullscreen) {
        await stageRef.current.requestFullscreen();
        androidBridge?.setFullscreen?.(true);
      }
    } catch {
      // ignore if browser blocks fullscreen
    }
  }

  async function runRoomAction(fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    }
  }

  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    if (!room || !chatInput.trim()) return;
    if (amMuted || globallyMuted || chatBlocked) {
      onNotify(
        chatBlocked
          ? "Хост закрыл чат в этом стриме."
          : "Вам ограничена отправка сообщений.",
        "error"
      );
      return;
    }
    const slowMs = !canAdmin && (room.slowModeSec || 0) > 0 ? (room.slowModeSec || 0) * 1000 : 0;
    if (slowMs > 0 && Date.now() - lastChatSentRef.current < slowMs) {
      const waitSec = Math.ceil((slowMs - (Date.now() - lastChatSentRef.current)) / 1000);
      onNotify(`Медленный режим чата: подождите ещё ${waitSec} с.`, "error");
      return;
    }
    const text = chatInput;
    setChatInput("");
    try {
      await sendRoomMessage(room.id, profile, text, "chat");
      lastChatSentRef.current = Date.now();
    } catch (err) {
      setChatInput(text);
      onNotify(err instanceof Error ? err.message : String(err), "error");
    }
  }

  async function handleSendGif(gifUrl: string, label: string) {
    if (!room) return;
    if (amMuted || globallyMuted || chatBlocked) {
      onNotify(
        chatBlocked
          ? "Хост закрыл чат в этом стриме."
          : "Вам ограничена отправка сообщений.",
        "error"
      );
      return;
    }
    const slowMs = !canAdmin && (room.slowModeSec || 0) > 0 ? (room.slowModeSec || 0) * 1000 : 0;
    if (slowMs > 0 && Date.now() - lastChatSentRef.current < slowMs) {
      const waitSec = Math.ceil((slowMs - (Date.now() - lastChatSentRef.current)) / 1000);
      onNotify(`Медленный режим чата: подождите ещё ${waitSec} с.`, "error");
      return;
    }
    setChatGifOpen(false);
    try {
      await sendRoomMessage(room.id, profile, label || "GIF", "gif", gifUrl);
      lastChatSentRef.current = Date.now();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    }
  }

  async function handleReaction(emoji: string) {
    if (!room || amMuted || globallyMuted) return;
    try {
      await sendRoomMessage(room.id, profile, emoji, "reaction");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    }
  }

  function handleCopyCode() {
    if (!room) return;
    if (!navigator.clipboard?.writeText) {
      onNotify(`Код комнаты: ${room.code}`);
      return;
    }
    void navigator.clipboard
      .writeText(room.code)
      .then(() => {
        setCopied(true);
        onNotify(`Код ${room.code} скопирован!`);
        window.setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => onNotify(`Код комнаты: ${room.code}`));
  }

  // ==================== ACTIVE ROOM UI ====================
  if (room) {
    return (
      <main className="flex flex-1 flex-col overflow-hidden bg-canvas">
        {/* Room Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-3 py-2.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleLeaveRoom()}
              className="rounded-md border border-line bg-canvas p-1.5 text-muted hover:text-ink"
              title="Выйти из комнаты"
            >
              <ArrowLeft size={16} />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-bold text-ink sm:text-base">
                  {room.title}
                </h1>
                {room.locked && <Lock size={13} className="shrink-0 text-rosewarn" />}
                {isStream && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rosewarn/20 px-1.5 py-0.5 text-[10px] font-bold text-rosewarn">
                    <Radio size={10} /> LIVE
                  </span>
                )}
              </div>
              <p className="truncate text-[11px] text-muted">
                {room.animeTitle} · сер. {room.episode} · {room.voiceoverName}
              </p>
            </div>
          </div>

          <div ref={inviteWrapRef} className="relative flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setInviteOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-elevated px-2.5 py-1 text-xs font-semibold text-ink hover:border-accent hover:text-accent"
              title="Позвать друга в комнату"
            >
              <UserPlus size={12} />
              <span className="hidden sm:inline">Позвать</span>
            </button>
            <button
              type="button"
              onClick={handleCopyCode}
              className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/15 px-2.5 py-1 text-xs font-bold tracking-wider text-accent"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{room.code}</span>
            </button>
            <span className="inline-flex items-center gap-1 rounded-md border border-line bg-canvas px-2 py-1 text-xs text-muted">
              <Users size={12} />
              <span className="tabular-nums">{members.length || room.memberCount}</span>
            </span>

            {inviteOpen && (
              <div className="absolute right-0 top-full z-40 mt-2 w-72 rounded-xl border border-line bg-surface p-3 shadow-xl">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-ink">Позвать друзей</span>
                  <button
                    type="button"
                    onClick={() => setInviteOpen(false)}
                    className="rounded p-0.5 text-muted hover:text-ink"
                  >
                    <X size={14} />
                  </button>
                </div>
                {friends.length === 0 ? (
                  <p className="py-3 text-center text-[11px] text-muted">
                    Список друзей пуст — добавьте друга по @нику во вкладке «Друзья» или отправьте код {room.code}.
                  </p>
                ) : (
                  <div className="max-h-56 space-y-1.5 overflow-y-auto">
                    {friends.map((f) => {
                      const online = friendsOnline[f.uid]?.online;
                      const sent = invitedUids[f.uid];
                      return (
                        <div
                          key={f.uid}
                          className="flex items-center justify-between gap-2 rounded-lg border border-line bg-canvas/70 px-2.5 py-1.5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="relative shrink-0">
                              <UserAvatar
                                avatarId={f.avatarId}
                                avatarDataUrl={f.avatarDataUrl}
                                displayName={f.displayName}
                                size="xs"
                              />
                              {online && (
                                <span className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-canvas bg-emerald-400" />
                              )}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-ink">
                                {f.displayName}
                              </p>
                              <p className="truncate text-[10px] text-muted">@{f.username}</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={sent}
                            onClick={() => void handleSendInvite(f)}
                            className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                              sent
                                ? "bg-emerald-500/15 text-emerald-400"
                                : "bg-accent text-accent-ink hover:bg-accent-strong"
                            }`}
                          >
                            {sent ? "Позвали" : "Позвать"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Main Split: Synced Player + Chat/Members/Host Admin */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* Video Stage */}
          <div ref={stageRef} className="flex flex-col bg-black lg:flex-1">
            <div className="relative aspect-video w-full bg-black lg:h-full lg:flex-1">
              {streamError ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs text-rosewarn">
                  <p>{streamError}</p>
                  <button
                    type="button"
                    onClick={() => setReloadNonce((n) => n + 1)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-accent/50 bg-accent/15 px-3 py-1.5 font-semibold text-accent hover:bg-accent/25"
                  >
                    <RefreshCw size={13} />
                    <span>Перезагрузить поток</span>
                  </button>
                </div>
              ) : stream?.streamKind === "embedIframe" ? (
                <div className="relative h-full w-full">
                  <iframe
                    src={stream.url}
                    title={room.animeTitle}
                    allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                    allowFullScreen
                    className="h-full w-full border-0"
                  />
                  <div className="pointer-events-none absolute left-2 top-2 rounded bg-black/75 px-2 py-1 text-[10px] text-amber-300">
                    Внешний плеер · для авто-синхронизации выберите AniLibria / AnimeVost
                  </div>
                </div>
              ) : (
                <>
                  <video
                    ref={videoRef}
                    playsInline
                    muted={muted}
                    onLoadedMetadata={(e) => {
                      const el = e.currentTarget;
                      if (Number.isFinite(el.duration)) setDuration(el.duration);
                      if (pendingSeekRef.current != null) {
                        const t = pendingSeekRef.current;
                        pendingSeekRef.current = null;
                        try {
                          el.currentTime = t;
                          setLocalTime(t);
                        } catch {
                          // ignore
                        }
                      }
                      if (room?.isPlaying && el.paused) {
                        void safePlayVideo(el);
                      }
                    }}
                    onPlay={() => {
                      setLocalPlaying(true);
                      setNeedsTapToPlay(false);
                    }}
                    onPause={() => setLocalPlaying(false)}
                    onTimeUpdate={(e) => {
                      setLocalTime(e.currentTarget.currentTime);
                      if (Number.isFinite(e.currentTarget.duration)) {
                        setDuration(e.currentTarget.duration);
                      }
                    }}
                    onClick={() => {
                      if (needsTapToPlay) handleResyncNow();
                      else if (canControl) void handleSyncedPlayPause();
                    }}
                    className="h-full w-full cursor-pointer object-contain"
                  />
                  {streamLoading && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/70">
                      <Loader2 size={28} className="animate-spin text-accent" />
                    </div>
                  )}
                  {!streamLoading && needsTapToPlay && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/65 p-4">
                      <button
                        type="button"
                        onClick={handleResyncNow}
                        className="inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-accent-ink shadow-xl hover:bg-accent-strong"
                      >
                        <Play size={16} className="fill-current" />
                        <span>Нажмите для синхронизации и звука</span>
                      </button>
                    </div>
                  )}
                  {!streamLoading && !needsTapToPlay && !localPlaying && canControl && stream && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35 p-4">
                      <button
                        type="button"
                        onClick={() => void handleSyncedPlayPause()}
                        className="pointer-events-auto inline-flex items-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-accent-ink shadow-xl transition-transform hover:scale-105 hover:bg-accent-strong"
                      >
                        <Play size={18} className="fill-current" />
                        <span>Запустить серию {room.episode}</span>
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* Floating Emoji Reactions */}
              <div className="pointer-events-none absolute inset-0 overflow-hidden">
                {floating.map((item) => (
                  <span
                    key={item.id}
                    style={{ left: `${item.leftPct}%` }}
                    className="absolute bottom-8 text-3xl opacity-95 transition-transform"
                  >
                    {item.emoji}
                  </span>
                ))}
              </div>
            </div>

            {/* Compact Synced Controls Bar */}
            <div className="space-y-2 border-t border-white/10 bg-[#0b0d14] px-3 py-2.5 text-white sm:px-4">
              <div
                role="slider"
                aria-label="Синхронизированная перемотка"
                aria-valuemin={0}
                aria-valuemax={Math.round(duration)}
                aria-valuenow={Math.round(localTime)}
                tabIndex={0}
                onClick={(e) => {
                  if (!canControl || duration <= 0) return;
                  const r = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
                  void handleSyncedSeek(ratio * duration);
                }}
                className={`relative h-2 w-full rounded-full bg-white/20 ${
                  canControl ? "cursor-pointer" : "cursor-default"
                }`}
              >
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-accent"
                  style={{
                    width: `${duration > 0 ? Math.min(100, (localTime / duration) * 100) : 0}%`,
                  }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!canControl}
                    onClick={() => void handleSyncedPlayPause()}
                    className="rounded-md bg-accent px-2.5 py-1.5 text-accent-ink disabled:opacity-40"
                    title={canControl ? "Пауза / Старт для всех" : "Только хост управляет"}
                  >
                    {localPlaying ? <Pause size={15} /> : <Play size={15} className="fill-current" />}
                  </button>
                  {canControl && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleSyncedSeek(localTime - 10)}
                        className="rounded-md p-1.5 text-white/80 hover:bg-white/10"
                        title="-10 сек для всех"
                      >
                        <RotateCcw size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSyncedSeek(localTime + 10)}
                        className="rounded-md p-1.5 text-white/80 hover:bg-white/10"
                        title="+10 сек для всех"
                      >
                        <RotateCw size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSyncedSeek(localTime + 85)}
                        className="inline-flex items-center gap-1 rounded border border-white/15 px-1.5 py-1 text-[10px] font-semibold text-white/85 hover:border-accent hover:text-accent"
                        title="Пропустить опенинг (+85с) для всех"
                      >
                        <FastForward size={11} />
                        <span>+85с</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setMuted((m) => !m)}
                    className="rounded-md p-1.5 text-white/80 hover:bg-white/10"
                    title="Звук"
                  >
                    {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
                  </button>
                  <span className="text-[11px] tabular-nums text-white/85">
                    {formatTimecode(localTime)} / {formatTimecode(duration)}
                  </span>
                  {!canControl && (
                    <button
                      type="button"
                      onClick={handleResyncNow}
                      className="inline-flex items-center gap-1 rounded border border-white/15 px-2 py-1 text-[11px] text-white/85 hover:border-accent"
                      title="Синхронизироваться с хостом"
                    >
                      <RefreshCw size={11} />
                      <span>Синхр.</span>
                    </button>
                  )}
                  {canControl && room.episode > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        void runRoomAction(() =>
                          updateRoomMedia(room.id, profile.uid, (room.syncSeq || 0) + 1, {
                            anilistId: room.anilistId,
                            malId: room.malId,
                            seasonYear: room.seasonYear,
                            animeTitle: room.animeTitle,
                            animeRomaji: room.animeRomaji,
                            animeCover: room.animeCover,
                            providerId: room.providerId,
                            voiceoverId: room.voiceoverId,
                            voiceoverName: room.voiceoverName,
                            episode: Math.max(1, room.episode - 1),
                            quality: room.quality,
                          })
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-white/15 px-1.5 py-1 text-[11px] text-white/80 hover:border-accent"
                      title="Предыдущая серия"
                    >
                      <SkipBack size={12} />
                    </button>
                  )}
                  {canControl && (
                    <button
                      type="button"
                      disabled={atLastKnownEpisode}
                      title={
                        atLastKnownEpisode
                          ? "Это последняя доступная серия"
                          : "Следующая серия"
                      }
                      onClick={() => {
                        if (atLastKnownEpisode) return;
                        void runRoomAction(() =>
                          updateRoomMedia(room.id, profile.uid, (room.syncSeq || 0) + 1, {
                            anilistId: room.anilistId,
                            malId: room.malId,
                            seasonYear: room.seasonYear,
                            animeTitle: room.animeTitle,
                            animeRomaji: room.animeRomaji,
                            animeCover: room.animeCover,
                            providerId: room.providerId,
                            voiceoverId: room.voiceoverId,
                            voiceoverName: room.voiceoverName,
                            episode: room.episode + 1,
                            quality: room.quality,
                          })
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded border border-white/15 px-2 py-1 text-[11px] text-white/80 hover:border-accent disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <SkipForward size={12} />
                      <span>След.</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleToggleStageFullscreen()}
                    className="rounded-md p-1.5 text-white/80 hover:bg-white/10"
                    title={isFullscreen ? "Выйти из полного экрана" : "Во весь экран"}
                  >
                    {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                  </button>
                </div>

                {/* Live Reaction Bar */}
                <div className="flex items-center gap-1">
                  {REACTIONS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => void handleReaction(em)}
                      className="rounded px-1.5 py-0.5 text-sm transition-transform hover:scale-125 hover:bg-white/10"
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Right Sidebar: Chat / Participants / Host Mini-Admin */}
          <aside className="flex h-[320px] flex-col border-t border-line bg-surface lg:h-auto lg:w-80 lg:border-l lg:border-t-0">
            <div className="flex shrink-0 border-b border-line text-xs font-semibold">
              <button
                type="button"
                onClick={() => setSideTab("chat")}
                className={`flex flex-1 items-center justify-center gap-1 py-2.5 ${
                  sideTab === "chat"
                    ? "border-b-2 border-accent text-accent"
                    : "text-muted hover:text-ink"
                }`}
              >
                <MessageCircle size={13} />
                <span>Чат</span>
              </button>
              <button
                type="button"
                onClick={() => setSideTab("members")}
                className={`flex flex-1 items-center justify-center gap-1 py-2.5 ${
                  sideTab === "members"
                    ? "border-b-2 border-accent text-accent"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Users size={13} />
                <span>{members.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setSideTab("voice")}
                className={`flex flex-1 items-center justify-center gap-1 py-2.5 ${
                  sideTab === "voice"
                    ? "border-b-2 border-accent text-accent"
                    : voiceActive
                      ? "text-emerald-400 hover:text-emerald-300"
                      : "text-muted hover:text-ink"
                }`}
                title="Голосовой чат"
              >
                <span className="relative flex items-center">
                  {voiceActive && voiceMuted ? <MicOff size={13} /> : <Mic size={13} />}
                  {voiceActive && (
                    <span
                      className={`absolute -right-1 -top-1 h-2 w-2 rounded-full ${
                        voiceMuted ? "bg-rosewarn" : "bg-emerald-400"
                      }`}
                    />
                  )}
                </span>
                <span>Голос</span>
              </button>
              {canAdmin ? (
                <button
                  type="button"
                  onClick={() => setSideTab("admin")}
                  className={`flex flex-1 items-center justify-center gap-1 py-2.5 ${
                    sideTab === "admin"
                      ? "border-b-2 border-accent text-accent"
                      : "text-muted hover:text-ink"
                  }`}
                >
                  <Settings2 size={13} />
                  <span>Админ</span>
                </button>
              ) : (
                <div />
              )}
            </div>

            {sideTab === "chat" && (
              <>
                <div ref={chatScrollRef} className="flex-1 space-y-2 overflow-y-auto p-3">
                  {messages.filter((m) => m.kind !== "reaction").map((m) =>
                    m.kind === "system" ? (
                      <p
                        key={m.id}
                        className="rounded bg-elevated/60 px-2.5 py-1 text-center text-[10px] text-muted"
                      >
                        {m.text}
                      </p>
                    ) : (
                      <div key={m.id} className="flex items-start gap-2">
                        <UserAvatar
                          avatarId={m.avatarId}
                          avatarDataUrl={m.avatarDataUrl}
                          avatarGifUrl={m.avatarGifUrl}
                          decoration={m.avatarDecoration}
                          displayName={m.displayName}
                          size="xs"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="truncate text-[11px] font-semibold text-ink">
                              {m.displayName}
                            </span>
                            <RoleBadge
                              role={m.role}
                              isHost={m.uid === room.hostUid}
                              compact
                            />
                          </div>
                          {m.kind === "gif" && isValidSafeGifUrl(m.gifUrl) ? (
                            <img
                              src={m.gifUrl!}
                              alt={m.text || "GIF"}
                              loading="lazy"
                              decoding="async"
                              className="mt-1 max-h-36 rounded-lg border border-line object-contain"
                            />
                          ) : (
                            <p className="break-words text-xs text-ink/90">{m.text}</p>
                          )}
                        </div>
                      </div>
                    )
                  )}
                  <div ref={chatEndRef} />
                </div>

                <div className="relative border-t border-line">
                  {chatGifOpen && (
                    <div className="absolute bottom-full right-2 z-40 mb-2 w-[310px] max-w-[calc(100vw-2rem)] sm:w-[340px]">
                      <GifPickerPopover
                        title="Отправить SFW GIF в чат"
                        onSelect={(url, label) => void handleSendGif(url, label)}
                        onClose={() => setChatGifOpen(false)}
                      />
                    </div>
                  )}
                  <form
                    onSubmit={(e) => void handleSendChat(e)}
                    className="flex items-center gap-1.5 p-2.5"
                  >
                    <button
                      type="button"
                      disabled={amMuted || globallyMuted || chatBlocked}
                      onClick={() => setChatGifOpen((v) => !v)}
                      title="Отправить безопасную GIF"
                      className={`rounded-md border p-1.5 transition-colors disabled:opacity-40 ${
                        chatGifOpen
                          ? "border-accent bg-accent/15 text-accent"
                          : "border-line bg-canvas text-muted hover:border-accent/60 hover:text-ink"
                      }`}
                    >
                      <SmilePlus size={14} />
                    </button>
                    <input
                      type="text"
                      value={chatInput}
                      disabled={amMuted || globallyMuted || chatBlocked}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder={chatBlocked ? "Чат закрыт хостом" : amMuted || globallyMuted ? "Чат отключён" : "Написать сообщение..."}
                      className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={amMuted || globallyMuted || chatBlocked || !chatInput.trim()}
                      className="rounded-md bg-accent p-1.5 text-accent-ink disabled:opacity-40"
                    >
                      <Send size={14} />
                    </button>
                  </form>
                </div>
              </>
            )}

            {sideTab === "members" && (
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {members.map((m) => {
                  const mutedFlag = room.mutedUids?.includes(m.uid);
                  return (
                    <div
                      key={m.uid}
                      className="flex items-center justify-between gap-2 rounded-lg border border-line bg-canvas/60 px-2.5 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <UserAvatar
                          avatarId={m.avatarId}
                          avatarDataUrl={m.avatarDataUrl}
                          avatarGifUrl={m.avatarGifUrl}
                          decoration={m.avatarDecoration}
                          displayName={m.displayName}
                          size="xs"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1">
                            <span className="truncate text-xs font-medium text-ink">
                              {m.displayName}
                            </span>
                            <RoleBadge role={m.role} isHost={m.uid === room.hostUid} compact />
                          </div>
                          <span className="text-[10px] tabular-nums text-muted">
                            {formatTimecode(m.currentSec || 0)}
                          </span>
                        </div>
                      </div>

                      {canAdmin && m.uid !== profile.uid && m.role !== "creator" && (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              void runRoomAction(() => hostToggleMuteMember(room.id, m.uid, !mutedFlag))
                            }
                            title={mutedFlag ? "Включить чат" : "Замутить чат"}
                            className={`rounded p-1 ${
                              mutedFlag ? "text-rosewarn" : "text-muted hover:text-ink"
                            }`}
                          >
                            <MicOff size={13} />
                          </button>
                          {!isStream && (
                            <button
                              type="button"
                              onClick={() =>
                                void runRoomAction(() =>
                                  hostUpdateRoom(room.id, {
                                    hostUid: m.uid,
                                    hostName: m.displayName,
                                    hostRole: m.role,
                                    hostAvatarId: m.avatarId,
                                  })
                                )
                              }
                              title="Передать хоста"
                              className="rounded p-1 text-muted hover:text-accent"
                            >
                              <Crown size={13} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void runRoomAction(() => hostKickMember(room.id, m.uid))}
                            title="Исключить из комнаты"
                            className="rounded p-1 text-muted hover:text-rosewarn"
                          >
                            <UserMinus size={13} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Keep VoicePanel mounted across sidebar tab switches so voice chat never drops when typing in chat */}
            <div className={sideTab === "voice" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              <VoicePanel
                room={room}
                profile={profile}
                members={members}
                mutedByHost={amMuted}
                canAdmin={canAdmin}
                onToggleVoice={(on) => void runRoomAction(() => hostUpdateRoom(room.id, { voiceEnabled: on }))}
                onActiveChange={handleVoiceActiveChange}
              />
            </div>

            {sideTab === "admin" && canAdmin && (
              <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-accent">
                  <Shield size={14} />
                  <span>Мини-админ комнаты</span>
                </div>

                <div className={`grid gap-2 ${isStream ? "grid-cols-1" : "grid-cols-2"}`}>
                  {!isStream && (
                    <button
                      type="button"
                      onClick={() =>
                        void runRoomAction(() => hostUpdateRoom(room.id, { isPublic: !room.isPublic }))
                      }
                      className={`flex items-center justify-center gap-1.5 rounded-md border py-2 font-medium ${
                        room.isPublic
                          ? "border-accent bg-accent/15 text-accent"
                          : "border-line bg-canvas text-muted"
                      }`}
                    >
                      <Globe size={13} />
                      <span>{room.isPublic ? "Публичная" : "По коду"}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() =>
                      void runRoomAction(() => hostUpdateRoom(room.id, { locked: !room.locked }))
                    }
                    className={`flex items-center justify-center gap-1.5 rounded-md border py-2 font-medium ${
                      room.locked
                        ? "border-rosewarn bg-rosewarn/15 text-rosewarn"
                        : "border-line bg-canvas text-ink"
                    }`}
                  >
                    {room.locked ? <Lock size={13} /> : <Unlock size={13} />}
                    <span>{room.locked ? "Закрыта" : "Открыта"}</span>
                  </button>
                </div>

                <div className="space-y-1">
                  <p className="text-[11px] text-muted">Управление плеером</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        void runRoomAction(() => hostUpdateRoom(room.id, { controlMode: "host_only" }))
                      }
                      className={`rounded border py-1.5 ${
                        room.controlMode === "host_only"
                          ? "border-accent bg-accent text-accent-ink font-semibold"
                          : "border-line bg-canvas text-muted"
                      }`}
                    >
                      Только хост
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void runRoomAction(() => hostUpdateRoom(room.id, { controlMode: "everyone" }))
                      }
                      className={`rounded border py-1.5 ${
                        room.controlMode === "everyone"
                          ? "border-accent bg-accent text-accent-ink font-semibold"
                          : "border-line bg-canvas text-muted"
                      }`}
                    >
                      Все участники
                    </button>
                  </div>
                </div>

                {hostVoices.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] text-muted">Сменить озвучку</p>
                    <SelectMenu
                      value={room.voiceoverId}
                      options={hostVoices.map((v) => ({
                        value: v.id,
                        label: `${v.name} (${v.episodeCount} сер.)`,
                      }))}
                      onChange={(nextId) => {
                        const v = hostVoices.find((x) => x.id === nextId);
                        if (!v) return;
                        const nextEp =
                          v.episodeCount > 0
                            ? Math.min(room.episode, v.episodeCount)
                            : room.episode;
                        void runRoomAction(() =>
                          updateRoomMedia(room.id, profile.uid, (room.syncSeq || 0) + 1, {
                            anilistId: room.anilistId,
                            malId: room.malId,
                            seasonYear: room.seasonYear,
                            animeTitle: room.animeTitle,
                            animeRomaji: room.animeRomaji,
                            animeCover: room.animeCover,
                            providerId: v.providerId,
                            voiceoverId: v.id,
                            voiceoverName: v.name,
                            episode: nextEp,
                            quality: room.quality,
                          })
                        );
                      }}
                      placeholder="Выберите озвучку"
                    />
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void runRoomAction(() => hostUpdateRoom(room.id, { chatLocked: !room.chatLocked }))}
                  className={`flex w-full items-center justify-center gap-1.5 rounded-md border py-2 font-medium ${
                    room.chatLocked
                      ? "border-rosewarn bg-rosewarn/15 text-rosewarn"
                      : "border-line bg-canvas text-ink"
                  }`}
                >
                  <MessageCircle size={13} />
                  <span>{room.chatLocked ? "Чат закрыт (только хост)" : "Закрыть чат для зрителей"}</span>
                </button>

                <div className="space-y-1">
                  <p className="text-[11px] text-muted">Медленный режим чата</p>
                  <div className="grid grid-cols-4 gap-1">
                    {[0, 5, 10, 30].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() =>
                          void runRoomAction(() =>
                            hostUpdateRoom(room.id, { slowModeSec: sec })
                          )
                        }
                        className={`rounded border py-1 text-[10px] font-medium ${
                          (room.slowModeSec || 0) === sec
                            ? "border-accent bg-accent/15 text-accent"
                            : "border-line bg-canvas text-muted"
                        }`}
                      >
                        {sec === 0 ? "Выкл" : `${sec}с`}
                      </button>
                    ))}
                  </div>
                </div>

                {confirmCloseRoom ? (
                  <div className="space-y-2 rounded-md border border-rosewarn/50 bg-rosewarn/10 p-2.5">
                    <p className="text-[11px] text-ink">
                      {isStream
                        ? "Завершить стрим и удалить чат для всех зрителей?"
                        : "Закрыть комнату для всех участников?"}
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmCloseRoom(false)}
                        className="rounded-md border border-line bg-canvas py-1.5 font-medium text-muted hover:text-ink"
                      >
                        Отмена
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void runRoomAction(async () => {
                            if (isStream) {
                              await closeAndDeleteStream(room.id);
                            } else {
                              await hostUpdateRoom(room.id, { status: "closed" });
                            }
                            resetActiveRoomState();
                            setActiveRoomId(null);
                            setRoom(null);
                          });
                        }}
                        className="rounded-md bg-rosewarn py-1.5 font-semibold text-white hover:opacity-90"
                      >
                        Подтвердить
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmCloseRoom(true)}
                    className="w-full rounded-md border border-rosewarn/50 bg-rosewarn/15 py-2 font-semibold text-rosewarn hover:bg-rosewarn/25"
                  >
                    {isStream ? "Завершить стрим" : "Закрыть комнату для всех"}
                  </button>
                )}
              </div>
            )}
          </aside>
        </div>
      </main>
    );
  }

  // ==================== LOBBY UI ====================
  return (
    <main className="flex-1 overflow-y-auto px-3.5 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Hero Banner */}
        <section className="flex flex-col justify-between gap-4 rounded-xl border border-line bg-surface p-5 sm:flex-row sm:items-center sm:p-6">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 rounded bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent">
              <Users size={13} />
              <span>Совместный просмотр · Реальное время</span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">
              Смотри видео с другом или подругой
            </h1>
            <p className="max-w-xl text-xs text-muted sm:text-sm">
              Создавайте открытые или приватные комнаты по коду, выбирайте аниме и
              озвучку — пауза, перемотка, чат и реакции синхронизируются мгновенно.
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:shrink-0 sm:flex-row">
            <form onSubmit={(e) => void handleJoinByCode(e)} className="flex gap-1.5">
              <input
                type="text"
                maxLength={8}
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="Код комнаты"
                className="w-32 rounded-lg border border-line bg-canvas px-3 py-2 text-xs font-semibold uppercase tracking-wider text-ink placeholder:font-normal placeholder:normal-case placeholder:tracking-normal focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-lg border border-line bg-elevated px-3 py-2 text-xs font-semibold text-ink hover:border-accent"
              >
                Войти
              </button>
            </form>
            <button
              type="button"
              onClick={() => {
                setCreateKind("room");
                setCreateOpen(true);
              }}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
            >
              <Plus size={15} />
              <span>Создать комнату</span>
            </button>
            {myActiveStream ? (
              <button
                type="button"
                onClick={() => void handleJoinRoom(myActiveStream)}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rosewarn bg-rosewarn/20 px-4 py-2 text-xs font-semibold text-rosewarn hover:bg-rosewarn/30"
              >
                <Radio size={15} />
                <span>Вернуться в мой стрим</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!streamGate.ok}
                title={streamGate.reason ?? "Открыть публичный стрим"}
                onClick={() => {
                  setCreateKind("stream");
                  setControlMode("host_only");
                  setRoomPublic(true);
                  setCreateOpen(true);
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rosewarn/60 bg-rosewarn/10 px-4 py-2 text-xs font-semibold text-rosewarn hover:bg-rosewarn/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Radio size={15} />
                <span>Начать стрим</span>
              </button>
            )}
          </div>
        </section>

        {!streamGate.ok && (
          <p className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-xs text-muted">
            <Radio size={14} className="shrink-0 text-rosewarn" />
            <span>{streamGate.reason} Смотреть стримы других можно уже сейчас.</span>
          </p>
        )}

        {/* Active Public Rooms / Streams */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-xs font-semibold">
                {(["rooms", "streams", "friends"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setLobbyTab(k)}
                    className={`rounded-md px-3 py-1.5 ${
                      lobbyTab === k ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"
                    }`}
                  >
                    {k === "rooms"
                      ? "Комнаты"
                      : k === "streams"
                        ? "Стримы"
                        : `Друзья (${friends.length})`}
                  </button>
                ))}
              </div>
              {lobbyTab !== "friends" && (
                <span className="rounded bg-elevated px-2 py-0.5 text-xs tabular-nums text-muted">
                  {shownRooms.length}
                </span>
              )}
            </div>

            <ContextualSearchInput
              value={lobbyQuery}
              onChange={setLobbyQuery}
              placeholder={
                lobbyTab === "friends"
                  ? "Найти друга по имени или @нику..."
                  : lobbyTab === "streams"
                    ? "Поиск стримов по аниме, коду или хосту..."
                    : "Поиск комнат по названию, аниме или коду..."
              }
              shortcutTarget
              className="w-full sm:w-80"
            />
          </div>

          {lobbyTab === "friends" ? (
            <div className="space-y-4">
              <form
                onSubmit={(e) => void handleAddFriend(e)}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-3.5"
              >
                <input
                  type="text"
                  value={friendUsername}
                  onChange={(e) => setFriendUsername(e.target.value)}
                  placeholder="Ник друга в Akari (например: @tanjiro_ua)"
                  className="min-w-[200px] flex-1 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={addingFriend || !friendUsername.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-50"
                >
                  {addingFriend ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <UserPlus size={14} />
                  )}
                  <span>Добавить друга</span>
                </button>
              </form>

              {friends.length === 0 ? (
                <div className="rounded-xl border border-dashed border-line bg-surface/50 px-5 py-12 text-center">
                  <p className="text-sm font-medium text-ink">Пока нет друзей в списке</p>
                  <p className="mt-1 text-xs text-muted">
                    Добавьте друга по @нику — потом можно звать в любую комнату или стрим в один клик.
                  </p>
                </div>
              ) : filteredFriends.length === 0 ? (
                <div className="rounded-xl border border-dashed border-line bg-surface/50 px-5 py-10 text-center text-xs text-muted">
                  По запросу «{lobbyQuery}» друзья не найдены.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredFriends.map((f) => {
                    const online = friendsOnline[f.uid]?.online;
                    return (
                      <div
                        key={f.uid}
                        className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface p-3.5"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span className="relative shrink-0">
                            <UserAvatar
                              avatarId={f.avatarId}
                              avatarDataUrl={f.avatarDataUrl}
                              displayName={f.displayName}
                              size="md"
                            />
                            <span
                              title={online ? "В сети" : "Не в сети"}
                              className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-surface ${
                                online ? "bg-emerald-400" : "bg-zinc-600"
                              }`}
                            />
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="truncate text-sm font-semibold text-ink">
                                {f.displayName}
                              </p>
                              <RoleBadge role={f.role} compact />
                            </div>
                            <p className="truncate text-xs text-muted">
                              @{f.username} · {online ? "В сети" : "Офлайн"}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          title="Удалить из друзей"
                          onClick={() =>
                            void removeFriend(profile.uid, f.uid)
                              .then(() => onNotify(`@${f.username} удалён из друзей`))
                              .catch((err) =>
                                onNotify(
                                  err instanceof Error ? err.message : String(err),
                                  "error"
                                )
                              )
                          }
                          className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-rosewarn"
                        >
                          <UserMinus size={15} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : shownRooms.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line bg-surface/50 px-5 py-12 text-center">
              <p className="text-sm font-medium text-ink">
                {lobbyTab === "rooms" ? "Открытых комнат пока нет" : "Сейчас никто не стримит"}
              </p>
              <p className="mt-1 text-xs text-muted">
                {lobbyTab === "rooms"
                  ? "Создайте первую комнату и отправьте код другу или откройте её для всех!"
                  : `Стримы могут вести аккаунты старше ${STREAM_MIN_ACCOUNT_AGE_DAYS} дней с подтверждённой почтой.`}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {shownRooms.map((rm) => (
                <div
                  key={rm.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-line bg-surface p-3.5 transition-colors hover:border-accent/60"
                >
                  <div className="flex gap-3">
                    {rm.animeCover && (
                      <img
                        src={rm.animeCover}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className="h-24 w-16 shrink-0 rounded-md object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-sm font-bold text-ink">{rm.title}</p>
                        {rm.locked && <Lock size={12} className="shrink-0 text-rosewarn" />}
                        {rm.kind === "stream" && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rosewarn/20 px-1 py-0.5 text-[9px] font-bold text-rosewarn">
                            <Radio size={9} /> LIVE
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs text-accent">{rm.animeTitle}</p>
                      <p className="text-[11px] text-muted">
                        сер. {rm.episode} · {rm.voiceoverName}
                      </p>
                      <div className="flex items-center gap-1.5 pt-1">
                        <UserAvatar avatarId={rm.hostAvatarId} displayName={rm.hostName} size="xs" />
                        <span className="truncate text-[11px] text-muted">
                          {rm.hostName}
                        </span>
                        <RoleBadge role={rm.hostRole} compact />
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-line pt-2.5">
                    <span className="inline-flex items-center gap-1 text-xs text-muted">
                      <Users size={13} />
                      <span className="tabular-nums">{rm.memberCount}</span>
                      <span className="mx-1">·</span>
                      <span className="font-mono text-[11px] text-ink">{rm.code}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleJoinRoom(rm)}
                      className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
                    >
                      Подключиться
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Create Room Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-3.5"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setCreateOpen(false);
              onClearInitialAnime?.();
            }
          }}
        >
          <form
            onSubmit={(e) => void handleCreateRoom(e)}
            className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-line px-4 py-3.5">
              <h2 className="text-sm font-bold text-ink sm:text-base">
                Новая {createKind === "stream" ? "стрим-трансляция" : "комната совместного просмотра"}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setCreateOpen(false);
                  onClearInitialAnime?.();
                }}
                className="rounded p-1 text-muted hover:text-ink"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3.5 overflow-y-auto p-4">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Название комнаты
                </label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={roomTitle}
                  onChange={(e) => setRoomTitle(e.target.value)}
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Выберите аниме
                </label>
                <div className="relative">
                  <Search size={14} className="pointer-events-none absolute left-3 top-2.5 text-muted" />
                  <input
                    type="text"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="Например: Клинок, Токийский гуль..."
                    className="w-full rounded-lg border border-line bg-canvas py-2 pl-9 pr-3 text-sm text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                {suggestions.length > 0 && !pickedAnime && (
                  <div className="mt-1 max-h-40 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-canvas">
                    {suggestions.slice(0, 6).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setPickedAnime(s);
                          setPickedEpisode(1);
                          setSearchQ(s.title.russian || s.title.romaji);
                          setSuggestions([]);
                        }}
                        className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs hover:bg-elevated"
                      >
                        {s.coverImage && (
                          <img src={s.coverImage} alt="" decoding="async" className="h-9 w-6 rounded object-cover" />
                        )}
                        <span className="truncate font-medium text-ink">
                          {s.title.russian || s.title.romaji}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {pickedAnime && (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-xs">
                    <span className="truncate font-semibold text-ink">
                      {pickedAnime.title.russian || pickedAnime.title.romaji}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPickedAnime(null);
                        setPickedVoices([]);
                        setPickedVoiceId("");
                        setSearchQ("");
                        setSuggestions([]);
                      }}
                      className="text-muted hover:text-ink"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
              </div>

              {pickedAnime && (
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="mb-1 block text-[11px] font-medium text-muted">
                      Озвучка
                    </label>
                    {loadingVoices ? (
                      <div className="flex items-center gap-1.5 rounded border border-line bg-canvas px-3 py-2 text-xs text-muted">
                        <Loader2 size={13} className="animate-spin text-accent" />
                        <span>Поиск...</span>
                      </div>
                    ) : (
                      <SelectMenu
                        value={pickedVoiceId}
                        options={pickedVoices.map((v) => ({
                          value: v.id,
                          label: `${v.name} (${v.episodeCount} сер.)`,
                        }))}
                        onChange={(nextId) => setPickedVoiceId(nextId)}
                        placeholder="Озвучка не найдена"
                      />
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted">
                      Серия
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={pickedEpisode}
                      onChange={(e) => setPickedEpisode(Math.max(1, Number(e.target.value)))}
                      className="w-full rounded-lg border border-line bg-canvas px-2.5 py-2 text-xs text-ink"
                    />
                  </div>
                </div>
              )}

              {pickedAnime && (
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted">
                    Качество потока (авто-резерв 720p/480p если 1080p нет)
                  </label>
                  <div className="grid grid-cols-3 gap-1.5 text-xs">
                    {(["1080p", "720p", "480p"] as const).map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => {
                          setPickedQuality(q);
                          localStorage.setItem("akari_preferred_quality", q);
                        }}
                        className={`rounded-lg border py-1.5 font-semibold tabular-nums transition-colors ${
                          pickedQuality === q
                            ? "border-accent bg-accent/15 text-accent"
                            : "border-line bg-canvas text-muted hover:text-ink"
                        }`}
                      >
                        {q === "1080p" ? "1080p HD" : q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Описание (необязательно)
                </label>
                <input
                  type="text"
                  maxLength={240}
                  value={roomDesc}
                  onChange={(e) => setRoomDesc(e.target.value)}
                  placeholder="Смотрим без спойлеров!"
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>

              {createKind !== "stream" && (
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setRoomPublic(true)}
                    className={`rounded-lg border py-2 font-medium ${
                      roomPublic
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-line bg-canvas text-muted"
                    }`}
                  >
                    Открыта для всех
                  </button>
                  <button
                    type="button"
                    onClick={() => setRoomPublic(false)}
                    className={`rounded-lg border py-2 font-medium ${
                      !roomPublic
                        ? "border-accent bg-accent/15 text-accent"
                        : "border-line bg-canvas text-muted"
                    }`}
                  >
                    Только по коду
                  </button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setControlMode("host_only")}
                  className={`rounded-lg border py-2 font-medium ${
                    controlMode === "host_only"
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-line bg-canvas text-muted"
                  }`}
                >
                  Пауза/перемотка: хост
                </button>
                <button
                  type="button"
                  onClick={() => setControlMode("everyone")}
                  className={`rounded-lg border py-2 font-medium ${
                    controlMode === "everyone"
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-line bg-canvas text-muted"
                  }`}
                >
                  Пауза/перемотка: все
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
              <button
                type="button"
                onClick={() => {
                  setCreateOpen(false);
                  onClearInitialAnime?.();
                }}
                className="rounded-lg px-3 py-2 text-xs text-muted hover:text-ink"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={creating || !pickedAnime}
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-50"
              >
                {creating && <Loader2 size={14} className="animate-spin" />}
                <span>{createKind === "stream" ? "В эфир" : "Открыть комнату"}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
