import React, { useMemo, useState } from 'react';
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signOut,
  updatePassword,
} from 'firebase/auth';
import { addDoc, collection, deleteDoc, doc, getDocFromServer, setDoc } from 'firebase/firestore';
import {
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  Bell,
  ChevronRight,
  DollarSign,
  Download,
  HeartCrack,
  KeyRound,
  Lock,
  Palette,
  Search,
  Shield,
  User as UserIcon,
  FileText,
} from 'lucide-react';
import { auth, db, FIREBASE_CONFIG, mapFirestoreError } from '../firebase';
import {
  CURRENT_TERMS_VERSION,
  FeedPost,
  ThemeMode,
  UserProfile,
  VerificationRequest,
} from '../types';
import { LS } from '../utils/media';

interface SettingsViewProps {
  meUid: string;
  meProfile?: UserProfile;
  emailVerified?: boolean;
  theme: ThemeMode;
  onSetTheme: (t: ThemeMode) => void;
  blockedIds: string[];
  usersMap: Record<string, UserProfile>;
  posts?: FeedPost[];
  bookmarks?: string[];
  isVerified?: boolean;
  myVerificationRequest?: VerificationRequest | null;
  onOpenPremium?: () => void;
  onSendVerifyEmail?: () => void;
  onRecheckAccess?: () => void;
  onToast: (msg: string) => void;
}

type SettingsSectionId =
  | 'account'
  | 'monetization'
  | 'premium'
  | 'security'
  | 'privacy'
  | 'notifications'
  | 'display'
  | 'resources'
  | 'help';

type AccountSubView = 'menu' | 'info' | 'password' | 'archive' | 'deactivate';

