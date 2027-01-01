import React, { useState } from 'react';
import { addDoc, collection, deleteDoc, doc } from 'firebase/firestore';
import { BadgeCheck, CheckCircle2, Clock, ShieldCheck, XCircle } from 'lucide-react';
import { db, mapFirestoreError } from '../firebase';
import { UserProfile, VerificationRequest } from '../types';

interface PremiumViewProps {
  meUid: string;
  meProfile: UserProfile;
  isVerified: boolean;
  myRequest?: VerificationRequest | null;
  onToast: (msg: string) => void;
}

const CATEGORIES: Array<{ value: VerificationRequest['category']; label: string }> = [
  { value: 'creator', label: 'Creator' },
  { value: 'public_figure', label: 'Public Figure' },
  { value: 'brand', label: 'Brand' },
  { value: 'community', label: 'Community' },
];

export const PremiumView: React.FC<PremiumViewProps> = ({
  meUid,
  meProfile,
  isVerified,
  myRequest,
  onToast,
}) => {
  const [category, setCategory] = useState<VerificationRequest['category']>('creator');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 10) {
      onToast('Please write at least 10 characters explaining your request.');
      return;
    }
    setBusy(true);
    try {
      await addDoc(collection(db, 'verificationRequests'), {
        uid: meUid,
        displayName: (meProfile.displayName || 'PulseChat User').slice(0, 60),
        handle: (meProfile.username || meProfile.handle || '').slice(0, 30),
        category,
        reason: reason.trim().slice(0, 400),
        status: 'pending',
        createdAt: Date.now(),
      });
      setReason('');
      onToast('Verification request submitted for owner review.');
    } catch (err) {
      onToast(mapFirestoreError(err, 'verificationRequests'));
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    if (!myRequest?.id) return;
    setBusy(true);
    try {
      await deleteDoc(doc(db, 'verificationRequests', myRequest.id));
      onToast('Pending verification request withdrawn.');
    } catch (err) {
      onToast(mapFirestoreError(err, 'verificationRequests:delete'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-6">
      <div className="flex items-center gap-3">
        <div className="w-11 h-11 rounded-2xl bg-[#1d9bf0]/15 text-[#1d9bf0] flex items-center justify-center shrink-0">
          <BadgeCheck className="w-6 h-6" />
        </div>
        <div>
          <h2 className="font-display text-2xl font-extrabold">Premium &amp; Verification</h2>
          <p className="text-xs text-[var(--pc-muted)]">
            Verified badges are approved exclusively by the PulseChat owner team.
          </p>
        </div>
      </div>

      {/* Status Banner */}
      {isVerified ? (
        <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-5 flex items-start gap-3">
          <CheckCircle2 className="w-6 h-6 text-emerald-500 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-display font-bold text-base text-emerald-400">
              Your account is verified
            </div>
            <p className="text-xs text-[var(--pc-muted)] leading-relaxed">
              Your verified badge is displayed across your profile, posts, replies, and chat headers.
            </p>
          </div>
        </div>
      ) : myRequest?.status === 'pending' ? (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-5 space-y-3">
          <div className="flex items-start gap-3">
            <Clock className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-display font-bold text-base text-amber-400">
                Verification request pending
              </div>
              <p className="text-xs text-[var(--pc-muted)]">
                Category: <strong className="text-[var(--pc-text)]">{myRequest.category || 'General'}</strong>
              </p>
              <p className="text-xs text-[var(--pc-muted)]">{myRequest.reason}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleWithdraw}
            className="px-4 py-1.5 rounded-full border border-amber-500/40 text-amber-400 text-xs font-bold hover:bg-amber-500/10"
          >
            Withdraw request
          </button>
        </div>
      ) : myRequest?.status === 'rejected' ? (
        <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 flex items-start gap-3">
          <XCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <div className="font-bold text-rose-400">Previous request was not approved</div>
            <p className="text-[var(--pc-muted)]">
              You can update your details and submit a new request below.
            </p>
          </div>
        </div>
      ) : null}

      {/* Benefits Card */}
      <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-5 space-y-3">
        <h3 className="font-display text-base font-bold">Included with Verified</h3>
        <ul className="space-y-2.5 text-sm text-[var(--pc-text)]/90">
          {[
            'Verified checkmark across your profile, posts, replies, and DMs',
            'Boosted visibility in Explore and Suggested People',
            'Priority review for creator community lounges',
            'Ad-free text-and-image-only timeline experience',
          ].map((item) => (
            <li key={item} className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-[#1d9bf0] shrink-0 mt-0.5" />
              <span className="text-xs sm:text-sm">{item}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Request Form */}
      {!isVerified && myRequest?.status !== 'pending' && (
        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-5 space-y-4"
        >
          <div>
            <h3 className="font-display text-base font-bold">Request verification</h3>
            <p className="text-xs text-[var(--pc-muted)] mt-0.5">
              Requests are saved as <code>pending</code> and reviewed inside the Owner Operations Panel.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[var(--pc-muted)]">Category</label>
            <div className="flex flex-wrap gap-2">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat.value}
                  type="button"
                  onClick={() => setCategory(cat.value)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold border transition-colors ${
                    category === cat.value
                      ? 'border-[#1d9bf0] bg-[#1d9bf0]/15 text-[#1d9bf0]'
                      : 'border-[var(--pc-border)] text-[var(--pc-muted)] hover:text-[var(--pc-text)]'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[var(--pc-muted)]">
              Why should this account be verified?
            </label>
            <textarea
              rows={3}
              required
              minLength={10}
              maxLength={400}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Share a short note about your profile, community role, or public presence..."
              className="w-full p-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="px-6 py-2.5 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white text-sm font-bold disabled:opacity-50"
          >
            {busy ? 'Submitting...' : 'Submit request'}
          </button>
        </form>
      )}
    </div>
  );
};
