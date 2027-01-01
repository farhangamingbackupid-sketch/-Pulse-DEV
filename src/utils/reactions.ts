import { useEffect, useState } from 'react';
import { deleteField, doc, runTransaction, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { FB_REACTIONS } from '../types';
import { normalizeReactionEmoji, playMicroTone, triggerHapticPulse } from './media';

export interface ReactorInfo {
  uid: string;
  emoji: string;
}

export interface ReactionSummary {
  countsByType: Record<string, number>;
  userReaction: string | null;
  totalCount: number;
  topTypes: string[];
  reactorsByType: Record<string, ReactorInfo[]>;
  allReactors: ReactorInfo[];
}

export const postEntityKey = (postId: string): string => `post:${postId}`;
export const messageEntityKey = (messageId: string): string => `message:${messageId}`;

const EMOJI_ORDER: Record<string, number> = Object.fromEntries(
  FB_REACTIONS.map((r, idx) => [r.emoji, idx])
);

function sortTypes(countsByType: Record<string, number>): string[] {
  return Object.entries(countsByType)
    .filter(([, count]) => count > 0)
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return (EMOJI_ORDER[a[0]] ?? 99) - (EMOJI_ORDER[b[0]] ?? 99);
    })
    .map(([emoji]) => emoji);
}

/**
 * Canonical Feed Post summary builder:
 * Single source of truth for countsByType, userReaction, totalCount, and filtered reactors.
 */
export function computePostReactionSummary(
  likesMap: Record<string, string | boolean> | undefined,
  viewerUid: string,
  blockedIds: Set<string>,
  override?: { hasOverride: boolean; userReaction: string | null }
): ReactionSummary {
  const countsByType: Record<string, number> = {};
  const reactorsByType: Record<string, ReactorInfo[]> = {};
  const allReactors: ReactorInfo[] = [];
  let serverUserReaction: string | null = null;

  Object.entries(likesMap || {}).forEach(([uid, raw]) => {
    if (!uid || blockedIds.has(uid)) return;
    const emoji = normalizeReactionEmoji(raw);
    if (!emoji) return;
    if (uid === viewerUid) {
      serverUserReaction = emoji;
      return;
    }
    countsByType[emoji] = (countsByType[emoji] || 0) + 1;
    const info: ReactorInfo = { uid, emoji };
    if (!reactorsByType[emoji]) reactorsByType[emoji] = [];
    reactorsByType[emoji].push(info);
    allReactors.push(info);
  });

  const userReaction = override?.hasOverride ? override.userReaction : serverUserReaction;
  if (userReaction && viewerUid) {
    countsByType[userReaction] = (countsByType[userReaction] || 0) + 1;
    const selfInfo: ReactorInfo = { uid: viewerUid, emoji: userReaction };
    if (!reactorsByType[userReaction]) reactorsByType[userReaction] = [];
    reactorsByType[userReaction].unshift(selfInfo);
    allReactors.unshift(selfInfo);
  }

  const totalCount = allReactors.length;
  const topTypes = sortTypes(countsByType).slice(0, 3);

  return {
    countsByType,
    userReaction,
    totalCount,
    topTypes,
    reactorsByType,
    allReactors,
  };
}

/**
 * Canonical Inbox Message summary builder:
 * Supports Record<emoji, string[]> safely while guaranteeing at most one reaction per user.
 */
