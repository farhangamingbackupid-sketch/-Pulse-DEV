import React, { useMemo, useRef, useState } from 'react';
import { deleteDoc, doc, setDoc } from 'firebase/firestore';
import {
  ArrowLeft,
  BadgeCheck,
  Calendar,
  Camera,
  ChevronRight,
  Phone,
  Search,
  X,
} from 'lucide-react';
import { db, mapFirestoreError } from '../firebase';
import { CAPS, FeedPost, FollowEdge, UserProfile, VerificationRequest } from '../types';
import { compressImage, safeMediaUrl, toMillis } from '../utils/media';
import { Avatar, VerifiedBadge } from './Avatar';
import { PostCard } from './PostCard';

interface ProfileViewProps {
  targetUid: string;
  meUid: string;
  usersMap: Record<string, UserProfile>;
  verifiedMap?: Record<string, boolean>;
  followsList: FollowEdge[];
  posts: FeedPost[];
  blockedIds: Set<string>;
  bookmarks: string[];
  myVerificationRequest?: VerificationRequest | null;
  onToggleBookmark: (postId: string) => void;
  onFollow: (uid: string) => void;
  onAcceptFollow: (followerUid: string, followBack: boolean) => void;
  onCancelOrDecline: (followerUid: string, followeeUid: string) => void;
  onUnfollow: (uid: string) => void;
  onOpenDm: (uid: string) => void;
  onStartCall: (uid: string) => void;
  onOpenProfile: (uid: string) => void;
  onOpenLightbox: (src: string) => void;
  onOpenPremium?: () => void;
  onBack?: () => void;
  onToast: (msg: string) => void;
  onClose?: () => void;
  isOnline?: (uid: string) => boolean;
  getPresenceText?: (uid: string) => string | null;
}

type ProfileTab = 'posts' | 'replies' | 'reposts' | 'media';

