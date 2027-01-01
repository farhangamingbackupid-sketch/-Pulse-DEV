export type NavTab =
  | 'home'
  | 'discover'
  | 'notifications'
  | 'messages'
  | 'calls'
  | 'assistant'
  | 'bookmarks'
  | 'premium'
  | 'people'
  | 'profile'
  | 'settings'
  | 'ops';

export type ThemeMode = 'light' | 'dim' | 'dark';

export interface MaintenanceConfig {
  enabled: boolean;
  notice: string;
  updatedAt: number;
  updatedBy: string;
}

export interface BannedUserRecord {
  uid: string;
  bannedAt: number;
  bannedBy: string;
  reason: string;
}

export interface ReportRecord {
  id: string;
  targetType: 'post' | 'message' | 'user';
  targetId: string;
  chatId?: string;
  reporterUid: string;
  targetUid?: string;
  reason: string;
  isE2ee: boolean;
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: number;
  metadataSummary?: string;
}

export interface AuditLogEntry {
  id: string;
  actor_id: string;
  actor_email: string;
  target_id: string;
  target_type: 'system' | 'user' | 'post' | 'message_metadata' | 'auth';
  action: string;
  reason: string;
  timestamp: number;
  metadata?: Record<string, string | number | boolean>;
}

export interface OwnerSessionState {
  authorized: boolean;
  ownerCandidate?: boolean;
  role: 'owner_admin' | null;
  hasPasscodeSetup: boolean;
  mfaEnabled: boolean;
  adminJwt: string | null;
  backendMode?: 'server' | 'firestore';
  missingCodes?: string[];
}

export interface OpsTelemetry {
  totalMessages: number;
  dmMessages: number;
  groupMessages: number;
  publicLoungeMessages: number;
  messageRequests: number;
  e2eeMessages: number;
  callsStarted: number;
  activePairsCount: number;
  openReports: number;
  totalReports: number;
  activeWebSockets: number;
  recentEvents: Array<{
    type: string;
    isPublic?: boolean;
    isRequest?: boolean;
    isE2ee?: boolean;
    ts: number;
  }>;
}

export const CURRENT_TERMS_VERSION = '2027-01-01';

export interface UserProfile {
  uid: string;
  displayName: string;
  name?: string;
  username?: string;
  handle?: string;
  bio?: string;
  photoURL?: string;
  bannerURL?: string;
  banner?: string;
  location?: string;
  website?: string;
  note?: string;
  verifiedBadge?: boolean;
  isBanned?: boolean;
  termsAcceptedVersion?: string;
  termsAcceptedAt?: number;
  activeStatusVisible?: boolean;
  activeStatusEnabled?: boolean;
  lastSeenAt?: number;
  readReceiptsEnabled?: boolean;
  joinedAt?: number;
  createdAt?: unknown;
  updatedAt?: number;
}

export interface PresenceRecord {
  online?: boolean;
  lastSeenAt?: number;
  offlineAt?: number;
  activeStatusVisible?: boolean;
  updatedAt?: number;
  seq?: number;
  sessionId?: string;
}

export interface TypingRecord {
  uid: string;
  displayName?: string;
  typing: boolean;
  updatedAt: number;
}

export interface FollowEdge {
  id: string;
  followerId: string;
  followeeId: string;
  status: 'pending' | 'accepted';
  createdAt?: unknown;
  acceptedAt?: number | null;
}

export interface FeedComment {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  createdAt: number;
}

export interface FeedPost {
  id: string;
  _optimisticTempId?: string;
  authorId: string;
  authorName?: string;
  authorHandle?: string;
  authorPhoto?: string;
  caption?: string;
  images?: string[];
  imageCount?: number;
  aspectRatio?: '1:1' | '4:3' | '16:9';
  cropMode?: 'cover' | 'contain';
  likes?: Record<string, string | boolean>;
  comments?: FeedComment[];
  reposts?: Record<string, boolean | number>;
  repostCount?: number;
  createdAt?: unknown;
  updatedAt?: number;
}

export interface InboxItem {
  id: string;
  type: 'dm' | 'group' | 'public_general' | 'public_owner';
  title: string;
  photoURL?: string;
  participantIds: string[];
  lastText?: string;
  lastSenderId?: string;
  updatedAt?: unknown;
  unreadCount?: number;
  messageRequest?: boolean;
  revokedByUnfollow?: boolean;
  isPublic?: boolean;
  peerUid?: string | null;
  pinnedMessageId?: string | null;
  pinnedText?: string;
}

