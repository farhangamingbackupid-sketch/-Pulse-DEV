import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, sendEmailVerification, signOut, User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BadgeCheck,
  Ban,
  Bell,
  Bookmark,
  Compass,
  Download,
  Feather,
  Home,
  LogOut,
  Mail,
  MessageCircle,
  MoreHorizontal,
  Phone,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Sun,
  User as UserIcon,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { auth, db, mapFirestoreError, purgeStaleServiceWorkers, testConnection } from './firebase';
import {
  BannedUserRecord,
  CallDiagnosticRecord,
  CallRecord,
  CallScheduleRecord,
  ChatMessage,
  CURRENT_TERMS_VERSION,
  FeedPost,
  FollowEdge,
  InboxItem,
  MaintenanceConfig,
  NavTab,
  OwnerSessionState,
  PresenceRecord,
  ThemeMode,
  UserProfile,
  VerificationRequest,
} from './types';
import {
  applyThemeMode,
  fmtShort,
  formatPresenceSubtitle,
  isPresenceOnline,
  LS,
  normalizeReactionEmoji,
  playMicroTone,
  PRESENCE_HEARTBEAT_MS,
  setCallAudioFocus,
  shouldAcceptPresenceUpdate,
  toMillis,
} from './utils/media';
import { useViewport } from './hooks/useViewport';
import {
  applyAudioOutputRoute,
  CALL_ICE_CHECKING_TIMEOUT_MS,
  CALL_RECONNECT_GRACE_MS,
  CALL_RELAY_RETRY_TIMEOUT_MS,
  CALL_RING_TIMEOUT_MS,
  DynamicIceConfig,
  extractCandidatePairStats,
  fetchDynamicIceConfig,
  getCallAudioStream,
  hashCallId,
  IceCandidateBuffer,
  reportCallDiagnostic,
} from './utils/webrtc';
import { reactionCoordinator } from './utils/reactions';
import { AuthScreen } from './components/AuthScreen';
import { Avatar, BrandMark, VerifiedBadge } from './components/Avatar';
import { PostComposer } from './components/PostComposer';
import { PostCard } from './components/PostCard';
import { MessagesView } from './components/MessagesView';
import { PeopleView } from './components/PeopleView';
import { ActiveCallSession, CallOverlay, CallsView } from './components/CallsView';
import { ProfileView } from './components/ProfileView';
import { SettingsView } from './components/SettingsView';
import { OwnerDebugPanel } from './components/OwnerDebugPanel';
import { TermsGateModal } from './components/TermsGateModal';
import { AssistantView } from './components/AssistantView';
import { PremiumView } from './components/PremiumView';

const PATH_TO_TAB: Record<string, NavTab> = {
  '/': 'home',
  '/feed': 'home',
  '/discover': 'discover',
  '/explore': 'discover',
  '/notifications': 'notifications',
  '/messages': 'messages',
  '/chat': 'messages',
  '/calls': 'calls',
  '/assistant': 'assistant',
  '/bookmarks': 'bookmarks',
  '/history': 'bookmarks',
  '/premium': 'premium',
  '/people': 'people',
  '/profile': 'profile',
  '/settings': 'settings',
  '/ops': 'ops',
};

const TAB_TO_PATH: Record<NavTab, string> = {
  home: '/',
  discover: '/discover',
  notifications: '/notifications',
  messages: '/messages',
  calls: '/calls',
  assistant: '/assistant',
  bookmarks: '/bookmarks',
  premium: '/premium',
  people: '/people',
  profile: '/profile',
  settings: '/settings',
  ops: '/ops',
};

