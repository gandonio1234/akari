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
  bannedUntil?: number | null;
  muted: boolean;
  mutedUntil?: number | null;
  modReason?: string | null;
  customBadge?: string | null;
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
  slowModeSec?: number;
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

export type AuditTargetType =
  | "user"
  | "review"
  | "room"
  | "stream"
  | "report"
  | "config"
  | "announcement"
  | "install";

export interface AkariAuditLog {
  id: string;
  actorUid: string;
  actorName: string;
  actorRole: "creator" | "moderator";
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  summary: string;
  reason?: string | null;
  createdAt: number;
}

export type ReportKind =
  | "broken_stream"
  | "review_abuse"
  | "room_abuse"
  | "user_abuse"
  | "bug"
  | "other";

export type ReportTargetType =
  | "anime"
  | "cinema"
  | "manga"
  | "review"
  | "room"
  | "user"
  | "app";

export type ReportStatus = "open" | "resolved" | "dismissed";

export interface AkariReport {
  id: string;
  reporterUid: string;
  reporterName: string;
  kind: ReportKind;
  targetType: ReportTargetType;
  targetId: string;
  targetTitle: string;
  details: string;
  status: ReportStatus;
  createdAt: number;
  staffNote?: string | null;
  resolvedByUid?: string | null;
  resolvedAt?: number | null;
}

export interface AkariStaffNote {
  id: string;
  title?: string | null;
  text?: string | null;
  items?: string[] | null;
  kind?: string | null;
  updatedAt?: number;
  updatedByUid?: string | null;
  updatedByName?: string | null;
}

export interface AkariGlobalConfig {
  maintenanceMode: boolean;
  maintenanceText: string;
  minVersion: string;
  latestCtaText: string;
  latestCtaUrl: string;
  updatedAt: number;
  updatedBy: string;
}
