import React, { useEffect, useMemo, useState } from 'react';
import { deleteDoc, deleteField, doc, updateDoc } from 'firebase/firestore';
import { Bookmark, Flag, MessageCircle, Pencil, Repeat2, Trash2 } from 'lucide-react';
import { db } from '../firebase';
import { CAPS, FeedPost, UserProfile } from '../types';
import { fmtShort, normalizeReactionEmoji, playMicroTone, safeMediaUrl } from '../utils/media';
import {
  computePostReactionSummary,
  postEntityKey,
  reactionCoordinator,
  useReactionOverride,
} from '../utils/reactions';
import { Avatar, VerifiedBadge } from './Avatar';
import { ReactionSummaryCluster, ReactionTrigger, ReactorsModal } from './ReactionUI';

interface PostCardProps {
  post: FeedPost;
  viewerUid: string;
  usersMap: Record<string, UserProfile>;
  verifiedMap?: Record<string, boolean>;
  blockedIds?: Set<string>;
  bookmarked: boolean;
  onToggleBookmark: (postId: string) => void;
  onOpenProfile: (uid: string) => void;
  onOpenLightbox: (src: string) => void;
  onReportPost?: (post: FeedPost) => void;
  onToast: (msg: string) => void;
}

const EMPTY_BLOCKED = new Set<string>();

