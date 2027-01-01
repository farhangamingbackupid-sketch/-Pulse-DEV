import React, { useRef, useState } from 'react';
import { addDoc, collection } from 'firebase/firestore';
import { ImagePlus, X } from 'lucide-react';
import { db, mapFirestoreError } from '../firebase';
import { CAPS, FeedPost, UserProfile } from '../types';
import { compressImage, playMicroTone } from '../utils/media';
import { postEntityKey, reactionCoordinator } from '../utils/reactions';
import { Avatar } from './Avatar';

interface PostComposerProps {
  uid: string;
  profile: UserProfile;
  onToast: (msg: string) => void;
  onOptimisticCreate?: (tempPost: FeedPost) => void;
  onReconcilePost?: (tempId: string, realPost: FeedPost | null) => void;
  onPosted?: () => void;
  placeholder?: string;
  autoFocus?: boolean;
}

export const PostComposer: React.FC<PostComposerProps> = ({
  uid,
  profile,
  onToast,
  onOptimisticCreate,
  onReconcilePost,
  onPosted,
  placeholder = 'What is happening? (Text & images only)',
  autoFocus = false,
}) => {
  const [caption, setCaption] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [aspectRatio, setAspectRatio] = useState<'1:1' | '4:3' | '16:9'>('4:3');
  const [cropMode, setCropMode] = useState<'cover' | 'contain'>('cover');
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    setError('');
    if (!files.length) return;
    const hasVideo = files.some(
      (f) => f.type.toLowerCase().startsWith('video/') || /\.(mp4|mov|webm|m4v|avi)$/i.test(f.name)
    );
    if (hasVideo) {
      const msg = 'Feed supports text and photos only — videos and reels are not allowed.';
      setError(msg);
      onToast(msg);
      return;
    }
    const avail = Math.max(0, CAPS.MAX_POST_IMAGES - images.length);
    if (avail === 0) {
      onToast('Maximum 4 photos per post.');
      return;
    }
    const slice = files.slice(0, avail);
    const cap = images.length + slice.length > 1 ? CAPS.FEED_MULTI_IMG_BYTES : CAPS.FEED_IMG_BYTES;
    try {
      const out: string[] = [];
      for (const f of slice) {
        if (!f.type.startsWith('image/')) throw new Error('Only image files are allowed.');
        out.push(await compressImage(f, cap, 1080));
      }
      setImages((prev) => [...prev, ...out]);
    } catch (err) {
      const msg = (err as Error).message || 'Could not process image.';
      setError(msg);
      onToast(msg);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (posting) return;
    const cleanCaption = caption.trim().slice(0, CAPS.MAX_CAPTION);
    if (!cleanCaption && images.length === 0) {
      setError('Write something or attach at least one photo.');
      return;
    }
    setPosting(true);
    setError('');
    const cleanImgs = images.slice(0, CAPS.MAX_POST_IMAGES);
    const tempId = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const nowMs = Date.now();
    const payload: Omit<FeedPost, 'id' | '_optimisticTempId'> = {
      authorId: uid,
      authorName: (profile.displayName || 'User').slice(0, 60),
      authorHandle: (profile.username || uid.slice(0, 8)).slice(0, 32),
      authorPhoto: String(profile.photoURL || '').slice(0, 175000),
      caption: cleanCaption,
      images: cleanImgs,
      imageCount: cleanImgs.length,
      aspectRatio,
      cropMode,
      likes: {},
      comments: [],
      createdAt: nowMs,
    };

    const tempPost: FeedPost = {
      id: tempId,
      _optimisticTempId: tempId,
      ...payload,
    };
    onOptimisticCreate?.(tempPost);
    setCaption('');
    setImages([]);
    playMicroTone(440, 780, 0.08);
    onPosted?.();

    try {
      const ref = await addDoc(collection(db, 'posts'), payload);
      reactionCoordinator.reconcileEntityId(postEntityKey(tempId), postEntityKey(ref.id));
      onReconcilePost?.(tempId, { id: ref.id, _optimisticTempId: tempId, ...payload });
      onToast('Post published!');
    } catch (err) {
      onReconcilePost?.(tempId, null);
      const msg = mapFirestoreError(err, 'posts:create');
      setError(msg);
      onToast(msg);
    } finally {
      setPosting(false);
    }
  };

  const arStyle = aspectRatio === '1:1' ? '1 / 1' : aspectRatio === '16:9' ? '16 / 9' : '4 / 3';

  return (
    <form onSubmit={handleSubmit} className="px-4 py-3 border-b border-[var(--pc-border)]">
      <div className="flex gap-3">
        <Avatar src={profile.photoURL} name={profile.displayName} size="md" />
        <div className="flex-1 min-w-0">
          <textarea
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            maxLength={CAPS.MAX_CAPTION}
            rows={2}
            autoFocus={autoFocus}
            placeholder={placeholder}
            className="w-full resize-none bg-transparent text-[15px] leading-relaxed outline-none placeholder:text-[var(--pc-muted)]"
          />

          {images.length > 0 && (
            <div className="mt-2 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1">
                  {(['1:1', '4:3', '16:9'] as const).map((ar) => (
                    <button
                      key={ar}
                      type="button"
                      onClick={() => setAspectRatio(ar)}
                      className={`px-2.5 py-1 rounded-full text-xs font-semibold transition-colors ${
                        aspectRatio === ar
                          ? 'bg-[#1d9bf0]/15 text-[#1d9bf0]'
                          : 'text-[var(--pc-muted)] hover:bg-[var(--pc-hover)]'
                      }`}
                    >
                      {ar}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setCropMode((c) => (c === 'cover' ? 'contain' : 'cover'))}
                  className="px-2.5 py-1 rounded-full text-xs font-semibold text-[var(--pc-muted)] hover:bg-[var(--pc-hover)]"
                >
                  Crop: {cropMode === 'cover' ? 'Fill' : 'Fit'}
                </button>
              </div>
              <div className={`grid gap-2 ${images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                {images.map((src, i) => (
                  <div
                    key={i}
                    style={{ aspectRatio: arStyle }}
                    className="relative overflow-hidden rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface-2)]"
                  >
                    <img
                      src={src}
                      alt={`Attachment ${i + 1}`}
                      className={`w-full h-full ${cropMode === 'contain' ? 'object-contain' : 'object-cover'}`}
                    />
                    <button
                      type="button"
                      onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                      aria-label="Remove photo"
                      className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/75 text-white flex items-center justify-center hover:bg-black"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {error && (
            <p className="mt-2 text-xs text-rose-500" role="alert">
              {error}
            </p>
          )}

          <div className="flex items-center justify-between pt-3 mt-2 border-t border-[var(--pc-border)]">
            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handleFiles}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold text-[#1d9bf0] hover:bg-[#1d9bf0]/10 transition-colors"
              >
                <ImagePlus className="w-4 h-4" />
                <span>Photo ({images.length}/4)</span>
              </button>
              <span className="text-xs text-[var(--pc-muted)] tabular-nums">
                {caption.length}/{CAPS.MAX_CAPTION}
              </span>
            </div>

            <button
              type="submit"
              disabled={posting || (!caption.trim() && images.length === 0)}
              className="px-4 py-1.5 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white text-sm font-bold transition-colors disabled:opacity-45"
            >
              {posting ? 'Posting...' : 'Post'}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
};
