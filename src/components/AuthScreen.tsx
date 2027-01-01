import React, { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
} from 'firebase/auth';
import { doc, getDoc, writeBatch } from 'firebase/firestore';
import { AtSign, Download, Eye, EyeOff, Image as ImageIcon, MessageSquare, PhoneCall, ShieldCheck } from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { ThemeMode } from '../types';
import { BrandMark } from './Avatar';

interface AuthScreenProps {
  theme: ThemeMode;
  onCycleTheme: () => void;
  onToast: (msg: string) => void;
  onDownloadZip?: () => void;
  isPreviewHost?: boolean;
}

function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 24);
}

function friendlyAuthError(err: unknown): string {
  const e = err as { code?: string; message?: string };
  const code = e?.code || '';
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'Incorrect email or password.';
  }
  if (code === 'auth/email-already-in-use') return 'An account with this email already exists.';
  if (code === 'auth/weak-password') return 'Password must be at least 6 characters.';
  if (code === 'auth/invalid-email') return 'Please enter a valid email address.';
  if (code === 'auth/operation-not-allowed') {
    return 'Enable Email/Password sign-in in Firebase Console → Authentication → Sign-in method.';
  }
  if (code === 'auth/unauthorized-domain') return 'Add this domain to Firebase Auth Authorized domains.';
  if (code === 'auth/popup-closed-by-user') return 'Google sign-in popup was closed before finishing.';
  if (code === 'auth/too-many-requests') return 'Too many attempts. Wait a moment and try again.';
  return e?.message || 'Authentication failed.';
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  theme,
  onCycleTheme,
  onToast,
  onDownloadZip,
  isPreviewHost = false,
}) => {
  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [name, setName] = useState('');
  const [handleInput, setHandleInput] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const handleGoogleSignIn = async () => {
    setFeedback(null);
    setBusy(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      const cred = await signInWithPopup(auth, provider);
      const u = cred.user;
      const userSnap = await getDoc(doc(db, 'users', u.uid)).catch(() => null);
      if (!userSnap?.exists()) {
        const displayName = (u.displayName || (u.email || 'User').split('@')[0]).slice(0, 60);
        const baseHandle = normalizeHandle(displayName) || 'user';
        const candidateHandle = `${baseHandle.slice(0, 18)}${u.uid.slice(0, 5).toLowerCase()}`;
        const now = Date.now();
        const batch = writeBatch(db);
        batch.set(doc(db, 'users', u.uid), {
          displayName,
          name: displayName,
          username: candidateHandle,
          handle: candidateHandle,
          bio: '',
          note: '',
          photoURL: (u.photoURL || '').slice(0, 2000),
          activeStatusVisible: true,
          activeStatusEnabled: true,
          readReceiptsEnabled: true,
          lastSeenAt: now,
          updatedAt: now,
        });
        batch.set(doc(db, 'handles', candidateHandle), {
          uid: u.uid,
          handle: candidateHandle,
          createdAt: now,
        });
        if (u.email) {
          batch.set(doc(db, 'users', u.uid, 'private', 'account'), {
            email: u.email.toLowerCase(),
            updatedAt: now,
          });
        }
        await batch.commit().catch((err) => handleFirestoreError(err, OperationType.WRITE, `users/${u.uid}`));
      }
      onToast('Signed in with Google.');
    } catch (err) {
      setFeedback({ ok: false, text: friendlyAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const cleanId = identifier.trim();
    if (!cleanId) {
      setFeedback({ ok: false, text: mode === 'signup' ? 'Enter your email address.' : 'Enter your email address or @handle.' });
      return;
    }

    const looksLikeEmail = cleanId.includes('@') && cleanId.includes('.') && !cleanId.startsWith('@');

    if (mode === 'login' && !looksLikeEmail) {
      setFeedback({
        ok: false,
        text: 'For privacy, @handles never expose account emails. Please sign in using the email address linked to your ID (or use Reset to recover).',
      });
      return;
    }

    if (mode === 'reset') {
      if (!looksLikeEmail) {
        setFeedback({
          ok: false,
          text: 'Enter the email address associated with your account to receive a password reset link.',
        });
        return;
      }
      setBusy(true);
      try {
        await sendPasswordResetEmail(auth, cleanId);
        setFeedback({ ok: true, text: 'Password reset link sent. Check your inbox (and spam folder).' });
      } catch (err) {
        setFeedback({ ok: false, text: friendlyAuthError(err) });
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    try {
      if (password.length < 6) throw new Error('Password must be at least 6 characters.');
      if (mode === 'signup') {
        const cleanName = name.trim();
        if (cleanName.length < 2) throw new Error('Enter a display name (min 2 characters).');
        const cleanHandle = normalizeHandle(handleInput);
        if (cleanHandle.length < 3) {
          throw new Error('Choose a unique @handle (3–24 letters, numbers, or underscores).');
        }

        // Verify handle uniqueness before creating Auth user
        const existingHandle = await getDoc(doc(db, 'handles', cleanHandle)).catch(() => null);
        if (existingHandle?.exists()) {
          throw new Error(`@${cleanHandle} is already taken. Try another handle.`);
        }

        const cred = await createUserWithEmailAndPassword(auth, cleanId, password);
        const now = Date.now();
        const batch = writeBatch(db);
        batch.set(doc(db, 'users', cred.user.uid), {
          displayName: cleanName.slice(0, 60),
          name: cleanName.slice(0, 60),
          username: cleanHandle,
          handle: cleanHandle,
          bio: '',
          note: '',
          photoURL: '',
          activeStatusVisible: true,
          activeStatusEnabled: true,
          readReceiptsEnabled: true,
          lastSeenAt: now,
          updatedAt: now,
        });
        batch.set(doc(db, 'handles', cleanHandle), {
          uid: cred.user.uid,
          handle: cleanHandle,
          createdAt: now,
        });
        batch.set(doc(db, 'users', cred.user.uid, 'private', 'account'), {
          email: cleanId.toLowerCase(),
          updatedAt: now,
        });
        await batch.commit().catch((err) => handleFirestoreError(err, OperationType.WRITE, `users/${cred.user.uid}`));
        onToast('Account created! Review the Terms & Privacy Policy to continue.');
      } else {
        await signInWithEmailAndPassword(auth, cleanId, password);
      }
    } catch (err) {
      setFeedback({ ok: false, text: friendlyAuthError(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[var(--pc-bg)] text-[var(--pc-text)]">
      <header className="flex items-center justify-between px-6 py-4 border-b border-[var(--pc-border)]">
        <div className="flex items-center gap-2.5">
          <BrandMark size={28} />
          <span className="font-display text-xl font-extrabold tracking-tight">PulseChat</span>
        </div>
        <div className="flex items-center gap-2">
          {isPreviewHost && onDownloadZip && (
            <button
              type="button"
              onClick={onDownloadZip}
              title="Download deployable PulseChat ZIP"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white text-xs font-bold transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Deploy ZIP</span>
            </button>
          )}
          <button
            type="button"
            onClick={onCycleTheme}
            className="px-3 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-semibold hover:bg-[var(--pc-hover)] transition-colors"
          >
            Theme: {theme.charAt(0).toUpperCase() + theme.slice(1)}
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-5xl grid lg:grid-cols-2 gap-12 items-center">
          <div className="hidden lg:block space-y-6">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#1d9bf0]">
              Social Feed · Private Messaging · Audio Calls
            </p>
            <h1 className="font-display text-4xl font-extrabold leading-tight tracking-tight text-balance">
              Share text &amp; photos, follow friends, and message in real time.
            </h1>
            <p className="text-[15px] text-[var(--pc-muted)] leading-relaxed max-w-md">
              Built on Firebase with text and image-only posts, mutual-follow DM &amp; call gating, and zero video clutter.
            </p>
            <div className="space-y-3 pt-2 text-sm text-[var(--pc-text)]">
              <div className="flex items-center gap-3">
                <ImageIcon className="w-5 h-5 text-[#1d9bf0] shrink-0" />
                <span>For you &amp; Following timeline with up to 4 compressed photos per post</span>
              </div>
              <div className="flex items-center gap-3">
                <MessageSquare className="w-5 h-5 text-[#1d9bf0] shrink-0" />
                <span>Private DMs, group threads, 15s voice notes &amp; read receipts</span>
              </div>
              <div className="flex items-center gap-3">
                <PhoneCall className="w-5 h-5 text-[#1d9bf0] shrink-0" />
                <span>1-on-1 peer-to-peer WebRTC audio calls unlocked by mutual follow</span>
              </div>
              <div className="flex items-center gap-3">
                <ShieldCheck className="w-5 h-5 text-[#1d9bf0] shrink-0" />
                <span>Rule-enforced blocks, message requests, and isolated private emails</span>
              </div>
            </div>
          </div>

          <div className="w-full max-w-md mx-auto rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-6 sm:p-8 shadow-sm">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--pc-surface-2)] mb-6">
              {(['login', 'signup', 'reset'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m);
                    setFeedback(null);
                  }}
                  className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
                    mode === m
                      ? 'bg-[var(--pc-bg)] text-[var(--pc-text)] shadow-sm'
                      : 'text-[var(--pc-muted)] hover:text-[var(--pc-text)]'
                  }`}
                >
                  {m === 'login' ? 'Sign In' : m === 'signup' ? 'Sign Up' : 'Reset'}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'signup' && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--pc-muted)] mb-1.5">
                      Display name
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      maxLength={60}
                      placeholder="e.g. Farhan Sadik"
                      className="w-full h-11 px-3.5 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[var(--pc-muted)] mb-1.5">
                      Unique @handle / ID
                    </label>
                    <div className="relative">
                      <AtSign className="w-4 h-4 text-[var(--pc-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={handleInput}
                        onChange={(e) => setHandleInput(normalizeHandle(e.target.value))}
                        maxLength={24}
                        placeholder="your_handle"
                        className="w-full h-11 pl-9 pr-3.5 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                      />
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-semibold text-[var(--pc-muted)] mb-1.5">
                  {mode === 'login' ? 'Email or @handle / ID' : 'Email address'}
                </label>
                <input
                  type={mode === 'login' ? 'text' : 'email'}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={mode === 'login' ? 'you@example.com or @handle' : 'you@example.com'}
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                />
              </div>

              {mode !== 'reset' && (
                <div>
                  <label className="block text-xs font-semibold text-[var(--pc-muted)] mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 6 characters"
                      className="w-full h-11 pl-3.5 pr-11 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPass((v) => !v)}
                      aria-label={showPass ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-lg text-[var(--pc-muted)] hover:bg-[var(--pc-hover)]"
                    >
                      {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              {feedback && (
                <p className={`text-xs ${feedback.ok ? 'text-emerald-500' : 'text-rose-500'}`} role="alert">
                  {feedback.text}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full h-11 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white font-bold text-sm transition-colors disabled:opacity-50"
              >
                {busy
                  ? 'Please wait...'
                  : mode === 'login'
                  ? 'Sign in to PulseChat'
                  : mode === 'signup'
                  ? 'Create account'
                  : 'Send reset link'}
              </button>

              {mode === 'login' && (
                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('reset');
                      setFeedback(null);
                    }}
                    className="text-xs font-semibold text-[#1d9bf0] hover:underline"
                  >
                    Forgot ID or password?
                  </button>
                </div>
              )}
            </form>

            {mode !== 'reset' && (
              <div className="mt-5 pt-5 border-t border-[var(--pc-border)] space-y-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleGoogleSignIn}
                  className="w-full h-10 rounded-full border border-[var(--pc-border)] bg-[var(--pc-bg)] hover:bg-[var(--pc-hover)] text-xs font-bold transition-colors disabled:opacity-50"
                >
                  Continue with Google
                </button>
                <p className="text-[11px] text-center text-[var(--pc-muted)]">
                  Developer: Farhan Sadik · 18+ · Terms &amp; Privacy accepted after sign-in
                </p>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
