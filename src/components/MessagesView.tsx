import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  ArrowLeft,
  ChevronDown,
  Flag,
  Image as ImageIcon,
  MessageSquarePlus,
  Mic,
  MoreHorizontal,
  Phone,
  Plus,
  Reply,
  Search,
  Send,
  Smile,
  SmilePlus,
  Square,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { db, FIREBASE_CONFIG, mapFirestoreError } from '../firebase';
import { CAPS, ChatMessage, FollowEdge, InboxItem, TypingRecord, UserProfile } from '../types';
import {
  compressImage,
  fmtDur,
  fmtShort,
  fmtTime,
  formatTypingLabel,
  playMicroTone,
  safeMediaUrl,
  toMillis,
  TYPING_STALE_MS,
} from '../utils/media';
import {
  computeMessageReactionSummary,
  messageEntityKey,
  reactionCoordinator,
  ReactionSummary,
  useReactionOverride,
} from '../utils/reactions';
import { Avatar, VerifiedBadge } from './Avatar';
import { ReactionSummaryCluster, ReactionTrigger, ReactorsModal } from './ReactionUI';

interface MessagesViewProps {
  meUid: string;
  meProfile: UserProfile;
  usersMap: Record<string, UserProfile>;
  followsList?: FollowEdge[];
  verifiedMap?: Record<string, boolean>;
  blockedIds?: Set<string>;
  inboxMap: Record<string, InboxItem>;
  publicRoomsMap: Record<string, { title?: string; ownerUid?: string; updatedAt?: unknown }>;
  activeChat: InboxItem | null;
  onSelectChat: (chat: InboxItem | null) => void;
  isMutualFollow: (uid: string) => boolean;
  isBlocked: (uid: string) => boolean;
  isOnline: (uid: string) => boolean;
  getPresenceText: (uid: string) => string | null;
  mutualUids: string[];
  onOpenDm: (uid: string) => void;
  onStartCall: (peerUid: string, chatId: string, callType?: 'audio' | 'video') => void;
  onOpenProfile: (uid: string) => void;
  onOpenLightbox: (src: string) => void;
  onMessageTelemetry?: (meta: { chatId: string; isPublic: boolean; isRequest: boolean }) => void;
  onReportMessage?: (msg: ChatMessage, chat: InboxItem) => void;
  onToast: (msg: string) => void;
}

const TypingDots: React.FC<{ className?: string }> = ({ className = 'bg-[#1d9bf0]' }) => (
  <span className="inline-flex items-center gap-0.5 shrink-0" aria-hidden="true">
    <span className={`w-1.5 h-1.5 rounded-full ${className} animate-bounce [animation-delay:0ms]`} />
    <span className={`w-1.5 h-1.5 rounded-full ${className} animate-bounce [animation-delay:150ms]`} />
    <span className={`w-1.5 h-1.5 rounded-full ${className} animate-bounce [animation-delay:300ms]`} />
  </span>
);

const EMPTY_BLOCKED = new Set<string>();

interface MessageBubbleRowProps {
  m: ChatMessage;
  mine: boolean;
  meUid: string;
  activeChat: InboxItem;
  blockedIds: Set<string>;
  showReceipt: boolean;
  seen: boolean;
  onReply: (r: { id: string; senderName: string; text: string }) => void;
  onUnsend: (m: ChatMessage) => void;
  onReport?: (m: ChatMessage, chat: InboxItem) => void;
  onOpenLightbox: (src: string) => void;
  onOpenReactors: (summary: ReactionSummary) => void;
  onToast: (msg: string) => void;
}

