import { FB_REACTIONS, PresenceRecord, ThemeMode } from '../types';

export const LS = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, val: unknown): void {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {
      // ignore storage quota errors
    }
  },
};

export function toMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return Number.isFinite(ts) ? ts : 0;
  const obj = ts as { toMillis?: () => number; seconds?: number; nanoseconds?: number };
  if (typeof obj.toMillis === 'function') return obj.toMillis();
  if (typeof obj.seconds === 'number') return obj.seconds * 1000 + Math.floor((obj.nanoseconds || 0) / 1e6);
  if (ts instanceof Date) return ts.getTime();
  const parsed = Date.parse(String(ts));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function fmtTime(ts: unknown): string {
  const ms = toMillis(ts);
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function fmtShort(ts: unknown): string {
  const ms = toMillis(ts);
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - ms) / 1000);
  if (diffSec < 60 && diffSec >= 0) return 'now';
  if (diffSec < 3600 && diffSec >= 0) return `${Math.floor(diffSec / 60)}m`;
  if (d.toDateString() === now.toDateString()) return `${Math.max(1, Math.floor(diffSec / 3600))}h`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export const PRESENCE_HEARTBEAT_MS = 20_000;
export const PRESENCE_ONLINE_TTL_MS = 75_000;
export const PRESENCE_MAX_CLOCK_SKEW_MS = 60_000;
export const TYPING_STALE_MS = 4_500;

export function getPresenceTimestamp(presence: PresenceRecord | undefined): number {
  if (!presence) return 0;
  return Math.max(
    toMillis(presence.updatedAt),
    toMillis(presence.offlineAt),
    toMillis(presence.lastSeenAt)
  );
}

export function shouldAcceptPresenceUpdate(
  prev: PresenceRecord | undefined,
  next: PresenceRecord | undefined
): boolean {
  if (!next) return false;
  if (!prev) return true;
  if (
    prev.sessionId &&
    next.sessionId &&
    prev.sessionId === next.sessionId &&
    typeof prev.seq === 'number' &&
    typeof next.seq === 'number'
  ) {
    if (next.seq < prev.seq) return false;
    if (next.seq > prev.seq) return true;
  }
  const prevTs = getPresenceTimestamp(prev);
  const nextTs = getPresenceTimestamp(next);
  if (nextTs && prevTs && nextTs < prevTs) return false;
  if (nextTs === 0 && prevTs > 0 && next.online === false) return false;
  return true;
}

export function isPresenceOnline(
  presence: PresenceRecord | undefined,
  canView: boolean,
  nowMs: number = Date.now()
): boolean {
  if (!canView || !presence || presence.activeStatusVisible === false) return false;
  if (!presence.online) return false;
  const lastSeen = toMillis(presence.lastSeenAt);
  if (!lastSeen) return false;
  // Guard against future clock-skew keeping a dead session perpetually online
  if (lastSeen > nowMs + PRESENCE_MAX_CLOCK_SKEW_MS) return false;
  const age = Math.max(0, nowMs - lastSeen);
  return age < PRESENCE_ONLINE_TTL_MS;
}

