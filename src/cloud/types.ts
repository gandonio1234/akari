export type UserRole = "creator" | "moderator" | "user";

export interface AkariUserProfile {
  uid: string;
  username: string;
  usernameLower: string;
  displayName: string;
  avatarId: string;
  avatarDataUrl: string | null;
  avatarGifUrl?: string | null;
  avatarDecoration?: string | null;
  profileEffect?: string | null;
  bannerUrl?: string | null;
  bio: string;
  role: UserRole;
  banned: boolean;
  muted: boolean;
  platform: "android" | "windows" | "linux" | "web";
  appVersion: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface AkariInstallRecord {
  deviceId: string;
  uid: string | null;
  username: string;
  displayName: string;
  platform: "android" | "windows" | "linux" | "web";
  appVersion: string;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface WatchRoom {
  id: string;
  code: string;
  title: string;
  description: string;
  isPublic: boolean;
  locked: boolean;
  hostUid: string;
  hostName: string;
  hostAvatarId: string;
  hostRole: UserRole;
  controlMode: "host_only" | "everyone";
  // Media state
  anilistId: number;
  malId: number | null;
  seasonYear: number | null;
  animeTitle: string;
  animeRomaji: string;
  animeCover: string | null;
  providerId: string;
  voiceoverId: string;
  voiceoverName: string;
  episode: number;
  quality: string;
  // Playback sync state
  isPlaying: boolean;
  positionSec: number;
  playbackRate: number;
  syncSeq: number;
  updatedByUid: string;
  updatedAt: number;
  // Moderation
  kickedUids: string[];
  mutedUids: string[];
  memberCount: number;
  status: "active" | "closed";
  createdAt: number;
  /** Missing == "room" (legacy rooms). Immutable after creation. */
  kind?: "room" | "stream";
  voiceEnabled?: boolean;
  chatLocked?: boolean;
}

export interface VoicePeer {
  uid: string;
  displayName: string;
  muted: boolean;
  joinedAt: number;
  updatedAt: number;
}

export interface RoomMember {
  uid: string;
  displayName: string;
  username: string;
  avatarId: string;
  avatarDataUrl: string | null;
  avatarGifUrl?: string | null;
  avatarDecoration?: string | null;
  role: UserRole;
  isHost: boolean;
  joinedAt: number;
  lastPingAt: number;
  currentSec: number;
}

export interface RoomMessage {
  id: string;
  uid: string;
  displayName: string;
  avatarId: string;
  avatarDataUrl: string | null;
  avatarGifUrl?: string | null;
  avatarDecoration?: string | null;
  role: UserRole;
  text: string;
  gifUrl?: string | null;
  kind: "chat" | "system" | "reaction" | "gif";
  createdAt: number;
}

export interface AkariReview {
  id: string;
  targetType: "anime" | "cinema" | "manga";
  targetId: string;
  targetTitle: string;
  targetCover: string | null;
  uid: string;
  username: string;
  displayName: string;
  avatarId: string;
  avatarDataUrl: string | null;
  avatarGifUrl?: string | null;
  avatarDecoration?: string | null;
  authorRole: UserRole;
  rating: number;
  text: string;
  gifUrl?: string | null;
  hasSpoiler: boolean;
  likes: number;
  likedBy: string[];
  hidden: boolean;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AkariAnnouncement {
  active: boolean;
  text: string;
  kind: "info" | "update" | "event";
  updatedAt: number;
  updatedBy: string;
}

export interface SyncPreferences {
  theme: string;
  lang: string;
  autoSkip: boolean;
  favorites: number[];
  updatedAt: number;
}

export interface AkariFriend {
  uid: string;
  username: string;
  displayName: string;
  avatarId: string;
  avatarDataUrl?: string | null;
  role?: UserRole;
  addedAt: number;
}

export interface AkariRoomInvite {
  id: string;
  roomId: string;
  roomCode: string;
  roomTitle: string;
  animeTitle: string;
  kind: "room" | "stream";
  fromUid: string;
  fromName: string;
  fromAvatarId: string;
  createdAt: number;
}