export interface ChatMessage {
  id: string;
  chatId?: string;
  senderId: string;
  senderName?: string;
  text?: string;
  type?: string;
  imageDataUrl?: string;
  audioDataUrl?: string;
  durationSec?: number;
  silent?: boolean;
  deleted?: boolean;
  edited?: boolean;
  replyTo?: { id: string; senderName: string; text: string };
  reactions?: Record<string, string[]>;
  createdAt?: unknown;
  clientCreatedAt?: number;
  _localState?: 'sending' | 'failed';
  _pendingWrite?: boolean;
  _sortMs?: number;
}

export type CallPhase =
  | 'dialing'
  | 'ringing'
  | 'ice_checking'
  | 'connected'
  | 'reconnecting'
  | 'failed';

export type CallCandidatePairType = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';

export interface CallDiagnosticRecord {
  id: string;
  callHash: string;
  direction: 'outgoing' | 'incoming';
  phase: CallPhase | 'ended' | 'declined' | 'missed';
  iceConnectionState: string;
  connectionState: string;
  candidatePairType: CallCandidatePairType;
  iceTransportPolicy: 'all' | 'relay';
  hasTurn: boolean;
  relayFallbackUsed: boolean;
  queuedCandidatesFlushed: number;
  iceRestartCount: number;
  rttMs?: number | null;
  disconnectReason?: string;
  durationMs: number;
  timestamp: number;
}

export interface CallRecord {
  id: string;
  callerUid: string;
  calleeUid: string;
  callerName?: string;
  calleeName?: string;
  callerPhoto?: string;
  chatId?: string;
  status:
    | 'dialing'
    | 'ringing'
    | 'connecting'
    | 'ice_checking'
    | 'connected'
    | 'reconnecting'
    | 'ended'
    | 'declined'
    | 'missed'
    | 'failed';
  direction?: 'outgoing' | 'incoming';
  offer?: { type: RTCSdpType; sdp: string };
  answer?: { type: RTCSdpType; sdp: string };
  negotiationSeq?: number;
  offerSeq?: number;
  answerSeq?: number;
  iceRestartCount?: number;
  relayFallbackAttempted?: boolean;
  disconnectReason?: string;
  candidatePairType?: CallCandidatePairType;
  callerIce?: RTCIceCandidateInit[];
  calleeIce?: RTCIceCandidateInit[];
  calleeRinging?: boolean;
  createdAt?: unknown;
  clientCreatedAt?: number;
}

export interface CallScheduleRecord {
  id: string;
  creatorUid: string;
  participantIds: string[];
  title: string;
  scheduledAt: number;
  durationMin: number;
  callType: 'audio' | 'video';
  notes?: string;
  status: 'scheduled' | 'cancelled' | 'completed';
  createdAt?: unknown;
  updatedAt?: number;
}

export interface VerificationRequest {
  id: string;
  uid: string;
  displayName?: string;
  handle?: string;
  category: 'creator' | 'public_figure' | 'brand' | 'community';
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewNote?: string;
  reviewedBy?: string;
  reviewedAt?: number;
  createdAt?: number;
  updatedAt?: number;
}

export interface AccountRequest {
  id: string;
  uid: string;
  type: 'archive' | 'deactivate';
  status: 'pending' | 'processing' | 'completed' | 'rejected';
  reason?: string;
  note?: string;
  reviewedBy?: string;
  reviewedAt?: number;
  createdAt?: number;
  updatedAt?: number;
}

export const CAPS = {
  PROFILE_BYTES: 160 * 1024,
  BANNER_BYTES: 220 * 1024,
  CHAT_IMG_BYTES: 300 * 1024,
  FEED_IMG_BYTES: 260 * 1024,
  FEED_MULTI_IMG_BYTES: 180 * 1024,
  MAX_POST_IMAGES: 4,
  MAX_CAPTION: 1000,
  MAX_COMMENT: 500,
  VOICE_BYTES: 140 * 1024,
  VOICE_SEC: 15,
  MAX_MSG: 2000,
};

export const FB_REACTIONS = [
  { key: 'like', emoji: '👍', label: 'Like', color: '#1d9bf0' },
  { key: 'love', emoji: '❤️', label: 'Love', color: '#f91880' },
  { key: 'haha', emoji: '😆', label: 'Haha', color: '#f59e0b' },
  { key: 'wow', emoji: '😮', label: 'Wow', color: '#fbbf24' },
  { key: 'sad', emoji: '😢', label: 'Sad', color: '#eab308' },
  { key: 'angry', emoji: '😡', label: 'Angry', color: '#ef4444' },
] as const;