export function computeMessageReactionSummary(
  reactionsMap: Record<string, string[]> | undefined,
  viewerUid: string,
  blockedIds: Set<string>,
  override?: { hasOverride: boolean; userReaction: string | null }
): ReactionSummary {
  const countsByType: Record<string, number> = {};
  const reactorsByType: Record<string, ReactorInfo[]> = {};
  const allReactors: ReactorInfo[] = [];
  const seenNonSelfUids = new Set<string>();
  let serverUserReaction: string | null = null;

  Object.entries(reactionsMap || {}).forEach(([rawEmoji, uids]) => {
    const emoji = normalizeReactionEmoji(rawEmoji);
    if (!emoji || !Array.isArray(uids)) return;
    uids.forEach((uid) => {
      if (!uid || blockedIds.has(uid)) return;
      if (uid === viewerUid) {
        serverUserReaction = emoji;
        return;
      }
      if (seenNonSelfUids.has(uid)) return;
      seenNonSelfUids.add(uid);
      countsByType[emoji] = (countsByType[emoji] || 0) + 1;
      const info: ReactorInfo = { uid, emoji };
      if (!reactorsByType[emoji]) reactorsByType[emoji] = [];
      reactorsByType[emoji].push(info);
      allReactors.push(info);
    });
  });

  const userReaction = override?.hasOverride ? override.userReaction : serverUserReaction;
  if (userReaction && viewerUid) {
    countsByType[userReaction] = (countsByType[userReaction] || 0) + 1;
    const selfInfo: ReactorInfo = { uid: viewerUid, emoji: userReaction };
    if (!reactorsByType[userReaction]) reactorsByType[userReaction] = [];
    reactorsByType[userReaction].unshift(selfInfo);
    allReactors.unshift(selfInfo);
  }

  const totalCount = allReactors.length;
  const topTypes = sortTypes(countsByType).slice(0, 3);

  return {
    countsByType,
    userReaction,
    totalCount,
    topTypes,
    reactorsByType,
    allReactors,
  };
}

// ---- Optimistic Coordinator + Sequence Guards + Multi-Tab / WS Sync ----

interface OptimisticEntry {
  hasOverride: boolean;
  userReaction: string | null;
  seq: number;
  inFlight: number;
  pendingFlush?: () => Promise<void>;
}

type Listener = () => void;

class ReactionCoordinator {
  private entries = new Map<string, OptimisticEntry>();
  private aliases = new Map<string, string>(); // tempEntityKey -> canonicalEntityKey
  private listeners = new Set<Listener>();
  private bc: BroadcastChannel | null = null;
  private wsRelay: ((payload: { entityKey: string; uid: string; emoji: string | null; seq: number }) => void) | null = null;

