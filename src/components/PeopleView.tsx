import React, { useState } from 'react';
import { Search } from 'lucide-react';
import { FollowEdge, UserProfile } from '../types';
import { Avatar, VerifiedBadge } from './Avatar';

interface PeopleViewProps {
  meUid: string;
  usersMap: Record<string, UserProfile>;
  verifiedMap?: Record<string, boolean>;
  followsList: FollowEdge[];
  blockedIds: Set<string>;
  isOnline: (uid: string) => boolean;
  getPresenceText?: (uid: string) => string | null;
  onFollow: (uid: string) => void;
  onAcceptFollow: (followerUid: string, followBack: boolean) => void;
  onCancelOrDecline: (followerUid: string, followeeUid: string) => void;
  onUnfollow: (uid: string) => void;
  onOpenDm: (uid: string) => void;
  onOpenProfile: (uid: string) => void;
}

export const PeopleView: React.FC<PeopleViewProps> = ({
  meUid,
  usersMap,
  verifiedMap,
  followsList,
  blockedIds,
  isOnline,
  getPresenceText,
  onFollow,
  onAcceptFollow,
  onCancelOrDecline,
  onUnfollow,
  onOpenDm,
  onOpenProfile,
}) => {
  const [search, setSearch] = useState('');

  const incoming = followsList.filter(
    (e) => e.followeeId === meUid && e.status === 'pending' && !blockedIds.has(e.followerId)
  );
  const outgoing = followsList.filter((e) => e.followerId === meUid && e.status === 'pending');
  const mutuals = followsList
    .filter((e) => e.followerId === meUid && e.status === 'accepted')
    .filter((e) =>
      followsList.some((r) => r.followerId === e.followeeId && r.followeeId === meUid && r.status === 'accepted')
    )
    .map((e) => e.followeeId)
    .filter((uid) => !blockedIds.has(uid));

  const q = search.trim().toLowerCase();
  const directory = Object.values(usersMap).filter(
    (u) =>
      u.uid !== meUid &&
      !blockedIds.has(u.uid) &&
      (!q || (u.displayName || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q))
  );

  return (
    <div className="divide-y divide-[var(--pc-border)]">
      <div className="p-4">
        <h2 className="font-display text-lg font-extrabold mb-1">Incoming Follow Requests</h2>
        <p className="text-xs text-[var(--pc-muted)] mb-3">
          Mutual accepted follows unlock direct messaging and 1-on-1 audio calls.
        </p>
        {incoming.length === 0 ? (
          <p className="text-sm text-[var(--pc-muted)]">No pending incoming follow requests.</p>
        ) : (
          <div className="space-y-3">
            {incoming.map((edge) => {
              const u = usersMap[edge.followerId] || { uid: edge.followerId, displayName: 'PulseChat User' };
              return (
                <div key={edge.id} className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onOpenProfile(u.uid)}
                    className="flex items-center gap-3 min-w-0 text-left"
                  >
                    <Avatar src={u.photoURL} name={u.displayName} size="md" />
                    <div className="min-w-0">
                      <div className="font-bold text-sm truncate flex items-center gap-1">
                        <span className="truncate">{u.displayName}</span>
                        {verifiedMap?.[u.uid] && <VerifiedBadge size={14} />}
                      </div>
                      <div className="text-xs text-[var(--pc-muted)] truncate">
                        @{u.username || u.uid.slice(0, 8)}
                      </div>
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onAcceptFollow(u.uid, true)}
                      className="px-3 py-1.5 rounded-full bg-[#1d9bf0] text-white text-xs font-bold"
                    >
                      Accept + Back
                    </button>
                    <button
                      type="button"
                      onClick={() => onCancelOrDecline(u.uid, meUid)}
                      className="px-3 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-semibold"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {outgoing.length > 0 && (
        <div className="p-4">
          <h3 className="font-display text-sm font-bold mb-3">Pending Outgoing Requests</h3>
          <div className="space-y-2.5">
            {outgoing.map((edge) => {
              const u = usersMap[edge.followeeId] || { uid: edge.followeeId, displayName: 'User' };
              return (
                <div key={edge.id} className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onOpenProfile(u.uid)}
                    className="flex items-center gap-2.5 min-w-0 text-left"
                  >
                    <Avatar src={u.photoURL} name={u.displayName} size="sm" />
                    <span className="text-sm font-semibold truncate">{u.displayName}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onCancelOrDecline(meUid, u.uid)}
                    className="px-3 py-1 rounded-full border border-[var(--pc-border)] text-xs font-semibold"
                  >
                    Cancel
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="p-4">
        <h3 className="font-display text-sm font-bold mb-3">Connected ({mutuals.length})</h3>
        {mutuals.length === 0 ? (
          <p className="text-sm text-[var(--pc-muted)]">No mutual connections yet.</p>
        ) : (
          <div className="space-y-3">
            {mutuals.map((uid) => {
              const u = usersMap[uid] || { uid, displayName: 'User' };
              return (
                <div key={uid} className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onOpenProfile(uid)}
                    className="flex items-center gap-3 min-w-0 text-left"
                  >
                    <Avatar src={u.photoURL} name={u.displayName} size="md" online={isOnline(uid)} />
                    <div className="min-w-0">
                      <div className="font-bold text-sm truncate flex items-center gap-1">
                        <span className="truncate">{u.displayName}</span>
                        {verifiedMap?.[uid] && <VerifiedBadge size={14} />}
                      </div>
                      <div className="text-xs text-[var(--pc-muted)] truncate flex items-center gap-1.5">
                        <span className="truncate">@{u.username || uid.slice(0, 8)}</span>
                        {(() => {
                          const pt = getPresenceText?.(uid);
                          if (!pt) return null;
                          return (
                            <span
                              className={`shrink-0 ${
                                pt === 'Active now' ? 'text-emerald-500 font-semibold' : 'text-[var(--pc-muted)]'
                              }`}
                            >
                              · {pt}
                            </span>
                          );
                        })()}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenDm(uid)}
                    className="px-3.5 py-1.5 rounded-full bg-[#1d9bf0]/15 text-[#1d9bf0] text-xs font-bold"
                  >
                    Message
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h3 className="font-display text-sm font-bold">Directory</h3>
          <div className="relative w-full sm:w-56">
            <Search className="w-4 h-4 text-[var(--pc-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search people..."
              className="w-full h-9 pl-9 pr-3 rounded-full bg-[var(--pc-surface-2)] text-xs outline-none focus:ring-2 focus:ring-[#1d9bf0]"
            />
          </div>
        </div>

        <div className="space-y-3">
          {directory.map((u) => {
            const outEdge = followsList.find((e) => e.followerId === meUid && e.followeeId === u.uid);
            const inEdge = followsList.find((e) => e.followerId === u.uid && e.followeeId === meUid);
            const isMut = outEdge?.status === 'accepted' && inEdge?.status === 'accepted';
            return (
              <div key={u.uid} className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => onOpenProfile(u.uid)}
                  className="flex items-center gap-3 min-w-0 text-left"
                >
                  <Avatar src={u.photoURL} name={u.displayName} size="md" />
                  <div className="min-w-0">
                    <div className="font-bold text-sm truncate flex items-center gap-1">
                      <span className="truncate">{u.displayName}</span>
                      {verifiedMap?.[u.uid] && <VerifiedBadge size={14} />}
                    </div>
                    <div className="text-xs text-[var(--pc-muted)] truncate">
                      @{u.username || u.uid.slice(0, 8)}
                      {u.bio ? ` · ${u.bio}` : ''}
                    </div>
                  </div>
                </button>
                {isMut ? (
                  <button
                    type="button"
                    onClick={() => onOpenDm(u.uid)}
                    className="px-3.5 py-1.5 rounded-full bg-[#1d9bf0]/15 text-[#1d9bf0] text-xs font-bold shrink-0"
                  >
                    Message
                  </button>
                ) : outEdge?.status === 'accepted' ? (
                  <button
                    type="button"
                    onClick={() => onUnfollow(u.uid)}
                    className="px-3.5 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-semibold shrink-0"
                  >
                    Following
                  </button>
                ) : outEdge?.status === 'pending' ? (
                  <button
                    type="button"
                    onClick={() => onCancelOrDecline(meUid, u.uid)}
                    className="px-3.5 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-semibold shrink-0"
                  >
                    Requested
                  </button>
                ) : inEdge?.status === 'pending' ? (
                  <button
                    type="button"
                    onClick={() => onAcceptFollow(u.uid, true)}
                    className="px-3.5 py-1.5 rounded-full bg-[#1d9bf0] text-white text-xs font-bold shrink-0"
                  >
                    Accept
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onFollow(u.uid)}
                    className="px-4 py-1.5 rounded-full bg-[var(--pc-text)] text-[var(--pc-bg)] text-xs font-bold shrink-0"
                  >
                    Follow
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