const MessageBubbleRow: React.FC<MessageBubbleRowProps> = React.memo(
  ({
    m,
    mine,
    meUid,
    activeChat,
    blockedIds,
    showReceipt,
    seen,
    onReply,
    onUnsend,
    onReport,
    onOpenLightbox,
    onOpenReactors,
    onToast,
  }) => {
    const entityKey = messageEntityKey(m.id);
    const override = useReactionOverride(entityKey);

    const serverUserReaction = useMemo(() => {
      let found: string | null = null;
      Object.entries(m.reactions || {}).forEach(([emoji, list]) => {
        if (Array.isArray(list) && list.includes(meUid)) found = emoji;
      });
      return found;
    }, [m.reactions, meUid]);

    useEffect(() => {
      reactionCoordinator.reconcileWithServer(entityKey, serverUserReaction);
    }, [entityKey, serverUserReaction]);

    const summary = useMemo(
      () => computeMessageReactionSummary(m.reactions, meUid, blockedIds, override),
      [m.reactions, meUid, blockedIds, override]
    );

    const colName: 'chats' | 'publicRooms' = activeChat.isPublic ? 'publicRooms' : 'chats';
    const imgSrc = safeMediaUrl(m.imageDataUrl, 'image');
    const audSrc = safeMediaUrl(m.audioDataUrl, 'audio');
    const msgMs = toMillis(m.createdAt) || toMillis(m.clientCreatedAt);

    const handleQuickToggle = () => {
      reactionCoordinator.mutateMessageReaction({
        collectionName: colName,
        chatId: activeChat.id,
        messageId: m.id,
        viewerUid: meUid,
        currentUserReaction: summary.userReaction,
        mode: 'quick_like',
        silent: Boolean(m.silent),
        onError: onToast,
      });
    };

    const handleSelectEmoji = (emoji: string) => {
      reactionCoordinator.mutateMessageReaction({
        collectionName: colName,
        chatId: activeChat.id,
        messageId: m.id,
        viewerUid: meUid,
        currentUserReaction: summary.userReaction,
        mode: 'select',
        emoji,
        silent: Boolean(m.silent),
        onError: onToast,
      });
    };

    return (
      <div className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
        {m.replyTo && !m.deleted && (
          <div className="text-[11px] text-[var(--pc-muted)] bg-[var(--pc-surface-2)] px-2.5 py-1 rounded-lg mb-1 max-w-xs truncate">
            {m.replyTo.senderName}: {m.replyTo.text}
          </div>
        )}
        <div className={`group flex items-center gap-1 max-w-[84%] ${mine ? 'flex-row' : 'flex-row-reverse'}`}>
          {!m.deleted && (
            <div className="flex items-center gap-0.5 opacity-75 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
              {mine && (
                <button
                  type="button"
                  onClick={() => onUnsend(m)}
                  aria-label="Unsend"
                  className="p-1 rounded-full text-[var(--pc-muted)] hover:text-rose-500"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              {!mine && onReport && (
                <button
                  type="button"
                  onClick={() => onReport(m, activeChat)}
                  aria-label="Report message"
                  title="Report message"
                  className="p-1 rounded-full text-[var(--pc-muted)] hover:text-amber-500"
                >
                  <Flag className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onReply({
                    id: m.id,
                    senderName: mine ? 'yourself' : m.senderName || 'User',
                    text: m.text || 'Media',
                  })
                }
                aria-label="Reply"
                className="p-1 rounded-full text-[var(--pc-muted)] hover:text-[#1d9bf0]"
              >
                <Reply className="w-3.5 h-3.5" />
              </button>
              <ReactionTrigger
                variant="inbox"
                activeEmoji={summary.userReaction}
                iconFallback={<SmilePlus className="w-3.5 h-3.5" />}
                onQuickToggle={handleQuickToggle}
                onSelectEmoji={handleSelectEmoji}
              />
            </div>
          )}

          <div
            onDoubleClick={!m.deleted ? handleQuickToggle : undefined}
            className={`relative px-3.5 py-2 rounded-2xl text-sm leading-relaxed break-words select-text ${
              m.deleted
                ? 'border border-dashed border-[var(--pc-border)] text-[var(--pc-muted)] italic'
                : mine
                ? 'bg-[#1d9bf0] text-white rounded-br-sm'
                : 'bg-[var(--pc-surface-2)] text-[var(--pc-text)] rounded-bl-sm'
            }`}
          >
            {m.deleted ? (
              'Message unsent'
            ) : (
              <>
                {imgSrc && (
                  <img
                    src={imgSrc}
                    alt="Shared photo"
                    onClick={() => onOpenLightbox(imgSrc)}
                    className="max-w-[240px] rounded-xl cursor-zoom-in mb-1"
                  />
                )}
                {audSrc && <audio controls src={audSrc} className="max-w-[220px] h-9" />}
                {m.text && <span>{m.text}</span>}
                {m.silent && (
                  <span className="ml-1.5 text-[10px] opacity-75 align-middle">(silent)</span>
                )}
              </>
            )}

            {!m.deleted && summary.totalCount > 0 && (
              <div className={`absolute -bottom-2.5 ${mine ? 'right-2' : 'left-2'} z-10`}>
                <ReactionSummaryCluster
                  summary={summary}
                  compact
                  onClick={() => onOpenReactors(summary)}
                />
              </div>
            )}
          </div>
        </div>
        <span className="text-[11px] text-[var(--pc-muted)] mt-1 tabular-nums">
          {fmtTime(msgMs)}
          {showReceipt ? (seen ? ' · ✓✓ Seen' : ' · ✓ Sent') : ''}
        </span>
      </div>
    );
  }
);

export const MessagesView: React.FC<MessagesViewProps> = ({
  meUid,
  meProfile,
  usersMap,
  followsList = [],
  verifiedMap,
  blockedIds = EMPTY_BLOCKED,
  inboxMap,
  publicRoomsMap,
  activeChat,
  onSelectChat,
  isMutualFollow,
  isBlocked,
  isOnline,
  getPresenceText,
  mutualUids,
  onOpenDm,
  onStartCall,
  onOpenProfile,
  onOpenLightbox,
  onMessageTelemetry,
  onReportMessage,
  onToast,
}) => {
  const [filter, setFilter] = useState<'all' | 'unread' | 'requests' | 'lounges'>('all');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [suggestedSnoozed, setSuggestedSnoozed] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [receipts, setReceipts] = useState<Record<string, { lastReadAt?: number }>>({});
  const [typingByChat, setTypingByChat] = useState<Record<string, Record<string, TypingRecord>>>({});
  const [typingNowTick, setTypingNowTick] = useState(() => Date.now());
  const [reconnectGen, setReconnectGen] = useState(0);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<{ id: string; senderName: string; text: string } | null>(null);
  const [modalSummary, setModalSummary] = useState<ReactionSummary | null>(null);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);

  const QUICK_EMOJIS = ['😀', '😂', '❤️', '🔥', '👍', '👏', '😮', '😢', '🎉', '🙏', '✨', '💯', '😎', '🤝', '🫶', '🙌'];
  const QUICK_GIF_PACK = [
    { label: 'Wave', text: '👋 Hey there!' },
    { label: 'Celebrate', text: '🎉 Let’s go!' },
    { label: 'Love it', text: '❤️ Love this!' },
    { label: 'Laughing', text: '😂 That is hilarious!' },
    { label: 'Approved', text: '👍 Sounds good!' },
    { label: 'Fire', text: '🔥 Amazing!' },
  ];

  const lastTypingSentRef = useRef(0);
  const typingIdleTimerRef = useRef<number | null>(null);
  const activeTypingTargetRef = useRef<{ col: 'chats' | 'publicRooms'; id: string } | null>(null);

  const imgInputRef = useRef<HTMLInputElement>(null);
  const msgEndRef = useRef<HTMLDivElement>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const recCancelRef = useRef(false);

  const rawEntries: InboxItem[] = [
    ...Object.entries(inboxMap).map(([id, d]): InboxItem => {
      const chatType = d.type || 'dm';
      const pIds =
        d.participantIds && d.participantIds.length > 0
          ? d.participantIds
          : chatType === 'dm' && id.includes('__')
          ? id.split('__')
          : [];
      const peerUid = chatType === 'dm' ? pIds.find((u) => u !== meUid) || null : null;
      const peer = peerUid ? usersMap[peerUid] : undefined;
      const isReq = Boolean(chatType === 'dm' && peerUid && !isMutualFollow(peerUid));
      return {
        ...d,
        id,
        type: chatType,
        participantIds: pIds,
        title: peer?.displayName || d.title || 'Conversation',
        photoURL: peer?.photoURL || d.photoURL || '',
        peerUid,
        messageRequest: isReq,
        isPublic: false,
      };
    }),
    {
      id: 'general',
      type: 'public_general' as const,
      title: 'Community Lounge',
      participantIds: [],
      lastText: 'Public room · No private Seen receipts',
      updatedAt: publicRoomsMap.general?.updatedAt || 0,
      isPublic: true,
    },
    ...Object.entries(publicRoomsMap)
      .filter(([rid]) => rid !== 'general')
      .map(([rid, r]): InboxItem => ({
        id: rid,
        type: 'public_owner' as const,
        title: r.title || 'Public Lounge',
        participantIds: [],
        lastText: 'Public lounge',
        updatedAt: r.updatedAt || 0,
        isPublic: true,
      })),
  ];

  const entries: InboxItem[] = rawEntries
    .filter((item) => {
      if (filter === 'requests') return item.messageRequest;
      if (filter === 'unread') return (item.unreadCount || 0) > 0;
      if (filter === 'lounges') return Boolean(item.isPublic);
      if (item.messageRequest) return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return item.title.toLowerCase().includes(q) || (item.lastText || '').toLowerCase().includes(q);
    })
    .sort((a, b) => toMillis(b.updatedAt) - toMillis(a.updatedAt));

  const typingTargetsKey = useMemo(() => {
    const ids = new Set<string>();
    Object.keys(inboxMap).forEach((id) => ids.add(`chats:${id}`));
    ids.add('publicRooms:general');
    if (activeChat) {
      ids.add(`${activeChat.isPublic ? 'publicRooms' : 'chats'}:${activeChat.id}`);
    }
    return [...ids].sort().join('|');
  }, [inboxMap, activeChat?.id, activeChat?.isPublic]);

  // Reconnect & cleanup listener
  useEffect(() => {
    const handleOnline = () => {
      setTypingNowTick(Date.now());
      setReconnectGen((g) => g + 1);
    };
    const handleOffline = () => {
      setTypingByChat({});
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Subscribe to typing collections across ALL inbox conversations + active/public rooms
  useEffect(() => {
    if (!typingTargetsKey) {
      setTypingByChat({});
      return;
    }
    const entriesList = typingTargetsKey.split('|').filter(Boolean);
    const activeIds = new Set(entriesList.map((e) => e.split(':')[1]));
    setTypingByChat((prev) => {
      const next: Record<string, Record<string, TypingRecord>> = {};
      Object.entries(prev).forEach(([cid, val]) => {
        if (activeIds.has(cid)) next[cid] = val;
      });
      return next;
    });

    const unsubs = entriesList.map((token) => {
      const [col, cid] = token.split(':') as ['chats' | 'publicRooms', string];
      return onSnapshot(
        collection(db, col, cid, 'typing'),
        (snap) => {
          const map: Record<string, TypingRecord> = {};
          snap.docs.forEach((d) => {
            const data = d.data() as Partial<TypingRecord>;
            if (data.typing) {
              map[d.id] = {
                uid: d.id,
                displayName: data.displayName || usersMap[d.id]?.displayName || 'User',
                typing: true,
                updatedAt: toMillis(data.updatedAt) || Date.now(),
              };
            }
          });
          setTypingNowTick(Date.now());
          setTypingByChat((prev) => ({ ...prev, [cid]: map }));
        },
        () => {
          setTypingByChat((prev) => {
            if (!prev[cid]) return prev;
            const next = { ...prev };
            delete next[cid];
            return next;
          });
        }
      );
    });

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [typingTargetsKey, reconnectGen]);

  // Auto-expire incoming typing entries after TYPING_STALE_MS (4.5s)
  const hasAnyRemoteTyping = useMemo(
    () =>
      Object.values(typingByChat).some((room) =>
        Object.values(room).some(
          (t) => t.uid !== meUid && t.typing && typingNowTick - t.updatedAt < TYPING_STALE_MS
        )
      ),
    [typingByChat, meUid, typingNowTick]
  );

  useEffect(() => {
    if (!hasAnyRemoteTyping) return;
    const id = window.setInterval(() => setTypingNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasAnyRemoteTyping]);

  // Immediately clear stale inbox typing previews when a non-open conversation receives a new message
  useEffect(() => {
    setTypingByChat((prev) => {
      let changed = false;
      const next = { ...prev };
      Object.entries(inboxMap).forEach(([cid, item]) => {
        const room = next[cid];
        if (!room) return;
        const msgMs = toMillis(item.updatedAt);
        if (!msgMs) return;
        const sender = item.lastSenderId;
        if (sender && room[sender] && room[sender].updatedAt <= msgMs) {
          const nextRoom = { ...room };
          delete nextRoom[sender];
          next[cid] = nextRoom;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [inboxMap]);

  const getActiveTypers = (
    chatId: string,
    chatType?: InboxItem['type'],
    participantIds?: string[],
    revoked?: boolean
  ): TypingRecord[] => {
    const room = typingByChat[chatId];
    if (!room) return [];
    if (chatType === 'dm') {
      const pUid = (participantIds || []).find((u) => u !== meUid);
      if (pUid && (isBlocked(pUid) || (revoked && !isMutualFollow(pUid)))) return [];
    }
    return Object.values(room)
      .filter((t) => {
        if (t.uid === meUid || !t.typing) return false;
        if (isBlocked(t.uid)) return false;
        return typingNowTick - t.updatedAt < TYPING_STALE_MS;
      })
      .map((t) => ({
        ...t,
        displayName: usersMap[t.uid]?.displayName || t.displayName || 'User',
      }));
  };

  useEffect(() => {
    if (!activeChat) {
      setMessages([]);
      setReceipts({});
      return;
    }
    const msgsCol = activeChat.isPublic
      ? collection(db, 'publicRooms', activeChat.id, 'messages')
      : collection(db, 'chats', activeChat.id, 'messages');

    const unsubM = onSnapshot(
      query(msgsCol, orderBy('createdAt', 'desc'), limit(120)),
      (snap) => {
        const rows: ChatMessage[] = snap.docs
          .map((d) => {
            const data = d.data() as ChatMessage;
            return {
              ...data,
              id: d.id,
              _sortMs: toMillis(data.createdAt) || toMillis(data.clientCreatedAt) || 0,
            };
          })
          .sort((a, b) => (a._sortMs || 0) - (b._sortMs || 0));
        setMessages(rows);
        setTimeout(() => msgEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 60);

        const latest = rows[rows.length - 1];
        if (latest) {
          // Immediately clear stale typing indicator when a message arrives from that sender
          const latestMs = toMillis(latest.createdAt) || toMillis(latest.clientCreatedAt) || Date.now();
          setTypingByChat((prev) => {
            const room = prev[activeChat.id];
            const entry = room?.[latest.senderId];
            if (!entry || entry.updatedAt > latestMs) return prev;
            const nextRoom = { ...room };
            delete nextRoom[latest.senderId];
            return { ...prev, [activeChat.id]: nextRoom };
          });
        }
        if (!activeChat.isPublic && latest) {
          const latestMs = toMillis(latest.createdAt) || toMillis(latest.clientCreatedAt) || Date.now();
          setDoc(
            doc(db, 'chats', activeChat.id, 'readReceipts', meUid),
            { uid: meUid, lastReadAt: Math.max(Date.now(), latestMs), lastReadMessageId: latest.id },
            { merge: true }
          ).catch(() => {});
          getDoc(doc(db, 'users', meUid, 'inbox', activeChat.id))
            .then((s) => {
              if (s.exists() && (s.data().unreadCount || 0) > 0) {
                updateDoc(doc(db, 'users', meUid, 'inbox', activeChat.id), { unreadCount: 0 }).catch(() => {});
              }
            })
            .catch(() => {});
        }
      },
      (err) => onToast(mapFirestoreError(err, 'messages'))
    );

    let unsubR = () => {};
    if (!activeChat.isPublic) {
      unsubR = onSnapshot(
        collection(db, 'chats', activeChat.id, 'readReceipts'),
        (snap) => {
          const map: Record<string, { lastReadAt?: number }> = {};
          snap.docs.forEach((d) => {
            map[d.id] = d.data() as { lastReadAt?: number };
          });
          setReceipts(map);
        },
        () => {}
      );
    }

    return () => {
      unsubM();
      unsubR();
    };
  }, [activeChat?.id, activeChat?.isPublic, meUid]);

  const peerUid = activeChat?.type === 'dm' ? activeChat.participantIds.find((u) => u !== meUid) || null : null;
  const dmBlocked = Boolean(peerUid && isBlocked(peerUid));
  const dmRevoked = Boolean(peerUid && activeChat?.revokedByUnfollow && !isMutualFollow(peerUid));
  const isReq = Boolean(peerUid && !isMutualFollow(peerUid) && !dmRevoked);
  const canCall = Boolean(peerUid && !dmBlocked && isMutualFollow(peerUid));

  const emitTypingStop = (override?: { col: 'chats' | 'publicRooms'; id: string } | null) => {
    if (typingIdleTimerRef.current) {
      clearTimeout(typingIdleTimerRef.current);
      typingIdleTimerRef.current = null;
    }
    lastTypingSentRef.current = 0;
    const target = override ?? activeTypingTargetRef.current;
    if (!override) activeTypingTargetRef.current = null;
    if (!target) return;
    deleteDoc(doc(db, target.col, target.id, 'typing', meUid)).catch(() => {});
  };

  const emitTypingStart = (chat: InboxItem) => {
    const col: 'chats' | 'publicRooms' = chat.isPublic ? 'publicRooms' : 'chats';
    const target = { col, id: chat.id };
    activeTypingTargetRef.current = target;
    const now = Date.now();
    if (now - lastTypingSentRef.current >= 1500) {
      lastTypingSentRef.current = now;
      setDoc(
        doc(db, col, chat.id, 'typing', meUid),
        {
          uid: meUid,
          displayName: meProfile.displayName || 'User',
          typing: true,
          updatedAt: now,
        },
        { merge: true }
      ).catch(() => {});
    }
    if (typingIdleTimerRef.current) clearTimeout(typingIdleTimerRef.current);
    typingIdleTimerRef.current = window.setTimeout(() => {
      emitTypingStop(target);
      if (
        activeTypingTargetRef.current?.id === target.id &&
        activeTypingTargetRef.current?.col === target.col
      ) {
        activeTypingTargetRef.current = null;
      }
    }, 3500);
  };

  // Stop outgoing typing on chat change, background/pagehide, or unmount
  useEffect(() => {
    const target = activeChat
      ? { col: (activeChat.isPublic ? 'publicRooms' : 'chats') as 'chats' | 'publicRooms', id: activeChat.id }
      : null;
    const onHidden = () => {
      if (document.hidden) emitTypingStop();
    };
    const onHide = () => emitTypingStop();
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onHide);
      if (target) emitTypingStop(target);
    };
  }, [activeChat?.id, activeChat?.isPublic, meUid]);

  const sendPayload = async (extra?: { imageDataUrl?: string; audioDataUrl?: string; durationSec?: number }) => {
    if (!activeChat || sending || dmBlocked || dmRevoked) return;
    let cleanText = text.trim();
    if (!cleanText && !extra) return;
    const isSilent = /^\/silent\b/i.test(cleanText);
    if (isSilent) {
      cleanText = cleanText.replace(/^\/silent\s*/i, '').trim();
      if (!cleanText && !extra) return;
    }
    emitTypingStop();
    setSending(true);
    setText('');
    const currentReply = replyTo;
    setReplyTo(null);
    const nowMs = Date.now();
    const msgsCol = activeChat.isPublic
      ? collection(db, 'publicRooms', activeChat.id, 'messages')
      : collection(db, 'chats', activeChat.id, 'messages');
    const dmPeerUid = activeChat.type === 'dm' ? activeChat.peerUid || activeChat.participantIds.find((u) => u !== meUid) || null : null;
    const effectiveParticipants =
      activeChat.type === 'dm' && dmPeerUid
        ? [meUid, dmPeerUid].sort()
        : activeChat.participantIds.length >= 2
        ? activeChat.participantIds
        : [meUid];
    let failingPath = activeChat.isPublic
      ? `publicRooms/${activeChat.id}/messages`
      : `chats/${activeChat.id}/messages`;
    try {
      if (!activeChat.isPublic && effectiveParticipants.length >= 2) {
        failingPath = `chats/${activeChat.id}`;
        await setDoc(
          doc(db, 'chats', activeChat.id),
          {
            type: activeChat.type,
            participantIds: effectiveParticipants,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      failingPath = activeChat.isPublic
        ? `publicRooms/${activeChat.id}/messages`
        : `chats/${activeChat.id}/messages`;
      await addDoc(msgsCol, {
        chatId: activeChat.id,
        type: extra?.imageDataUrl ? 'image' : extra?.audioDataUrl ? 'voice' : 'text',
        senderId: meUid,
        senderName: meProfile.displayName || 'User',
        text: cleanText,
        reactions: {},
        ...(isSilent ? { silent: true } : {}),
        ...(isReq ? { isRequest: true } : {}),
        ...(currentReply ? { replyTo: currentReply } : {}),
        ...(extra || {}),
        createdAt: serverTimestamp(),
        clientCreatedAt: nowMs,
      });
      playMicroTone(420, 760, 0.08, isSilent);
      onMessageTelemetry?.({
        chatId: activeChat.id,
        isPublic: Boolean(activeChat.isPublic),
        isRequest: isReq,
      });
      const preview = (cleanText || (extra?.imageDataUrl ? 'Sent a photo' : 'Voice message')).slice(0, 180);
      if (!activeChat.isPublic) {
        setDoc(
          doc(db, 'chats', activeChat.id),
          { updatedAt: serverTimestamp(), lastText: preview, lastSenderId: meUid },
          { merge: true }
        ).catch((metaErr) => {
          const code = (metaErr as { code?: string })?.code || 'unknown';
          console.error('[PulseChat sendMessage:chatMeta]', {
            db: FIREBASE_CONFIG.firestoreDatabaseId,
            path: `chats/${activeChat.id}`,
            code,
            message: (metaErr as Error)?.message,
          });
        });
        effectiveParticipants.forEach((uid) => {
          const inboxPath = `users/${uid}/inbox/${activeChat.id}`;
          setDoc(
            doc(db, 'users', uid, 'inbox', activeChat.id),
            {
              lastText: preview,
              lastSenderId: meUid,
              updatedAt: nowMs,
              participantIds: effectiveParticipants,
              type: activeChat.type,
              unreadCount: uid === meUid ? 0 : increment(1),
              ...(isReq ? { messageRequest: true } : { messageRequest: false, revokedByUnfollow: false }),
            },
            { merge: true }
          ).catch((inboxErr) => {
            const code = (inboxErr as { code?: string })?.code || 'unknown';
            console.error('[PulseChat sendMessage:inbox]', {
              db: FIREBASE_CONFIG.firestoreDatabaseId,
              path: inboxPath,
              code,
              message: (inboxErr as Error)?.message,
            });
            onToast(`Inbox sync failed on ${inboxPath} [${code}]`);
          });
        });
      }
    } catch (err) {
      const code = (err as { code?: string })?.code || 'unknown';
      console.error('[PulseChat sendMessage]', {
        db: FIREBASE_CONFIG.firestoreDatabaseId,
        path: failingPath,
        code,
        message: (err as Error)?.message,
        uid: meUid,
        chatId: activeChat.id,
        isReq,
        participants: effectiveParticipants,
      });
      onToast(`${mapFirestoreError(err, failingPath)} [${code}]`);
    } finally {
      setSending(false);
    }
  };

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const url = await compressImage(file, CAPS.CHAT_IMG_BYTES, 960);
      await sendPayload({ imageDataUrl: url });
    } catch (err) {
      onToast((err as Error).message);
    }
  };

  const toggleVoice = async () => {
    if (recording && recRef.current) {
      recCancelRef.current = false;
      recRef.current.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      onToast('Voice recording is not supported here.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = [];
      const mr = new MediaRecorder(stream);
      recRef.current = mr;
      recCancelRef.current = false;
      const started = Date.now();
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      mr.onstop = () => {
        if (recTimerRef.current) clearInterval(recTimerRef.current);
        setRecording(false);
        setRecSec(0);
        stream.getTracks().forEach((t) => t.stop());
        if (recCancelRef.current) return;
        const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
        if (blob.size > CAPS.VOICE_BYTES) {
          onToast('Voice clip exceeded 140 KB cap.');
          return;
        }
        const dur = Math.max(1, Math.min(15, Math.round((Date.now() - started) / 1000)));
        const fr = new FileReader();
        fr.onload = () => sendPayload({ audioDataUrl: String(fr.result || ''), durationSec: dur });
        fr.readAsDataURL(blob);
      };
      mr.start();
      setRecording(true);
      setRecSec(0);
      recTimerRef.current = window.setInterval(() => {
        const s = Math.floor((Date.now() - started) / 1000);
        setRecSec(s);
        if (s >= CAPS.VOICE_SEC && mr.state !== 'inactive') mr.stop();
      }, 300);
    } catch {
      onToast('Microphone permission denied.');
    }
  };

  const unsendMessage = async (m: ChatMessage) => {
    if (!activeChat) return;
    const ref = activeChat.isPublic
      ? doc(db, 'publicRooms', activeChat.id, 'messages', m.id)
      : doc(db, 'chats', activeChat.id, 'messages', m.id);
    try {
      await updateDoc(ref, { text: '', imageDataUrl: '', audioDataUrl: '', deleted: true });
    } catch (err) {
      onToast(mapFirestoreError(err, 'unsend'));
    }
  };

  const lastMine = [...messages].reverse().find((m) => m.senderId === meUid && !m.deleted);

  const activeTypers = activeChat
    ? getActiveTypers(activeChat.id, activeChat.type, activeChat.participantIds, activeChat.revokedByUnfollow)
    : [];

  useEffect(() => {
    if (activeTypers.length > 0) {
      msgEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeTypers.length]);

  const activeStripPeers = mutualUids
    .map((uid) => {
      const dmId = [meUid, uid].sort().join('__');
      const typing = getActiveTypers(dmId, 'dm', [meUid, uid]).length > 0;
      const online = isOnline(uid);
      return { uid, typing, online, profile: usersMap[uid] || { uid, displayName: 'User' } };
    })
    .filter((p) => p.online || p.typing)
    .sort((a, b) => Number(b.typing) - Number(a.typing));

  const renderHeaderSubtitle = () => {
    if (!activeChat) return null;
    if (activeTypers.length > 0) {
      return (
        <span className="inline-flex items-center gap-1.5 text-[#1d9bf0] font-semibold">
          <TypingDots />
          <span className="truncate">{formatTypingLabel(activeTypers, activeChat.type !== 'dm')}</span>
        </span>
      );
    }
    if (activeChat.isPublic) {
      return <span>Public Lounge · No private Seen receipts</span>;
    }
    if (peerUid) {
      const presenceText = getPresenceText(peerUid);
      if (presenceText === 'Active now') {
        return (
          <span className="inline-flex items-center gap-1.5 text-emerald-500 font-semibold">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            <span>Active now</span>
          </span>
        );
      }
      if (presenceText) {
        return <span>{presenceText}</span>;
      }
      if (isReq) {
        return <span>Message Request · Calls locked until mutual follow</span>;
      }
      return <span>Personal conversation</span>;
    }
    const onlineMembers = activeChat.participantIds.filter((u) => u !== meUid && isOnline(u)).length;
    return <span>{onlineMembers > 0 ? `${onlineMembers} active now` : 'Group conversation'}</span>;
  };

  return (
    <div
      className={`flex overflow-hidden ${
        activeChat
          ? 'h-[100dvh] lg:h-screen'
          : 'h-[calc(100dvh-64px-env(safe-area-inset-bottom,0px))] lg:h-screen'
      }`}
    >
      {/* Left Conversations List */}
      <div
        className={`w-full lg:w-80 xl:w-96 shrink-0 border-r border-[var(--pc-border)] flex flex-col min-w-0 ${
          activeChat ? 'hidden lg:flex' : 'flex'
        }`}
      >
        <div className="px-4 pb-3 pt-[max(0.85rem,env(safe-area-inset-top))] space-y-3">
          <div className="flex items-center justify-between gap-2 relative">
            <button
              type="button"
              onClick={() => {
                const firstSug = Object.values(usersMap).find(
                  (u) => u.uid !== meUid && !isBlocked(u.uid)
                );
                if (firstSug) onOpenDm(firstSug.uid);
                else onToast('Follow someone to start a new chat.');
              }}
              aria-label="New chat"
              title="New chat"
              className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[var(--pc-hover)] shrink-0"
            >
              <MessageSquarePlus className="w-5 h-5" />
            </button>
            <h2 className="font-display text-lg font-extrabold">Chat</h2>
            <div className="relative">
              <button
                type="button"
                onClick={() => setFilterMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-sm font-bold hover:bg-[var(--pc-hover)] capitalize whitespace-nowrap"
              >
                <span>{filter === 'all' ? 'All' : filter}</span>
                <ChevronDown className="w-4 h-4" />
              </button>
              {filterMenuOpen && (
                <div className="absolute right-0 top-full mt-1 w-40 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-xl p-1 z-30">
                  {(
                    [
                      { id: 'all', label: 'All chats' },
                      { id: 'unread', label: 'Unread' },
                      { id: 'requests', label: 'Requests' },
                      { id: 'lounges', label: 'Lounges' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => {
                        setFilter(f.id);
                        setFilterMenuOpen(false);
                      }}
                      className={`w-full px-3 py-2 rounded-xl text-left text-xs font-semibold transition-colors ${
                        filter === f.id
                          ? 'bg-[#1d9bf0]/15 text-[#1d9bf0]'
                          : 'hover:bg-[var(--pc-hover)]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-[var(--pc-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search"
              className="w-full h-10 pl-10 pr-4 rounded-full bg-[var(--pc-surface-2)] text-sm outline-none focus:ring-2 focus:ring-[#1d9bf0]"
            />
          </div>
        </div>

        {/* Top Active Now / Typing Strip */}
        {activeStripPeers.length > 0 && (
          <div className="px-3 py-2.5 border-b border-[var(--pc-border)] flex items-center gap-3 overflow-x-auto pc-scroll shrink-0">
            {activeStripPeers.map((peer) => {
              const firstName = (peer.profile.displayName || 'User').split(' ')[0];
              return (
                <button
                  key={peer.uid}
                  type="button"
                  onClick={() => onOpenDm(peer.uid)}
                  className="flex flex-col items-center gap-1 w-14 shrink-0 group"
                >
                  <div className="relative">
                    <Avatar
                      src={peer.profile.photoURL}
                      name={peer.profile.displayName}
                      size="md"
                      online={peer.online}
                    />
                    {peer.typing && (
                      <span
                        title="Typing..."
                        className="absolute -top-1 -right-1 px-1.5 py-0.5 rounded-full bg-[#1d9bf0] text-white shadow-sm flex items-center"
                      >
                        <TypingDots className="bg-white" />
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] font-medium truncate w-full text-center group-hover:text-[#1d9bf0]">
                    {firstName}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex-1 overflow-y-auto pc-scroll px-2 space-y-1">
          {entries.length === 0 ? (
            <p className="p-6 text-center text-sm text-[var(--pc-muted)]">No conversations found.</p>
          ) : (
            entries.map((item) => {
              const active = activeChat?.id === item.id;
              const rowTypers = getActiveTypers(
                item.id,
                item.type,
                item.participantIds,
                item.revokedByUnfollow
              );
              const isRowTyping = rowTypers.length > 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectChat(item)}
                  className={`w-full px-3 py-3 rounded-2xl flex items-center gap-3 text-left transition-colors ${
                    active ? 'bg-[var(--pc-surface-2)]' : 'hover:bg-[var(--pc-hover)]'
                  }`}
                >
                  <Avatar
                    src={item.photoURL}
                    name={item.title}
                    size="md"
                    variant={item.isPublic ? 'lounge' : item.type === 'group' ? 'group' : 'default'}
                    online={
                      item.peerUid
                        ? isOnline(item.peerUid)
                        : item.type === 'group' && item.participantIds.some((u) => u !== meUid && isOnline(u))
                    }
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-sm truncate flex items-center gap-1">
                        <span className="truncate">{item.title}</span>
                        {item.peerUid && verifiedMap?.[item.peerUid] && <VerifiedBadge size={13} />}
                      </span>
                      <span className="text-xs text-[var(--pc-muted)] tabular-nums shrink-0">
                        {fmtShort(item.updatedAt)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-0.5 h-4">
                      {isRowTyping ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1d9bf0] truncate leading-4">
                          <TypingDots />
                          <span className="truncate">
                            {formatTypingLabel(rowTypers, item.type !== 'dm')}
                          </span>
                        </span>
                      ) : item.peerUid && !item.lastText ? (
                        (() => {
                          const pt = getPresenceText(item.peerUid);
                          return (
                            <span
                              className={`text-xs truncate leading-4 ${
                                pt === 'Active now' ? 'text-emerald-500 font-semibold' : 'text-[var(--pc-muted)]'
                              }`}
                            >
                              {pt || 'Start messaging'}
                            </span>
                          );
                        })()
                      ) : (
                        <span className="text-xs text-[var(--pc-muted)] truncate leading-4 flex items-center gap-1.5">
                          <span className="truncate">{item.lastText || 'Start messaging'}</span>
                          {item.peerUid && (() => {
                            const pt = getPresenceText(item.peerUid);
                            if (!pt) return null;
                            return (
                              <span
                                className={`shrink-0 text-[10px] ${
                                  pt === 'Active now' ? 'text-emerald-500 font-semibold' : 'text-[var(--pc-muted)]'
                                }`}
                              >
                                · {pt === 'Active now' ? 'Active' : pt.replace(/^Active /, '')}
                              </span>
                            );
                          })()}
                        </span>
                      )}
                      {(item.unreadCount || 0) > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#1d9bf0] text-white text-[10px] font-bold tabular-nums shrink-0">
                          {item.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}

          {/* Suggested Contacts */}
          {(() => {
            if (filter !== 'all') return null;
            const openPeerSet = new Set(rawEntries.map((e) => e.peerUid).filter(Boolean));
            const suggested = Object.values(usersMap)
              .filter((u) => u.uid !== meUid && !isBlocked(u.uid) && !openPeerSet.has(u.uid))
              .slice(0, 6);
            if (suggested.length === 0) return null;
            return (
              <div className="pt-4 pb-3 px-2 space-y-2">
                <div className="flex items-center justify-between px-1">
                  <span className="text-sm font-bold text-[var(--pc-text)]">Suggested</span>
                  <button
                    type="button"
                    onClick={() => setSuggestedSnoozed((v) => !v)}
                    className="text-xs text-[var(--pc-muted)] hover:text-[var(--pc-text)]"
                  >
                    {suggestedSnoozed ? 'Show' : 'Snooze'}
                  </button>
                </div>
                {!suggestedSnoozed &&
                  suggested.map((u) => (
                    <div
                      key={u.uid}
                      className="flex items-center justify-between gap-2.5 px-1 py-1.5 rounded-xl hover:bg-[var(--pc-hover)]"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenProfile(u.uid)}
                        className="flex items-center gap-2.5 min-w-0 text-left flex-1"
                      >
                        <Avatar
                          src={u.photoURL}
                          name={u.displayName}
                          size="md"
                          online={isOnline(u.uid)}
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-bold truncate flex items-center gap-1">
                            <span className="truncate">{u.displayName}</span>
                            {verifiedMap?.[u.uid] && <VerifiedBadge size={13} />}
                          </div>
                          <div className="text-xs text-[var(--pc-muted)] truncate">
                            {isMutualFollow(u.uid) ? 'Mutual follow' : `@${u.username || u.uid.slice(0, 8)}`}
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenDm(u.uid)}
                        className="px-3.5 py-1.5 rounded-full bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] text-xs font-bold shrink-0"
                      >
                        Chat
                      </button>
                    </div>
                  ))}
              </div>
            );
          })()}
        </div>
      </div>

      {/* Active Thread */}
      <div className={`flex-1 flex flex-col min-w-0 ${activeChat ? 'flex' : 'hidden lg:flex'}`}>
        {!activeChat ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <h3 className="font-display text-2xl font-extrabold mb-2">Select a message</h3>
            <p className="text-sm text-[var(--pc-muted)] max-w-sm">
              Choose an existing thread from your inbox or open a Public Lounge to start chatting.
            </p>
          </div>
        ) : (
          <>
            <header className="min-h-16 px-4 pt-[env(safe-area-inset-top,0px)] border-b border-[var(--pc-border)] flex items-center justify-between gap-3 shrink-0 bg-[var(--pc-bg)]/95 backdrop-blur-md">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectChat(null)}
                  className="lg:hidden min-w-[40px] min-h-[40px] flex items-center justify-center -ml-2 rounded-full hover:bg-[var(--pc-hover)]"
                  aria-label="Back"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <Avatar
                  src={activeChat.photoURL}
                  name={activeChat.title}
                  size="sm"
                  online={Boolean(peerUid && isOnline(peerUid))}
                  onClick={peerUid ? () => onOpenProfile(peerUid) : undefined}
                />
                <div className="min-w-0">
                  <div className="font-bold text-sm truncate flex items-center gap-1">
                    <span className="truncate">{activeChat.title}</span>
                    {peerUid && verifiedMap?.[peerUid] && <VerifiedBadge size={14} />}
                  </div>
                  <div className="h-4 leading-4 text-xs text-[var(--pc-muted)] truncate tabular-nums flex items-center">
                    {renderHeaderSubtitle()}
                  </div>
                </div>
              </div>

              {peerUid && (
                <div className="flex items-center gap-1.5 shrink-0 relative">
                  <button
                    type="button"
                    disabled={!canCall}
                    onClick={() => onStartCall(peerUid, activeChat.id, 'video')}
                    title={canCall ? 'Start call (video/audio)' : 'Calls unlock after mutual follow'}
                    aria-label="Video call"
                    className="w-9 h-9 rounded-full bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] flex items-center justify-center disabled:opacity-35"
                  >
                    <Video className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!canCall}
                    onClick={() => onStartCall(peerUid, activeChat.id, 'audio')}
                    title={canCall ? 'Start live audio call' : 'Audio calls unlock after mutual follow'}
                    aria-label="Audio call"
                    className="w-9 h-9 rounded-full bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] flex items-center justify-center disabled:opacity-35"
                  >
                    <Phone className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setThreadMenuOpen((v) => !v)}
                    aria-label="More conversation options"
                    className="w-9 h-9 rounded-full bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] flex items-center justify-center"
                  >
                    <MoreHorizontal className="w-4 h-4" />
                  </button>
                  {threadMenuOpen && (
                    <div className="absolute right-0 top-full mt-1.5 w-48 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-xl p-1 z-30">
                      <button
                        type="button"
                        onClick={() => {
                          setThreadMenuOpen(false);
                          onOpenProfile(peerUid);
                        }}
                        className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold hover:bg-[var(--pc-hover)]"
                      >
                        View profile
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setThreadMenuOpen(false);
                          onSelectChat(null);
                        }}
                        className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold hover:bg-[var(--pc-hover)]"
                      >
                        Close conversation
                      </button>
                    </div>
                  )}
                </div>
              )}
            </header>

            <div className="flex-1 overflow-y-auto pc-scroll p-4 space-y-3.5">
              {peerUid && messages.length === 0 && (
                <div className="py-10 flex flex-col items-center text-center gap-1.5">
                  <div className="text-sm text-[var(--pc-muted)]">
                    Joined{' '}
                    {(() => {
                      const ms = toMillis(usersMap[peerUid]?.joinedAt || usersMap[peerUid]?.createdAt || usersMap[peerUid]?.termsAcceptedAt);
                      return ms ? new Date(ms).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : 'January 2027';
                    })()}
                  </div>
                  <div className="text-sm text-[var(--pc-muted)] tabular-nums">
                    {followsList.filter((e) => e.followeeId === peerUid && e.status === 'accepted').length} Followers
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenProfile(peerUid)}
                    className="mt-2 px-5 py-2 rounded-full bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] text-sm font-bold"
                  >
                    View Profile
                  </button>
                </div>
              )}
              {messages.map((m) => {
                const mine = m.senderId === meUid;
                const msgMs = toMillis(m.createdAt) || toMillis(m.clientCreatedAt);
                const others = activeChat.participantIds.filter((u) => u !== meUid);
                const seen = !activeChat.isPublic && others.some((u) => (receipts[u]?.lastReadAt || 0) >= msgMs);

                return (
                  <MessageBubbleRow
                    key={m.id}
                    m={m}
                    mine={mine}
                    meUid={meUid}
                    activeChat={activeChat}
                    blockedIds={blockedIds}
                    showReceipt={Boolean(mine && lastMine?.id === m.id && !activeChat.isPublic)}
                    seen={seen}
                    onReply={setReplyTo}
                    onUnsend={unsendMessage}
                    onReport={onReportMessage}
                    onOpenLightbox={onOpenLightbox}
                    onOpenReactors={setModalSummary}
                    onToast={onToast}
                  />
                );
              })}
              {activeTypers.length > 0 && (
                <div
                  className="flex items-end gap-2 pt-1"
                  aria-live="polite"
                  aria-label={formatTypingLabel(activeTypers, true)}
                >
                  <Avatar
                    src={usersMap[activeTypers[0].uid]?.photoURL}
                    name={activeTypers[0].displayName}
                    size="sm"
                  />
                  <div className="px-3.5 py-2.5 rounded-2xl rounded-bl-sm bg-[var(--pc-surface-2)] flex items-center gap-2">
                    <TypingDots className="bg-[var(--pc-muted)]" />
                    <span className="text-xs text-[var(--pc-muted)] font-medium">
                      {formatTypingLabel(activeTypers, activeChat.type !== 'dm')}
                    </span>
                  </div>
                </div>
              )}
              <div ref={msgEndRef} />
            </div>

            {replyTo && (
              <div className="px-4 py-2 border-t border-[var(--pc-border)] bg-[var(--pc-surface)] flex items-center justify-between text-xs">
                <span className="truncate">
                  Replying to <strong>{replyTo.senderName}</strong>: {replyTo.text}
                </span>
                <button type="button" onClick={() => setReplyTo(null)}>
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {recording && (
              <div className="px-4 py-2 border-t border-rose-500/30 bg-rose-500/10 flex items-center justify-between text-xs text-rose-500 font-semibold">
                <span>Recording voice note · {fmtDur(recSec)} / 0:15</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      recCancelRef.current = true;
                      recRef.current?.stop();
                    }}
                    className="px-2.5 py-1 rounded-full border border-rose-500/40"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={toggleVoice}
                    className="px-2.5 py-1 rounded-full bg-rose-500 text-white"
                  >
                    Send
                  </button>
                </div>
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendPayload();
              }}
              className="relative px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center gap-2 shrink-0 bg-[var(--pc-bg)]"
            >
              <input ref={imgInputRef} type="file" accept="image/*" onChange={handleImagePick} className="hidden" />

              {plusMenuOpen && (
                <div className="absolute left-3 bottom-full mb-2 w-48 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-xl p-1 z-30">
                  <button
                    type="button"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      imgInputRef.current?.click();
                    }}
                    className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold flex items-center gap-2.5 hover:bg-[var(--pc-hover)]"
                  >
                    <ImageIcon className="w-4 h-4 text-[#1d9bf0]" /> Photo attachment
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      setText((prev) => (prev.startsWith('/silent ') ? prev : `/silent ${prev}`));
                      onToast('Silent message prefix added.');
                    }}
                    className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold flex items-center gap-2.5 hover:bg-[var(--pc-hover)]"
                  >
                    <Plus className="w-4 h-4 text-[var(--pc-muted)]" /> Send silently (/silent)
                  </button>
                </div>
              )}

              {gifOpen && (
                <div className="absolute left-12 bottom-full mb-2 w-60 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-xl p-2.5 z-30 space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span>Quick Stickers</span>
                    <button type="button" onClick={() => setGifOpen(false)} aria-label="Close">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {QUICK_GIF_PACK.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          setGifOpen(false);
                          setText((prev) => (prev ? `${prev} ${item.text}` : item.text));
                        }}
                        className="px-2.5 py-2 rounded-xl bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] text-xs font-semibold text-left truncate"
                      >
                        {item.text}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {emojiOpen && (
                <div className="absolute left-20 bottom-full mb-2 w-64 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-xl p-2.5 z-30">
                  <div className="grid grid-cols-8 gap-1">
                    {QUICK_EMOJIS.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => {
                          setText((prev) => `${prev}${em}`);
                          setEmojiOpen(false);
                        }}
                        className="w-7 h-7 rounded-lg hover:bg-[var(--pc-hover)] flex items-center justify-center text-base"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={dmBlocked || dmRevoked}
                onClick={() => {
                  setGifOpen(false);
                  setEmojiOpen(false);
                  setPlusMenuOpen((v) => !v);
                }}
                aria-label="Add attachment"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] disabled:opacity-40 shrink-0"
              >
                <Plus className="w-5 h-5" />
              </button>
              <button
                type="button"
                disabled={dmBlocked || dmRevoked}
                onClick={() => {
                  setPlusMenuOpen(false);
                  setEmojiOpen(false);
                  setGifOpen((v) => !v);
                }}
                aria-label="GIF and stickers"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] text-[10px] font-extrabold tracking-tight disabled:opacity-40 shrink-0"
              >
                <span className="px-1 py-0.5 rounded border border-current leading-none">GIF</span>
              </button>
              <button
                type="button"
                disabled={dmBlocked || dmRevoked}
                onClick={() => {
                  setPlusMenuOpen(false);
                  setGifOpen(false);
                  setEmojiOpen((v) => !v);
                }}
                aria-label="Emoji picker"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full bg-[var(--pc-surface-2)] hover:bg-[var(--pc-border)] disabled:opacity-40 shrink-0"
              >
                <Smile className="w-5 h-5" />
              </button>

              <div className="flex-1 flex items-center h-10 pl-4 pr-1.5 rounded-full bg-[var(--pc-surface-2)] focus-within:ring-2 focus-within:ring-[#1d9bf0] min-w-0">
                <input
                  type="text"
                  value={text}
                  disabled={dmBlocked || dmRevoked}
                  onChange={(e) => {
                    const val = e.target.value;
                    setText(val);
                    if (!activeChat || dmBlocked || dmRevoked) return;
                    if (val.trim().length > 0) {
                      emitTypingStart(activeChat);
                    } else {
                      emitTypingStop();
                    }
                  }}
                  onBlur={() => emitTypingStop()}
                  maxLength={CAPS.MAX_MSG}
                  placeholder={
                    dmBlocked
                      ? 'Messaging disabled while blocked'
                      : dmRevoked
                      ? 'Re-establish mutual follow to message'
                      : 'Message'
                  }
                  className="flex-1 min-w-0 bg-transparent text-sm outline-none"
                />
                {text.trim() ? (
                  <button
                    type="submit"
                    disabled={sending || dmBlocked || dmRevoked}
                    aria-label="Send"
                    className="w-8 h-8 flex items-center justify-center rounded-full bg-[#1d9bf0] text-white disabled:opacity-40 shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={dmBlocked || dmRevoked}
                    onClick={toggleVoice}
                    aria-label="Voice note"
                    className={`w-8 h-8 flex items-center justify-center rounded-full disabled:opacity-40 shrink-0 ${
                      recording ? 'text-rose-500 bg-rose-500/10' : 'text-[var(--pc-text)] hover:bg-[var(--pc-hover)]'
                    }`}
                  >
                    {recording ? <Square className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </button>
                )}
              </div>
            </form>
          </>
        )}
      </div>

      <ReactorsModal
        open={Boolean(modalSummary)}
        summary={
          modalSummary || {
            countsByType: {},
            userReaction: null,
            totalCount: 0,
            topTypes: [],
            reactorsByType: {},
            allReactors: [],
          }
        }
        usersMap={usersMap}
        verifiedMap={verifiedMap}
        onOpenProfile={onOpenProfile}
        onClose={() => setModalSummary(null)}
      />
    </div>
  );
};