  constructor() {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.bc = new BroadcastChannel('pulsechat_reactions_v1');
        this.bc.onmessage = (ev) => {
          const d = ev.data as { entityKey?: string; emoji?: string | null; seq?: number };
          if (d?.entityKey && typeof d.seq === 'number') {
            this.applyRemoteSequence(d.entityKey, d.emoji ?? null, d.seq);
          }
        };
      } catch {
        this.bc = null;
      }
    }
  }

  setWsRelay(fn: ((payload: { entityKey: string; uid: string; emoji: string | null; seq: number }) => void) | null) {
    this.wsRelay = fn;
  }

  resolveKey(entityKey: string): string {
    let cur = entityKey;
    let hops = 0;
    while (this.aliases.has(cur) && hops < 5) {
      cur = this.aliases.get(cur)!;
      hops += 1;
    }
    return cur;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emitChange() {
    this.listeners.forEach((fn) => fn());
  }

  getOverride(entityKey: string): { hasOverride: boolean; userReaction: string | null; seq: number } {
    const resolved = this.resolveKey(entityKey);
    const entry = this.entries.get(resolved);
    if (!entry) return { hasOverride: false, userReaction: null, seq: 0 };
    return { hasOverride: entry.hasOverride, userReaction: entry.userReaction, seq: entry.seq };
  }

  /**
   * Reconciles a temporary/optimistic post ID with its confirmed Firestore document ID
   * and flushes any queued reactions made before the server ID returned.
   */
  reconcileEntityId(tempKey: string, realKey: string): void {
    if (!tempKey || !realKey || tempKey === realKey) return;
    this.aliases.set(tempKey, realKey);
    const existing = this.entries.get(tempKey);
    if (existing) {
      this.entries.delete(tempKey);
      const currentReal = this.entries.get(realKey);
      if (!currentReal || existing.seq > currentReal.seq) {
        this.entries.set(realKey, existing);
      }
      if (existing.pendingFlush) {
        const flushFn = existing.pendingFlush;
        existing.pendingFlush = undefined;
        flushFn().catch(() => {});
      }
    }
    this.emitChange();
  }

  /**
   * Applies out-of-order-protected remote or cross-tab reaction echo.
   */
  applyRemoteSequence(entityKey: string, emoji: string | null, seq: number): void {
    const key = this.resolveKey(entityKey);
    const cur = this.entries.get(key);
    if (cur && seq <= cur.seq) {
      // Stale out-of-order echo: ignore
      return;
    }
    this.entries.set(key, {
      hasOverride: true,
      userReaction: emoji,
      seq,
      inFlight: cur?.inFlight || 0,
    });
    this.emitChange();
  }

  /**
   * Clears optimistic override only when server snapshot matches local latest sequence
   * and no newer local writes are still in-flight.
   */
  reconcileWithServer(entityKey: string, serverUserReaction: string | null): void {
    const key = this.resolveKey(entityKey);
    const cur = this.entries.get(key);
    if (!cur || !cur.hasOverride) return;
    if (cur.inFlight === 0 && !cur.pendingFlush && cur.userReaction === serverUserReaction) {
      this.entries.set(key, { ...cur, hasOverride: false });
      this.emitChange();
    }
  }

  async mutatePostReaction(params: {
    postId: string;
    viewerUid: string;
    currentUserReaction: string | null;
    mode: 'quick_like' | 'select' | 'remove';
    emoji?: string;
    onError?: (msg: string) => void;
  }): Promise<void> {
    const resolvedKey = this.resolveKey(postEntityKey(params.postId));
    const resolvedPostId = resolvedKey.replace(/^post:/, '');
    const cur = this.entries.get(resolvedKey);
    const activeCurrent = cur?.hasOverride ? cur.userReaction : params.currentUserReaction;

    let nextEmoji: string | null = null;
    if (params.mode === 'remove') {
      nextEmoji = null;
    } else if (params.mode === 'quick_like') {
      nextEmoji = activeCurrent ? null : '👍';
    } else if (params.mode === 'select' && params.emoji) {
      nextEmoji = activeCurrent === params.emoji ? null : params.emoji;
    }

    const nextSeq = (cur?.seq || 0) + 1;
    const isTemp = resolvedPostId.startsWith('temp_');

    playMicroTone(nextEmoji ? 390 : 310, nextEmoji ? 740 : 220, 0.06);
    triggerHapticPulse(10);

    const commitToServer = async (targetPostId: string, expectedSeq: number, targetEmoji: string | null) => {
      try {
        await updateDoc(doc(db, 'posts', targetPostId), {
          [`likes.${params.viewerUid}`]: targetEmoji ? targetEmoji : deleteField(),
        });
      } catch (err) {
        const latest = this.entries.get(this.resolveKey(postEntityKey(targetPostId)));
        if (latest && latest.seq === expectedSeq) {
          // Roll back only if no newer local click superseded this request
          this.entries.set(this.resolveKey(postEntityKey(targetPostId)), {
            hasOverride: false,
            userReaction: params.currentUserReaction,
            seq: expectedSeq,
            inFlight: Math.max(0, latest.inFlight - 1),
          });
          this.emitChange();
        }
        params.onError?.('Could not update reaction: ' + (err as Error).message);
        return;
      }
      const latest = this.entries.get(this.resolveKey(postEntityKey(targetPostId)));
      if (latest) {
        latest.inFlight = Math.max(0, latest.inFlight - 1);
        this.emitChange();
      }
    };

    const nextEntry: OptimisticEntry = {
      hasOverride: true,
      userReaction: nextEmoji,
      seq: nextSeq,
      inFlight: (cur?.inFlight || 0) + (isTemp ? 0 : 1),
    };

    if (isTemp) {
      nextEntry.pendingFlush = async () => {
        const finalId = this.resolveKey(resolvedKey).replace(/^post:/, '');
        if (!finalId.startsWith('temp_')) {
          const latest = this.entries.get(this.resolveKey(resolvedKey));
          if (latest) latest.inFlight += 1;
          await commitToServer(finalId, nextSeq, nextEmoji);
        }
      };
      this.entries.set(resolvedKey, nextEntry);
      this.emitChange();
      return;
    }

    this.entries.set(resolvedKey, nextEntry);
    this.emitChange();
    this.bc?.postMessage({ entityKey: resolvedKey, emoji: nextEmoji, seq: nextSeq });
    this.wsRelay?.({ entityKey: resolvedKey, uid: params.viewerUid, emoji: nextEmoji, seq: nextSeq });

    await commitToServer(resolvedPostId, nextSeq, nextEmoji);
  }

  async mutateMessageReaction(params: {
    collectionName: 'chats' | 'publicRooms';
    chatId: string;
    messageId: string;
    viewerUid: string;
    currentUserReaction: string | null;
    mode: 'quick_like' | 'select' | 'remove';
    emoji?: string;
    silent?: boolean;
    onError?: (msg: string) => void;
  }): Promise<void> {
    const key = messageEntityKey(params.messageId);
    const cur = this.entries.get(key);
    const activeCurrent = cur?.hasOverride ? cur.userReaction : params.currentUserReaction;

    let nextEmoji: string | null = null;
    if (params.mode === 'remove') {
      nextEmoji = null;
    } else if (params.mode === 'quick_like') {
      nextEmoji = activeCurrent ? null : '❤️';
    } else if (params.mode === 'select' && params.emoji) {
      nextEmoji = activeCurrent === params.emoji ? null : params.emoji;
    }

    const nextSeq = (cur?.seq || 0) + 1;
    playMicroTone(nextEmoji ? 430 : 320, nextEmoji ? 780 : 230, 0.055, Boolean(params.silent));
    triggerHapticPulse(10, Boolean(params.silent));

    this.entries.set(key, {
      hasOverride: true,
      userReaction: nextEmoji,
      seq: nextSeq,
      inFlight: (cur?.inFlight || 0) + 1,
    });
    this.emitChange();
    this.bc?.postMessage({ entityKey: key, emoji: nextEmoji, seq: nextSeq });
    this.wsRelay?.({ entityKey: key, uid: params.viewerUid, emoji: nextEmoji, seq: nextSeq });

    try {
      const msgRef = doc(db, params.collectionName, params.chatId, 'messages', params.messageId);
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(msgRef);
        if (!snap.exists()) return;
        const data = snap.data() as { reactions?: Record<string, string[]> };
        const prevMap = { ...(data.reactions || {}) };
        const cleanedMap: Record<string, string[]> = {};
        Object.entries(prevMap).forEach(([em, list]) => {
          if (!Array.isArray(list)) return;
          const filtered = list.filter((u) => u && u !== params.viewerUid);
          if (filtered.length > 0) cleanedMap[em] = filtered;
        });
        if (nextEmoji) {
          cleanedMap[nextEmoji] = [...(cleanedMap[nextEmoji] || []), params.viewerUid];
        }
        tx.update(msgRef, { reactions: cleanedMap });
      });
    } catch (err) {
      const latest = this.entries.get(key);
      if (latest && latest.seq === nextSeq) {
        this.entries.set(key, {
          hasOverride: false,
          userReaction: params.currentUserReaction,
          seq: nextSeq,
          inFlight: Math.max(0, latest.inFlight - 1),
        });
        this.emitChange();
      }
      params.onError?.('Could not react to message: ' + (err as Error).message);
      return;
    }

    const latest = this.entries.get(key);
    if (latest) {
      latest.inFlight = Math.max(0, latest.inFlight - 1);
      this.emitChange();
    }
  }
}

export const reactionCoordinator = new ReactionCoordinator();

export function useReactionOverride(entityKey: string): {
  hasOverride: boolean;
  userReaction: string | null;
  seq: number;
} {
  const [, setTick] = useState(0);
  useEffect(() => {
    return reactionCoordinator.subscribe(() => setTick((t) => t + 1));
  }, [entityKey]);
  return reactionCoordinator.getOverride(entityKey);
}
