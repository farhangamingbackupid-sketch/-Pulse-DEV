import React, { useRef, useState } from 'react';
import { LogOut, ScrollText, ShieldCheck } from 'lucide-react';
import { CURRENT_TERMS_VERSION } from '../types';
import { BrandMark } from './Avatar';

interface TermsGateModalProps {
  userName: string;
  busy?: boolean;
  onAccept: () => Promise<void>;
  onSignOut: () => void;
}

export const TermsGateModal: React.FC<TermsGateModalProps> = ({
  userName,
  busy = false,
  onAccept,
  onSignOut,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [hasScrolledBottom, setHasScrolledBottom] = useState(false);
  const [checked, setChecked] = useState(false);
  const [err, setErr] = useState('');

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || hasScrolledBottom) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 20) {
      setHasScrolledBottom(true);
    }
  };

  const handleConfirm = async () => {
    setErr('');
    if (!hasScrolledBottom || !checked) return;
    try {
      await onAccept();
    } catch (e) {
      setErr((e as Error).message || 'Could not save acceptance. Please try again.');
    }
  };

  return (
    <div className="min-h-screen bg-[var(--pc-bg)] text-[var(--pc-text)] flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-surface)] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-6 py-4 border-b border-[var(--pc-border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark size={28} />
            <div className="min-w-0">
              <h1 className="font-display text-lg font-extrabold truncate">
                Terms of Service &amp; Privacy Policy
              </h1>
              <p className="text-xs text-[var(--pc-muted)]">
                Version {CURRENT_TERMS_VERSION} · Required for {userName}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#1d9bf0]/10 text-[#1d9bf0] text-[11px] font-bold shrink-0">
            <ScrollText className="w-3.5 h-3.5" />
            Read to bottom
          </span>
        </div>

        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto px-6 py-5 space-y-5 text-sm leading-relaxed text-[var(--pc-text)]/90"
        >
          <section className="space-y-1.5">
            <h2 className="font-display text-sm font-extrabold text-[var(--pc-text)]">
              1. About PulseChat &amp; Developer Credit
            </h2>
            <p className="text-[var(--pc-muted)]">
              PulseChat is a text-and-image social feed, real-time messaging, and peer-to-peer WebRTC audio calling application developed and maintained by <strong className="text-[var(--pc-text)]">Farhan Sadik</strong>. PulseChat intentionally excludes short-form video feeds, reels, and ad tracking clutter.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="font-display text-sm font-extrabold text-[var(--pc-text)]">
              2. Copyright &amp; Intellectual Property
            </h2>
            <p className="text-[var(--pc-muted)]">
              &copy; 2027 PulseChat &amp; Farhan Sadik. All rights reserved. You retain ownership of the text and images you publish, while granting PulseChat a limited license to store and display your content to authorized viewers in accordance with your privacy settings and mutual-follow controls. You must not upload copyrighted material without permission.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="font-display text-sm font-extrabold text-[var(--pc-text)]">
              3. Eligibility (18+ Only)
            </h2>
            <p className="text-[var(--pc-muted)]">
              By creating an account or accessing PulseChat, you confirm that you are at least <strong className="text-[var(--pc-text)]">18 years of age</strong> and legally able to enter into these terms in your jurisdiction.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="font-display text-sm font-extrabold text-[var(--pc-text)]">
              4. Anti-Abuse &amp; Media Safety Policy
            </h2>
            <p className="text-[var(--pc-muted)]">
              Harassment, hate speech, threats, impersonation, spam, scams, malware, non-consensual intimate imagery, exploitation, or any illegal media are strictly prohibited. Accounts violating these safety rules may be permanently suspended, content removed, and sessions revoked by authorized moderation.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="font-display text-sm font-extrabold text-[var(--pc-text)]">
              5. Stranger Safety &amp; Communication Gates
            </h2>
            <p className="text-[var(--pc-muted)]">
              Direct messaging and 1-on-1 audio calls are gated by mutual accepted follows. Unapproved contacts land in Message Requests and cannot call you. Never share passwords, financial details, government IDs, or private physical locations with strangers. Use Block and Report controls whenever an interaction feels unsafe.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="font-display text-sm font-extrabold text-[var(--pc-text)]">
              6. Liability &amp; Defamation Disclaimer
            </h2>
            <p className="text-[var(--pc-muted)]">
              PulseChat is provided &ldquo;as is&rdquo; without warranties of uninterrupted availability. Users are solely responsible for the accuracy and legality of the posts, captions, images, and messages they share. To the fullest extent permitted by law, PulseChat and developer Farhan Sadik disclaim liability for user-generated content, defamation, disputes between users, or indirect damages arising from use of the service.
            </p>
          </section>

          <section className="space-y-1.5">
            <h2 className="font-display text-sm font-extrabold text-[var(--pc-text)]">
              7. Privacy &amp; Data Protection
            </h2>
            <p className="text-[var(--pc-muted)]">
              Your email address is kept isolated in a private account record and is never published on your public profile. Presence and Last Seen visibility respect your Active Status toggle, mutual follow gate, and block list. Technical call diagnostics capture connection metadata only (never audio streams, SDP blobs, or personal IP addresses).
            </p>
          </section>

          <div className="pt-2 pb-1 text-center text-xs font-semibold text-emerald-500">
            End of Terms &amp; Privacy Policy — Developer: Farhan Sadik · Version {CURRENT_TERMS_VERSION}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-[var(--pc-border)] bg-[var(--pc-bg)]/60 space-y-3">
          {!hasScrolledBottom && (
            <p className="text-xs font-semibold text-amber-500">
              Please scroll to the bottom of the Terms &amp; Privacy Policy to unlock acceptance.
            </p>
          )}

          <label
            className={`flex items-start gap-2.5 text-xs ${
              hasScrolledBottom ? 'cursor-pointer text-[var(--pc-text)]' : 'cursor-not-allowed text-[var(--pc-muted)]'
            }`}
          >
            <input
              type="checkbox"
              disabled={!hasScrolledBottom || busy}
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#1d9bf0] shrink-0"
            />
            <span>
              I confirm I am 18+, have read the full Terms &amp; Privacy Policy (v{CURRENT_TERMS_VERSION}), and agree to follow all safety, copyright, and community rules.
            </span>
          </label>

          {err && (
            <p className="text-xs text-rose-500 font-semibold" role="alert">
              {err}
            </p>
          )}

          <div className="flex items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={onSignOut}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-semibold hover:bg-[var(--pc-hover)] disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </button>
            <button
              type="button"
              disabled={!hasScrolledBottom || !checked || busy}
              onClick={handleConfirm}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white text-xs font-bold transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <ShieldCheck className="w-4 h-4" />
              {busy ? 'Saving...' : 'I Agree & Continue'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