function formatJoinedDate(val: unknown): string {
  const ms = toMillis(val);
  if (!ms) return 'January 2027';
  try {
    return new Date(ms).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  } catch {
    return 'January 2027';
  }
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  targetUid,
  meUid,
  usersMap,
  verifiedMap,
  followsList,
  posts,
  blockedIds,
  bookmarks,
  myVerificationRequest,
  onToggleBookmark,
  onFollow,
  onAcceptFollow,
  onCancelOrDecline,
  onUnfollow,
  onOpenDm,
  onStartCall,
  onOpenProfile,
  onOpenLightbox,
  onOpenPremium,
  onBack,
  onToast,
  onClose,
  isOnline,
  getPresenceText,
}) => {
  const user: UserProfile = usersMap[targetUid] || {
    uid: targetUid,
    displayName: 'PulseChat User',
    username: targetUid.slice(0, 8),
    bio: '',
    photoURL: '',
    bannerURL: '',
  };
  const isSelf = targetUid === meUid;
  const isVerified = Boolean(verifiedMap?.[targetUid]);

  const [activeTab, setActiveTab] = useState<ProfileTab>('posts');
  const [editing, setEditing] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [profileSearch, setProfileSearch] = useState('');
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [listModal, setListModal] = useState<'followers' | 'following' | null>(null);

  const [name, setName] = useState(user.displayName || '');
  const [username, setUsername] = useState(user.username || '');
  const [bio, setBio] = useState(user.bio || '');
  const [location, setLocation] = useState(user.location || '');
  const [website, setWebsite] = useState(user.website || '');
  const [photoURL, setPhotoURL] = useState(user.photoURL || '');
  const [bannerURL, setBannerURL] = useState(user.bannerURL || user.banner || '');
  const [saving, setSaving] = useState(false);

  const photoRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLInputElement>(null);

  const followers = useMemo(
    () => followsList.filter((e) => e.followeeId === targetUid && e.status === 'accepted'),
    [followsList, targetUid]
  );
  const following = useMemo(
    () => followsList.filter((e) => e.followerId === targetUid && e.status === 'accepted'),
    [followsList, targetUid]
  );

  const outEdge = followsList.find((e) => e.followerId === meUid && e.followeeId === targetUid);
  const inEdge = followsList.find((e) => e.followerId === targetUid && e.followeeId === meUid);
  const isMutual = outEdge?.status === 'accepted' && inEdge?.status === 'accepted';
  const isBlk = blockedIds.has(targetUid);

  const q = profileSearch.trim().toLowerCase();
  const matchSearch = (p: FeedPost) => {
    if (!q) return true;
    return (
      (p.caption || '').toLowerCase().includes(q) ||
      (usersMap[p.authorId]?.displayName || p.authorName || '').toLowerCase().includes(q)
    );
  };

  const userPosts = useMemo(
    () => posts.filter((p) => p.authorId === targetUid),
    [posts, targetUid]
  );

  const replyPosts = useMemo(
    () =>
      posts.filter(
        (p) =>
          Array.isArray(p.comments) && p.comments.some((c) => c.authorId === targetUid)
      ),
    [posts, targetUid]
  );

  const repostPosts = useMemo(
    () =>
      posts.filter(
        (p) => p.reposts && typeof p.reposts === 'object' && Boolean(p.reposts[targetUid])
      ),
    [posts, targetUid]
  );

  const mediaPosts = useMemo(
    () => userPosts.filter((p) => Array.isArray(p.images) && p.images.length > 0),
    [userPosts]
  );

  const tabItems = useMemo(() => {
    if (activeTab === 'replies') return replyPosts.filter(matchSearch);
    if (activeTab === 'reposts') return repostPosts.filter(matchSearch);
    if (activeTab === 'media') return mediaPosts.filter(matchSearch);
    return userPosts.filter(matchSearch);
  }, [activeTab, userPosts, replyPosts, repostPosts, mediaPosts, q]);

  const currentBannerSrc = safeMediaUrl(editing ? bannerURL : user.bannerURL || user.banner, 'image');
  const currentAvatarSrc = editing ? photoURL : user.photoURL;

  const openEdit = () => {
    setName(user.displayName || '');
    setUsername(user.username || user.handle || '');
    setBio(user.bio || '');
    setLocation(user.location || '');
    setWebsite(user.website || '');
    setPhotoURL(user.photoURL || '');
    setBannerURL(user.bannerURL || user.banner || '');
    setEditing(true);
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const compressed = await compressImage(file, CAPS.PROFILE_BYTES, 360);
      setPhotoURL(compressed);
      onToast('Profile photo ready — click Save to apply.');
    } catch (err) {
      onToast((err as Error).message);
    }
  };

  const handleBannerUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const compressed = await compressImage(file, CAPS.BANNER_BYTES, 1080);
      setBannerURL(compressed);
      onToast('Banner ready — click Save to apply.');
    } catch (err) {
      onToast((err as Error).message);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) {
      onToast('Display name must be at least 2 characters.');
      return;
    }
    setSaving(true);
    try {
      const cleanHandle = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30);
      await setDoc(
        doc(db, 'users', meUid),
        {
          displayName: name.trim().slice(0, 60),
          name: name.trim().slice(0, 60),
          username: cleanHandle,
          handle: cleanHandle,
          bio: bio.trim().slice(0, 160),
          location: location.trim().slice(0, 60),
          website: website.trim().slice(0, 120),
          photoURL,
          bannerURL,
          updatedAt: Date.now(),
        },
        { merge: true }
      );
      setEditing(false);
      onToast('Profile updated!');
    } catch (err) {
      onToast(mapFirestoreError(err, 'users/' + meUid));
    } finally {
      setSaving(false);
    }
  };

  const toggleBlock = async () => {
    try {
      if (isBlk) {
        await deleteDoc(doc(db, 'users', meUid, 'blocked', targetUid));
        onToast('User unblocked.');
      } else {
        await setDoc(doc(db, 'users', meUid, 'blocked', targetUid), { blockedAt: Date.now() });
        onToast('User blocked.');
      }
    } catch (err) {
      onToast(mapFirestoreError(err, 'profile:block'));
    }
  };

  const joinedLabel = formatJoinedDate(user.joinedAt || user.createdAt || user.termsAcceptedAt);

  return (
    <div className="min-h-full bg-[var(--pc-bg)]">
      {/* Sticky Top Profile Header */}
      <div className="sticky top-0 z-20 px-4 h-14 bg-[var(--pc-bg)]/90 backdrop-blur-md border-b border-[var(--pc-border)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-4 min-w-0">
          {(onClose || onBack) && (
            <button
              type="button"
              onClick={onClose || onBack}
              aria-label="Back"
              className="w-9 h-9 -ml-2 rounded-full flex items-center justify-center hover:bg-[var(--pc-hover)] shrink-0"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div className="min-w-0">
            <h2 className="font-display text-lg font-extrabold truncate flex items-center gap-1 leading-tight">
              <span className="truncate">{user.displayName}</span>
              {isVerified && <VerifiedBadge size={16} />}
            </h2>
            <p className="text-xs text-[var(--pc-muted)] tabular-nums leading-tight">
              {userPosts.length} {userPosts.length === 1 ? 'post' : 'posts'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setSearchOpen((v) => !v);
            if (searchOpen) setProfileSearch('');
          }}
          aria-label="Search profile posts"
          className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[var(--pc-hover)] shrink-0"
        >
          <Search className="w-4 h-4" />
        </button>
      </div>

      {searchOpen && (
        <div className="px-4 py-2.5 border-b border-[var(--pc-border)] flex items-center gap-2">
          <Search className="w-4 h-4 text-[var(--pc-muted)] shrink-0" />
          <input
            type="search"
            autoFocus
            value={profileSearch}
            onChange={(e) => setProfileSearch(e.target.value)}
            placeholder={`Search posts from ${user.displayName}`}
            className="flex-1 bg-transparent text-sm outline-none"
          />
          {profileSearch && (
            <button
              type="button"
              onClick={() => setProfileSearch('')}
              className="text-xs text-[var(--pc-muted)] hover:text-[var(--pc-text)]"
            >
              Clear
            </button>
          )}
        </div>
      )}

      {/* Banner */}
      <div className="relative h-40 sm:h-48 w-full bg-gradient-to-br from-[#2d333b] via-[#1c2128] to-[#0f1419] overflow-hidden">
        {currentBannerSrc ? (
          <img
            src={currentBannerSrc}
            alt={`${user.displayName} banner`}
            referrerPolicy="no-referrer"
            onClick={() => !editing && onOpenLightbox(currentBannerSrc)}
            className={`w-full h-full object-cover ${editing ? '' : 'cursor-zoom-in'}`}
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#243447] via-[#19222d] to-[#0d1117]" />
        )}

        {editing && (
          <div className="absolute inset-0 bg-black/45 flex items-center justify-center gap-3">
            <input
              ref={bannerRef}
              type="file"
              accept="image/*"
              onChange={handleBannerUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => bannerRef.current?.click()}
              aria-label="Upload banner image"
              className="w-11 h-11 rounded-full bg-black/65 hover:bg-black/80 text-white flex items-center justify-center transition-colors"
            >
              <Camera className="w-5 h-5" />
            </button>
            {bannerURL && (
              <button
                type="button"
                onClick={() => setBannerURL('')}
                aria-label="Remove banner image"
                className="w-11 h-11 rounded-full bg-black/65 hover:bg-black/80 text-white flex items-center justify-center transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Overlapping Avatar + Action Row */}
      <div className="px-4 pb-4">
        <div className="flex items-end justify-between gap-3 -mt-12 sm:-mt-14 mb-3 relative z-10">
          <div className="relative rounded-full ring-4 ring-[var(--pc-bg)] bg-[var(--pc-bg)]">
            <Avatar
              src={currentAvatarSrc}
              name={user.displayName}
              size="xl"
              online={!isSelf && !isBlk && Boolean(isOnline?.(targetUid))}
              onClick={() => {
                const src = safeMediaUrl(currentAvatarSrc, 'image');
                if (!editing && src) onOpenLightbox(src);
              }}
              className="w-24 h-24 sm:w-28 sm:h-28 text-3xl"
            />
            {editing && (
              <>
                <input
                  ref={photoRef}
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => photoRef.current?.click()}
                  aria-label="Upload avatar photo"
                  className="absolute inset-0 rounded-full bg-black/45 hover:bg-black/60 text-white flex items-center justify-center transition-colors"
                >
                  <Camera className="w-6 h-6" />
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap justify-end pb-1">
            {isSelf ? (
              editing ? (
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="px-4 py-1.5 rounded-full border border-[var(--pc-border)] text-sm font-bold hover:bg-[var(--pc-hover)]"
                >
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openEdit}
                  className="px-4 py-1.5 rounded-full border border-[var(--pc-border)] text-sm font-bold hover:bg-[var(--pc-hover)] whitespace-nowrap"
                >
                  Edit profile
                </button>
              )
            ) : (
              <>
                {isMutual ? (
                  <button
                    type="button"
                    onClick={() => onUnfollow(targetUid)}
                    className="px-4 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-bold whitespace-nowrap hover:bg-[var(--pc-hover)]"
                  >
                    Following · Mutual
                  </button>
                ) : outEdge?.status === 'accepted' ? (
                  <button
                    type="button"
                    onClick={() => onUnfollow(targetUid)}
                    className="px-4 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-bold whitespace-nowrap hover:bg-[var(--pc-hover)]"
                  >
                    Following
                  </button>
                ) : outEdge?.status === 'pending' ? (
                  <button
                    type="button"
                    onClick={() => onCancelOrDecline(meUid, targetUid)}
                    className="px-4 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-bold whitespace-nowrap"
                  >
                    Requested
                  </button>
                ) : inEdge?.status === 'pending' ? (
                  <button
                    type="button"
                    onClick={() => onAcceptFollow(targetUid, true)}
                    className="px-4 py-1.5 rounded-full bg-[#1d9bf0] text-white text-xs font-bold whitespace-nowrap"
                  >
                    Accept &amp; Follow Back
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onFollow(targetUid)}
                    className="px-4 py-1.5 rounded-full bg-[var(--pc-text)] text-[var(--pc-bg)] text-xs font-bold whitespace-nowrap"
                  >
                    Follow
                  </button>
                )}

                {!isBlk && (
                  <button
                    type="button"
                    onClick={() => onOpenDm(targetUid)}
                    className="px-3.5 py-1.5 rounded-full bg-[#1d9bf0]/15 text-[#1d9bf0] text-xs font-bold whitespace-nowrap"
                  >
                    {isMutual ? 'Message' : 'Message Request'}
                  </button>
                )}

                {isMutual && !isBlk && (
                  <button
                    type="button"
                    onClick={() => onStartCall(targetUid)}
                    aria-label="Audio call"
                    className="p-2 rounded-full bg-emerald-500/15 text-emerald-500"
                  >
                    <Phone className="w-4 h-4" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={toggleBlock}
                  className="px-3 py-1.5 rounded-full border border-rose-500/35 text-rose-500 text-xs font-semibold whitespace-nowrap"
                >
                  {isBlk ? 'Unblock' : 'Block'}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Profile Edit Form */}
        {editing ? (
          <form onSubmit={handleSaveProfile} className="space-y-3 pt-1">
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[var(--pc-muted)] mb-1">Display name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                  required
                  className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--pc-muted)] mb-1">Handle</label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  maxLength={30}
                  placeholder="username"
                  className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs text-[var(--pc-muted)] mb-1">Bio</label>
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={160}
                rows={3}
                placeholder="Tell people about yourself..."
                className="w-full p-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
              />
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[var(--pc-muted)] mb-1">Location</label>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  maxLength={60}
                  placeholder="Optional"
                  className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--pc-muted)] mb-1">Website</label>
                <input
                  type="text"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  maxLength={120}
                  placeholder="https://..."
                  className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-[var(--pc-muted)]">
                Avatar &le; 160 KB · Banner &le; 220 KB (auto-compressed)
              </span>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 rounded-full bg-[var(--pc-text)] text-[var(--pc-bg)] text-sm font-bold disabled:opacity-50"
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-2.5">
            <div>
              <h3 className="font-display text-xl font-extrabold inline-flex items-center gap-1.5">
                <span>{user.displayName}</span>
                {isVerified && <VerifiedBadge size={18} />}
              </h3>
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-sm text-[var(--pc-muted)]">
                  @{user.username || user.handle || targetUid.slice(0, 8)}
                </p>
                {!isSelf && !isBlk && (() => {
                  const pt = getPresenceText?.(targetUid);
                  if (!pt) return null;
                  return (
                    <span
                      className={`text-xs font-medium ${
                        pt === 'Active now' ? 'text-emerald-500 font-semibold' : 'text-[var(--pc-muted)]'
                      }`}
                    >
                      · {pt}
                    </span>
                  );
                })()}
              </div>
            </div>

            {user.bio && <p className="text-[15px] leading-relaxed whitespace-pre-wrap">{user.bio}</p>}

            <div className="flex items-center gap-3 flex-wrap text-sm text-[var(--pc-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="w-4 h-4 shrink-0" />
                <span>Joined {joinedLabel}</span>
                <ChevronRight className="w-3.5 h-3.5 opacity-60" />
              </span>
              {user.location && <span>· {user.location}</span>}
              {user.website && (
                <a
                  href={user.website.startsWith('http') ? user.website : `https://${user.website}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[#1d9bf0] hover:underline truncate max-w-[220px]"
                >
                  {user.website.replace(/^https?:\/\//, '')}
                </a>
              )}
            </div>

            <div className="flex items-center gap-5 text-sm tabular-nums pt-0.5">
              <button
                type="button"
                onClick={() => setListModal('following')}
                className="hover:underline"
              >
                <strong className="text-[var(--pc-text)]">{following.length}</strong>{' '}
                <span className="text-[var(--pc-muted)]">Following</span>
              </button>
              <button
                type="button"
                onClick={() => setListModal('followers')}
                className="hover:underline"
              >
                <strong className="text-[var(--pc-text)]">{followers.length}</strong>{' '}
                <span className="text-[var(--pc-muted)]">Followers</span>
              </button>
            </div>

            {/* Unverified Prompt Banner (matching reference screenshot) */}
            {isSelf && !isVerified && !bannerDismissed && (
              <div className="mt-3 rounded-2xl bg-[#003b25] border border-[#00ba7c]/30 p-4 relative text-white">
                <button
                  type="button"
                  onClick={() => setBannerDismissed(true)}
                  aria-label="Dismiss verification banner"
                  className="absolute top-3 right-3 w-7 h-7 rounded-full flex items-center justify-center hover:bg-white/10 text-white/80"
                >
                  <X className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-2 font-display text-lg font-extrabold pr-8">
                  <span>
                    {myVerificationRequest?.status === 'pending'
                      ? 'Verification request pending'
                      : "You aren't verified yet"}
                  </span>
                  <BadgeCheck className="w-5 h-5 text-white shrink-0" />
                </div>
                <p className="mt-1 text-sm text-white/80 leading-relaxed max-w-md">
                  {myVerificationRequest?.status === 'pending'
                    ? 'Your request is queued for owner review. Verified badges are granted after review.'
                    : 'Get verified for a blue checkmark badge, priority trust across chats, and creator eligibility.'}
                </p>
                <button
                  type="button"
                  onClick={() => onOpenPremium?.()}
                  className="mt-3.5 px-5 py-2 rounded-full bg-white text-black text-sm font-bold hover:bg-white/90 transition-colors"
                >
                  {myVerificationRequest?.status === 'pending' ? 'View status' : 'Get verified'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Tabs: Posts / Replies / Reposts / Media */}
      <div className="grid grid-cols-4 border-b border-[var(--pc-border)] sticky top-14 z-10 bg-[var(--pc-bg)]/95 backdrop-blur-md">
        {(
          [
            { id: 'posts', label: 'Posts' },
            { id: 'replies', label: 'Replies' },
            { id: 'reposts', label: 'Reposts' },
            { id: 'media', label: 'Media' },
          ] as Array<{ id: ProfileTab; label: string }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className="h-12 flex items-center justify-center relative text-sm font-bold hover:bg-[var(--pc-hover)] transition-colors whitespace-nowrap"
          >
            <span className={activeTab === t.id ? 'text-[var(--pc-text)]' : 'text-[var(--pc-muted)]'}>
              {t.label}
            </span>
            {activeTab === t.id && (
              <span className="absolute bottom-0 w-14 h-1 rounded-full bg-[#1d9bf0]" />
            )}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div>
        {isBlk ? (
          <p className="p-8 text-center text-sm text-[var(--pc-muted)]">
            Posts are hidden while this account is blocked.
          </p>
        ) : activeTab === 'media' ? (
          tabItems.length === 0 ? (
            <p className="p-8 text-center text-sm text-[var(--pc-muted)]">
              No media posts yet.
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-1 p-1">
              {tabItems.flatMap((p) =>
                (p.images || []).map((raw, idx) => {
                  const src = safeMediaUrl(raw, 'image');
                  if (!src) return null;
                  return (
                    <button
                      key={`${p.id}_${idx}`}
                      type="button"
                      onClick={() => onOpenLightbox(src)}
                      className="aspect-square overflow-hidden bg-[var(--pc-surface-2)] hover:opacity-90 transition-opacity"
                    >
                      <img
                        src={src}
                        alt={p.caption || 'Profile media'}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </button>
                  );
                })
              )}
            </div>
          )
        ) : tabItems.length === 0 ? (
          <p className="p-8 text-center text-sm text-[var(--pc-muted)]">
            {activeTab === 'replies'
              ? 'No replies yet.'
              : activeTab === 'reposts'
              ? 'No reposts yet.'
              : 'No posts yet.'}
          </p>
        ) : (
          tabItems.map((p) => (
            <div key={p.id}>
              {activeTab === 'replies' && Array.isArray(p.comments) && (
                <div className="px-4 pt-2.5 pb-1 text-xs text-[var(--pc-muted)] bg-[var(--pc-surface)]/40">
                  {user.displayName} replied:{' '}
                  <span className="text-[var(--pc-text)]">
                    “{p.comments.filter((c) => c.authorId === targetUid).slice(-1)[0]?.text}”
                  </span>
                </div>
              )}
              <PostCard
                post={p}
                viewerUid={meUid}
                usersMap={usersMap}
                verifiedMap={verifiedMap}
                blockedIds={blockedIds}
                bookmarked={bookmarks.includes(p.id)}
                onToggleBookmark={onToggleBookmark}
                onOpenProfile={onOpenProfile}
                onOpenLightbox={onOpenLightbox}
                onToast={onToast}
              />
            </div>
          ))
        )}
      </div>

      {/* Followers / Following List Modal */}
      {listModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setListModal(null);
          }}
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md max-h-[75vh] flex flex-col rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-bg)] overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-[var(--pc-border)] flex items-center justify-between">
              <h3 className="font-display font-bold text-base capitalize">{listModal}</h3>
              <button
                type="button"
                onClick={() => setListModal(null)}
                aria-label="Close"
                className="p-1.5 rounded-full hover:bg-[var(--pc-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto pc-scroll divide-y divide-[var(--pc-border)]">
              {(listModal === 'followers' ? followers : following).length === 0 ? (
                <p className="p-8 text-center text-sm text-[var(--pc-muted)]">
                  No {listModal} yet.
                </p>
              ) : (
                (listModal === 'followers' ? followers : following).map((edge) => {
                  const uid = listModal === 'followers' ? edge.followerId : edge.followeeId;
                  const p = usersMap[uid] || { uid, displayName: 'PulseChat User' };
                  return (
                    <button
                      key={edge.id}
                      type="button"
                      onClick={() => {
                        setListModal(null);
                        onOpenProfile(uid);
                      }}
                      className="w-full px-4 py-3 flex items-center gap-3 hover:bg-[var(--pc-hover)] text-left"
                    >
                      <Avatar src={p.photoURL} name={p.displayName} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-sm truncate flex items-center gap-1">
                          <span className="truncate">{p.displayName}</span>
                          {verifiedMap?.[uid] && <VerifiedBadge size={14} />}
                        </div>
                        <div className="text-xs text-[var(--pc-muted)] truncate">
                          @{p.username || p.handle || uid.slice(0, 8)}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