const SECTIONS: Array<{ id: SettingsSectionId; label: string; external?: boolean }> = [
  { id: 'account', label: 'Your account' },
  { id: 'monetization', label: 'Monetization' },
  { id: 'premium', label: 'Premium' },
  { id: 'security', label: 'Security and account access' },
  { id: 'privacy', label: 'Privacy and safety' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'display', label: 'Accessibility, display, and languages' },
  { id: 'resources', label: 'Additional resources' },
  { id: 'help', label: 'Help Center', external: true },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  meUid,
  meProfile,
  emailVerified = false,
  theme,
  onSetTheme,
  blockedIds,
  usersMap,
  posts = [],
  bookmarks = [],
  isVerified = false,
  myVerificationRequest,
  onOpenPremium,
  onSendVerifyEmail,
  onRecheckAccess,
  onToast,
}) => {
  const [section, setSection] = useState<SettingsSectionId>('account');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [accountSub, setAccountSub] = useState<AccountSubView>('menu');

  const [soundOn, setSoundOn] = useState<boolean>(() => LS.get('pc_sound', true));
  const [dndOn, setDndOn] = useState<boolean>(() => LS.get('pc_dnd', false));
  const [receiptsOn, setReceiptsOn] = useState<boolean>(() => LS.get('pc_read_receipts', true));
  const [diagText, setDiagText] = useState('');

  // Change password state
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  // Archive & deactivation state
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveDone, setArchiveDone] = useState(false);
  const [deactivateReason, setDeactivateReason] = useState('');
  const [deactivateConfirm, setDeactivateConfirm] = useState('');
  const [deactivateBusy, setDeactivateBusy] = useState(false);
  const [deactivateSubmitted, setDeactivateSubmitted] = useState(false);

  const activeStatusOn =
    (meProfile?.activeStatusEnabled ??
      meProfile?.activeStatusVisible ??
      usersMap[meUid]?.activeStatusEnabled ??
      usersMap[meUid]?.activeStatusVisible) !== false;

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SECTIONS;
    return SECTIONS.filter((s) => s.label.toLowerCase().includes(q));
  }, [searchQuery]);

  const selectSection = (id: SettingsSectionId) => {
    setSection(id);
    if (id === 'account') setAccountSub('menu');
    setMobileDetailOpen(true);
  };

  const toggleActiveStatus = async (visible: boolean) => {
    try {
      const now = Date.now();
      const onlineNow =
        visible && document.visibilityState === 'visible' && navigator.onLine !== false;
      await setDoc(
        doc(db, 'users', meUid),
        {
          activeStatusVisible: visible,
          activeStatusEnabled: visible,
          lastSeenAt: visible ? now : 0,
          updatedAt: now,
        },
        { merge: true }
      );
      await setDoc(
        doc(db, 'presence', meUid),
        {
          online: onlineNow,
          lastSeenAt: visible ? now : 0,
          offlineAt: visible ? 0 : now,
          activeStatusVisible: visible,
          updatedAt: now,
        },
        { merge: true }
      );
      onToast(visible ? 'Active Status turned on.' : 'Active Status hidden.');
    } catch (err) {
      onToast(mapFirestoreError(err, 'activeStatus'));
    }
  };

  const runDiag = async () => {
    setDiagText('Checking live Firestore connection...');
    const t0 = performance.now();
    try {
      const snap = await getDocFromServer(doc(db, 'users', meUid));
      const ms = Math.round(performance.now() - t0);
      setDiagText(
        `OK · ${ms}ms · Project: ${FIREBASE_CONFIG.projectId} · DB: ${FIREBASE_CONFIG.firestoreDatabaseId} · Profile exists: ${snap.exists()} · fromCache: ${snap.metadata.fromCache}`
      );
    } catch (err) {
      setDiagText('FAILED · ' + mapFirestoreError(err, 'diag'));
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const curUser = auth.currentUser;
    if (!curUser || !curUser.email) {
      onToast('No email account signed in.');
      return;
    }
    if (newPw.length < 6) {
      onToast('New password must be at least 6 characters.');
      return;
    }
    if (newPw !== confirmPw) {
      onToast('New passwords do not match.');
      return;
    }
    setPwBusy(true);
    try {
      const cred = EmailAuthProvider.credential(curUser.email, currentPw);
      await reauthenticateWithCredential(curUser, cred);
      await updatePassword(curUser, newPw);
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      onToast('Password updated successfully.');
    } catch (err) {
      onToast((err as Error).message || 'Could not update password.');
    } finally {
      setPwBusy(false);
    }
  };

  const handleSendResetEmail = async () => {
    const email = auth.currentUser?.email;
    if (!email) {
      onToast('No email address found for this account.');
      return;
    }
    try {
      await sendPasswordResetEmail(auth, email);
      onToast(`Password reset link sent to ${email}.`);
    } catch (err) {
      onToast((err as Error).message || 'Could not send reset email.');
    }
  };

  const handleDownloadArchive = async () => {
    setArchiveBusy(true);
    try {
      const myPosts = posts
        .filter((p) => p.authorId === meUid)
        .map((p) => ({
          id: p.id,
          caption: p.caption || '',
          imageCount: p.images?.length || 0,
          createdAt: p.createdAt,
          repostCount: p.repostCount || 0,
          commentCount: p.comments?.length || 0,
        }));
      const archivePayload = {
        exportedAt: new Date().toISOString(),
        project: FIREBASE_CONFIG.projectId,
        database: FIREBASE_CONFIG.firestoreDatabaseId,
        account: {
          uid: meUid,
          email: auth.currentUser?.email || null,
          emailVerified,
          profile: {
            displayName: meProfile?.displayName || '',
            username: meProfile?.username || '',
            bio: meProfile?.bio || '',
            location: meProfile?.location || '',
            website: meProfile?.website || '',
            termsAcceptedVersion: meProfile?.termsAcceptedVersion || null,
          },
        },
        posts: myPosts,
        bookmarkedPostIds: bookmarks,
        blockedUserIds: blockedIds,
      };
      const blob = new Blob([JSON.stringify(archivePayload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pulsechat-archive-${meUid.slice(0, 8)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);

      // Record request for owner audit/review flow
      await addDoc(collection(db, 'accountRequests'), {
        uid: meUid,
        type: 'archive',
        status: 'pending',
        reason: 'Client archive downloaded',
        createdAt: Date.now(),
      }).catch(() => {});

      setArchiveDone(true);
      onToast('Account archive downloaded.');
    } catch (err) {
      onToast(mapFirestoreError(err, 'accountRequests:archive'));
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleRequestDeactivation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (deactivateConfirm.trim().toUpperCase() !== 'DEACTIVATE') {
      onToast('Type DEACTIVATE to confirm your request.');
      return;
    }
    setDeactivateBusy(true);
    try {
      await addDoc(collection(db, 'accountRequests'), {
        uid: meUid,
        type: 'deactivate',
        status: 'pending',
        reason: deactivateReason.trim().slice(0, 240) || 'User requested deactivation',
        createdAt: Date.now(),
      });
      setDeactivateSubmitted(true);
      setDeactivateReason('');
      setDeactivateConfirm('');
      onToast('Deactivation request submitted for review.');
    } catch (err) {
      onToast(mapFirestoreError(err, 'accountRequests:deactivate'));
    } finally {
      setDeactivateBusy(false);
    }
  };

  const renderSectionContent = () => {
    if (section === 'account') {
      if (accountSub === 'menu') {
        const rows: Array<{
          id: AccountSubView;
          title: string;
          desc: string;
          icon: React.ReactNode;
        }> = [
          {
            id: 'info',
            title: 'Account information',
            desc: 'See your account information like your email address and verification status.',
            icon: <UserIcon className="w-5 h-5" />,
          },
          {
            id: 'password',
            title: 'Change your password',
            desc: 'Change your password at any time.',
            icon: <KeyRound className="w-5 h-5" />,
          },
          {
            id: 'archive',
            title: 'Download an archive of your data',
            desc: 'Get insights into the type of information stored for your account.',
            icon: <Download className="w-5 h-5" />,
          },
          {
            id: 'deactivate',
            title: 'Deactivate your account',
            desc: 'Find out how you can deactivate your account.',
            icon: <HeartCrack className="w-5 h-5" />,
          },
        ];
        return (
          <div className="space-y-4">
            <div className="px-4 pt-4">
              <h3 className="font-display text-xl font-extrabold">Your Account</h3>
              <p className="text-xs text-[var(--pc-muted)] mt-1 leading-relaxed">
                See information about your account, download an archive of your data, or learn about your account deactivation options.
              </p>
            </div>
            <div className="divide-y divide-[var(--pc-border)]">
              {rows.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => setAccountSub(row.id)}
                  className="w-full px-4 py-3.5 flex items-center gap-4 text-left hover:bg-[var(--pc-hover)] transition-colors"
                >
                  <span className="text-[var(--pc-muted)] shrink-0">{row.icon}</span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-medium text-[var(--pc-text)]">
                      {row.title}
                    </span>
                    <span className="block text-xs text-[var(--pc-muted)] mt-0.5">
                      {row.desc}
                    </span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-[var(--pc-muted)] shrink-0" />
                </button>
              ))}
            </div>
          </div>
        );
      }

      return (
        <div className="p-4 space-y-5">
          <button
            type="button"
            onClick={() => setAccountSub('menu')}
            className="inline-flex items-center gap-2 text-sm font-bold text-[var(--pc-muted)] hover:text-[var(--pc-text)]"
          >
            <ArrowLeft className="w-4 h-4" /> Your Account
          </button>

          {accountSub === 'info' && (
            <div className="space-y-4">
              <h3 className="font-display text-xl font-extrabold">Account information</h3>
              <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] divide-y divide-[var(--pc-border)]">
                <div className="p-3.5 flex items-center justify-between gap-2 text-sm">
                  <span className="text-[var(--pc-muted)]">Username</span>
                  <span className="font-semibold">@{meProfile?.username || meUid.slice(0, 8)}</span>
                </div>
                <div className="p-3.5 flex items-center justify-between gap-2 text-sm">
                  <span className="text-[var(--pc-muted)]">Email</span>
                  <span className="font-semibold break-all text-right">
                    {auth.currentUser?.email || 'Not set'}
                  </span>
                </div>
                <div className="p-3.5 flex items-center justify-between gap-2 text-sm">
                  <span className="text-[var(--pc-muted)]">Email status</span>
                  <span
                    className={`text-xs font-bold ${
                      emailVerified ? 'text-emerald-500' : 'text-amber-500'
                    }`}
                  >
                    {emailVerified ? 'Verified' : 'Unverified'}
                  </span>
                </div>
                <div className="p-3.5 flex items-center justify-between gap-2 text-sm">
                  <span className="text-[var(--pc-muted)]">Firestore DB</span>
                  <span className="font-mono text-xs">{FIREBASE_CONFIG.firestoreDatabaseId}</span>
                </div>
                <div className="p-3.5 space-y-1 text-xs">
                  <span className="text-[var(--pc-muted)] block">User ID</span>
                  <span className="font-mono break-all text-[var(--pc-text)]">{meUid}</span>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {!emailVerified && onSendVerifyEmail && (
                  <button
                    type="button"
                    onClick={onSendVerifyEmail}
                    className="px-4 py-2 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold"
                  >
                    Send Verification Email
                  </button>
                )}
                {onRecheckAccess && (
                  <button
                    type="button"
                    onClick={onRecheckAccess}
                    className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-bold hover:bg-[var(--pc-hover)]"
                  >
                    Re-check Access
                  </button>
                )}
                <button
                  type="button"
                  onClick={runDiag}
                  className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-bold hover:bg-[var(--pc-hover)]"
                >
                  Test Firestore Connection
                </button>
                <button
                  type="button"
                  onClick={() => signOut(auth)}
                  className="px-4 py-2 rounded-full border border-rose-500/40 text-rose-500 text-xs font-bold hover:bg-rose-500/10"
                >
                  Sign Out
                </button>
              </div>
              {diagText && (
                <p className="text-xs font-mono text-[var(--pc-muted)] break-all rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-3">
                  {diagText}
                </p>
              )}
            </div>
          )}

          {accountSub === 'password' && (
            <form onSubmit={handleChangePassword} className="space-y-4">
              <div>
                <h3 className="font-display text-xl font-extrabold">Change your password</h3>
                <p className="text-xs text-[var(--pc-muted)] mt-1">
                  Enter your current password to confirm your identity, then choose a new password.
                </p>
              </div>
              <div className="space-y-3">
                <input
                  type="password"
                  required
                  value={currentPw}
                  onChange={(e) => setCurrentPw(e.target.value)}
                  placeholder="Current password"
                  className="w-full h-11 px-4 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  placeholder="New password (min 6 characters)"
                  className="w-full h-11 px-4 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPw}
                  onChange={(e) => setConfirmPw(e.target.value)}
                  placeholder="Confirm new password"
                  className="w-full h-11 px-4 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={pwBusy}
                  className="px-5 py-2 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white text-xs font-bold disabled:opacity-50"
                >
                  {pwBusy ? 'Updating...' : 'Save password'}
                </button>
                <button
                  type="button"
                  onClick={handleSendResetEmail}
                  className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-semibold hover:bg-[var(--pc-hover)]"
                >
                  Forgot password? Send reset email
                </button>
              </div>
            </form>
          )}

          {accountSub === 'archive' && (
            <div className="space-y-4">
              <h3 className="font-display text-xl font-extrabold">Download an archive of your data</h3>
              <p className="text-sm text-[var(--pc-muted)] leading-relaxed">
                Export a JSON copy of your profile details, published post metadata, bookmarks, and blocked list. An archive log entry is also recorded in your account requests for owner review.
              </p>
              <button
                type="button"
                disabled={archiveBusy}
                onClick={handleDownloadArchive}
                className="px-5 py-2.5 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white text-xs font-bold disabled:opacity-50 inline-flex items-center gap-2"
              >
                <Download className="w-4 h-4" />
                {archiveBusy ? 'Preparing archive...' : 'Download JSON archive'}
              </button>
              {archiveDone && (
                <p className="text-xs text-emerald-500 font-semibold">
                  Archive downloaded and logged.
                </p>
              )}
            </div>
          )}

          {accountSub === 'deactivate' && (
            <form onSubmit={handleRequestDeactivation} className="space-y-4">
              <h3 className="font-display text-xl font-extrabold">Deactivate your account</h3>
              <p className="text-sm text-[var(--pc-muted)] leading-relaxed">
                Account deactivation requests are submitted to PulseChat&apos;s controlled owner review queue so your data isn&apos;t accidentally wiped. Once processed, you&apos;ll be signed out and your profile deactivated.
              </p>
              {deactivateSubmitted ? (
                <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-400 font-semibold">
                  Your deactivation request is pending review. You can sign out anytime from Account information.
                </div>
              ) : (
                <>
                  <textarea
                    rows={3}
                    value={deactivateReason}
                    onChange={(e) => setDeactivateReason(e.target.value)}
                    maxLength={240}
                    placeholder="Optional reason for deactivating..."
                    className="w-full p-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-rose-500"
                  />
                  <input
                    type="text"
                    required
                    value={deactivateConfirm}
                    onChange={(e) => setDeactivateConfirm(e.target.value)}
                    placeholder="Type DEACTIVATE to confirm"
                    className="w-full h-11 px-4 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-rose-500"
                  />
                  <button
                    type="submit"
                    disabled={deactivateBusy}
                    className="px-5 py-2.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    {deactivateBusy ? 'Submitting...' : 'Submit deactivation request'}
                  </button>
                </>
              )}
            </form>
          )}
        </div>
      );
    }

    if (section === 'monetization') {
      return (
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2.5">
            <DollarSign className="w-5 h-5 text-emerald-500" />
            <h3 className="font-display text-xl font-extrabold">Monetization</h3>
          </div>
          <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-2">
            <div className="text-sm font-bold">Creator Tools</div>
            <p className="text-xs text-[var(--pc-muted)] leading-relaxed">
              PulseChat keeps the main timeline ad-free. Verified creators will be first in line when community tipping and subscriber lounges roll out.
            </p>
            <div className="text-xs pt-1">
              Eligibility:{' '}
              <span className={isVerified ? 'text-emerald-500 font-bold' : 'text-[var(--pc-muted)]'}>
                {isVerified ? 'Verified account' : 'Requires verified badge'}
              </span>
            </div>
          </div>
        </div>
      );
    }

    if (section === 'premium') {
      return (
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2.5">
            <BadgeCheck className="w-5 h-5 text-[#1d9bf0]" />
            <h3 className="font-display text-xl font-extrabold">Premium &amp; Verification</h3>
          </div>
          <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3">
            <div className="text-sm font-bold">
              Status:{' '}
              <span
                className={
                  isVerified
                    ? 'text-emerald-500'
                    : myVerificationRequest?.status === 'pending'
                    ? 'text-amber-500'
                    : 'text-[var(--pc-muted)]'
                }
              >
                {isVerified
                  ? 'Verified'
                  : myVerificationRequest?.status === 'pending'
                  ? 'Pending review'
                  : myVerificationRequest?.status === 'rejected'
                  ? 'Not approved'
                  : 'Not verified yet'}
              </span>
            </div>
            <p className="text-xs text-[var(--pc-muted)] leading-relaxed">
              Verified badges are reviewed and granted by the PulseChat owner team — never self-assigned. Request verification to unlock your checkmark and priority profile discovery.
            </p>
            {onOpenPremium && (
              <button
                type="button"
                onClick={onOpenPremium}
                className="px-5 py-2 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white text-xs font-bold"
              >
                Open Verification &amp; Premium
              </button>
            )}
          </div>
        </div>
      );
    }

    if (section === 'security') {
      return (
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2.5">
            <Shield className="w-5 h-5 text-[#1d9bf0]" />
            <h3 className="font-display text-xl font-extrabold">Security and account access</h3>
          </div>
          <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-[var(--pc-text)]">Email Verification</span>
              <span className={emailVerified ? 'text-emerald-500 font-bold' : 'text-amber-500 font-bold'}>
                {emailVerified ? 'Verified' : 'Unverified'}
              </span>
            </div>
            <p className="text-[var(--pc-muted)] leading-relaxed">
              Sessions are authenticated via Firebase Auth on project <code>{FIREBASE_CONFIG.projectId}</code> using Firestore database <code>{FIREBASE_CONFIG.firestoreDatabaseId}</code>.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              {!emailVerified && onSendVerifyEmail && (
                <button
                  type="button"
                  onClick={onSendVerifyEmail}
                  className="px-4 py-2 rounded-full bg-amber-500 hover:bg-amber-600 text-white font-bold"
                >
                  Send Verification Email
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSection('account');
                  setAccountSub('password');
                }}
                className="px-4 py-2 rounded-full border border-[var(--pc-border)] font-bold hover:bg-[var(--pc-hover)]"
              >
                Change password
              </button>
              <button
                type="button"
                onClick={() => signOut(auth)}
                className="px-4 py-2 rounded-full border border-rose-500/40 text-rose-500 font-bold hover:bg-rose-500/10"
              >
                Sign out of session
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (section === 'privacy') {
      return (
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2.5">
            <Lock className="w-5 h-5 text-[#1d9bf0]" />
            <h3 className="font-display text-xl font-extrabold">Privacy and safety</h3>
          </div>

          <section className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-4">
            <label className="flex items-center justify-between gap-3 text-sm cursor-pointer">
              <div>
                <div className="font-semibold">Active Status</div>
                <div className="text-xs text-[var(--pc-muted)]">
                  Show when you&apos;re active now or recently active (mutual follow rule)
                </div>
              </div>
              <input
                type="checkbox"
                checked={activeStatusOn}
                onChange={(e) => toggleActiveStatus(e.target.checked)}
                className="w-4 h-4 accent-[#1d9bf0] shrink-0"
              />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm cursor-pointer">
              <div>
                <div className="font-semibold">Read receipts (Seen)</div>
                <div className="text-xs text-[var(--pc-muted)]">
                  Let mutual contacts know when you&apos;ve read their messages
                </div>
              </div>
              <input
                type="checkbox"
                checked={receiptsOn}
                onChange={(e) => {
                  setReceiptsOn(e.target.checked);
                  LS.set('pc_read_receipts', e.target.checked);
                }}
                className="w-4 h-4 accent-[#1d9bf0] shrink-0"
              />
            </label>
          </section>

          <section className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3">
            <h4 className="font-display text-sm font-bold">
              Blocked Accounts ({blockedIds.length})
            </h4>
            {blockedIds.length === 0 ? (
              <p className="text-xs text-[var(--pc-muted)]">No blocked users.</p>
            ) : (
              <div className="space-y-2">
                {blockedIds.map((uid) => (
                  <div key={uid} className="flex items-center justify-between text-sm">
                    <span>{usersMap[uid]?.displayName || uid}</span>
                    <button
                      type="button"
                      onClick={() =>
                        deleteDoc(doc(db, 'users', meUid, 'blocked', uid))
                          .then(() => onToast('User unblocked.'))
                          .catch((e) => onToast(e.message))
                      }
                      className="px-3 py-1 rounded-full border border-[var(--pc-border)] text-xs font-semibold hover:bg-[var(--pc-hover)]"
                    >
                      Unblock
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      );
    }

    if (section === 'notifications') {
      return (
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2.5">
            <Bell className="w-5 h-5 text-[#1d9bf0]" />
            <h3 className="font-display text-xl font-extrabold">Notifications</h3>
          </div>
          <section className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-4">
            <label className="flex items-center justify-between gap-3 text-sm cursor-pointer">
              <div>
                <div className="font-semibold">Notification &amp; UI sounds</div>
                <div className="text-xs text-[var(--pc-muted)]">
                  Play subtle audio cues for calls and interactions
                </div>
              </div>
              <input
                type="checkbox"
                checked={soundOn}
                onChange={(e) => {
                  setSoundOn(e.target.checked);
                  LS.set('pc_sound', e.target.checked);
                }}
                className="w-4 h-4 accent-[#1d9bf0]"
              />
            </label>
            <label className="flex items-center justify-between gap-3 text-sm cursor-pointer">
              <div>
                <div className="font-semibold">Do Not Disturb (DND)</div>
                <div className="text-xs text-[var(--pc-muted)]">
                  Mute non-urgent chimes while browsing
                </div>
              </div>
              <input
                type="checkbox"
                checked={dndOn}
                onChange={(e) => {
                  setDndOn(e.target.checked);
                  LS.set('pc_dnd', e.target.checked);
                }}
                className="w-4 h-4 accent-[#1d9bf0]"
              />
            </label>
          </section>
        </div>
      );
    }

    if (section === 'display') {
      return (
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2.5">
            <Palette className="w-5 h-5 text-[#1d9bf0]" />
            <h3 className="font-display text-xl font-extrabold">Accessibility, display, and languages</h3>
          </div>
          <section className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3">
            <h4 className="font-display text-sm font-bold">Display Theme</h4>
            <div className="grid grid-cols-3 gap-2">
              {(['light', 'dim', 'dark'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onSetTheme(t)}
                  className={`py-2.5 rounded-xl border text-xs font-bold capitalize transition-colors ${
                    theme === t
                      ? 'border-[#1d9bf0] bg-[#1d9bf0]/15 text-[#1d9bf0]'
                      : 'border-[var(--pc-border)] hover:bg-[var(--pc-hover)]'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </section>
        </div>
      );
    }

    if (section === 'resources') {
      return (
        <div className="p-4 space-y-4">
          <div className="flex items-center gap-2.5">
            <FileText className="w-5 h-5 text-[#1d9bf0]" />
            <h3 className="font-display text-xl font-extrabold">Additional resources</h3>
          </div>
          <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-2 text-xs text-[var(--pc-muted)] leading-relaxed">
            <div className="text-sm font-bold text-[var(--pc-text)]">Terms &amp; Privacy Policy</div>
            <p>
              Accepted version:{' '}
              <strong className="text-[var(--pc-text)]">
                {meProfile?.termsAcceptedVersion || CURRENT_TERMS_VERSION}
              </strong>
            </p>
            <p>
              PulseChat enforces a text-and-image-only public feed, mutual-follow gates for active status and audio calling, and owner-reviewed verification badges.
            </p>
          </div>
        </div>
      );
    }

    return (
      <div className="p-4 space-y-4">
        <div className="flex items-center gap-2.5">
          <ArrowUpRight className="w-5 h-5 text-[#1d9bf0]" />
          <h3 className="font-display text-xl font-extrabold">Help Center</h3>
        </div>
        <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3 text-xs text-[var(--pc-muted)] leading-relaxed">
          <p>
            <strong className="text-[var(--pc-text)]">Messages &amp; Requests:</strong> Mutual accepted follows move automatically from Message Requests into your primary Chat inbox.
          </p>
          <p>
            <strong className="text-[var(--pc-text)]">Calling:</strong> Audio calls use WebRTC with STUN/TURN fallback and require mutual accepted follow. Scheduled calls are synced in your Calls tab.
          </p>
          <p>
            <strong className="text-[var(--pc-text)]">Profile &amp; Verification:</strong> Edit your banner, avatar, bio, location, and website from your Profile tab. Request a verified badge in Premium.
          </p>
          <button
            type="button"
            onClick={runDiag}
            className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-[var(--pc-text)] font-bold hover:bg-[var(--pc-hover)]"
          >
            Run Connection Diagnostic
          </button>
          {diagText && <p className="font-mono break-all pt-1">{diagText}</p>}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-[calc(100dvh-4rem)] lg:min-h-screen lg:grid lg:grid-cols-[320px_1fr]">
      {/* LEFT SETTINGS MENU */}
      <div
        className={`border-r border-[var(--pc-border)] flex flex-col ${
          mobileDetailOpen ? 'hidden lg:flex' : 'flex'
        }`}
      >
        <div className="p-4 space-y-3">
          <h2 className="font-display text-xl font-extrabold">Settings</h2>
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--pc-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Settings"
              className="w-full h-10 pl-10 pr-4 rounded-full border border-[var(--pc-border)] bg-transparent text-sm outline-none focus:border-[#1d9bf0]"
            />
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto pc-scroll">
          {filteredSections.length === 0 ? (
            <p className="px-4 py-6 text-xs text-[var(--pc-muted)]">No matching settings found.</p>
          ) : (
            filteredSections.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectSection(item.id)}
                  className={`relative w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left text-[15px] transition-colors ${
                    active
                      ? 'bg-[var(--pc-surface-2)] font-semibold text-[var(--pc-text)]'
                      : 'text-[var(--pc-text)]/90 hover:bg-[var(--pc-hover)]'
                  }`}
                >
                  <span className="truncate">{item.label}</span>
                  {item.external ? (
                    <ArrowUpRight className="w-4 h-4 text-[var(--pc-muted)] shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[var(--pc-muted)] shrink-0" />
                  )}
                  {active && (
                    <span className="hidden lg:block absolute right-0 top-0 bottom-0 w-[3px] bg-[#1d9bf0]" />
                  )}
                </button>
              );
            })
          )}
        </nav>
      </div>

      {/* RIGHT SETTINGS DETAIL */}
      <div className={`${mobileDetailOpen ? 'block' : 'hidden lg:block'} min-w-0`}>
        <div className="lg:hidden sticky top-0 z-10 px-4 py-3 bg-[var(--pc-bg)]/95 backdrop-blur-md border-b border-[var(--pc-border)] flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileDetailOpen(false)}
            className="p-1.5 rounded-full hover:bg-[var(--pc-hover)]"
            aria-label="Back to settings"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <span className="font-display font-bold text-base">
            {SECTIONS.find((s) => s.id === section)?.label || 'Settings'}
          </span>
        </div>
        {renderSectionContent()}
      </div>
    </div>
  );
};