function getInitialTab(): NavTab {
  const path = window.location.pathname.toLowerCase();
  if (PATH_TO_TAB[path]) return PATH_TO_TAB[path];
  const qp = new URLSearchParams(window.location.search).get('tab');
  if (qp && Object.values(PATH_TO_TAB).includes(qp as NavTab)) return qp as NavTab;
  return 'home';
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(
    () => (localStorage.getItem('pulsechat_theme') as ThemeMode) || 'dark'
  );
  const [tab, setTab] = useState<NavTab>(getInitialTab);
  const [feedSubTab, setFeedSubTab] = useState<'foryou' | 'following'>('foryou');
  const [moreOpen, setMoreOpen] = useState(false);
  const [composeModalOpen, setComposeModalOpen] = useState(false);
  const [profileModalUid, setProfileModalUid] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState('');
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [isOffline, setIsOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine);

  const isPreviewHost =
    typeof window !== 'undefined' &&
    (window.location.hostname.includes('ais-') ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1');

  // Firestore synced state
  const [meProfile, setMeProfile] = useState<UserProfile>({ uid: '', displayName: 'User' });
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [acceptingTerms, setAcceptingTerms] = useState(false);
  const [usersMap, setUsersMap] = useState<Record<string, UserProfile>>({});
  const [followsList, setFollowsList] = useState<FollowEdge[]>([]);
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [optimisticPosts, setOptimisticPosts] = useState<FeedPost[]>([]);
  const [inboxMap, setInboxMap] = useState<Record<string, InboxItem>>({});
  const [publicRoomsMap, setPublicRoomsMap] = useState<
    Record<string, { title?: string; ownerUid?: string; updatedAt?: unknown }>
  >({});
  const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set());
  const [presenceMap, setPresenceMap] = useState<Record<string, PresenceRecord>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [presenceReconnectGen, setPresenceReconnectGen] = useState(0);
  const [bookmarks, setBookmarks] = useState<string[]>(() => LS.get('pc_bookmarks', []));
  const [activeChat, setActiveChat] = useState<InboxItem | null>(null);
  const [callsList, setCallsList] = useState<CallRecord[]>([]);
  const [callSchedules, setCallSchedules] = useState<CallScheduleRecord[]>([]);
  const [myVerificationRequest, setMyVerificationRequest] = useState<VerificationRequest | null>(null);
  const [newLoungeTitle, setNewLoungeTitle] = useState('');
  const [seenNotifIds, setSeenNotifIds] = useState<string[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceConfig>({
    enabled: false,
    notice: 'PulseChat is undergoing scheduled maintenance. Please check back shortly.',
    updatedAt: 0,
    updatedBy: 'system',
  });
  const [serverVerifiedUids, setServerVerifiedUids] = useState<string[]>([]);
  const [fsVerifiedUids, setFsVerifiedUids] = useState<string[]>([]);
  const [serverHiddenPostIds, setServerHiddenPostIds] = useState<string[]>([]);
  const [serverDeletedPostIds, setServerDeletedPostIds] = useState<string[]>([]);
  const [fsHiddenPostIds, setFsHiddenPostIds] = useState<string[]>([]);
  const [bannedRecord, setBannedRecord] = useState<BannedUserRecord | null>(null);
  const [showMaintSignIn, setShowMaintSignIn] = useState(false);
  const [ownerSession, setOwnerSession] = useState<OwnerSessionState>({
    authorized: false,
    role: null,
    hasPasscodeSetup: false,
    mfaEnabled: false,
    adminJwt: null,
  });
  const { isDesktop } = useViewport();
  const activeStatusRef = useRef(true);
  const presenceSeqRef = useRef(0);
  const presenceSessionIdRef = useRef<string>(
    `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  );
  const syncedFriendsRef = useRef<Set<string>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);

  // WebRTC Audio Call state
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [callElapsedSec, setCallElapsedSec] = useState(0);
  const [localCallDiagnostics, setLocalCallDiagnostics] = useState<CallDiagnosticRecord[]>([]);
  const usersMapRef = useRef<Record<string, UserProfile>>({});
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  const callUnsubRef = useRef<(() => void) | null>(null);
  const iceUnsubRef = useRef<(() => void) | null>(null);
  const iceBufferRef = useRef<IceCandidateBuffer>(new IceCandidateBuffer());
  const iceConfigRef = useRef<DynamicIceConfig | null>(null);
  const missTimerRef = useRef<number | null>(null);
  const iceCheckTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const statsTimerRef = useRef<number | null>(null);
  const negotiatingRef = useRef(false);
  const offerSeqRef = useRef(0);
  const answerSeqRef = useRef(0);
  const iceRestartCountRef = useRef(0);
  const relayFallbackUsedRef = useRef(false);
  const callPeerUidRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    usersMapRef.current = usersMap;
  }, [usersMap]);

  const syncRuntimeStatus = async (uOverride?: User | null) => {
    try {
      const targetUser = uOverride !== undefined ? uOverride : auth.currentUser;
      const token = targetUser ? await targetUser.getIdToken().catch(() => '') : '';
      const res = await fetch('/api/app/status', {
        cache: 'no-store',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || !ct.includes('application/json')) return;
      const data = (await res.json()) as {
        maintenance?: MaintenanceConfig;
        verifiedUids?: string[];
        hiddenPostIds?: string[];
        deletedPostIds?: string[];
        banned?: BannedUserRecord | null;
      };
      if (data.maintenance) setMaintenance(data.maintenance);
      if (Array.isArray(data.verifiedUids)) setServerVerifiedUids(data.verifiedUids);
      if (Array.isArray(data.hiddenPostIds)) setServerHiddenPostIds(data.hiddenPostIds);
      if (Array.isArray(data.deletedPostIds)) setServerDeletedPostIds(data.deletedPostIds);
      setBannedRecord(data.banned || null);
    } catch {
      // Offline / static hosting fallback reads Firestore directly
    }
  };

  const checkOwnerSession = async (u: User) => {
    const clearSession = (keepTab = false) => {
      setOwnerSession({
        authorized: false,
        ownerCandidate: false,
        role: null,
        hasPasscodeSetup: false,
        mfaEnabled: false,
        adminJwt: null,
        missingCodes: [],
      });
      if (!keepTab) {
        setTab((prev) => (prev === 'ops' ? 'home' : prev));
      }
    };

    // Always force-refresh ID token so email_verified and owner_admin claims are never stale
    let tokenResult = null as Awaited<ReturnType<User['getIdTokenResult']>> | null;
    try {
      tokenResult = await u.getIdTokenResult(true);
    } catch {
      tokenResult = await u.getIdTokenResult().catch(() => null);
    }
    const freshToken = tokenResult?.token || (await u.getIdToken().catch(() => ''));
    const hasCustomClaim = tokenResult?.claims?.role === 'owner_admin';
    const emailVerified = Boolean(tokenResult?.claims?.email_verified ?? u.emailVerified);

    // Direct Firestore rules verification (single source of truth matching isOwnerAdmin())
    let hasAdminsDoc = false;
    try {
      const admSnap = await getDoc(doc(db, 'admins', u.uid));
      hasAdminsDoc = admSnap.exists();
    } catch {
      hasAdminsDoc = false;
    }

    let firestoreRuleOk = false;
    try {
      await getDocs(query(collection(db, 'auditLogs'), limit(1)));
      firestoreRuleOk = true;
    } catch {
      firestoreRuleOk = false;
    }

    const computeMissingCodes = () => {
      const codes: string[] = [];
      if (!firestoreRuleOk) {
        if (!emailVerified) codes.push('missing_email_verified');
        if (!hasAdminsDoc) codes.push('missing_admins_doc');
        if (!hasCustomClaim) codes.push('missing_custom_claim');
        if (codes.length === 0 || (emailVerified && (hasAdminsDoc || hasCustomClaim || serverAuthorized))) {
          codes.push('firestore_rules_denied');
        }
      }
      return codes;
    };

    // Optional Express server backend check (never grants access if unverified)
    let serverOwnerCandidate = false;
    let serverKnown = false;
    let serverHasPasscode = false;
    let serverMfaEnabled = false;
    let serverAuthorized = false;
    let serverMissingCodes: string[] = [];
    try {
      const res = await fetch('/api/ops/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${freshToken}`,
        },
      });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) {
        serverKnown = true;
        if ((res.status === 403 || res.status === 401) && !firestoreRuleOk && !hasAdminsDoc && !hasCustomClaim) {
          LS.set('pc_owner_hint_uid', '');
          clearSession();
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as {
            authorized?: boolean;
            ownerCandidate?: boolean;
            hasPasscodeSetup?: boolean;
            mfaEnabled?: boolean;
            missingCodes?: string[];
          };
          serverAuthorized = Boolean(data.authorized);
          serverOwnerCandidate = Boolean(data.ownerCandidate);
          serverHasPasscode = Boolean(data.hasPasscodeSetup);
          serverMfaEnabled = Boolean(data.mfaEnabled);
          serverMissingCodes = Array.isArray(data.missingCodes) ? data.missingCodes : [];
          if (serverOwnerCandidate) {
            LS.set('pc_owner_hint_uid', u.uid);
          }
        }
      }
    } catch {
      // Static Firebase Hosting or offline — rely solely on Firestore rules & token claims
    }

    const hintedOwnerUid = LS.get<string>('pc_owner_hint_uid', '');
    const isCandidate =
      serverOwnerCandidate ||
      firestoreRuleOk ||
      hasCustomClaim ||
      hasAdminsDoc ||
      (!serverKnown && hintedOwnerUid === u.uid);

    const mergedMissingCodes = Array.from(new Set([...computeMissingCodes(), ...(firestoreRuleOk ? [] : serverMissingCodes)]));

    // Strictly enforce single source of truth with firestore.rules isOwnerAdmin():
    // Never open interactive write controls when Firestore rules reject owner probes.
    if (firestoreRuleOk) {
      LS.set('pc_owner_hint_uid', u.uid);
      setOwnerSession((prev) => ({
        authorized: true,
        ownerCandidate: true,
        role: 'owner_admin',
        hasPasscodeSetup: serverKnown ? serverHasPasscode : true,
        mfaEnabled: serverKnown ? serverMfaEnabled : false,
        adminJwt: prev.backendMode === (serverKnown ? 'server' : 'firestore') ? prev.adminJwt : null,
        backendMode: serverKnown ? 'server' : 'firestore',
        missingCodes: [],
      }));
      return;
    }

    if (isCandidate) {
      setOwnerSession({
        authorized: false,
        ownerCandidate: true,
        role: null,
        hasPasscodeSetup: false,
        mfaEnabled: false,
        adminJwt: null,
        backendMode: serverKnown ? 'server' : 'firestore',
        missingCodes: mergedMissingCodes,
      });
      return;
    }

    clearSession();
  };

  const recheckOwnerAccess = async () => {
    const cur = auth.currentUser;
    if (!cur) return;
    try {
      await cur.reload();
      await cur.getIdToken(true);
      await checkOwnerSession(cur);
      showToast('Account verification & access claims refreshed.');
    } catch (err) {
      showToast((err as Error).message || 'Could not refresh session.');
    }
  };

  const handleSendVerifyEmail = async () => {
    const cur = auth.currentUser;
    if (!cur) return;
    try {
      await sendEmailVerification(cur);
      showToast('Verification email sent. Check your inbox, then tap Re-check Access.');
    } catch (err) {
      showToast((err as Error).message || 'Could not send verification email.');
    }
  };

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 3000);
  };

  const handleDownloadDeployZip = async () => {
    if (downloadingZip) return;
    setDownloadingZip(true);
    showToast('Preparing PulseChat deploy ZIP...');
    try {
      const res = await fetch('/pulsechat-deploy.zip', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'PulseChat-Deploy-Release.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('PulseChat-Deploy-Release.zip downloaded!');
    } catch {
      showToast('Could not download deploy ZIP. Please try again.');
    } finally {
      setDownloadingZip(false);
    }
  };

  useEffect(() => {
    applyThemeMode(theme);
  }, [theme]);

  useEffect(() => {
    purgeStaleServiceWorkers();
    syncRuntimeStatus(null);
    const pollId = window.setInterval(() => syncRuntimeStatus(), 20000);
    const onPop = () => setTab(getInitialTab());
    const onNetOnline = () => setIsOffline(false);
    const onNetOffline = () => setIsOffline(true);
    window.addEventListener('popstate', onPop);
    window.addEventListener('online', onNetOnline);
    window.addEventListener('offline', onNetOffline);
    return () => {
      clearInterval(pollId);
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('online', onNetOnline);
      window.removeEventListener('offline', onNetOffline);
    };
  }, []);

  useEffect(() => {
    if (!user?.uid) {
      setSeenNotifIds([]);
      return;
    }
    setSeenNotifIds(LS.get<string[]>(`pc_seen_notifs_${user.uid}`, []));
  }, [user?.uid]);

  const notificationItems = useMemo(() => {
    if (!user) return [];
    const list: Array<{
      id: string;
      kind: 'follow_request' | 'follow_accepted' | 'post_like' | 'post_comment';
      actorUid: string;
      createdAt: number;
      emoji?: string;
      postCaption?: string;
      commentText?: string;
    }> = [];

    followsList.forEach((edge) => {
      if (edge.followeeId === user.uid && edge.status === 'pending' && !blockedIds.has(edge.followerId)) {
        const ts = toMillis(edge.createdAt) || 0;
        list.push({
          id: `follow_req:${edge.id}:${ts}`,
          kind: 'follow_request',
          actorUid: edge.followerId,
          createdAt: ts,
        });
      } else if (
        edge.followerId === user.uid &&
        edge.status === 'accepted' &&
        edge.acceptedAt &&
        !blockedIds.has(edge.followeeId)
      ) {
        list.push({
          id: `follow_acc:${edge.id}:${edge.acceptedAt}`,
          kind: 'follow_accepted',
          actorUid: edge.followeeId,
          createdAt: edge.acceptedAt,
        });
      }
    });

    posts.forEach((p) => {
      if (p.authorId !== user.uid) return;
      const postTs = toMillis(p.updatedAt) || toMillis(p.createdAt) || 0;
      Object.entries(p.likes || {}).forEach(([actorUid, val]) => {
        if (actorUid === user.uid || blockedIds.has(actorUid)) return;
        const emoji = normalizeReactionEmoji(val);
        if (!emoji) return;
        list.push({
          id: `post_like:${p.id}:${actorUid}:${emoji}`,
          kind: 'post_like',
          actorUid,
          createdAt: postTs,
          emoji,
          postCaption: p.caption || '',
        });
      });

      if (Array.isArray(p.comments)) {
        p.comments.forEach((c) => {
          if (!c.authorId || c.authorId === user.uid || blockedIds.has(c.authorId)) return;
          list.push({
            id: `post_comment:${p.id}:${c.id}`,
            kind: 'post_comment',
            actorUid: c.authorId,
            createdAt: c.createdAt || postTs,
            commentText: c.text,
            postCaption: p.caption || '',
          });
        });
      }
    });

    return list.sort((a, b) => b.createdAt - a.createdAt);
  }, [user, followsList, posts, blockedIds]);

  const markAllNotificationsRead = (uid: string, items: typeof notificationItems) => {
    if (!uid || items.length === 0) return;
    setSeenNotifIds((prev) => {
      const prevSet = new Set(prev);
      const missing = items.map((n) => n.id).filter((id) => !prevSet.has(id));
      if (missing.length === 0) return prev;
      const next = [...prev, ...missing].slice(-400);
      LS.set(`pc_seen_notifs_${uid}`, next);
      return next;
    });
  };

  useEffect(() => {
    if (tab === 'notifications' && user?.uid && notificationItems.length > 0) {
      markAllNotificationsRead(user.uid, notificationItems);
    }
  }, [tab, user?.uid, notificationItems]);

  const showOpsEntry = ownerSession.authorized || Boolean(ownerSession.ownerCandidate);

  const navigateTab = (next: NavTab) => {
    if (next === 'ops' && !showOpsEntry) {
      return;
    }
    if (next === 'notifications' && user?.uid) {
      markAllNotificationsRead(user.uid, notificationItems);
    }
    setTab(next);
    setMoreOpen(false);
    const targetPath = TAB_TO_PATH[next] || '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  };

  const cycleTheme = () => {
    const next: ThemeMode = theme === 'light' ? 'dim' : theme === 'dim' ? 'dark' : 'light';
    setTheme(next);
  };

  // Auth & global Firestore listeners
  useEffect(() => {
    let presenceInterval: number | null = null;
    let tickInterval: number | null = null;
    let cleanupEvents: (() => void) | null = null;
    let unsubs: Array<() => void> = [];

    const unsubAuth = onAuthStateChanged(auth, async (u) => {
      unsubs.forEach((fn) => fn());
      unsubs = [];
      if (presenceInterval) clearInterval(presenceInterval);
      if (tickInterval) clearInterval(tickInterval);
      if (cleanupEvents) cleanupEvents();
      cleanupEvents = null;
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      reactionCoordinator.setWsRelay(null);
      setUser(u);
      setAuthReady(true);
      if (!u) {
        setProfileLoaded(false);
        setActiveChat(null);
        setPresenceMap({});
        setOptimisticPosts([]);
        setCallSchedules([]);
        setMyVerificationRequest(null);
        setBannedRecord(null);
        setOwnerSession({
          authorized: false,
          ownerCandidate: false,
          role: null,
          hasPasscodeSetup: false,
          mfaEnabled: false,
          adminJwt: null,
          missingCodes: [],
        });
        syncedFriendsRef.current.clear();
        setTab((prev) => (prev === 'ops' ? 'home' : prev));
        return;
      }

      setShowMaintSignIn(false);
      await Promise.all([syncRuntimeStatus(u), checkOwnerSession(u)]);

      // Live WebSocket channel for real-time maintenance lock & session revocation
      try {
        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const tok = await u.getIdToken();
        const ws = new WebSocket(`${wsProto}//${window.location.host}/ws?token=${encodeURIComponent(tok)}`);
        wsRef.current = ws;
        reactionCoordinator.setWsRelay((payload) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'reaction:emit', ...payload }));
          }
        });
        ws.onerror = () => {};
        ws.onclose = () => {
          if (wsRef.current === ws) {
            reactionCoordinator.setWsRelay(null);
          }
        };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as {
              type?: string;
              maintenance?: MaintenanceConfig;
              verifiedUids?: string[];
              hiddenPostIds?: string[];
              reason?: string;
              entityKey?: string;
              uid?: string;
              emoji?: string | null;
              seq?: number;
            };
            if (msg.type === 'app:status') {
              if (msg.maintenance) setMaintenance(msg.maintenance);
              if (Array.isArray(msg.verifiedUids)) setServerVerifiedUids(msg.verifiedUids);
              if (Array.isArray(msg.hiddenPostIds)) setServerHiddenPostIds(msg.hiddenPostIds);
            } else if (msg.type === 'maintenance:locked' && msg.maintenance) {
              setMaintenance(msg.maintenance);
            } else if (msg.type === 'session:revoked') {
              setBannedRecord({
                uid: u.uid,
                bannedAt: Date.now(),
                bannedBy: 'owner_admin',
                reason: msg.reason || 'Account suspended by administrator.',
              });
            } else if (
              msg.type === 'reaction:sync' &&
              msg.entityKey &&
              typeof msg.seq === 'number' &&
              msg.uid === u.uid
            ) {
              reactionCoordinator.applyRemoteSequence(msg.entityKey, msg.emoji ?? null, msg.seq);
            }
          } catch {
            // ignore
          }
        };
      } catch {
        // WS optional fallback
      }

      void testConnection();
      try {
        const snap = await getDoc(doc(db, 'users', u.uid));
        if (snap.exists()) {
          const raw = snap.data() as Omit<UserProfile, 'uid'>;
          const profData: UserProfile = {
            uid: u.uid,
            ...raw,
            displayName: raw.displayName || raw.name || (u.email || 'User').split('@')[0],
            username: raw.username || raw.handle || '',
          };
          const vis = (profData.activeStatusEnabled ?? profData.activeStatusVisible) !== false;
          activeStatusRef.current = vis;
          setMeProfile(profData);
        } else {
          const fallback = (u.displayName || (u.email || 'User').split('@')[0]).slice(0, 60);
          const cleanHandle = fallback.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'user';
          const now = Date.now();
          const prof: UserProfile = {
            uid: u.uid,
            displayName: fallback,
            name: fallback,
            username: cleanHandle,
            handle: cleanHandle,
            bio: '',
            photoURL: '',
            activeStatusVisible: true,
            activeStatusEnabled: true,
            readReceiptsEnabled: true,
            lastSeenAt: now,
          };
          activeStatusRef.current = true;
          await setDoc(doc(db, 'users', u.uid), { ...prof, updatedAt: now });
          setMeProfile(prof);
        }
      } catch {
        // handled by snapshot
      } finally {
        setProfileLoaded(true);
      }

      let lastUserSeenSync = Date.now();
      const writePresence = (online: boolean) => {
        const visible = activeStatusRef.current;
        const effectiveOnline = visible && online && navigator.onLine !== false;
        const now = Date.now();
        presenceSeqRef.current += 1;
        const seq = presenceSeqRef.current;
        const sessionId = presenceSessionIdRef.current;
        setDoc(
          doc(db, 'presence', u.uid),
          {
            online: effectiveOnline,
            lastSeenAt: visible ? now : 0,
            offlineAt: visible && !effectiveOnline ? now : 0,
            activeStatusVisible: visible,
            updatedAt: now,
            seq,
            sessionId,
          },
          { merge: true }
        ).catch(() => {});
        if (visible && (!effectiveOnline || now - lastUserSeenSync > 120000)) {
          lastUserSeenSync = now;
          setDoc(
            doc(db, 'users', u.uid),
            {
              lastSeenAt: now,
              updatedAt: now,
            },
            { merge: true }
          ).catch(() => {});
        }
      };

      writePresence(document.visibilityState === 'visible' && navigator.onLine !== false);
      presenceInterval = window.setInterval(
        () => writePresence(document.visibilityState === 'visible' && navigator.onLine !== false),
        PRESENCE_HEARTBEAT_MS
      );
      tickInterval = window.setInterval(() => setNowTick(Date.now()), 15000);

      const onVis = () => {
        setNowTick(Date.now());
        const canBeOnline = document.visibilityState === 'visible' && navigator.onLine !== false;
        writePresence(canBeOnline);
        if (canBeOnline) {
          setPresenceReconnectGen((g) => g + 1);
        }
      };
      const onFocus = () => {
        setNowTick(Date.now());
        if (document.visibilityState === 'visible' && navigator.onLine !== false) {
          writePresence(true);
        }
      };
      const onOnline = () => {
        setNowTick(Date.now());
        writePresence(document.visibilityState === 'visible');
        setPresenceReconnectGen((g) => g + 1);
      };
      const onOffline = () => {
        setNowTick(Date.now());
        writePresence(false);
      };
      const onPageShow = () => {
        setNowTick(Date.now());
        writePresence(document.visibilityState === 'visible' && navigator.onLine !== false);
        setPresenceReconnectGen((g) => g + 1);
      };
      const onUnload = () => writePresence(false);

      document.addEventListener('visibilitychange', onVis);
      window.addEventListener('focus', onFocus);
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      window.addEventListener('pageshow', onPageShow);
      window.addEventListener('pagehide', onUnload);
      window.addEventListener('beforeunload', onUnload);

      cleanupEvents = () => {
        document.removeEventListener('visibilitychange', onVis);
        window.removeEventListener('focus', onFocus);
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('pageshow', onPageShow);
        window.removeEventListener('pagehide', onUnload);
        window.removeEventListener('beforeunload', onUnload);
      };

      const ignoreOpsRuleErr = () => {
        // Supplementary ops listeners fall back cleanly to /api/app/status & /ws until updated firestore.rules are deployed
      };

      unsubs.push(
        onSnapshot(
          collection(db, 'users'),
          (snap) => {
            const map: Record<string, UserProfile> = {};
            snap.docs.forEach((d) => {
              map[d.id] = { uid: d.id, ...(d.data() as Omit<UserProfile, 'uid'>) };
            });
            setUsersMap(map);
            if (map[u.uid]) {
              activeStatusRef.current =
                (map[u.uid].activeStatusEnabled ?? map[u.uid].activeStatusVisible) !== false;
              setMeProfile(map[u.uid]);
            }
          },
          () => {}
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'follows'),
          (snap) => {
            setFollowsList(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FollowEdge, 'id'>) })));
          },
          () => {}
        )
      );

      const normalizePostDoc = (id: string, raw: Record<string, unknown>): FeedPost => {
        const legacyImgs = Array.isArray(raw.images)
          ? (raw.images as string[]).filter((s) => typeof s === 'string' && !s.startsWith('data:video/')).slice(0, 4)
          : typeof raw.imageUrl === 'string' && raw.imageUrl.startsWith('https://')
          ? [raw.imageUrl]
          : [];
        return {
          ...(raw as Omit<FeedPost, 'id'>),
          id,
          authorId: String(raw.authorId || raw.authorUid || raw.uid || ''),
          authorName: String(raw.authorName || raw.name || ''),
          caption: String(raw.caption ?? raw.text ?? raw.content ?? ''),
          images: legacyImgs,
          imageCount: legacyImgs.length,
          createdAt: raw.createdAt ?? raw.timestamp ?? 0,
        };
      };

      const mergeAndSortPosts = (primary: FeedPost[], extra: FeedPost[]): FeedPost[] => {
        const byId = new Map<string, FeedPost>();
        [...extra, ...primary].forEach((p) => {
          if (p.id) byId.set(p.id, p);
        });
        return [...byId.values()].sort(
          (a, b) => (toMillis(b.createdAt) || 0) - (toMillis(a.createdAt) || 0)
        );
      };

      let secondaryFallbackPosts: FeedPost[] = [];
      let unorderedFallbackRan = false;
      const runSafePostFallback = async (primaryDocs: FeedPost[]) => {
        let extra: FeedPost[] = [];
        if (!unorderedFallbackRan) {
          unorderedFallbackRan = true;
          try {
            const rawSnap = await getDocs(query(collection(db, 'posts'), limit(100)));
            extra = rawSnap.docs.map((d) => normalizePostDoc(d.id, d.data() as Record<string, unknown>));
          } catch {
            // keep primary
          }
          if (primaryDocs.length === 0 && extra.length === 0) {
            secondaryFallbackPosts = [];
          }
        }
        const combined = mergeAndSortPosts(primaryDocs, [...extra, ...secondaryFallbackPosts]);
        setPosts(combined);
      };

      unsubs.push(
        onSnapshot(
          query(collection(db, 'posts'), orderBy('createdAt', 'desc'), limit(80)),
          (snap) => {
            const normalized = snap.docs.map((d) => normalizePostDoc(d.id, d.data() as Record<string, unknown>));
            if (normalized.length === 0) {
              void runSafePostFallback([]);
            } else {
              setPosts(mergeAndSortPosts(normalized, secondaryFallbackPosts));
            }
          },
          () => {
            void runSafePostFallback([]);
          }
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'users', u.uid, 'inbox'),
          (snap) => {
            const map: Record<string, InboxItem> = {};
            snap.docs.forEach((d) => {
              map[d.id] = { ...(d.data() as InboxItem), id: d.id };
            });
            setInboxMap(map);
          },
          () => {}
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'publicRooms'),
          (snap) => {
            const map: Record<string, { title?: string; ownerUid?: string; updatedAt?: unknown }> = {};
            snap.docs.forEach((d) => {
              map[d.id] = d.data() as { title?: string; ownerUid?: string; updatedAt?: unknown };
            });
            setPublicRoomsMap(map);
          },
          () => {}
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'users', u.uid, 'blocked'),
          (snap) => {
            setBlockedIds(new Set(snap.docs.map((d) => d.id)));
          },
          () => {}
        )
      );

      unsubs.push(
        onSnapshot(
          doc(db, 'appConfig', 'maintenance'),
          (snap) => {
            if (snap.exists()) {
              const d = snap.data() as Partial<MaintenanceConfig>;
              if (typeof d.enabled === 'boolean') {
                setMaintenance((prev) => ({
                  enabled: Boolean(d.enabled),
                  notice: d.notice || prev.notice,
                  updatedAt: d.updatedAt || Date.now(),
                  updatedBy: d.updatedBy || prev.updatedBy,
                }));
              }
            }
          },
          ignoreOpsRuleErr
        )
      );

      unsubs.push(
        onSnapshot(
          doc(db, 'bannedUsers', u.uid),
          (snap) => {
            if (snap.exists()) {
              setBannedRecord(snap.data() as BannedUserRecord);
            }
          },
          ignoreOpsRuleErr
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'verifiedUsers'),
          (snap) => {
            setFsVerifiedUids(snap.docs.map((d) => d.id));
          },
          ignoreOpsRuleErr
        )
      );

      unsubs.push(
        onSnapshot(
          collection(db, 'hiddenPosts'),
          (snap) => {
            setFsHiddenPostIds(snap.docs.map((d) => d.id));
          },
          ignoreOpsRuleErr
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'callSchedules'), where('participantIds', 'array-contains', u.uid)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<CallScheduleRecord, 'id'>) }))
              .sort((a, b) => (toMillis(a.scheduledAt) || 0) - (toMillis(b.scheduledAt) || 0));
            setCallSchedules(list);
          },
          () => {}
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'verificationRequests'), where('uid', '==', u.uid)),
          (snap) => {
            const items = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<VerificationRequest, 'id'>) }))
              .sort((a, b) => (toMillis(b.createdAt) || 0) - (toMillis(a.createdAt) || 0));
            setMyVerificationRequest(items[0] || null);
          },
          () => {}
        )
      );

      let outCalls: Record<string, CallRecord> = {};
      let inCalls: Record<string, CallRecord> = {};
      const syncMergedCalls = () => {
        const merged = { ...inCalls, ...outCalls };
        const sorted = Object.values(merged).sort(
          (a, b) => (toMillis(b.createdAt) || b.clientCreatedAt || 0) - (toMillis(a.createdAt) || a.clientCreatedAt || 0)
        );
        setCallsList(sorted);
      };

      unsubs.push(
        onSnapshot(
          query(collection(db, 'calls'), where('callerUid', '==', u.uid)),
          (snap) => {
            outCalls = {};
            snap.docs.forEach((d) => {
              outCalls[d.id] = { ...(d.data() as Omit<CallRecord, 'id'>), id: d.id, direction: 'outgoing' };
            });
            syncMergedCalls();
          },
          () => {}
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'calls'), where('calleeUid', '==', u.uid)),
          (snap) => {
            inCalls = {};
            snap.docs.forEach((d) => {
              inCalls[d.id] = { ...(d.data() as Omit<CallRecord, 'id'>), id: d.id, direction: 'incoming' };
            });
            syncMergedCalls();

            // Detect incoming ringing call (strict mutual-follow/non-blocked gate)
            if (!activeCallRef.current) {
              const now = Date.now();
              const ringing = Object.values(inCalls).find((c) => {
                if (!['ringing', 'dialing'].includes(c.status) || !c.offer?.sdp) return false;
                const ts = toMillis(c.createdAt) || c.clientCreatedAt || now;
                return now - ts < 45000;
              });
              if (ringing) {
                const caller = usersMapRef.current[ringing.callerUid];
                const sess: ActiveCallSession = {
                  id: ringing.id,
                  chatId: ringing.chatId || [u.uid, ringing.callerUid].sort().join('__'),
                  peerUid: ringing.callerUid,
                  peerName: ringing.callerName || caller?.displayName || 'Contact',
                  peerPhoto: ringing.callerPhoto || caller?.photoURL || '',
                  direction: 'incoming',
                  status: 'ringing',
                  startedAt: Date.now(),
                  connectedAt: 0,
                  muted: false,
                  speakerOn: true,
                  audioRoute: 'default',
                  iceTransportPolicy: 'all',
                  hasTurn: false,
                  relayFallbackUsed: false,
                };
                callPeerUidRef.current = ringing.callerUid;
                offerSeqRef.current = ringing.offerSeq || 1;
                answerSeqRef.current = ringing.answerSeq || 0;
                iceRestartCountRef.current = ringing.iceRestartCount || 0;
                relayFallbackUsedRef.current = Boolean(ringing.relayFallbackAttempted);
                activeCallRef.current = sess;
                setActiveCall(sess);
                watchCallDoc(sess, ringing);
              }
            }
          },
          () => {}
        )
      );
    });

    return () => {
      unsubAuth();
      unsubs.forEach((fn) => fn());
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      reactionCoordinator.setWsRelay(null);
      if (presenceInterval) clearInterval(presenceInterval);
      if (tickInterval) clearInterval(tickInterval);
      if (cleanupEvents) cleanupEvents();
    };
  }, []);

  // Mutual-follow presence subscriptions (non-blocked)
  useEffect(() => {
    if (!user) return;
    const mutualUids = followsList
      .filter((e) => e.followerId === user.uid && e.status === 'accepted')
      .filter((e) =>
        followsList.some((r) => r.followerId === e.followeeId && r.followeeId === user.uid && r.status === 'accepted')
      )
      .map((e) => e.followeeId)
      .filter((uid) => !blockedIds.has(uid));

    const mutualSet = new Set(mutualUids);
    setPresenceMap((prev) => {
      const cleaned: Record<string, PresenceRecord> = {};
      Object.entries(prev).forEach(([k, v]) => {
        if (mutualSet.has(k)) cleaned[k] = v;
      });
      return cleaned;
    });

    // Ensure reciprocal friend link docs exist for mutual accepted follows so presence rules stay synced
    const missingSync = mutualUids.filter((uid) => !syncedFriendsRef.current.has(uid));
    if (missingSync.length > 0) {
      missingSync.forEach((uid) => syncedFriendsRef.current.add(uid));
      const batch = writeBatch(db);
      missingSync.forEach((uid) => {
        batch.set(doc(db, 'users', user.uid, 'friends', uid), { linkedAt: Date.now() }, { merge: true });
        batch.set(doc(db, 'users', uid, 'friends', user.uid), { linkedAt: Date.now() }, { merge: true });
      });
      batch
        .commit()
        .then(() => setPresenceReconnectGen((g) => g + 1))
        .catch(() => {
          missingSync.forEach((uid) => syncedFriendsRef.current.delete(uid));
        });
    }

    const unsubs = mutualUids.map((uid) =>
      onSnapshot(
        doc(db, 'presence', uid),
        (snap) => {
          const incoming: PresenceRecord = snap.exists()
            ? (snap.data() as PresenceRecord)
            : { online: false, offlineAt: 0, lastSeenAt: 0, updatedAt: 0 };
          setPresenceMap((prev) => {
            if (!shouldAcceptPresenceUpdate(prev[uid], incoming)) return prev;
            return {
              ...prev,
              [uid]: incoming,
            };
          });
        },
        () => {
          setPresenceMap((prev) => {
            if (!prev[uid]) return prev;
            const next = { ...prev };
            delete next[uid];
            return next;
          });
        }
      )
    );
    return () => unsubs.forEach((fn) => fn());
  }, [user?.uid, followsList, blockedIds, presenceReconnectGen]);

  // Automatic Message Request -> Primary Inbox migration when mutual accepted follow is active
  useEffect(() => {
    if (!user) return;
    const toMigrate = followsList
      .filter((e) => e.followerId === user.uid && e.status === 'accepted')
      .filter((e) =>
        followsList.some((r) => r.followerId === e.followeeId && r.followeeId === user.uid && r.status === 'accepted')
      )
      .map((e) => e.followeeId)
      .filter((uid) => !blockedIds.has(uid))
      .filter((uid) => {
        const cid = [user.uid, uid].sort().join('__');
        const row = inboxMap[cid];
        return Boolean(row && (row.messageRequest || row.revokedByUnfollow));
      });
    if (toMigrate.length === 0) return;
    const batch = writeBatch(db);
    toMigrate.forEach((uid) => {
      const cid = [user.uid, uid].sort().join('__');
      const members = [user.uid, uid].sort();
      const peer = usersMap[uid];
      const now = Date.now();
      batch.set(
        doc(db, 'chats', cid),
        { type: 'dm', participantIds: members, updatedAt: now },
        { merge: true }
      );
      batch.set(
        doc(db, 'users', user.uid, 'inbox', cid),
        {
          type: 'dm',
          title: peer?.displayName || 'PulseChat User',
          photoURL: peer?.photoURL || '',
          participantIds: members,
          messageRequest: false,
          revokedByUnfollow: false,
          updatedAt: now,
        },
        { merge: true }
      );
      batch.set(
        doc(db, 'users', uid, 'inbox', cid),
        {
          type: 'dm',
          title: meProfile.displayName || 'PulseChat User',
          photoURL: meProfile.photoURL || '',
          participantIds: members,
          messageRequest: false,
          revokedByUnfollow: false,
          updatedAt: now,
        },
        { merge: true }
      );
    });
    batch.commit().catch(() => {});
  }, [user?.uid, followsList, blockedIds, inboxMap, usersMap, meProfile.displayName, meProfile.photoURL]);

  // Call elapsed ticker & audio focus suppression for micro-feedback
  useEffect(() => {
    setCallAudioFocus(Boolean(activeCall));
    if (!activeCall) {
      setCallElapsedSec(0);
      return;
    }
    const id = window.setInterval(() => {
      const base = activeCall.status === 'connected' ? activeCall.connectedAt : activeCall.startedAt;
      setCallElapsedSec(Math.floor((Date.now() - base) / 1000));
    }, 500);
    return () => {
      clearInterval(id);
      setCallAudioFocus(false);
    };
  }, [activeCall]);

  // Prune optimistic posts once confirmed by Firestore snapshot
  useEffect(() => {
    if (optimisticPosts.length === 0) return;
    const serverIds = new Set(posts.map((p) => p.id));
    setOptimisticPosts((prev) => {
      const filtered = prev.filter((p) => !serverIds.has(p.id));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [posts, optimisticPosts.length]);

  const mergedPosts = useMemo(() => {
    if (optimisticPosts.length === 0) return posts;
    const serverIds = new Set(posts.map((p) => p.id));
    const pending = optimisticPosts.filter((p) => !serverIds.has(p.id));
    return [...pending, ...posts];
  }, [optimisticPosts, posts]);

  const mutualUids = useMemo(() => {
    if (!user) return [];
    return followsList
      .filter((e) => e.followerId === user.uid && e.status === 'accepted')
      .filter((e) =>
        followsList.some(
          (r) => r.followerId === e.followeeId && r.followeeId === user.uid && r.status === 'accepted'
        )
      )
      .map((e) => e.followeeId)
      .filter((uid) => !blockedIds.has(uid));
  }, [followsList, user?.uid, blockedIds]);

  const handleOptimisticCreate = (tempPost: FeedPost) => {
    setOptimisticPosts((prev) => [tempPost, ...prev]);
  };

  const handleReconcilePost = (tempId: string, realPost: FeedPost | null) => {
    setOptimisticPosts((prev) => {
      if (!realPost) return prev.filter((p) => p.id !== tempId);
      return prev.map((p) => (p.id === tempId ? realPost : p));
    });
  };

  // Helpers
  const isMutualFollow = (uid: string) =>
    Boolean(
      user &&
        followsList.some((e) => e.followerId === user.uid && e.followeeId === uid && e.status === 'accepted') &&
        followsList.some((e) => e.followerId === uid && e.followeeId === user.uid && e.status === 'accepted')
    );

  const isFollowing = (uid: string) =>
    Boolean(user && followsList.some((e) => e.followerId === user.uid && e.followeeId === uid && e.status === 'accepted'));

  const isBlocked = (uid: string) => blockedIds.has(uid);

  const canSeePresence = (uid: string) => {
    if (!user || !uid || uid === user.uid) return false;
    if ((meProfile.activeStatusEnabled ?? meProfile.activeStatusVisible) === false) return false;
    const peer = usersMap[uid];
    if ((peer?.activeStatusEnabled ?? peer?.activeStatusVisible) === false) return false;
    if (isBlocked(uid)) return false;
    return isMutualFollow(uid);
  };

  const getEffectivePresence = (uid: string): PresenceRecord | undefined => {
    const p = presenceMap[uid];
    const fallbackLastSeen = toMillis(usersMap[uid]?.lastSeenAt);
    if (!p) {
      return fallbackLastSeen ? { online: false, lastSeenAt: fallbackLastSeen } : undefined;
    }
    if (p.activeStatusVisible === false) return p;
    if (!toMillis(p.lastSeenAt) && !toMillis(p.offlineAt) && fallbackLastSeen) {
      return { ...p, lastSeenAt: fallbackLastSeen };
    }
    return p;
  };

  const isOnline = (uid: string) => isPresenceOnline(getEffectivePresence(uid), canSeePresence(uid), nowTick);

  const getPresenceText = (uid: string) =>
    formatPresenceSubtitle(getEffectivePresence(uid), canSeePresence(uid), nowTick);

  const toggleBookmark = (postId: string) => {
    setBookmarks((prev) => {
      const next = prev.includes(postId) ? prev.filter((id) => id !== postId) : [...prev, postId];
      LS.set('pc_bookmarks', next);
      showToast(next.includes(postId) ? 'Saved to Bookmarks.' : 'Removed from Bookmarks.');
      return next;
    });
  };

  const emitTelemetryEvent = async (payload: {
    type: 'message_sent' | 'request_opened' | 'call_started';
    chatId?: string;
    isPublic?: boolean;
    isRequest?: boolean;
  }) => {
    if (!user) return;
    try {
      const token = await user.getIdToken();
      await fetch('/api/telemetry/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          ...payload,
          isE2ee: false,
          ...(payload.chatId
            ? {
                pairHash: Array.from(payload.chatId).reduce((a, c) => (a * 33 + c.charCodeAt(0)) >>> 0, 5381).toString(16).padStart(12, '0'),
              }
            : {}),
        }),
      });
    } catch {
      // Telemetry non-blocking
    }
  };

  const submitAbuseReport = async (params: {
    targetType: 'post' | 'message';
    targetId: string;
    chatId?: string;
    targetUid?: string;
    metadataSummary?: string;
  }) => {
    if (!user) return;
    const reason = window.prompt('Describe why you are reporting this content (min 3 chars):');
    if (!reason || reason.trim().length < 3) return;
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          ...params,
          reason: reason.trim(),
          isE2ee: false,
        }),
      }).catch(() => null);
      const ct = (res?.headers.get('content-type') || '').toLowerCase();
      if (res && res.ok && ct.includes('application/json')) {
        showToast('Report submitted for review.');
        return;
      }
      if (res && ct.includes('application/json') && !res.ok) {
        throw new Error('Could not submit report');
      }
      await addDoc(collection(db, 'reports'), {
        targetType: params.targetType,
        targetId: params.targetId,
        ...(params.chatId ? { chatId: params.chatId } : {}),
        ...(params.targetUid ? { targetUid: params.targetUid } : {}),
        reporterUid: user.uid,
        reason: reason.trim().slice(0, 300),
        isE2ee: false,
        status: 'open',
        createdAt: Date.now(),
        metadataSummary: (params.metadataSummary || '').slice(0, 160),
      });
      showToast('Report submitted for review.');
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  // Follow graph mutations
  const followUser = async (targetUid: string) => {
    if (!user || targetUid === user.uid) return;
    const fid = `${user.uid}__${targetUid}`;
    try {
      await setDoc(doc(db, 'follows', fid), {
        followerId: user.uid,
        followeeId: targetUid,
        status: 'pending',
        createdAt: Date.now(),
        acceptedAt: null,
      });
      showToast('Follow request sent!');
    } catch (err) {
      showToast(mapFirestoreError(err, 'follow'));
    }
  };

  const acceptFollow = async (followerUid: string, followBack: boolean) => {
    if (!user) return;
    const fid = `${followerUid}__${user.uid}`;
    const outFid = `${user.uid}__${followerUid}`;
    const now = Date.now();
    try {
      await updateDoc(doc(db, 'follows', fid), { status: 'accepted', acceptedAt: now });
      const existingOut = followsList.find((e) => e.id === outFid);
      let isNowMutual = existingOut?.status === 'accepted';
      if (followBack && !isNowMutual) {
        try {
          if (existingOut) {
            await updateDoc(doc(db, 'follows', outFid), {
              status: 'accepted',
              acceptedAt: now,
            });
          } else {
            await setDoc(doc(db, 'follows', outFid), {
              followerId: user.uid,
              followeeId: followerUid,
              status: 'accepted',
              createdAt: now,
              acceptedAt: now,
            });
          }
          isNowMutual = true;
        } catch {
          // Fallback to pending if older rules without mutual follow-back accept are still live
          if (!existingOut) {
            await setDoc(doc(db, 'follows', outFid), {
              followerId: user.uid,
              followeeId: followerUid,
              status: 'pending',
              createdAt: now,
              acceptedAt: null,
            }).catch(() => {});
          }
        }
      }
      if (isNowMutual) {
        const cid = [user.uid, followerUid].sort().join('__');
        const members = [user.uid, followerUid].sort();
        const peer = usersMap[followerUid];
        const batch = writeBatch(db);
        batch.set(doc(db, 'users', user.uid, 'friends', followerUid), { linkedAt: now }, { merge: true });
        batch.set(doc(db, 'users', followerUid, 'friends', user.uid), { linkedAt: now }, { merge: true });
        batch.set(
          doc(db, 'chats', cid),
          { type: 'dm', participantIds: members, updatedAt: now },
          { merge: true }
        );
        batch.set(
          doc(db, 'users', user.uid, 'inbox', cid),
          {
            type: 'dm',
            title: peer?.displayName || 'PulseChat User',
            photoURL: peer?.photoURL || '',
            participantIds: members,
            messageRequest: false,
            revokedByUnfollow: false,
            updatedAt: now,
          },
          { merge: true }
        );
        batch.set(
          doc(db, 'users', followerUid, 'inbox', cid),
          {
            type: 'dm',
            title: meProfile.displayName || 'PulseChat User',
            photoURL: meProfile.photoURL || '',
            participantIds: members,
            messageRequest: false,
            revokedByUnfollow: false,
            updatedAt: now,
          },
          { merge: true }
        );
        await batch.commit().catch(() => {});
        syncedFriendsRef.current.add(followerUid);
        setPresenceReconnectGen((g) => g + 1);
      }
      showToast(
        isNowMutual
          ? 'Mutual follow! Added to Inbox.'
          : followBack
          ? 'Accepted & followed back!'
          : 'Follow request accepted!'
      );
    } catch (err) {
      showToast(mapFirestoreError(err, 'acceptFollow'));
    }
  };

  const cancelOrDeclineFollow = async (followerUid: string, followeeUid: string) => {
    try {
      await deleteDoc(doc(db, 'follows', `${followerUid}__${followeeUid}`));
      showToast('Request removed.');
    } catch (err) {
      showToast(mapFirestoreError(err, 'removeFollow'));
    }
  };

  const unfollowUser = async (targetUid: string) => {
    if (!user) return;
    try {
      const batch = writeBatch(db);
      batch.delete(doc(db, 'follows', `${user.uid}__${targetUid}`));
      batch.delete(doc(db, 'users', user.uid, 'friends', targetUid));
      batch.delete(doc(db, 'users', targetUid, 'friends', user.uid));
      await batch.commit();
      showToast('Unfollowed.');
    } catch (err) {
      showToast(mapFirestoreError(err, 'unfollow'));
    }
  };

  const openOrCreateDm = async (peerUid: string) => {
    if (!user || peerUid === user.uid) return;
    if (isBlocked(peerUid)) {
      showToast('Unblock this user before messaging.');
      return;
    }
    const cid = [user.uid, peerUid].sort().join('__');
    const members = [user.uid, peerUid].sort();
    const peer = usersMap[peerUid] || { uid: peerUid, displayName: 'PulseChat User', photoURL: '' };
    try {
      const snap = await getDoc(doc(db, 'chats', cid)).catch(() => null);
      if (!snap || !snap.exists()) {
        await setDoc(
          doc(db, 'chats', cid),
          { type: 'dm', participantIds: members, title: peer.displayName, createdAt: serverTimestamp(), updatedAt: Date.now() },
          { merge: true }
        );
      }
      await setDoc(
        doc(db, 'users', user.uid, 'inbox', cid),
        {
          type: 'dm',
          title: peer.displayName,
          participantIds: members,
          messageRequest: !isMutualFollow(peerUid),
          updatedAt: Date.now(),
          unreadCount: 0,
        },
        { merge: true }
      ).catch(() => {});
    } catch (err) {
      showToast(mapFirestoreError(err, 'openDm'));
    }
    setActiveChat({
      id: cid,
      type: 'dm',
      title: peer.displayName,
      photoURL: peer.photoURL,
      participantIds: members,
      peerUid,
      isPublic: false,
    });
    setProfileModalUid(null);
    navigateTab('messages');
  };

  // ---- WebRTC Audio Calling Engine (Dynamic TURN, ICE Buffer, Glare Guards, Timeouts & Diagnostics) ----
  const clearCallTimers = () => {
    if (missTimerRef.current) {
      clearTimeout(missTimerRef.current);
      missTimerRef.current = null;
    }
    if (iceCheckTimerRef.current) {
      clearTimeout(iceCheckTimerRef.current);
      iceCheckTimerRef.current = null;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (statsTimerRef.current) {
      clearInterval(statsTimerRef.current);
      statsTimerRef.current = null;
    }
  };

  const pushCallDiagnostic = async (
    sess: ActiveCallSession,
    phase: CallDiagnosticRecord['phase'],
    disconnectReason?: string
  ) => {
    const pc = pcRef.current;
    const stats = await extractCandidatePairStats(pc);
    const rec: Omit<CallDiagnosticRecord, 'id' | 'timestamp'> = {
      callHash: hashCallId(sess.id),
      direction: sess.direction,
      phase,
      iceConnectionState: pc?.iceConnectionState || sess.iceConnectionState || 'closed',
      connectionState: pc?.connectionState || 'closed',
      candidatePairType: stats.candidatePairType !== 'unknown' ? stats.candidatePairType : (sess.candidatePairType as CallDiagnosticRecord['candidatePairType']) || 'unknown',
      iceTransportPolicy: iceConfigRef.current?.iceTransportPolicy || sess.iceTransportPolicy || 'all',
      hasTurn: Boolean(iceConfigRef.current?.hasTurn ?? sess.hasTurn),
      relayFallbackUsed: relayFallbackUsedRef.current,
      queuedCandidatesFlushed: iceBufferRef.current.flushedCount,
      iceRestartCount: iceRestartCountRef.current,
      rttMs: stats.rttMs,
      disconnectReason,
      durationMs: sess.connectedAt ? Math.max(0, Date.now() - sess.connectedAt) : Math.max(0, Date.now() - sess.startedAt),
    };
    const localRec: CallDiagnosticRecord = {
      id: `lcd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      ...rec,
    };
    setLocalCallDiagnostics((prev) => {
      const idx = prev.findIndex((d) => d.callHash === rec.callHash && d.direction === rec.direction);
      const next = [...prev];
      if (idx >= 0) next[idx] = localRec;
      else next.unshift(localRec);
      return next.slice(0, 30);
    });
    if (auth.currentUser) {
      reportCallDiagnostic(auth.currentUser, rec).catch(() => {});
    }
    return stats;
  };

  const updateActiveSession = (patch: Partial<ActiveCallSession>) => {
    if (!activeCallRef.current) return;
    const next: ActiveCallSession = { ...activeCallRef.current, ...patch };
    activeCallRef.current = next;
    setActiveCall(next);
  };

  const releaseMediaAndListeners = () => {
    clearCallTimers();
    if (callUnsubRef.current) {
      callUnsubRef.current();
      callUnsubRef.current = null;
    }
    if (iceUnsubRef.current) {
      iceUnsubRef.current();
      iceUnsubRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.onicecandidate = null;
      pcRef.current.ontrack = null;
      pcRef.current.oniceconnectionstatechange = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    negotiatingRef.current = false;
  };

  const markCallFailed = (reason: string, updateRemote = true) => {
    const prev = activeCallRef.current;
    if (!prev || prev.status === 'failed') return;
    pushCallDiagnostic(prev, 'failed', reason).catch(() => {});
    releaseMediaAndListeners();
    const failedSess: ActiveCallSession = {
      ...prev,
      status: 'failed',
      failureReason: reason,
    };
    activeCallRef.current = failedSess;
    setActiveCall(failedSess);
    if (updateRemote && user) {
      updateDoc(doc(db, 'calls', prev.id), {
        status: 'failed',
        disconnectReason: reason.slice(0, 140),
        endedAt: serverTimestamp(),
      }).catch(() => {});
    }
  };

  const cleanupCall = (updateRemote: boolean, finalStatus?: CallRecord['status'], reason?: string) => {
    const prev = activeCallRef.current;
    if (prev && prev.status !== 'failed') {
      const diagPhase =
        finalStatus === 'declined'
          ? 'declined'
          : finalStatus === 'missed'
          ? 'missed'
          : finalStatus === 'failed'
          ? 'failed'
          : 'ended';
      pushCallDiagnostic(prev, diagPhase, reason).catch(() => {});
    }
    activeCallRef.current = null;
    callPeerUidRef.current = null;
    setActiveCall(null);
    releaseMediaAndListeners();
    iceBufferRef.current.reset();
    iceConfigRef.current = null;
    offerSeqRef.current = 0;
    answerSeqRef.current = 0;
    iceRestartCountRef.current = 0;
    relayFallbackUsedRef.current = false;
    if (updateRemote && prev && user && prev.status !== 'failed') {
      updateDoc(doc(db, 'calls', prev.id), {
        status: finalStatus || (prev.connectedAt ? 'ended' : 'missed'),
        ...(reason ? { disconnectReason: reason.slice(0, 140) } : {}),
        endedAt: serverTimestamp(),
      }).catch(() => {});
    }
  };

  const subscribeRemoteCandidates = (callId: string, subCol: 'callerCandidates' | 'calleeCandidates') => {
    if (iceUnsubRef.current) {
      iceUnsubRef.current();
      iceUnsubRef.current = null;
    }
    iceUnsubRef.current = onSnapshot(
      collection(db, 'calls', callId, subCol),
      (snap) => {
        snap.docChanges().forEach((ch) => {
          if (ch.type === 'added') {
            iceBufferRef.current.addOrQueue(pcRef.current, ch.doc.data() as RTCIceCandidateInit).catch(() => {});
          }
        });
      },
      () => {}
    );
  };

  const startStatsPolling = (sess: ActiveCallSession) => {
    if (statsTimerRef.current) clearInterval(statsTimerRef.current);
    statsTimerRef.current = window.setInterval(async () => {
      const cur = activeCallRef.current;
      const pc = pcRef.current;
      if (!cur || !pc || cur.id !== sess.id) return;
      if (cur.status !== 'connected' && cur.status !== 'reconnecting') return;
      const st = await extractCandidatePairStats(pc);
      updateActiveSession({
        iceConnectionState: pc.iceConnectionState,
        candidatePairType: st.candidatePairType,
        rttMs: st.rttMs,
      });
    }, 3000);
  };

  const triggerIceRestart = async (forceRelay: boolean, reason: string) => {
    const cur = activeCallRef.current;
    const pc = pcRef.current;
    if (!cur || !pc || !user || negotiatingRef.current) return;
    if (iceRestartCountRef.current >= 2) {
      markCallFailed(
        iceConfigRef.current?.hasTurn
          ? 'Cross-network connection timed out after relay retry.'
          : 'Direct peer route blocked across networks (TURN relay not configured).'
      );
      return;
    }

    negotiatingRef.current = true;
    iceRestartCountRef.current += 1;
    try {
      if (forceRelay && iceConfigRef.current?.hasTurn) {
        const freshTurn = await fetchDynamicIceConfig(user, 'relay');
        iceConfigRef.current = freshTurn;
        relayFallbackUsedRef.current = true;
        if (typeof pc.setConfiguration === 'function') {
          pc.setConfiguration({
            iceServers: freshTurn.iceServers,
            iceTransportPolicy: freshTurn.iceTransportPolicy,
            iceCandidatePoolSize: 4,
          });
        }
      }
      updateActiveSession({
        status: cur.connectedAt ? 'reconnecting' : 'ice_checking',
        iceTransportPolicy: iceConfigRef.current?.iceTransportPolicy || 'all',
        relayFallbackUsed: relayFallbackUsedRef.current,
      });
      const offer = await pc.createOffer({ iceRestart: true });
      await pc.setLocalDescription(offer);
      offerSeqRef.current += 1;
      await updateDoc(doc(db, 'calls', cur.id), {
        status: cur.connectedAt ? 'reconnecting' : 'ice_checking',
        offer: { type: offer.type, sdp: offer.sdp },
        offerSeq: offerSeqRef.current,
        iceRestartCount: iceRestartCountRef.current,
        relayFallbackAttempted: relayFallbackUsedRef.current,
        disconnectReason: reason.slice(0, 140),
      });
      pushCallDiagnostic(cur, cur.connectedAt ? 'reconnecting' : 'ice_checking', reason).catch(() => {});

      if (iceCheckTimerRef.current) clearTimeout(iceCheckTimerRef.current);
      iceCheckTimerRef.current = window.setTimeout(() => {
        if (activeCallRef.current?.id === cur.id && activeCallRef.current.status !== 'connected') {
          markCallFailed(
            iceConfigRef.current?.hasTurn
              ? 'Relay connection timed out on strict NAT/firewall.'
              : 'Different networks require a TURN relay server to connect.'
          );
        }
      }, CALL_RELAY_RETRY_TIMEOUT_MS);
    } catch {
      markCallFailed('Could not restart audio connection.');
    } finally {
      negotiatingRef.current = false;
    }
  };

  const scheduleIceCheckTimeout = (sessId: string) => {
    if (iceCheckTimerRef.current) clearTimeout(iceCheckTimerRef.current);
    iceCheckTimerRef.current = window.setTimeout(() => {
      const cur = activeCallRef.current;
      if (!cur || cur.id !== sessId || cur.status === 'connected' || cur.status === 'failed') return;
      if (cur.direction === 'outgoing') {
        if (iceConfigRef.current?.hasTurn && !relayFallbackUsedRef.current) {
          showToast('Switching call to TURN relay...');
          triggerIceRestart(true, 'Direct ICE checking timed out; retrying via relay');
        } else if (iceRestartCountRef.current < 1) {
          triggerIceRestart(false, 'ICE checking stalled; restarting ICE');
        } else {
          markCallFailed(
            iceConfigRef.current?.hasTurn
              ? 'Cross-network audio negotiation timed out.'
              : 'No relay route available across different networks/NAT.'
          );
        }
      } else {
        // Callee waits briefly for caller's relay restart before surfacing failure
        if (iceCheckTimerRef.current) clearTimeout(iceCheckTimerRef.current);
        iceCheckTimerRef.current = window.setTimeout(() => {
          if (activeCallRef.current?.id === sessId && activeCallRef.current.status !== 'connected') {
            markCallFailed('Cross-network audio negotiation timed out.');
          }
        }, CALL_RELAY_RETRY_TIMEOUT_MS);
      }
    }, CALL_ICE_CHECKING_TIMEOUT_MS);
  };

  const attachPeerHandlers = (pc: RTCPeerConnection, sess: ActiveCallSession, localCandidateSubCol: 'callerCandidates' | 'calleeCandidates') => {
    pc.ontrack = (ev) => {
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = ev.streams[0] || new MediaStream([ev.track]);
        applyAudioOutputRoute(remoteAudioRef.current, activeCallRef.current?.speakerOn !== false)
          .then((route) => updateActiveSession({ audioRoute: route }))
          .catch(() => {});
        remoteAudioRef.current.play().catch(() => {});
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && activeCallRef.current?.id === sess.id) {
        addDoc(collection(db, 'calls', sess.id, localCandidateSubCol), {
          candidate: ev.candidate.candidate,
          sdpMid: ev.candidate.sdpMid ?? null,
          sdpMLineIndex: ev.candidate.sdpMLineIndex ?? null,
        }).catch(() => {});
      }
    };

    const handleStateTransition = async () => {
      const cur = activeCallRef.current;
      if (!cur || cur.id !== sess.id || cur.status === 'failed') return;
      const iceSt = pc.iceConnectionState;
      const connSt = pc.connectionState;
      updateActiveSession({ iceConnectionState: iceSt });

      if (iceSt === 'connected' || iceSt === 'completed' || connSt === 'connected') {
        if (iceCheckTimerRef.current) {
          clearTimeout(iceCheckTimerRef.current);
          iceCheckTimerRef.current = null;
        }
        if (reconnectTimerRef.current) {
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        const connectedAt = cur.connectedAt || Date.now();
        const stats = await extractCandidatePairStats(pc);
        updateActiveSession({
          status: 'connected',
          connectedAt,
          candidatePairType: stats.candidatePairType,
          rttMs: stats.rttMs,
          iceConnectionState: iceSt,
        });
        updateDoc(doc(db, 'calls', cur.id), {
          status: 'connected',
          candidatePairType: stats.candidatePairType,
        }).catch(() => {});
        pushCallDiagnostic({ ...cur, connectedAt, candidatePairType: stats.candidatePairType }, 'connected').catch(() => {});
        startStatsPolling(cur);
        return;
      }

      if (iceSt === 'checking') {
        if (!cur.connectedAt) {
          updateActiveSession({ status: 'ice_checking', iceConnectionState: iceSt });
          scheduleIceCheckTimeout(sess.id);
        }
        return;
      }

      if (iceSt === 'disconnected' || connSt === 'disconnected') {
        updateActiveSession({ status: 'reconnecting', iceConnectionState: iceSt });
        pushCallDiagnostic(cur, 'reconnecting', `ICE ${iceSt}`).catch(() => {});
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = window.setTimeout(() => {
          const latest = activeCallRef.current;
          if (!latest || latest.id !== sess.id || latest.status === 'connected' || latest.status === 'failed') return;
          if (latest.direction === 'outgoing') {
            triggerIceRestart(Boolean(iceConfigRef.current?.hasTurn), 'Connection dropped; attempting ICE restart');
          } else {
            markCallFailed('Audio connection lost across networks.');
          }
        }, CALL_RECONNECT_GRACE_MS);
        return;
      }

      if (iceSt === 'failed' || connSt === 'failed') {
        if (cur.direction === 'outgoing' && iceRestartCountRef.current < 2) {
          triggerIceRestart(
            Boolean(iceConfigRef.current?.hasTurn && !relayFallbackUsedRef.current),
            `ICE state ${iceSt}; retrying route`
          );
        } else {
          markCallFailed(
            iceConfigRef.current?.hasTurn
              ? 'TURN relay connection failed.'
              : 'Direct peer connection failed across NAT/firewall (no TURN configured).'
          );
        }
      }
    };

    pc.oniceconnectionstatechange = () => {
      handleStateTransition().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      handleStateTransition().catch(() => {});
    };
  };

  const watchCallDoc = (sess: ActiveCallSession, initialData?: CallRecord) => {
    if (callUnsubRef.current) callUnsubRef.current();
    if (initialData?.offerSeq) offerSeqRef.current = Math.max(offerSeqRef.current, initialData.offerSeq);

    callUnsubRef.current = onSnapshot(
      doc(db, 'calls', sess.id),
      async (snap) => {
        const cur = activeCallRef.current;
        if (!cur || cur.id !== sess.id) return;
        if (!snap.exists()) {
          cleanupCall(false);
          return;
        }
        const data = snap.data() as CallRecord;
        const pc = pcRef.current;

        if (['declined', 'missed', 'ended', 'failed'].includes(data.status)) {
          if (data.status === 'failed') {
            markCallFailed(data.disconnectReason || 'Peer connection failed.', false);
          } else {
            cleanupCall(false);
            showToast(
              data.status === 'declined'
                ? 'Busy.'
                : data.status === 'missed'
                ? "Didn't pick up."
                : 'Call ended.'
            );
          }
          return;
        }

        // Glare-safe handling for incoming answer (caller)
        if (sess.direction === 'outgoing' && data.answer?.sdp && pc) {
          const incomingAnsSeq = data.answerSeq || 1;
          if (incomingAnsSeq > answerSeqRef.current && !negotiatingRef.current) {
            if (pc.signalingState === 'have-local-offer') {
              negotiatingRef.current = true;
              answerSeqRef.current = incomingAnsSeq;
              try {
                if (missTimerRef.current) {
                  clearTimeout(missTimerRef.current);
                  missTimerRef.current = null;
                }
                updateActiveSession({ status: 'ice_checking' });
                await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
                await iceBufferRef.current.flush(pc);
                scheduleIceCheckTimeout(sess.id);
              } catch {
                markCallFailed('Signaling answer rejected.');
              } finally {
                negotiatingRef.current = false;
              }
            }
          }
        }

        // Handle ICE restart offer from caller on callee side (sequence-guarded)
        if (sess.direction === 'incoming' && data.offer?.sdp && pc && cur.status !== 'ringing') {
          const incomingOfferSeq = data.offerSeq || 1;
          if (incomingOfferSeq > offerSeqRef.current && !negotiatingRef.current) {
            const isPolite = true; // Callee yields on glare during caller-initiated ICE restarts
            const readyForOffer = pc.signalingState === 'stable' || isPolite;
            if (readyForOffer) {
              negotiatingRef.current = true;
              offerSeqRef.current = incomingOfferSeq;
              relayFallbackUsedRef.current = Boolean(data.relayFallbackAttempted);
              try {
                if (data.relayFallbackAttempted && user && iceConfigRef.current?.hasTurn) {
                  const relayCfg = await fetchDynamicIceConfig(user, 'relay');
                  iceConfigRef.current = relayCfg;
                  if (typeof pc.setConfiguration === 'function') {
                    pc.setConfiguration({
                      iceServers: relayCfg.iceServers,
                      iceTransportPolicy: relayCfg.iceTransportPolicy,
                      iceCandidatePoolSize: 4,
                    });
                  }
                }
                updateActiveSession({
                  status: cur.connectedAt ? 'reconnecting' : 'ice_checking',
                  relayFallbackUsed: relayFallbackUsedRef.current,
                  iceTransportPolicy: iceConfigRef.current?.iceTransportPolicy || 'all',
                });
                await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
                await iceBufferRef.current.flush(pc);
                const answer = await pc.createAnswer();
                await pc.setLocalDescription(answer);
                answerSeqRef.current += 1;
                await updateDoc(doc(db, 'calls', sess.id), {
                  answer: { type: answer.type, sdp: answer.sdp },
                  answerSeq: answerSeqRef.current,
                });
                scheduleIceCheckTimeout(sess.id);
              } catch {
                markCallFailed('Could not complete audio renegotiation.');
              } finally {
                negotiatingRef.current = false;
              }
            }
          }
        }
      },
      () => {}
    );
  };

  // Enforce live mutual-follow & block gate revocation during an active call
  useEffect(() => {
    const cur = activeCallRef.current;
    if (!cur || cur.status === 'failed' || !user) return;
    if (blockedIds.has(cur.peerUid) || !isMutualFollow(cur.peerUid)) {
      cleanupCall(true, 'ended', 'Call ended: mutual follow or block status changed');
      showToast('Call ended because follow or block permissions changed.');
    }
  }, [followsList, blockedIds, user?.uid]);

  // Re-bind Bluetooth/output routing on devicechange & signaling listeners on network reconnect
  useEffect(() => {
    const onDeviceChange = () => {
      if (activeCallRef.current && remoteAudioRef.current) {
        applyAudioOutputRoute(remoteAudioRef.current, activeCallRef.current.speakerOn)
          .then((route) => updateActiveSession({ audioRoute: route }))
          .catch(() => {});
      }
    };
    const onNetOnline = () => {
      const cur = activeCallRef.current;
      if (!cur || cur.status === 'failed') return;
      const remoteSub = cur.direction === 'outgoing' ? 'calleeCandidates' : 'callerCandidates';
      subscribeRemoteCandidates(cur.id, remoteSub);
      watchCallDoc(cur);
      if (cur.direction === 'outgoing' && cur.connectedAt && pcRef.current?.iceConnectionState !== 'connected') {
        triggerIceRestart(Boolean(iceConfigRef.current?.hasTurn), 'Network reconnected; restarting ICE');
      }
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);
    window.addEventListener('online', onNetOnline);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      window.removeEventListener('online', onNetOnline);
    };
  }, [user?.uid]);

  const startCall = async (
    peerUid: string,
    explicitChatId?: string,
    preferredPolicy: 'all' | 'relay' = 'all',
    callType: 'audio' | 'video' = 'audio'
  ) => {
    if (!user) return;
    if (isBlocked(peerUid)) {
      showToast('Cannot call a blocked user.');
      return;
    }
    if (!isMutualFollow(peerUid)) {
      showToast('Audio calls unlock after mutual accepted follow.');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
      showToast('WebRTC audio calling is unavailable in this browser.');
      return;
    }
    if (callType === 'video') {
      showToast('Starting encrypted voice call (video mode coming soon).');
    }

    if (activeCallRef.current) {
      cleanupCall(false);
    }

    const peer = usersMapRef.current[peerUid] || { uid: peerUid, displayName: 'Contact', photoURL: '' };
    const chatId = explicitChatId || [user.uid, peerUid].sort().join('__');
    const callRef = doc(collection(db, 'calls'));
    iceBufferRef.current.reset();
    offerSeqRef.current = 1;
    answerSeqRef.current = 0;
    iceRestartCountRef.current = 0;
    relayFallbackUsedRef.current = preferredPolicy === 'relay';
    callPeerUidRef.current = peerUid;

    const dialingSess: ActiveCallSession = {
      id: callRef.id,
      chatId,
      peerUid,
      peerName: peer.displayName,
      peerPhoto: peer.photoURL || '',
      direction: 'outgoing',
      status: 'dialing',
      startedAt: Date.now(),
      connectedAt: 0,
      muted: false,
      speakerOn: true,
      audioRoute: 'default',
      iceTransportPolicy: preferredPolicy,
      hasTurn: false,
      relayFallbackUsed: preferredPolicy === 'relay',
    };
    activeCallRef.current = dialingSess;
    setActiveCall(dialingSess);

    try {
      const [stream, iceCfg] = await Promise.all([
        getCallAudioStream(),
        fetchDynamicIceConfig(user, preferredPolicy),
      ]);
      if (!activeCallRef.current || activeCallRef.current.id !== callRef.id) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      localStreamRef.current = stream;
      iceConfigRef.current = iceCfg;
      updateActiveSession({
        hasTurn: iceCfg.hasTurn,
        iceTransportPolicy: iceCfg.iceTransportPolicy,
        relayFallbackUsed: iceCfg.iceTransportPolicy === 'relay',
      });

      const pc = new RTCPeerConnection({
        iceServers: iceCfg.iceServers,
        iceTransportPolicy: iceCfg.iceTransportPolicy,
        iceCandidatePoolSize: 4,
      });
      pcRef.current = pc;
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      attachPeerHandlers(pc, dialingSess, 'callerCandidates');

      // Subscribe early so callee candidates arriving before answer SDP are buffered safely
      subscribeRemoteCandidates(callRef.id, 'calleeCandidates');

      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      await setDoc(callRef, {
        callerUid: user.uid,
        calleeUid: peerUid,
        callerName: meProfile.displayName || 'User',
        calleeName: peer.displayName,
        chatId,
        callType,
        status: 'ringing',
        offer: { type: offer.type, sdp: offer.sdp },
        offerSeq: 1,
        answerSeq: 0,
        iceRestartCount: 0,
        relayFallbackAttempted: iceCfg.iceTransportPolicy === 'relay',
        createdAt: serverTimestamp(),
        clientCreatedAt: Date.now(),
      });
      emitTelemetryEvent({ type: 'call_started', chatId });

      const ringingSess: ActiveCallSession = {
        ...activeCallRef.current,
        status: 'ringing',
        hasTurn: iceCfg.hasTurn,
        iceTransportPolicy: iceCfg.iceTransportPolicy,
      };
      activeCallRef.current = ringingSess;
      setActiveCall(ringingSess);
      watchCallDoc(ringingSess);
      pushCallDiagnostic(ringingSess, 'ringing').catch(() => {});

      missTimerRef.current = window.setTimeout(() => {
        if (activeCallRef.current?.id === callRef.id && activeCallRef.current.status === 'ringing') {
          cleanupCall(true, 'missed', 'Ring timeout (25s)');
          showToast(`${peer.displayName} didn't pick up.`);
        }
      }, CALL_RING_TIMEOUT_MS);
    } catch (err) {
      const name = (err as { name?: string })?.name || '';
      markCallFailed(
        name === 'NotAllowedError' || name === 'PermissionDeniedError'
          ? 'Microphone permission denied.'
          : 'Could not start audio call.',
        false
      );
    }
  };

  const acceptIncomingCall = async () => {
    const sess = activeCallRef.current;
    if (!sess || !user) return;
    if (isBlocked(sess.peerUid) || !isMutualFollow(sess.peerUid)) {
      cleanupCall(true, 'declined', 'Permission gate denied');
      showToast('Calls require mutual follow.');
      return;
    }

    const callSnap = await getDoc(doc(db, 'calls', sess.id)).catch(() => null);
    const callData = callSnap?.data() as CallRecord | undefined;
    if (!callData?.offer?.sdp) {
      cleanupCall(false);
      return;
    }

    try {
      updateActiveSession({ status: 'ice_checking' });
      const preferredPolicy = callData.relayFallbackAttempted ? 'relay' : 'all';
      const [stream, iceCfg] = await Promise.all([
        getCallAudioStream(),
        fetchDynamicIceConfig(user, preferredPolicy),
      ]);
      if (!activeCallRef.current || activeCallRef.current.id !== sess.id) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      localStreamRef.current = stream;
      iceConfigRef.current = iceCfg;
      iceBufferRef.current.reset();
      offerSeqRef.current = callData.offerSeq || 1;
      relayFallbackUsedRef.current = Boolean(callData.relayFallbackAttempted);

      const pc = new RTCPeerConnection({
        iceServers: iceCfg.iceServers,
        iceTransportPolicy: iceCfg.iceTransportPolicy,
        iceCandidatePoolSize: 4,
      });
      pcRef.current = pc;
      stream.getTracks().forEach((t) => pc.addTrack(t, stream));
      attachPeerHandlers(pc, sess, 'calleeCandidates');

      // Subscribe BEFORE setRemoteDescription so zero caller candidates are ever dropped
      subscribeRemoteCandidates(sess.id, 'callerCandidates');

      updateActiveSession({
        status: 'ice_checking',
        hasTurn: iceCfg.hasTurn,
        iceTransportPolicy: iceCfg.iceTransportPolicy,
        relayFallbackUsed: relayFallbackUsedRef.current,
      });

      await pc.setRemoteDescription(new RTCSessionDescription(callData.offer));
      await iceBufferRef.current.flush(pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      answerSeqRef.current = (callData.answerSeq || 0) + 1;
      await updateDoc(doc(db, 'calls', sess.id), {
        status: 'ice_checking',
        answer: { type: answer.type, sdp: answer.sdp },
        answerSeq: answerSeqRef.current,
      });
      watchCallDoc(activeCallRef.current || sess, callData);
      scheduleIceCheckTimeout(sess.id);
      pushCallDiagnostic(activeCallRef.current || sess, 'ice_checking').catch(() => {});
    } catch (err) {
      const name = (err as { name?: string })?.name || '';
      markCallFailed(
        name === 'NotAllowedError' || name === 'PermissionDeniedError'
          ? 'Microphone permission denied.'
          : 'Could not answer audio call.'
      );
    }
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[var(--pc-bg)] text-[var(--pc-text)] flex flex-col items-center justify-between py-12 px-4 select-none">
        <div className="w-full flex-1 flex flex-col items-center justify-center gap-4">
          <div className="relative flex items-center justify-center animate-pulse">
            <BrandMark size={72} />
          </div>
          <h1 className="font-display text-2xl font-black tracking-tight text-[var(--pc-text)]">
            Pulse
          </h1>
        </div>
        <div className="flex flex-col items-center gap-1 text-[var(--pc-muted)]">
          <span className="text-[11px] font-semibold tracking-widest uppercase">from</span>
          <span className="font-display text-xs font-bold text-[var(--pc-text)]">PulseChat</span>
        </div>
      </div>
    );
  }

  if (!user) {
    if (maintenance.enabled && !showMaintSignIn) {
      return (
        <div className="min-h-screen bg-[var(--pc-bg)] text-[var(--pc-text)] flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-6 text-center space-y-4 shadow-xl">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
              <Wrench className="w-6 h-6" />
            </div>
            <h1 className="font-display text-2xl font-extrabold">Scheduled Maintenance</h1>
            <p className="text-sm text-[var(--pc-muted)] leading-relaxed">{maintenance.notice}</p>
            <button
              type="button"
              onClick={() => setShowMaintSignIn(true)}
              className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-semibold hover:bg-[var(--pc-hover)]"
            >
              Authorized Owner Sign In
            </button>
          </div>
        </div>
      );
    }

    return (
      <>
        {isOffline && (
          <div
            role="status"
            onClick={() => {
              setIsOffline(typeof navigator !== 'undefined' && !navigator.onLine);
              void testConnection();
              showToast(navigator.onLine ? 'Connection restored.' : 'Still offline • check your network');
            }}
            className="fixed top-0 left-0 right-0 z-50 bg-slate-900/95 border-b border-amber-500/40 text-amber-300 py-1.5 px-4 text-xs font-semibold text-center cursor-pointer hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 backdrop-blur-md shadow-md"
          >
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
            <span>You are offline • Tap to reconnect</span>
          </div>
        )}
        {toastMsg && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-semibold shadow-lg">
            {toastMsg}
          </div>
        )}
        <AuthScreen
          theme={theme}
          onCycleTheme={cycleTheme}
          onToast={showToast}
          isPreviewHost={isPreviewHost}
          onDownloadZip={handleDownloadDeployZip}
        />
      </>
    );
  }

  if (bannedRecord) {
    return (
      <div className="min-h-screen bg-[var(--pc-bg)] text-[var(--pc-text)] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-3xl border border-rose-500/40 bg-[var(--pc-surface)] p-6 text-center space-y-4 shadow-xl">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-rose-500/15 text-rose-500 flex items-center justify-center">
            <Ban className="w-6 h-6" />
          </div>
          <h1 className="font-display text-2xl font-extrabold">Account Suspended</h1>
          <p className="text-sm text-[var(--pc-muted)] leading-relaxed">
            This account has been permanently suspended and cannot access PulseChat.
          </p>
          <div className="p-3 rounded-xl bg-[var(--pc-bg)] border border-[var(--pc-border)] text-xs text-rose-500 font-semibold">
            Reason: {bannedRecord.reason || 'Policy violation'}
          </div>
          <button
            type="button"
            onClick={() => signOut(auth)}
            className="px-5 py-2 rounded-full bg-rose-600 text-white text-xs font-bold"
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  if (maintenance.enabled && !ownerSession.authorized) {
    return (
      <div className="min-h-screen bg-[var(--pc-bg)] text-[var(--pc-text)] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-3xl border border-amber-500/40 bg-[var(--pc-surface)] p-6 text-center space-y-4 shadow-xl">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
            <Wrench className="w-6 h-6" />
          </div>
          <h1 className="font-display text-2xl font-extrabold">Maintenance Mode Active</h1>
          <p className="text-sm text-[var(--pc-muted)] leading-relaxed">{maintenance.notice}</p>
          {ownerSession.ownerCandidate && (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 text-left text-xs space-y-1">
              <div className="font-bold text-amber-500">Owner Bypass Locked — Missing Gate</div>
              <div className="font-mono text-[11px] text-[var(--pc-text)] break-all">
                {(ownerSession.missingCodes && ownerSession.missingCodes.length > 0
                  ? ownerSession.missingCodes
                  : ['missing_email_verified', 'missing_admins_doc', 'missing_custom_claim']
                ).join(', ')}
              </div>
              <div className="font-mono text-[11px] text-[var(--pc-muted)] break-all">
                UID: {user.uid} · DB: (default)
              </div>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {ownerSession.ownerCandidate && !user.emailVerified && (
              <button
                type="button"
                onClick={handleSendVerifyEmail}
                className="px-4 py-2 rounded-full bg-amber-500 text-white text-xs font-bold hover:bg-amber-600"
              >
                Send Verification Email
              </button>
            )}
            <button
              type="button"
              onClick={recheckOwnerAccess}
              className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-bold hover:bg-[var(--pc-hover)]"
            >
              Re-check Permissions
            </button>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-bold hover:bg-[var(--pc-hover)]"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!profileLoaded) {
    return (
      <div className="min-h-screen bg-[var(--pc-bg)] text-[var(--pc-text)] flex flex-col items-center justify-between py-12 px-4 select-none">
        <div className="w-full flex-1 flex flex-col items-center justify-center gap-4">
          <div className="relative flex items-center justify-center animate-pulse">
            <BrandMark size={64} />
          </div>
          <span className="text-xs text-[var(--pc-muted)] font-medium">Starting Pulse...</span>
        </div>
        <div className="flex flex-col items-center gap-1 text-[var(--pc-muted)]">
          <span className="text-[11px] font-semibold tracking-widest uppercase">from</span>
          <span className="font-display text-xs font-bold text-[var(--pc-text)]">PulseChat</span>
        </div>
      </div>
    );
  }

  if (meProfile.termsAcceptedVersion !== CURRENT_TERMS_VERSION) {
    const handleAcceptTerms = async () => {
      setAcceptingTerms(true);
      try {
        const now = Date.now();
        await setDoc(
          doc(db, 'users', user.uid),
          {
            termsAcceptedVersion: CURRENT_TERMS_VERSION,
            termsAcceptedAt: now,
            activeStatusVisible: meProfile.activeStatusVisible !== false,
            activeStatusEnabled: meProfile.activeStatusEnabled !== false,
            lastSeenAt: now,
            updatedAt: now,
          },
          { merge: true }
        );
        setMeProfile((prev) => ({
          ...prev,
          termsAcceptedVersion: CURRENT_TERMS_VERSION,
          termsAcceptedAt: now,
        }));
        showToast('Terms & Privacy Policy accepted.');
      } finally {
        setAcceptingTerms(false);
      }
    };
    return (
      <TermsGateModal
        userName={meProfile.displayName || user.email || 'Member'}
        busy={acceptingTerms}
        onAccept={handleAcceptTerms}
        onSignOut={() => signOut(auth)}
      />
    );
  }

  const unreadMessages = Object.values(inboxMap).reduce((s, x) => s + (x.unreadCount || 0), 0);
  const incomingFollows = followsList.filter(
    (e) => e.followeeId === user.uid && e.status === 'pending' && !blockedIds.has(e.followerId)
  );
  const seenNotifSet = new Set(seenNotifIds);
  const unreadNotifCount =
    tab === 'notifications'
      ? 0
      : notificationItems.reduce((acc, n) => (seenNotifSet.has(n.id) ? acc : acc + 1), 0);

  const verifiedSet = new Set([...serverVerifiedUids, ...fsVerifiedUids]);
  const verifiedMap: Record<string, boolean> = {};
  verifiedSet.forEach((uid) => {
    verifiedMap[uid] = true;
  });
  const hiddenPostSet = new Set([...serverHiddenPostIds, ...serverDeletedPostIds, ...fsHiddenPostIds]);

  const q = globalSearch.trim().toLowerCase();
  const visibleFeedPosts = mergedPosts.filter((p) => {
    if (hiddenPostSet.has(p.id)) return false;
    if (blockedIds.has(p.authorId)) return false;
    if (feedSubTab === 'following' && p.authorId !== user.uid && !isFollowing(p.authorId)) return false;
    if (!q) return true;
    return (
      (p.caption || '').toLowerCase().includes(q) ||
      (usersMap[p.authorId]?.displayName || p.authorName || '').toLowerCase().includes(q)
    );
  });

  const bookmarkedPosts = mergedPosts.filter(
    (p) => !hiddenPostSet.has(p.id) && bookmarks.includes(p.id) && !blockedIds.has(p.authorId)
  );
  const whoToFollow = Object.values(usersMap)
    .filter((u) => u.uid !== user.uid && !blockedIds.has(u.uid) && !isFollowing(u.uid))
    .slice(0, 4);

  const navItems: Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'home', label: 'Home', icon: <Home className="w-6 h-6" /> },
    { id: 'discover', label: 'Explore', icon: <Search className="w-6 h-6" /> },
    { id: 'notifications', label: 'Notifications', icon: <Bell className="w-6 h-6" />, badge: unreadNotifCount },
    { id: 'messages', label: 'Chat', icon: <MessageCircle className="w-6 h-6" />, badge: unreadMessages },
    { id: 'calls', label: 'Calls', icon: <Phone className="w-6 h-6" /> },
    { id: 'assistant', label: 'Assistant', icon: <Sparkles className="w-6 h-6" /> },
    { id: 'bookmarks', label: 'History', icon: <Bookmark className="w-6 h-6" /> },
    { id: 'premium', label: 'Premium', icon: <BadgeCheck className="w-6 h-6" /> },
    { id: 'profile', label: 'Profile', icon: <UserIcon className="w-6 h-6" /> },
    ...(showOpsEntry
      ? [
          {
            id: 'ops' as NavTab,
            label: ownerSession.authorized ? 'Ops Panel' : 'Ops (Locked)',
            icon: <ShieldAlert className={`w-6 h-6 ${ownerSession.authorized ? 'text-amber-500' : 'text-amber-400/80'}`} />,
          },
        ]
      : []),
  ];

  const createMyLounge = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = newLoungeTitle.trim();
    if (t.length < 2) {
      showToast('Lounge title must be at least 2 characters.');
      return;
    }
    try {
      await setDoc(doc(db, 'publicRooms', user.uid), { ownerUid: user.uid, title: t, updatedAt: Date.now() }, { merge: true });
      setNewLoungeTitle('');
      showToast('Custom lounge saved!');
    } catch (err) {
      showToast(mapFirestoreError(err, 'createLounge'));
    }
  };

  return (
    <div className="min-h-screen bg-[var(--pc-bg)] text-[var(--pc-text)] flex justify-center">
      <audio ref={remoteAudioRef} autoPlay playsInline />

      {isOffline && (
        <div
          role="status"
          onClick={() => {
            setIsOffline(typeof navigator !== 'undefined' && !navigator.onLine);
            void testConnection();
            showToast(navigator.onLine ? 'Connection restored.' : 'Still offline • check your network');
          }}
          className="fixed top-0 left-0 right-0 z-50 bg-slate-900/95 border-b border-amber-500/40 text-amber-300 py-1.5 px-4 text-xs font-semibold text-center cursor-pointer hover:bg-slate-800 transition-colors flex items-center justify-center gap-2 backdrop-blur-md shadow-md"
        >
          <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
          <span>You are offline • Tap to reconnect</span>
        </div>
      )}

      {toastMsg && (
        <div
          role="status"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#1d9bf0] text-white text-xs font-bold shadow-lg"
        >
          {toastMsg}
        </div>
      )}

      <div className="w-full max-w-[1280px] flex min-h-[100dvh] overflow-x-clip">
        {/* LEFT X-STYLE NAVIGATION RAIL (Desktop/PC >= 1024px) */}
        <aside className="hidden lg:flex flex-col justify-between w-20 xl:w-64 shrink-0 px-2 xl:px-4 py-3 sticky top-0 h-screen border-r border-[var(--pc-border)]">
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => navigateTab('home')}
              aria-label="PulseChat Home"
              className="w-12 h-12 rounded-full flex items-center justify-center hover:bg-[var(--pc-hover)] mb-1"
            >
              <BrandMark size={28} />
            </button>

            {navItems.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateTab(item.id)}
                  className={`relative w-full xl:w-auto flex items-center justify-center xl:justify-start gap-4 px-3 py-2.5 rounded-full text-[17px] transition-colors hover:bg-[var(--pc-hover)] ${
                    active ? 'font-extrabold text-[var(--pc-text)]' : 'font-medium text-[var(--pc-text)]/85'
                  }`}
                >
                  <span className="relative">
                    {item.icon}
                    {item.badge ? (
                      <span className="absolute -top-1 -right-1.5 min-w-[17px] h-[17px] px-1 rounded-full bg-[#1d9bf0] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                        {item.badge > 99 ? '99+' : item.badge}
                      </span>
                    ) : null}
                  </span>
                  <span className="hidden xl:inline whitespace-nowrap">{item.label}</span>
                </button>
              );
            })}

            {/* More Menu Trigger */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                className={`w-full xl:w-auto flex items-center justify-center xl:justify-start gap-4 px-3 py-2.5 rounded-full text-[17px] transition-colors hover:bg-[var(--pc-hover)] ${
                  tab === 'settings' ? 'font-extrabold' : 'font-medium text-[var(--pc-text)]/85'
                }`}
              >
                <MoreHorizontal className="w-6 h-6" />
                <span className="hidden xl:inline">More</span>
              </button>

              {moreOpen && (
                <div className="absolute left-0 bottom-full mb-2 w-56 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-xl p-1.5 z-40">
                  {showOpsEntry && (
                    <button
                      type="button"
                      onClick={() => navigateTab('ops')}
                      className="w-full px-3 py-2.5 rounded-xl text-sm font-bold text-amber-500 flex items-center gap-3 hover:bg-amber-500/10"
                    >
                      <ShieldAlert className="w-4 h-4" />{' '}
                      {ownerSession.authorized ? 'Developer Ops Panel' : 'Ops Setup Required'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigateTab('people')}
                    className="w-full px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-between hover:bg-[var(--pc-hover)]"
                  >
                    <span className="flex items-center gap-3">
                      <Users className="w-4 h-4" /> People
                    </span>
                    {incomingFollows.length > 0 && (
                      <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#1d9bf0] text-white text-[10px] font-bold flex items-center justify-center">
                        {incomingFollows.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTab('settings')}
                    className="w-full px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-3 hover:bg-[var(--pc-hover)]"
                  >
                    <Settings className="w-4 h-4" /> Settings &amp; Privacy
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      cycleTheme();
                      setMoreOpen(false);
                    }}
                    className="w-full px-3 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-3 hover:bg-[var(--pc-hover)]"
                  >
                    <Sun className="w-4 h-4" /> Display: {theme.toUpperCase()}
                  </button>
                  <button
                    type="button"
                    onClick={() => signOut(auth)}
                    className="w-full px-3 py-2.5 rounded-xl text-sm font-semibold text-rose-500 flex items-center gap-3 hover:bg-rose-500/10"
                  >
                    <LogOut className="w-4 h-4" /> Sign out
                  </button>
                </div>
              )}
            </div>

            {/* Bottom-Left Compose FAB / Post Button */}
            <div className="pt-3 space-y-2">
              <button
                type="button"
                onClick={() => setComposeModalOpen(true)}
                aria-label="Create post"
                className="w-12 h-12 xl:w-full xl:h-12 rounded-full bg-[var(--pc-text)] text-[var(--pc-bg)] hover:opacity-90 font-bold text-[15px] flex items-center justify-center gap-2 shadow-md transition-opacity"
              >
                <Feather className="w-5 h-5 xl:hidden" />
                <span className="hidden xl:inline whitespace-nowrap">Post</span>
              </button>

              {isPreviewHost && (
                <button
                  type="button"
                  onClick={handleDownloadDeployZip}
                  disabled={downloadingZip}
                  aria-label="Download deploy ZIP"
                  title="Temporary Preview Tool: Download deployable PulseChat ZIP"
                  className="w-12 h-10 xl:w-full xl:h-10 rounded-full border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-500 font-bold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span className="hidden xl:inline whitespace-nowrap">
                    {downloadingZip ? 'Preparing ZIP...' : 'Deploy ZIP'}
                  </span>
                </button>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigateTab('profile')}
            className="flex items-center justify-center xl:justify-between gap-3 p-2.5 rounded-full hover:bg-[var(--pc-hover)] transition-colors w-full"
          >
            <div className="flex items-center gap-3 min-w-0">
              <Avatar
                src={meProfile.photoURL}
                name={meProfile.displayName}
                size="sm"
                online={
                  (meProfile.activeStatusEnabled ?? meProfile.activeStatusVisible) !== false &&
                  (typeof navigator === 'undefined' || navigator.onLine !== false)
                }
              />
              <div className="hidden xl:block min-w-0 text-left">
                <div className="text-sm font-bold truncate flex items-center gap-1">
                  <span className="truncate">{meProfile.displayName}</span>
                  {verifiedMap[user.uid] && <VerifiedBadge size={14} />}
                </div>
                <div className="text-xs text-[var(--pc-muted)] truncate">
                  @{meProfile.username || user.uid.slice(0, 8)}
                </div>
              </div>
            </div>
            <MoreHorizontal className="hidden xl:block w-5 h-5 text-[var(--pc-muted)] shrink-0" />
          </button>
        </aside>

        {/* CENTER PRIMARY STREAM */}
        <main
          className={`flex-1 min-w-0 border-r-0 lg:border-r border-[var(--pc-border)] overflow-x-clip ${
            tab === 'messages'
              ? activeChat
                ? 'max-w-none pb-0'
                : 'max-w-none pb-[calc(4rem+env(safe-area-inset-bottom,0px))] lg:pb-0'
              : tab === 'ops' || tab === 'calls' || tab === 'settings' || tab === 'assistant'
              ? 'max-w-none pb-[calc(4rem+env(safe-area-inset-bottom,0px))] lg:pb-0'
              : 'max-w-[640px] mx-auto lg:mx-0 pb-[calc(4rem+env(safe-area-inset-bottom,0px))] lg:pb-0'
          }`}
        >
          {ownerSession.authorized && maintenance.enabled && (
            <div className="px-4 py-2 bg-amber-500/15 border-b border-amber-500/30 flex items-center justify-between gap-2 text-xs text-amber-500 font-semibold">
              <span>Maintenance Mode Active · Owner Bypass</span>
              <button
                type="button"
                onClick={() => navigateTab('ops')}
                className="underline font-bold"
              >
                Manage
              </button>
            </div>
          )}

          {/* Mobile Top Header (< 1024px) */}
          {!isDesktop && tab !== 'messages' && (
            <header className="lg:hidden sticky top-0 z-20 min-h-14 pt-[env(safe-area-inset-top,0px)] px-4 bg-[var(--pc-bg)]/90 backdrop-blur-md border-b border-[var(--pc-border)] flex items-center justify-between">
              <button type="button" onClick={() => navigateTab('profile')} aria-label="Profile">
                <Avatar src={meProfile.photoURL} name={meProfile.displayName} size="sm" />
              </button>
              <BrandMark size={24} />
              <div className="flex items-center gap-1">
                {showOpsEntry && (
                  <button
                    type="button"
                    onClick={() => navigateTab('ops')}
                    aria-label={ownerSession.authorized ? 'Operations panel' : 'Operations setup required'}
                    className="p-2 rounded-full text-amber-500 hover:bg-amber-500/10"
                  >
                    <ShieldAlert className="w-5 h-5" />
                  </button>
                )}
                {isPreviewHost && (
                  <button
                    type="button"
                    onClick={handleDownloadDeployZip}
                    disabled={downloadingZip}
                    aria-label="Download deploy ZIP"
                    title="Download deploy ZIP"
                    className="p-2 rounded-full text-emerald-500 hover:bg-emerald-500/10 disabled:opacity-50"
                  >
                    <Download className="w-5 h-5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigateTab('settings')}
                  aria-label="Settings"
                  className="p-2 rounded-full hover:bg-[var(--pc-hover)]"
                >
                  <Settings className="w-5 h-5" />
                </button>
              </div>
            </header>
          )}

          {tab === 'home' && (
            <>
              <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top,0px))] lg:top-0 z-20 bg-[var(--pc-bg)]/90 backdrop-blur-md border-b border-[var(--pc-border)] grid grid-cols-2">
                {(['foryou', 'following'] as const).map((sub) => (
                  <button
                    key={sub}
                    type="button"
                    onClick={() => setFeedSubTab(sub)}
                    className="h-12 flex items-center justify-center relative text-sm font-bold hover:bg-[var(--pc-hover)] transition-colors"
                  >
                    <span className={feedSubTab === sub ? 'text-[var(--pc-text)]' : 'text-[var(--pc-muted)]'}>
                      {sub === 'foryou' ? 'For you' : 'Following'}
                    </span>
                    {feedSubTab === sub && (
                      <span className="absolute bottom-0 w-16 h-1 rounded-full bg-[#1d9bf0]" />
                    )}
                  </button>
                ))}
              </div>

              <PostComposer
                uid={user.uid}
                profile={meProfile}
                onToast={showToast}
                onOptimisticCreate={handleOptimisticCreate}
                onReconcilePost={handleReconcilePost}
              />

              {visibleFeedPosts.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <p className="font-display text-lg font-bold">
                    {feedSubTab === 'following' ? 'No posts from people you follow yet' : 'Your timeline is quiet'}
                  </p>
                  <p className="text-sm text-[var(--pc-muted)]">
                    Share a text or photo update above, or discover people to follow.
                  </p>
                </div>
              ) : (
                visibleFeedPosts.map((p) => (
                  <PostCard
                    key={p.id}
                    post={p}
                    viewerUid={user.uid}
                    usersMap={usersMap}
                    verifiedMap={verifiedMap}
                    blockedIds={blockedIds}
                    bookmarked={bookmarks.includes(p.id)}
                    onToggleBookmark={toggleBookmark}
                    onOpenProfile={(uid) => setProfileModalUid(uid)}
                    onOpenLightbox={(src) => setLightboxSrc(src)}
                    onReportPost={(post) =>
                      submitAbuseReport({
                        targetType: 'post',
                        targetId: post.id,
                        targetUid: post.authorId,
                        metadataSummary: `Post caption (${(post.caption || '').length} chars, ${post.images?.length || 0} images)`,
                      })
                    }
                    onToast={showToast}
                  />
                ))
              )}
            </>
          )}

          {tab === 'discover' && (
            <div className="divide-y divide-[var(--pc-border)]">
              <div className="p-4 space-y-3">
                <h2 className="font-display text-xl font-extrabold">Discover</h2>
                <div className="relative">
                  <Search className="w-4 h-4 text-[var(--pc-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={globalSearch}
                    onChange={(e) => setGlobalSearch(e.target.value)}
                    placeholder="Search posts, people, or lounges..."
                    className="w-full h-10 pl-10 pr-4 rounded-full bg-[var(--pc-surface-2)] text-sm outline-none focus:ring-2 focus:ring-[#1d9bf0]"
                  />
                </div>
              </div>

              <div className="p-4 space-y-3">
                <h3 className="font-display text-sm font-bold">Public Community Lounges</h3>
                <form onSubmit={createMyLounge} className="flex gap-2">
                  <input
                    type="text"
                    value={newLoungeTitle}
                    onChange={(e) => setNewLoungeTitle(e.target.value)}
                    maxLength={50}
                    placeholder="Create your public lounge (max 1 per account)..."
                    className="flex-1 h-9 px-3 rounded-full border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none focus:border-[#1d9bf0]"
                  />
                  <button type="submit" className="px-4 h-9 rounded-full bg-[#1d9bf0] text-white text-xs font-bold">
                    Create
                  </button>
                </form>
                <div className="grid sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveChat({
                        id: 'general',
                        type: 'public_general',
                        title: 'Community Lounge',
                        participantIds: [],
                        isPublic: true,
                      });
                      navigateTab('messages');
                    }}
                    className="p-3.5 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-left hover:bg-[var(--pc-hover)]"
                  >
                    <div className="font-bold text-sm"># Community Lounge</div>
                    <div className="text-xs text-[var(--pc-muted)] mt-0.5">Official open room</div>
                  </button>
                  {Object.entries(publicRoomsMap)
                    .filter(([id]) => id !== 'general')
                    .map(([id, r]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setActiveChat({
                            id,
                            type: 'public_owner',
                            title: r.title || 'Lounge',
                            participantIds: [],
                            isPublic: true,
                          });
                          navigateTab('messages');
                        }}
                        className="p-3.5 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-left hover:bg-[var(--pc-hover)]"
                      >
                        <div className="font-bold text-sm truncate"># {r.title || 'Lounge'}</div>
                        <div className="text-xs text-[var(--pc-muted)] mt-0.5 truncate">
                          by {usersMap[r.ownerUid || '']?.displayName || 'Member'}
                        </div>
                      </button>
                    ))}
                </div>
              </div>

              {visibleFeedPosts.slice(0, 12).map((p) => (
                <PostCard
                  key={p.id}
                  post={p}
                  viewerUid={user.uid}
                  usersMap={usersMap}
                  verifiedMap={verifiedMap}
                  blockedIds={blockedIds}
                  bookmarked={bookmarks.includes(p.id)}
                  onToggleBookmark={toggleBookmark}
                  onOpenProfile={(uid) => setProfileModalUid(uid)}
                  onOpenLightbox={(src) => setLightboxSrc(src)}
                  onReportPost={(post) =>
                    submitAbuseReport({
                      targetType: 'post',
                      targetId: post.id,
                      targetUid: post.authorId,
                      metadataSummary: `Post caption (${(post.caption || '').length} chars, ${post.images?.length || 0} images)`,
                    })
                  }
                  onToast={showToast}
                />
              ))}
            </div>
          )}

          {tab === 'notifications' && (
            <div className="divide-y divide-[var(--pc-border)]">
              <div className="p-4 flex items-center justify-between">
                <h2 className="font-display text-xl font-extrabold">Notifications</h2>
                {notificationItems.length > 0 && (
                  <span className="text-xs font-semibold text-[var(--pc-muted)]">All read</span>
                )}
              </div>
              {notificationItems.length === 0 ? (
                <p className="p-8 text-center text-sm text-[var(--pc-muted)]">
                  You are all caught up — no notifications yet.
                </p>
              ) : (
                notificationItems.map((item) => {
                  const u = usersMap[item.actorUid] || { uid: item.actorUid, displayName: 'User' };
                  if (item.kind === 'follow_request') {
                    return (
                      <div key={item.id} className="p-4 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <Avatar
                            src={u.photoURL}
                            name={u.displayName}
                            size="md"
                            onClick={() => setProfileModalUid(u.uid)}
                          />
                          <div className="min-w-0">
                            <p className="text-sm">
                              <strong>{u.displayName}</strong> sent you a follow request
                            </p>
                            {item.createdAt ? (
                              <p className="text-xs text-[var(--pc-muted)] mt-0.5 tabular-nums">
                                {fmtShort(item.createdAt)}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        <div className="flex gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => acceptFollow(u.uid, true)}
                            className="px-3 py-1.5 rounded-full bg-[#1d9bf0] text-white text-xs font-bold whitespace-nowrap"
                          >
                            Accept
                          </button>
                          <button
                            type="button"
                            onClick={() => cancelOrDeclineFollow(u.uid, user.uid)}
                            className="px-3 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-semibold whitespace-nowrap"
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                    );
                  }

                  if (item.kind === 'follow_accepted') {
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setProfileModalUid(u.uid)}
                        className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--pc-hover)]"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Avatar src={u.photoURL} name={u.displayName} size="md" />
                          <div className="min-w-0">
                            <p className="text-sm">
                              <strong>{u.displayName}</strong> accepted your follow request
                            </p>
                            {item.createdAt ? (
                              <p className="text-xs text-[var(--pc-muted)] mt-0.5 tabular-nums">
                                {fmtShort(item.createdAt)}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </button>
                    );
                  }

                  if (item.kind === 'post_like') {
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigateTab('profile')}
                        className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--pc-hover)]"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Avatar src={u.photoURL} name={u.displayName} size="md" />
                          <div className="min-w-0">
                            <p className="text-sm">
                              <strong>{u.displayName}</strong> reacted {item.emoji} to your post
                            </p>
                            {item.postCaption && (
                              <p className="text-xs text-[var(--pc-muted)] truncate mt-0.5">
                                {item.postCaption}
                              </p>
                            )}
                          </div>
                        </div>
                        {item.createdAt ? (
                          <span className="text-xs text-[var(--pc-muted)] shrink-0 tabular-nums">
                            {fmtShort(item.createdAt)}
                          </span>
                        ) : null}
                      </button>
                    );
                  }

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigateTab('profile')}
                      className="w-full p-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--pc-hover)]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar src={u.photoURL} name={u.displayName} size="md" />
                        <div className="min-w-0">
                          <p className="text-sm">
                            <strong>{u.displayName}</strong> replied to your post
                            {item.commentText ? `: “${item.commentText}”` : ''}
                          </p>
                          {item.postCaption && (
                            <p className="text-xs text-[var(--pc-muted)] truncate mt-0.5">
                              {item.postCaption}
                            </p>
                          )}
                        </div>
                      </div>
                      {item.createdAt ? (
                        <span className="text-xs text-[var(--pc-muted)] shrink-0 tabular-nums">
                          {fmtShort(item.createdAt)}
                        </span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          )}

          {tab === 'messages' && (
            <MessagesView
              meUid={user.uid}
              meProfile={meProfile}
              usersMap={usersMap}
              verifiedMap={verifiedMap}
              blockedIds={blockedIds}
              inboxMap={inboxMap}
              publicRoomsMap={publicRoomsMap}
              followsList={followsList}
              activeChat={activeChat}
              onSelectChat={setActiveChat}
              isMutualFollow={isMutualFollow}
              isBlocked={isBlocked}
              isOnline={isOnline}
              getPresenceText={getPresenceText}
              mutualUids={mutualUids}
              onOpenDm={openOrCreateDm}
              onStartCall={(peerUid, cid, callType) => startCall(peerUid, cid, 'all', callType)}
              onOpenProfile={(uid) => setProfileModalUid(uid)}
              onOpenLightbox={(src) => setLightboxSrc(src)}
              onMessageTelemetry={(meta) =>
                emitTelemetryEvent({ type: 'message_sent', ...meta })
              }
              onReportMessage={(m, chat) =>
                submitAbuseReport({
                  targetType: 'message',
                  targetId: m.id,
                  chatId: chat.id,
                  targetUid: m.senderId,
                  metadataSummary: `Non-E2EE message (${m.type || 'text'}, ${(m.text || '').length} chars)`,
                })
              }
              onToast={showToast}
            />
          )}

          {tab === 'calls' && (
            <CallsView
              meUid={user.uid}
              calls={callsList}
              schedules={callSchedules}
              mutualUids={mutualUids}
              usersMap={usersMap}
              verifiedMap={verifiedMap}
              isOnline={isOnline}
              onCallBack={(peerUid) => startCall(peerUid)}
              onOpenSettings={() => navigateTab('settings')}
              onToast={showToast}
            />
          )}

          {tab === 'assistant' && (
            <AssistantView
              meProfile={meProfile}
              posts={mergedPosts.filter((p) => !hiddenPostSet.has(p.id) && !blockedIds.has(p.authorId))}
              usersMap={usersMap}
              mutualCount={mutualUids.length}
            />
          )}

          {tab === 'bookmarks' && (
            <div>
              <div className="p-4 border-b border-[var(--pc-border)]">
                <h2 className="font-display text-xl font-extrabold">History</h2>
                <p className="text-xs text-[var(--pc-muted)]">Saved posts on this device</p>
              </div>
              {bookmarkedPosts.length === 0 ? (
                <p className="p-10 text-center text-sm text-[var(--pc-muted)]">
                  Tap the bookmark icon on any post to save it here.
                </p>
              ) : (
                bookmarkedPosts.map((p) => (
                  <PostCard
                    key={p.id}
                    post={p}
                    viewerUid={user.uid}
                    usersMap={usersMap}
                    verifiedMap={verifiedMap}
                    blockedIds={blockedIds}
                    bookmarked
                    onToggleBookmark={toggleBookmark}
                    onOpenProfile={(uid) => setProfileModalUid(uid)}
                    onOpenLightbox={(src) => setLightboxSrc(src)}
                    onToast={showToast}
                  />
                ))
              )}
            </div>
          )}

          {tab === 'premium' && (
            <PremiumView
              meUid={user.uid}
              meProfile={meProfile}
              isVerified={Boolean(verifiedMap[user.uid] || meProfile.verifiedBadge)}
              myRequest={myVerificationRequest}
              onToast={showToast}
            />
          )}

          {tab === 'people' && (
            <PeopleView
              meUid={user.uid}
              usersMap={usersMap}
              verifiedMap={verifiedMap}
              followsList={followsList}
              blockedIds={blockedIds}
              isOnline={isOnline}
              getPresenceText={getPresenceText}
              onFollow={followUser}
              onAcceptFollow={acceptFollow}
              onCancelOrDecline={cancelOrDeclineFollow}
              onUnfollow={unfollowUser}
              onOpenDm={openOrCreateDm}
              onOpenProfile={(uid) => setProfileModalUid(uid)}
            />
          )}

          {tab === 'profile' && (
            <ProfileView
              targetUid={user.uid}
              meUid={user.uid}
              usersMap={usersMap}
              verifiedMap={verifiedMap}
              followsList={followsList}
              posts={mergedPosts.filter((p) => !hiddenPostSet.has(p.id))}
              blockedIds={blockedIds}
              bookmarks={bookmarks}
              myVerificationRequest={myVerificationRequest}
              onOpenPremium={() => navigateTab('premium')}
              onBack={() => navigateTab('home')}
              onToggleBookmark={toggleBookmark}
              onFollow={followUser}
              onAcceptFollow={acceptFollow}
              onCancelOrDecline={cancelOrDeclineFollow}
              onUnfollow={unfollowUser}
              onOpenDm={openOrCreateDm}
              onStartCall={(uid) => startCall(uid)}
              onOpenProfile={(uid) => setProfileModalUid(uid)}
              onOpenLightbox={(src) => setLightboxSrc(src)}
              onToast={showToast}
              isOnline={isOnline}
              getPresenceText={getPresenceText}
            />
          )}

          {tab === 'settings' && (
            <SettingsView
              meUid={user.uid}
              meProfile={meProfile}
              emailVerified={user.emailVerified}
              theme={theme}
              onSetTheme={setTheme}
              blockedIds={[...blockedIds]}
              usersMap={usersMap}
              posts={mergedPosts.filter((p) => !hiddenPostSet.has(p.id))}
              bookmarks={bookmarks}
              isVerified={Boolean(verifiedMap[user.uid] || meProfile.verifiedBadge)}
              myVerificationRequest={myVerificationRequest}
              onOpenPremium={() => navigateTab('premium')}
              onSendVerifyEmail={handleSendVerifyEmail}
              onRecheckAccess={recheckOwnerAccess}
              onToast={showToast}
            />
          )}

          {tab === 'ops' && ownerSession.authorized && (
            <OwnerDebugPanel
              user={user}
              session={ownerSession}
              onSessionUpdate={setOwnerSession}
              usersMap={usersMap}
              posts={mergedPosts}
              maintenance={maintenance}
              verifiedUids={verifiedSet}
              hiddenPostIds={hiddenPostSet}
              localCallDiagnostics={localCallDiagnostics}
              onSendVerifyEmail={handleSendVerifyEmail}
              onRecheckAccess={recheckOwnerAccess}
              onSyncStatus={() => syncRuntimeStatus(user)}
              onToast={showToast}
            />
          )}

          {tab === 'ops' && !ownerSession.authorized && ownerSession.ownerCandidate && (
            <div className="p-6 max-w-lg mx-auto">
              <div className="rounded-3xl border border-amber-500/40 bg-[var(--pc-surface)] p-6 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
                    <ShieldAlert className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="font-display text-lg font-extrabold">Operations Access Locked</h2>
                    <p className="text-xs text-[var(--pc-muted)]">
                      Owner account detected, but required Firestore permission gates are incomplete.
                    </p>
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-[var(--pc-bg)] border border-[var(--pc-border)] text-xs space-y-2">
                  <div>
                    Email status:{' '}
                    <span className={user.emailVerified ? 'text-emerald-500 font-bold' : 'text-amber-500 font-bold'}>
                      {user.emailVerified ? 'Verified' : 'Not yet verified'}
                    </span>
                  </div>
                  <div>
                    Active DB:{' '}
                    <code className="text-[var(--pc-text)]">(default)</code>
                  </div>
                  <div className="font-mono text-[11px] break-all text-[var(--pc-muted)]">
                    UID: {user.uid}
                  </div>
                  <div className="pt-1 border-t border-[var(--pc-border)]">
                    <div className="font-semibold text-amber-500 mb-1">Missing Gate Codes:</div>
                    <div className="flex flex-wrap gap-1.5">
                      {(ownerSession.missingCodes && ownerSession.missingCodes.length > 0
                        ? ownerSession.missingCodes
                        : ['missing_email_verified', 'missing_admins_doc', 'missing_custom_claim']
                      ).map((code) => (
                        <span
                          key={code}
                          className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-500 font-mono text-[11px] font-semibold"
                        >
                          {code}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="text-xs text-[var(--pc-muted)] leading-relaxed space-y-1.5">
                  <p>
                    1. If unverified, click <strong className="text-[var(--pc-text)]">Send Verification Email</strong>, open the link, then tap{' '}
                    <strong className="text-[var(--pc-text)]">Re-check Permissions</strong>.
                  </p>
                  <p>
                    2. Or create a document at <code className="text-[var(--pc-text)]">admins/{user.uid}</code> in the{' '}
                    <code className="text-[var(--pc-text)]">(default)</code> Firestore database with{' '}
                    <code className="text-[var(--pc-text)]">{'{ "role": "owner_admin", "active": true }'}</code>.
                  </p>
                  <p>
                    3. Ensure latest <code className="text-[var(--pc-text)]">firestore.rules</code> are deployed to{' '}
                    <code className="text-[var(--pc-text)]">pulse-messenger-75929</code>.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {!user.emailVerified && (
                    <button
                      type="button"
                      onClick={handleSendVerifyEmail}
                      className="px-4 py-2 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold"
                    >
                      Send Verification Email
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={recheckOwnerAccess}
                    className="px-4 py-2 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white text-xs font-bold"
                  >
                    Re-check Permissions
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTab('home')}
                    className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-bold hover:bg-[var(--pc-hover)]"
                  >
                    Back to Feed
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>

        {/* RIGHT DISCOVERY SIDEBAR (Desktop/PC >= 1024px) */}
        {isDesktop && tab !== 'messages' && tab !== 'ops' && tab !== 'calls' && tab !== 'settings' && tab !== 'assistant' && (
          <aside className="hidden lg:block w-80 xl:w-[340px] shrink-0 px-5 py-3 space-y-4">
            <div className="sticky top-3 space-y-4">
              <div className="relative">
                <Search className="w-4 h-4 text-[var(--pc-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={globalSearch}
                  onChange={(e) => setGlobalSearch(e.target.value)}
                  placeholder="Search PulseChat"
                  className="w-full h-11 pl-10 pr-4 rounded-full bg-[var(--pc-surface-2)] text-sm outline-none focus:ring-2 focus:ring-[#1d9bf0]"
                />
              </div>

              <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3">
                <h3 className="font-display text-base font-extrabold">Community Lounges</h3>
                <button
                  type="button"
                  onClick={() => {
                    setActiveChat({
                      id: 'general',
                      type: 'public_general',
                      title: 'Community Lounge',
                      participantIds: [],
                      isPublic: true,
                    });
                    navigateTab('messages');
                  }}
                  className="w-full text-left py-1.5 hover:underline text-sm font-semibold"
                >
                  # Community Lounge
                </button>
                {Object.entries(publicRoomsMap)
                  .filter(([id]) => id !== 'general')
                  .slice(0, 3)
                  .map(([id, r]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setActiveChat({
                          id,
                          type: 'public_owner',
                          title: r.title || 'Lounge',
                          participantIds: [],
                          isPublic: true,
                        });
                        navigateTab('messages');
                      }}
                      className="w-full text-left py-1.5 hover:underline text-sm font-semibold truncate"
                    >
                      # {r.title || 'Lounge'}
                    </button>
                  ))}
              </div>

              <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3">
                <h3 className="font-display text-base font-extrabold">Who to follow</h3>
                {whoToFollow.length === 0 ? (
                  <p className="text-xs text-[var(--pc-muted)]">No new suggestions right now.</p>
                ) : (
                  whoToFollow.map((u) => (
                    <div key={u.uid} className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setProfileModalUid(u.uid)}
                        className="flex items-center gap-2.5 min-w-0 text-left"
                      >
                        <Avatar src={u.photoURL} name={u.displayName} size="sm" />
                        <div className="min-w-0">
                          <div className="text-sm font-bold truncate flex items-center gap-1">
                            <span className="truncate">{u.displayName}</span>
                            {verifiedMap[u.uid] && <VerifiedBadge size={14} />}
                          </div>
                          <div className="text-xs text-[var(--pc-muted)] truncate">
                            @{u.username || u.uid.slice(0, 8)}
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => followUser(u.uid)}
                        className="px-3 py-1 rounded-full bg-[var(--pc-text)] text-[var(--pc-bg)] text-xs font-bold shrink-0"
                      >
                        Follow
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* MOBILE BOTTOM NAVIGATION (< 1024px, hidden inside active chat thread) */}
      {!isDesktop && !(tab === 'messages' && activeChat) && (
        <nav
          aria-label="Primary navigation"
          className="lg:hidden fixed bottom-0 left-0 right-0 pb-[env(safe-area-inset-bottom,0px)] min-h-16 bg-[var(--pc-bg)]/95 backdrop-blur-md border-t border-[var(--pc-border)] grid grid-cols-6 z-30"
        >
          {(
            [
              { id: 'home', label: 'Home', icon: <Home className="w-5 h-5" /> },
              { id: 'discover', label: 'Discover', icon: <Compass className="w-5 h-5" /> },
              { id: 'notifications', label: 'Alerts', icon: <Bell className="w-5 h-5" />, badge: unreadNotifCount },
              { id: 'messages', label: 'Messages', icon: <Mail className="w-5 h-5" />, badge: unreadMessages },
              { id: 'calls', label: 'Calls', icon: <Phone className="w-5 h-5" /> },
              { id: 'people', label: 'People', icon: <Users className="w-5 h-5" /> },
            ] as Array<{ id: NavTab; label: string; icon: React.ReactNode; badge?: number }>
          ).map((it) => (
            <button
              key={it.id}
              type="button"
              onClick={() => navigateTab(it.id)}
              className={`relative min-h-[56px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold ${
                tab === it.id ? 'text-[#1d9bf0]' : 'text-[var(--pc-muted)]'
              }`}
            >
              {it.icon}
              <span>{it.label}</span>
              {it.badge ? (
                <span className="absolute top-1.5 right-2.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[#1d9bf0] text-white text-[9px] font-bold flex items-center justify-center">
                  {it.badge > 99 ? '99+' : it.badge}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
      )}

      {/* Mobile Floating Compose FAB */}
      {!isDesktop && tab === 'home' && (
        <button
          type="button"
          onClick={() => setComposeModalOpen(true)}
          aria-label="New post"
          className="lg:hidden fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-30 w-14 h-14 rounded-full bg-[#1d9bf0] text-white shadow-lg flex items-center justify-center"
        >
          <Feather className="w-6 h-6" />
        </button>
      )}

      {/* Compose Post Modal */}
      {composeModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setComposeModalOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-start justify-center p-4 pt-16"
        >
          <div className="w-full max-w-lg rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-bg)] overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-[var(--pc-border)] flex items-center justify-between">
              <span className="font-display font-bold text-sm">New Post</span>
              <button
                type="button"
                onClick={() => setComposeModalOpen(false)}
                aria-label="Close"
                className="p-1.5 rounded-full hover:bg-[var(--pc-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <PostComposer
              uid={user.uid}
              profile={meProfile}
              onToast={showToast}
              onOptimisticCreate={handleOptimisticCreate}
              onReconcilePost={handleReconcilePost}
              onPosted={() => setComposeModalOpen(false)}
              autoFocus
            />
          </div>
        </div>
      )}

      {/* Profile Modal */}
      {profileModalUid && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setProfileModalUid(null);
          }}
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg max-h-[88vh] overflow-y-auto pc-scroll rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-2xl">
            <ProfileView
              targetUid={profileModalUid}
              meUid={user.uid}
              usersMap={usersMap}
              verifiedMap={verifiedMap}
              followsList={followsList}
              posts={mergedPosts.filter((p) => !hiddenPostSet.has(p.id))}
              blockedIds={blockedIds}
              bookmarks={bookmarks}
              onToggleBookmark={toggleBookmark}
              onFollow={followUser}
              onAcceptFollow={acceptFollow}
              onCancelOrDecline={cancelOrDeclineFollow}
              onUnfollow={unfollowUser}
              onOpenDm={openOrCreateDm}
              onStartCall={(uid) => {
                setProfileModalUid(null);
                startCall(uid);
              }}
              onOpenProfile={(uid) => setProfileModalUid(uid)}
              onOpenLightbox={(src) => setLightboxSrc(src)}
              onToast={showToast}
              myVerificationRequest={myVerificationRequest}
              onOpenPremium={() => {
                setProfileModalUid(null);
                navigateTab('premium');
              }}
              onClose={() => setProfileModalUid(null)}
              isOnline={isOnline}
              getPresenceText={getPresenceText}
            />
          </div>
        </div>
      )}

      {/* Image Lightbox */}
      {lightboxSrc && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxSrc(null)}
          className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center gap-4 p-4"
        >
          <img
            src={lightboxSrc}
            alt="Full preview"
            className="max-w-[92vw] max-h-[80vh] rounded-2xl object-contain"
          />
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            className="px-5 py-2 rounded-full bg-white text-black text-xs font-bold"
          >
            Close
          </button>
        </div>
      )}

      {/* WebRTC 1-on-1 Audio Call Overlay */}
      <CallOverlay
        session={activeCall}
        elapsedSec={callElapsedSec}
        onAccept={acceptIncomingCall}
        onDecline={() => cleanupCall(true, 'declined', 'Declined by recipient')}
        onHangup={() => {
          playMicroTone(460, 260, 0.12);
          cleanupCall(true, activeCall?.connectedAt ? 'ended' : 'missed', 'Hung up by user');
        }}
        onDismissFailed={() => cleanupCall(false)}
        onRetry={(policy) => {
          const peerUid = activeCallRef.current?.peerUid;
          const chatId = activeCallRef.current?.chatId;
          if (!peerUid) return;
          cleanupCall(false);
          startCall(peerUid, chatId, policy);
        }}
        onFallbackVoiceNote={(peerUid) => {
          cleanupCall(false);
          openOrCreateDm(peerUid).then(() => {
            showToast('Tap the mic icon in chat to send a voice note.');
          });
        }}
        onToggleMute={() => {
          if (!activeCallRef.current) return;
          const muted = !activeCallRef.current.muted;
          localStreamRef.current?.getAudioTracks().forEach((t) => {
            t.enabled = !muted;
          });
          updateActiveSession({ muted });
        }}
        onToggleSpeaker={() => {
          if (!activeCallRef.current) return;
          const speakerOn = !activeCallRef.current.speakerOn;
          applyAudioOutputRoute(remoteAudioRef.current, speakerOn)
            .then((route) => updateActiveSession({ speakerOn, audioRoute: route }))
            .catch(() => updateActiveSession({ speakerOn }));
        }}
      />
    </div>
  );
}