export const PostCard: React.FC<PostCardProps> = React.memo(
  ({
    post,
    viewerUid,
    usersMap,
    verifiedMap,
    blockedIds = EMPTY_BLOCKED,
    bookmarked,
    onToggleBookmark,
    onOpenProfile,
    onOpenLightbox,
    onReportPost,
    onToast,
  }) => {
    const [showComments, setShowComments] = useState(false);
    const [showReactors, setShowReactors] = useState(false);
    const [commentText, setCommentText] = useState('');
    const [editing, setEditing] = useState(false);
    const [editCaption, setEditCaption] = useState(post.caption || '');

    const entityKey = postEntityKey(post.id);
    const override = useReactionOverride(entityKey);

    const serverUserReaction = useMemo(() => {
      const raw = post.likes?.[viewerUid];
      return normalizeReactionEmoji(raw);
    }, [post.likes, viewerUid]);

    useEffect(() => {
      reactionCoordinator.reconcileWithServer(entityKey, serverUserReaction);
    }, [entityKey, serverUserReaction]);

    const summary = useMemo(
      () => computePostReactionSummary(post.likes, viewerUid, blockedIds, override),
      [post.likes, viewerUid, blockedIds, override]
    );

    const author = usersMap[post.authorId];
    const displayName = author?.displayName || post.authorName || 'PulseChat User';
    const handle = author?.username || post.authorHandle || post.authorId.slice(0, 8);
    const photo = author?.photoURL || post.authorPhoto || '';
    const isAuthorVerified = Boolean(verifiedMap?.[post.authorId]);
    const isOptimisticTemp = post.id.startsWith('temp_');

    const comments = Array.isArray(post.comments) ? post.comments : [];
    const repostsMap = post.reposts && typeof post.reposts === 'object' ? post.reposts : {};
    const hasReposted = Boolean(repostsMap[viewerUid]);
    const repostCount = Object.keys(repostsMap).length;

    const handleToggleRepost = async () => {
      if (isOptimisticTemp) {
        onToast('Posting... please wait a second to repost.');
        return;
      }
      try {
        await updateDoc(doc(db, 'posts', post.id), {
          [`reposts.${viewerUid}`]: hasReposted ? deleteField() : Date.now(),
          repostCount: Math.max(0, repostCount + (hasReposted ? -1 : 1)),
          updatedAt: Date.now(),
        });
        playMicroTone(hasReposted ? 360 : 520, hasReposted ? 280 : 780, 0.06);
        onToast(hasReposted ? 'Repost removed.' : 'Reposted to your profile!');
      } catch (err) {
        onToast('Could not repost: ' + (err as Error).message);
      }
    };

    const handleQuickToggle = () => {
      reactionCoordinator.mutatePostReaction({
        postId: post.id,
        viewerUid,
        currentUserReaction: summary.userReaction,
        mode: 'quick_like',
        onError: onToast,
      });
    };

    const handleSelectEmoji = (emoji: string) => {
      reactionCoordinator.mutatePostReaction({
        postId: post.id,
        viewerUid,
        currentUserReaction: summary.userReaction,
        mode: 'select',
        emoji,
        onError: onToast,
      });
    };

    const handleSaveEdit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (isOptimisticTemp) return;
      try {
        await updateDoc(doc(db, 'posts', post.id), {
          caption: editCaption.trim().slice(0, CAPS.MAX_CAPTION),
          updatedAt: Date.now(),
        });
        setEditing(false);
        onToast('Post updated.');
      } catch (err) {
        onToast('Update failed: ' + (err as Error).message);
      }
    };

    const handleDelete = async () => {
      if (isOptimisticTemp) return;
      try {
        await deleteDoc(doc(db, 'posts', post.id));
        onToast('Post deleted.');
      } catch (err) {
        onToast('Could not delete post: ' + (err as Error).message);
      }
    };

    const handleCommentSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (isOptimisticTemp) {
        onToast('Posting... please wait a second to reply.');
        return;
      }
      const txt = commentText.trim().slice(0, CAPS.MAX_COMMENT);
      if (!txt) return;
      setCommentText('');
      const meProf = usersMap[viewerUid];
      const nextComments = [
        ...comments,
        {
          id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          authorId: viewerUid,
          authorName: (meProf?.displayName || 'User').slice(0, 60),
          text: txt,
          createdAt: Date.now(),
        },
      ];
      try {
        await updateDoc(doc(db, 'posts', post.id), { comments: nextComments });
        playMicroTone(440, 760, 0.07);
      } catch (err) {
        onToast('Comment failed: ' + (err as Error).message);
      }
    };

    const arStyle = post.aspectRatio === '1:1' ? '1 / 1' : post.aspectRatio === '16:9' ? '16 / 9' : '4 / 3';
    const fitCls = post.cropMode === 'contain' ? 'object-contain' : 'object-cover';

    return (
      <article className="px-4 py-3.5 border-b border-[var(--pc-border)] hover:bg-[var(--pc-hover)]/40 transition-colors">
        <div className="flex gap-3">
          <Avatar
            src={photo}
            name={displayName}
            size="md"
            onClick={() => onOpenProfile(post.authorId)}
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                onClick={() => onOpenProfile(post.authorId)}
                className="flex items-center gap-1.5 min-w-0 text-left group"
              >
                <span className="font-bold text-[15px] truncate group-hover:underline">{displayName}</span>
                {isAuthorVerified && <VerifiedBadge size={15} />}
                <span className="text-sm text-[var(--pc-muted)] truncate">@{handle}</span>
                <span className="text-sm text-[var(--pc-muted)]">·</span>
                <span className="text-sm text-[var(--pc-muted)] shrink-0 tabular-nums">
                  {isOptimisticTemp ? 'Sending...' : fmtShort(post.createdAt)}
                </span>
              </button>

              {post.authorId === viewerUid && !isOptimisticTemp ? (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setEditCaption(post.caption || '');
                      setEditing((v) => !v);
                    }}
                    aria-label="Edit post"
                    className="p-1.5 rounded-full text-[var(--pc-muted)] hover:text-[#1d9bf0] hover:bg-[#1d9bf0]/10"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleDelete}
                    aria-label="Delete post"
                    className="p-1.5 rounded-full text-[var(--pc-muted)] hover:text-rose-500 hover:bg-rose-500/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : !isOptimisticTemp && post.authorId !== viewerUid && onReportPost ? (
                <button
                  type="button"
                  onClick={() => onReportPost(post)}
                  aria-label="Report post"
                  title="Report post"
                  className="p-1.5 rounded-full text-[var(--pc-muted)] hover:text-amber-500 hover:bg-amber-500/10 shrink-0"
                >
                  <Flag className="w-3.5 h-3.5" />
                </button>
              ) : null}
            </div>

            {editing ? (
              <form onSubmit={handleSaveEdit} className="mt-2 flex gap-2">
                <input
                  type="text"
                  value={editCaption}
                  onChange={(e) => setEditCaption(e.target.value)}
                  maxLength={CAPS.MAX_CAPTION}
                  className="flex-1 h-9 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
                <button
                  type="submit"
                  className="px-3 rounded-full bg-[#1d9bf0] text-white text-xs font-bold"
                >
                  Save
                </button>
              </form>
            ) : (
              post.caption && (
                <p className="mt-1 text-[15px] leading-relaxed whitespace-pre-wrap break-words">
                  {post.caption}
                </p>
              )
            )}

            {Array.isArray(post.images) && post.images.length > 0 && (
              <div className={`mt-2.5 grid gap-1.5 ${post.images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                {post.images.map((raw, idx) => {
                  const src = safeMediaUrl(raw, 'image');
                  if (!src) return null;
                  return (
                    <div
                      key={idx}
                      style={{ aspectRatio: arStyle }}
                      className="overflow-hidden rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface-2)]"
                    >
                      <img
                        src={src}
                        alt={`Post media ${idx + 1}`}
                        referrerPolicy="no-referrer"
                        onClick={() => onOpenLightbox(src)}
                        className={`w-full h-full cursor-zoom-in ${fitCls}`}
                      />
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-between pt-2.5 mt-1 text-[var(--pc-muted)]">
              <div className="flex items-center gap-1.5 flex-wrap">
                <ReactionTrigger
                  variant="feed"
                  activeEmoji={summary.userReaction}
                  totalCount={summary.totalCount}
                  onQuickToggle={handleQuickToggle}
                  onSelectEmoji={handleSelectEmoji}
                />

                <ReactionSummaryCluster
                  summary={summary}
                  onClick={() => setShowReactors(true)}
                />

                <button
                  type="button"
                  onClick={() => setShowComments((v) => !v)}
                  aria-label="Reply"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-semibold hover:bg-[#1d9bf0]/10 hover:text-[#1d9bf0] transition-colors"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span className="tabular-nums">{comments.length}</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleRepost}
                  aria-label={hasReposted ? 'Undo repost' : 'Repost'}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                    hasReposted
                      ? 'text-emerald-500 bg-emerald-500/10'
                      : 'hover:bg-emerald-500/10 hover:text-emerald-500'
                  }`}
                >
                  <Repeat2 className="w-4 h-4" />
                  <span className="tabular-nums">{repostCount}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => onToggleBookmark(post.id)}
                aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark post'}
                className={`p-2 rounded-full transition-colors ${
                  bookmarked
                    ? 'text-[#1d9bf0] bg-[#1d9bf0]/10'
                    : 'hover:bg-[#1d9bf0]/10 hover:text-[#1d9bf0]'
                }`}
              >
                <Bookmark className="w-4 h-4" fill={bookmarked ? 'currentColor' : 'none'} />
              </button>
            </div>

            {showComments && (
              <div className="mt-2 pt-2.5 border-t border-[var(--pc-border)] space-y-2">
                {comments.slice(-5).map((c) => (
                  <div key={c.id} className="text-xs leading-relaxed">
                    <button
                      type="button"
                      onClick={() => onOpenProfile(c.authorId)}
                      className="font-bold hover:underline mr-1.5"
                    >
                      {usersMap[c.authorId]?.displayName || c.authorName}
                    </button>
                    <span className="text-[var(--pc-text)]">{c.text}</span>
                  </div>
                ))}
                <form onSubmit={handleCommentSubmit} className="flex gap-2 pt-1">
                  <input
                    type="text"
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    maxLength={CAPS.MAX_COMMENT}
                    placeholder="Post your reply..."
                    className="flex-1 h-8 px-3 rounded-full border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none focus:border-[#1d9bf0]"
                  />
                  <button
                    type="submit"
                    className="px-3 h-8 rounded-full bg-[#1d9bf0] text-white text-xs font-bold"
                  >
                    Reply
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>

        <ReactorsModal
          open={showReactors}
          summary={summary}
          usersMap={usersMap}
          verifiedMap={verifiedMap}
          onOpenProfile={onOpenProfile}
          onClose={() => setShowReactors(false)}
        />
      </article>
    );
  }
);
