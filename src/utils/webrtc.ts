import { User } from 'firebase/auth';
import { CallCandidatePairType, CallDiagnosticRecord } from '../types';

export interface DynamicIceConfig {
  iceServers: RTCIceServer[];
  iceTransportPolicy: RTCIceTransportPolicy;
  hasTurn: boolean;
  ttlSec: number;
  expiresAt: number;
  source: 'turn_hmac' | 'turn_static' | 'stun_only';
  transports: {
    udp: boolean;
    tcp: boolean;
    tls443: boolean;
  };
}

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  {
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
      'stun:stun.cloudflare.com:3478',
    ],
  },
];

export const CALL_RING_TIMEOUT_MS = 25_000;
export const CALL_ICE_CHECKING_TIMEOUT_MS = 14_000;
export const CALL_RELAY_RETRY_TIMEOUT_MS = 16_000;
export const CALL_RECONNECT_GRACE_MS = 12_000;

export function hashCallId(callId: string): string {
  let h = 2166136261;
  for (let i = 0; i < callId.length; i += 1) {
    h ^= callId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0') + String(callId.length).padStart(4, '0');
}

export async function fetchDynamicIceConfig(
  user: User,
  policy: 'all' | 'relay' = 'all'
): Promise<DynamicIceConfig> {
  const fallback: DynamicIceConfig = {
    iceServers: DEFAULT_STUN_SERVERS,
    iceTransportPolicy: 'all',
    hasTurn: false,
    ttlSec: 3600,
    expiresAt: Date.now() + 3_600_000,
    source: 'stun_only',
    transports: { udp: false, tcp: false, tls443: false },
  };

  try {
    const token = await user.getIdToken();
    const res = await fetch(`/api/calls/ice-config?policy=${encodeURIComponent(policy)}`, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}` },
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !ct.includes('application/json')) return fallback;
    const data = (await res.json()) as Partial<DynamicIceConfig>;
    if (!Array.isArray(data.iceServers) || data.iceServers.length === 0) return fallback;
    return {
      iceServers: data.iceServers,
      iceTransportPolicy: data.iceTransportPolicy === 'relay' && data.hasTurn ? 'relay' : 'all',
      hasTurn: Boolean(data.hasTurn),
      ttlSec: typeof data.ttlSec === 'number' ? data.ttlSec : 3600,
      expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : Date.now() + 3_600_000,
      source: data.source || (data.hasTurn ? 'turn_hmac' : 'stun_only'),
      transports: data.transports || { udp: false, tcp: false, tls443: false },
    };
  } catch {
    return fallback;
  }
}

export async function getCallAudioStream(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });
  } catch (err) {
    const name = (err as { name?: string })?.name || '';
    if (name === 'OverconstrainedError' || name === 'NotFoundError') {
      return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    }
    throw err;
  }
}

export async function applyAudioOutputRoute(
  audioEl: HTMLAudioElement | null,
  speakerOn: boolean
): Promise<string> {
  if (!audioEl) return 'default';
  audioEl.volume = speakerOn ? 1 : 0.48;
  const sinkAudio = audioEl as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
  if (typeof sinkAudio.setSinkId !== 'function' || !navigator.mediaDevices?.enumerateDevices) {
    return speakerOn ? 'speaker' : 'earpiece';
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((d) => d.kind === 'audiooutput' && d.deviceId);
    if (outputs.length <= 1) {
      return 'default';
    }
    const btDevice = outputs.find((d) => /bluetooth|airpods|headset|earbuds|hands-free/i.test(d.label));
    if (btDevice && !speakerOn) {
      await sinkAudio.setSinkId(btDevice.deviceId);
      return 'bluetooth';
    }
    const speakerDevice = outputs.find((d) => /speaker/i.test(d.label));
    if (speakerOn && speakerDevice) {
      await sinkAudio.setSinkId(speakerDevice.deviceId);
      return 'speaker';
    }
    await sinkAudio.setSinkId('default');
    return 'default';
  } catch {
    return speakerOn ? 'speaker' : 'earpiece';
  }
}

/**
 * Buffers remote ICE candidates arriving before setRemoteDescription completes
 * and deduplicates duplicates across Firestore listener reconnects.
 */
export class IceCandidateBuffer {
  private queued: RTCIceCandidateInit[] = [];
  private seen = new Set<string>();
  public flushedCount = 0;

  private keyOf(c: RTCIceCandidateInit): string {
    return `${c.sdpMid ?? ''}|${c.sdpMLineIndex ?? ''}|${c.candidate ?? ''}`;
  }

  async addOrQueue(pc: RTCPeerConnection | null, candidate: RTCIceCandidateInit): Promise<boolean> {
    if (!candidate || typeof candidate.candidate !== 'string' || !candidate.candidate.trim()) {
      return false;
    }
    const k = this.keyOf(candidate);
    if (this.seen.has(k)) return false;
    this.seen.add(k);

    if (pc && pc.remoteDescription && pc.remoteDescription.type) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
        this.flushedCount += 1;
        return true;
      } catch {
        return false;
      }
    }

    this.queued.push(candidate);
    return true;
  }

  async flush(pc: RTCPeerConnection | null): Promise<number> {
    if (!pc || !pc.remoteDescription || !pc.remoteDescription.type) return 0;
    const items = this.queued.splice(0, this.queued.length);
    let added = 0;
    for (const c of items) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(c));
        added += 1;
      } catch {
        // Ignore stale or incompatible candidate after restart
      }
    }
    this.flushedCount += added;
    return added;
  }

  get pendingCount(): number {
    return this.queued.length;
  }

  reset(): void {
    this.queued = [];
    this.seen.clear();
    this.flushedCount = 0;
  }
}

export async function extractCandidatePairStats(
  pc: RTCPeerConnection | null
): Promise<{ candidatePairType: CallCandidatePairType; rttMs: number | null }> {
  if (!pc || typeof pc.getStats !== 'function') {
    return { candidatePairType: 'unknown', rttMs: null };
  }
  try {
    const stats = await pc.getStats();
    let selectedPair: Record<string, unknown> | null = null;
    const localCandidates = new Map<string, string>();
    const remoteCandidates = new Map<string, string>();

    stats.forEach((report) => {
      const r = report as unknown as Record<string, unknown>;
      if (report.type === 'local-candidate' && typeof r.id === 'string' && typeof r.candidateType === 'string') {
        localCandidates.set(r.id, r.candidateType);
      } else if (
        report.type === 'remote-candidate' &&
        typeof r.id === 'string' &&
        typeof r.candidateType === 'string'
      ) {
        remoteCandidates.set(r.id, r.candidateType);
      } else if (report.type === 'transport' && typeof r.selectedCandidatePairId === 'string') {
        const pair = stats.get(r.selectedCandidatePairId) as unknown as Record<string, unknown> | undefined;
        if (pair) selectedPair = pair;
      }
    });

    if (!selectedPair) {
      stats.forEach((report) => {
        const r = report as unknown as Record<string, unknown>;
        if (report.type === 'candidate-pair' && (r.selected === true || (r.nominated === true && r.state === 'succeeded'))) {
          selectedPair = r;
        }
      });
    }

    if (!selectedPair) {
      return { candidatePairType: 'unknown', rttMs: null };
    }

    const pairObj = selectedPair as Record<string, unknown>;
    const localType = typeof pairObj.localCandidateId === 'string' ? localCandidates.get(pairObj.localCandidateId) : undefined;
    const remoteType = typeof pairObj.remoteCandidateId === 'string' ? remoteCandidates.get(pairObj.remoteCandidateId) : undefined;

    let pairType: CallCandidatePairType = 'unknown';
    if (localType === 'relay' || remoteType === 'relay') pairType = 'relay';
    else if (localType === 'srflx' || remoteType === 'srflx') pairType = 'srflx';
    else if (localType === 'prflx' || remoteType === 'prflx') pairType = 'prflx';
    else if (localType === 'host' || remoteType === 'host') pairType = 'host';

    const rttSec = typeof pairObj.currentRoundTripTime === 'number' ? pairObj.currentRoundTripTime : null;
    return {
      candidatePairType: pairType,
      rttMs: rttSec !== null && Number.isFinite(rttSec) ? Math.round(rttSec * 1000) : null,
    };
  } catch {
    return { candidatePairType: 'unknown', rttMs: null };
  }
}

export async function reportCallDiagnostic(
  user: User | null,
  record: Omit<CallDiagnosticRecord, 'id' | 'timestamp'>
): Promise<void> {
  if (!user) return;
  try {
    const token = await user.getIdToken();
    await fetch('/api/calls/diagnostics', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(record),
    });
  } catch {
    // Non-blocking diagnostics upload
  }
}