export function formatPresenceSubtitle(
  presence: PresenceRecord | undefined,
  canView: boolean,
  nowMs: number = Date.now()
): string | null {
  if (!canView || !presence || presence.activeStatusVisible === false) return null;
  if (isPresenceOnline(presence, canView, nowMs)) {
    return 'Active now';
  }
  const rawLastSeen = Math.max(toMillis(presence.offlineAt), toMillis(presence.lastSeenAt));
  if (!rawLastSeen) return 'Offline';
  // If peer clock is skewed significantly into the future, never freeze on "Active 1m ago"
  if (rawLastSeen > nowMs + PRESENCE_MAX_CLOCK_SKEW_MS) return 'Offline';

  const lastSeen = Math.min(rawLastSeen, nowMs);
  const elapsed = Math.max(0, nowMs - lastSeen);
  if (elapsed < 45_000) return 'Offline';
  const mins = Math.floor(elapsed / 60_000);
  if (mins <= 1) return 'Active 1m ago';
  if (mins < 60) return `Active ${mins}m ago`;

  const lastDate = new Date(lastSeen);
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;

  if (lastSeen >= startOfToday) {
    const hours = Math.max(1, Math.floor(elapsed / 3_600_000));
    return `Active ${hours}h ago`;
  }
  if (lastSeen >= startOfYesterday) {
    return 'Active yesterday';
  }
  const days = Math.floor(elapsed / 86_400_000);
  if (days < 7) return `Active ${Math.max(2, days)}d ago`;
  return `Last seen ${lastDate.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

export function formatTypingLabel(
  typers: Array<{ uid: string; displayName?: string }>,
  isGroupOrPublic: boolean
): string {
  if (typers.length === 0) return '';
  if (!isGroupOrPublic) return 'Typing...';
  const first = (name?: string) => (name || 'Someone').trim().split(/\s+/)[0] || 'Someone';
  if (typers.length === 1) return `${first(typers[0].displayName)} is typing...`;
  if (typers.length === 2) return `${first(typers[0].displayName)} and ${first(typers[1].displayName)} are typing...`;
  return `${first(typers[0].displayName)} and ${typers.length - 1} others are typing...`;
}

export function fmtDur(sec: number): string {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function initials(name?: string): string {
  const parts = String(name || 'U').trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0] || 'U').slice(0, 2).toUpperCase();
}

export function safeMediaUrl(url: unknown, kind: 'image' | 'audio'): string {
  if (!url || typeof url !== 'string') return '';
  if (kind === 'image' && (url.startsWith('data:image/') || url.startsWith('https://'))) return url;
  if (kind === 'audio' && (url.startsWith('data:audio/') || url.startsWith('https://'))) return url;
  return '';
}

export function normalizeReactionEmoji(raw: unknown): string | null {
  if (raw === true) return '👍';
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  const byKey = FB_REACTIONS.find((r) => r.key === s.toLowerCase());
  if (byKey) return byKey.emoji;
  if (s === '♥' || s === '💙') return '❤️';
  return s;
}

export async function compressImage(file: File, maxBytes: number, maxDim: number): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('Failed to read image file.'));
    r.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('Invalid image file.'));
    i.src = dataUrl;
  });
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (w > maxDim || h > maxDim) {
    const scale = Math.min(maxDim / w, maxDim / h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')?.drawImage(img, 0, 0, w, h);
  let q = 0.82;
  let out = canvas.toDataURL('image/jpeg', q);
  while (out.length > maxBytes && q > 0.3) {
    q -= 0.09;
    out = canvas.toDataURL('image/jpeg', q);
  }
  if (out.length > maxBytes) {
    const c2 = document.createElement('canvas');
    c2.width = Math.max(120, Math.round(w * 0.65));
    c2.height = Math.max(120, Math.round(h * 0.65));
    c2.getContext('2d')?.drawImage(canvas, 0, 0, c2.width, c2.height);
    out = c2.toDataURL('image/jpeg', 0.62);
  }
  if (out.length > maxBytes) {
    throw new Error(`Image exceeds ${Math.round(maxBytes / 1024)} KB Spark cap.`);
  }
  return out;
}

export function applyThemeMode(mode: ThemeMode): void {
  const isDark = mode === 'dark' || mode === 'dim';
  document.documentElement.classList.toggle('dark', isDark);
  document.documentElement.classList.toggle('dim', mode === 'dim');
  document.documentElement.setAttribute('data-theme', mode);
  localStorage.setItem('pulsechat_theme', mode);
}

let callAudioFocusActive = false;

export function setCallAudioFocus(active: boolean): void {
  callAudioFocusActive = active;
}

export function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function playMicroTone(freq1: number, freq2: number, dur = 0.08, forceSilent = false): void {
  if (forceSilent || callAudioFocusActive || LS.get('pc_dnd', false) || !LS.get('pc_sound', true)) return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq1, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq2), ctx.currentTime + dur);
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.05, ctx.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur + 0.02);
    setTimeout(() => ctx.close().catch(() => {}), 250);
  } catch {
    // ignore WebAudio restrictions
  }
}

export function triggerHapticPulse(ms = 10, forceSilent = false): void {
  if (forceSilent || callAudioFocusActive || LS.get('pc_dnd', false) || isReducedMotionPreferred()) return;
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(ms);
    } catch {
      // ignore unsupported vibrate
    }
  }
}

