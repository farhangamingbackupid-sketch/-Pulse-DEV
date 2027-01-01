import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const FIREBASE_PROJECT_ID = 'pulse-messenger-75929';
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const OWNER_EMAIL = (process.env.OWNER_ADMIN_EMAIL || 'farhanxadik@gmail.com').trim().toLowerCase();
const ADMIN_JWT_SECRET =
  process.env.ADMIN_JWT_SECRET && process.env.ADMIN_JWT_SECRET.length >= 24
    ? process.env.ADMIN_JWT_SECRET
    : crypto.randomBytes(32).toString('hex');
const STATE_PATH = path.resolve(__dirname, '.ops-state.json');

export interface MaintenanceState {
  enabled: boolean;
  notice: string;
  updatedAt: number;
  updatedBy: string;
}

export interface AuditLogRecord {
  id: string;
  actor_id: string;
  actor_email: string;
  target_id: string;
  target_type: 'system' | 'user' | 'post' | 'message_metadata' | 'auth';
  action: string;
  reason: string;
  timestamp: number;
  metadata?: Record<string, string | number | boolean>;
}

export interface TelemetryEvent {
  type: 'message_sent' | 'request_opened' | 'call_started' | 'report_filed';
  chatId?: string;
  isPublic?: boolean;
  isRequest?: boolean;
  isE2ee?: boolean;
  pairHash?: string;
  ts: number;
}

export interface CallDiagnosticEntry {
  id: string;
  callHash: string;
  direction: 'outgoing' | 'incoming';
  phase: 'dialing' | 'ringing' | 'ice_checking' | 'connected' | 'reconnecting' | 'failed' | 'ended' | 'declined' | 'missed';
  iceConnectionState: string;
  connectionState: string;
  candidatePairType: 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
  iceTransportPolicy: 'all' | 'relay';
  hasTurn: boolean;
  relayFallbackUsed: boolean;
  queuedCandidatesFlushed: number;
  iceRestartCount: number;
  rttMs: number | null;
  disconnectReason?: string;
  durationMs: number;
  timestamp: number;
}

interface OpsPersistedState {
  maintenance: MaintenanceState;
  passcodeHash: string | null;
  mfaSecret: string | null;
  mfaEnabled: boolean;
  verifiedUsers: Record<string, { verifiedAt: number; grantedBy: string; reason: string }>;
  bannedUsers: Record<string, { uid: string; bannedAt: number; bannedBy: string; reason: string }>;
  hiddenPosts: Record<string, { postId: string; hiddenAt: number; moderatedBy: string; reason: string }>;
  deletedPosts: Record<string, { postId: string; deletedAt: number; moderatedBy: string; reason: string }>;
  reports: Record<
    string,
    {
      id: string;
      targetType: 'post' | 'message' | 'user';
      targetId: string;
      chatId?: string;
      reporterUid: string;
      targetUid?: string;
      reason: string;
      isE2ee: boolean;
      status: 'open' | 'resolved' | 'dismissed';
      createdAt: number;
      metadataSummary?: string;
    }
  >;
  telemetry: {
    totalMessages: number;
    dmMessages: number;
    groupMessages: number;
    publicLoungeMessages: number;
    messageRequests: number;
    e2eeMessages: number;
    callsStarted: number;
    activePairHashes: string[];
    recentEvents: TelemetryEvent[];
  };
  callDiagnostics: CallDiagnosticEntry[];
  auditLogs: AuditLogRecord[];
}

function defaultState(): OpsPersistedState {
  return {
    maintenance: {
      enabled: false,
      notice: 'PulseChat is undergoing scheduled maintenance. Please check back shortly.',
      updatedAt: Date.now(),
      updatedBy: 'system',
    },
    passcodeHash: null,
    mfaSecret: null,
    mfaEnabled: false,
    verifiedUsers: {},
    bannedUsers: {},
    hiddenPosts: {},
    deletedPosts: {},
    reports: {},
    telemetry: {
      totalMessages: 0,
      dmMessages: 0,
      groupMessages: 0,
      publicLoungeMessages: 0,
      messageRequests: 0,
      e2eeMessages: 0,
      callsStarted: 0,
      activePairHashes: [],
      recentEvents: [],
    },
    callDiagnostics: [],
    auditLogs: [],
  };
}

function loadState(): OpsPersistedState {
  const base = defaultState();
  try {
    if (fs.existsSync(STATE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) as Partial<OpsPersistedState>;
      return {
        ...base,
        ...raw,
        maintenance: { ...base.maintenance, ...(raw.maintenance || {}) },
        telemetry: { ...base.telemetry, ...(raw.telemetry || {}) },
        callDiagnostics: Array.isArray(raw.callDiagnostics) ? raw.callDiagnostics : [],
        auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
      };
    }
  } catch {
    // Fall back cleanly if corrupted
  }
  return base;
}

let state: OpsPersistedState = loadState();

function persistState() {
  const tmp = `${STATE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, STATE_PATH);
  try {
    fs.chmodSync(STATE_PATH, 0o600);
  } catch {
    // Ignore chmod error on non-posix filesystems
  }
}

function appendAudit(entry: Omit<AuditLogRecord, 'id' | 'timestamp'>) {
  const rec: AuditLogRecord = {
    id: `aud_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    timestamp: Date.now(),
    ...entry,
  };
  state.auditLogs = [rec, ...state.auditLogs].slice(0, 500);
  persistState();
  return rec;
}

// ---- Scrypt Password Hashing ----
function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyScryptHash(passcode: string, storedHash: string): boolean {
  const [salt, hex] = storedHash.split(':');
  if (!salt || !hex) return false;
  const derived = crypto.scryptSync(passcode, salt, 64);
  const target = Buffer.from(hex, 'hex');
  if (derived.length !== target.length) return false;
  return crypto.timingSafeEqual(derived, target);
}

const envPasscode = (process.env.ADMIN_OPS_PASSCODE || '').trim();
if (envPasscode.length >= 10 && envPasscode !== '123456') {
  if (!state.passcodeHash || !verifyScryptHash(envPasscode, state.passcodeHash)) {
    state.passcodeHash = hashPasscode(envPasscode);
    persistState();
  }
}

// ---- RFC 6238 TOTP MFA ----
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function generateBase32Secret(bytesLen = 20): string {
  const buf = crypto.randomBytes(bytesLen);
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < buf.length; i += 1) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function decodeBase32(secret: string): Buffer {
  const cleaned = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpAt(secret: string, counter: number): string {
  const key = decodeBase32(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter), 0);
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

function verifyTotpCode(secret: string, code: string): boolean {
  const clean = code.trim();
  if (!/^\d{6}$/.test(clean)) return false;
  const step = Math.floor(Date.now() / 30000);
  for (let drift = -1; drift <= 1; drift += 1) {
    const expected = generateTotpAt(secret, step + drift);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(clean))) {
      return true;
    }
  }
  return false;
}

// ---- HS256 Admin Elevation JWT ----
function b64urlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function signAdminJwt(payload: { uid: string; email: string; role: 'owner_admin'; jti: string }): string {
  const header = b64urlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = b64urlEncode(JSON.stringify({ ...payload, iat: now, exp: now + 900 }));
  const sig = crypto.createHmac('sha256', ADMIN_JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyAdminJwt(token: string, expectedUid: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [header, body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', ADMIN_JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  if (sig.length !== expectedSig.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return false;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      uid?: string;
      email?: string;
      role?: string;
      exp?: number;
    };
    const now = Math.floor(Date.now() / 1000);
    return Boolean(
      parsed.uid === expectedUid &&
        parsed.email?.toLowerCase() === OWNER_EMAIL &&
        parsed.role === 'owner_admin' &&
        typeof parsed.exp === 'number' &&
        parsed.exp > now
    );
  } catch {
    return false;
  }
}

// ---- Cryptographic Firebase ID Token (RS256) Verifier ----
let cachedCerts: Record<string, string> = {};
let certsExpireAt = 0;

async function getGoogleCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpireAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(GOOGLE_CERTS_URL);
  if (!resp.ok) throw new Error('Unable to fetch Google public keys');
  const cc = resp.headers.get('cache-control') || '';
  const match = cc.match(/max-age=(\d+)/);
  const maxAgeMs = match ? Number(match[1]) * 1000 : 300_000;
  cachedCerts = (await resp.json()) as Record<string, string>;
  certsExpireAt = now + maxAgeMs;
  return cachedCerts;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  roleClaim?: string;
  isOwnerAdmin: boolean;
  isOwnerEmailCandidate: boolean;
}

async function verifyFirebaseToken(idToken: string): Promise<VerifiedFirebaseUser | null> {
  if (!idToken || idToken.length < 40) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  try {
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || !header.kid) return null;
    const certs = await getGoogleCerts();
    let pem = certs[header.kid];
    if (!pem) {
      certsExpireAt = 0;
      const fresh = await getGoogleCerts();
      pem = fresh[header.kid];
    }
    if (!pem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const signature = Buffer.from(sigB64, 'base64url');
    if (!verifier.verify(pem, signature)) return null;

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      role?: string;
      firebase?: { sign_in_provider?: string };
    };

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== FIREBASE_PROJECT_ID) return null;
    if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return null;
    if (!payload.sub || typeof payload.sub !== 'string') return null;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) return null;

    const email = (payload.email || '').trim().toLowerCase();
    const emailVerified = Boolean(payload.email_verified);
    const roleClaim = typeof payload.role === 'string' ? payload.role : undefined;
    const isOwnerEmailCandidate = email === OWNER_EMAIL;
    const isOwnerAdmin = Boolean(
      roleClaim === 'owner_admin' || (isOwnerEmailCandidate && emailVerified)
    );

    return {
      uid: payload.sub,
      email,
      emailVerified,
      roleClaim,
      isOwnerAdmin,
      isOwnerEmailCandidate,
    };
  } catch {
    return null;
  }
}

// ---- Elevation Brute-Force Rate Limiting ----
const failedElevateMap = new Map<string, { count: number; lockUntil: number }>();

function checkElevateRateLimit(uid: string): string | null {
  const rec = failedElevateMap.get(uid);
  if (!rec) return null;
  if (Date.now() < rec.lockUntil) {
    const secs = Math.ceil((rec.lockUntil - Date.now()) / 1000);
    return `Too many failed attempts. Wait ${secs}s before retrying.`;
  }
  return null;
}

function recordElevateFailure(uid: string) {
  const cur = failedElevateMap.get(uid) || { count: 0, lockUntil: 0 };
  const nextCount = cur.count + 1;
  failedElevateMap.set(uid, {
    count: nextCount,
    lockUntil: nextCount >= 5 ? Date.now() + 60_000 : 0,
  });
}

// ---- Express Request Context & Middleware ----
interface AuthedRequest extends Request {
  verifiedUser?: VerifiedFirebaseUser;
}

function extractBearer(req: Request): string {
  const hdr = req.headers.authorization || '';
  return hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : '';
}

async function attachVerifiedUser(req: AuthedRequest, _res: Response, next: NextFunction) {
  const token = extractBearer(req);
  if (token) {
    const u = await verifyFirebaseToken(token);
    if (u) req.verifiedUser = u;
  }
  next();
}

function requireSignedIn(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.verifiedUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (state.bannedUsers[req.verifiedUser.uid]) {
    res.status(403).json({ error: 'Account permanently suspended', banned: true });
    return;
  }
  next();
}

function requireMaintenancePass(req: AuthedRequest, res: Response, next: NextFunction) {
  if (state.maintenance.enabled && !req.verifiedUser?.isOwnerAdmin) {
    res.status(503).json({
      error: 'Maintenance mode active',
      maintenance: state.maintenance,
    });
    return;
  }
  next();
}

function requireOwnerAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.verifiedUser || !req.verifiedUser.isOwnerAdmin) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  next();
}

function requireElevatedOwner(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.verifiedUser || !req.verifiedUser.isOwnerAdmin) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  const adminJwt = String(req.headers['x-admin-token'] || '');
  if (!verifyAdminJwt(adminJwt, req.verifiedUser.uid)) {
    res.status(403).json({ error: 'Owner elevation required' });
    return;
  }
  next();
}

// ---- WebSocket Registry for Live Maintenance & Session Revocation ----
interface TrackedSocket {
  ws: WebSocket;
  uid: string;
  isOwner: boolean;
}

const activeSockets = new Set<TrackedSocket>();

function broadcastAppState() {
  const payload = JSON.stringify({
    type: 'app:status',
    maintenance: state.maintenance,
    verifiedUids: Object.keys(state.verifiedUsers),
    hiddenPostIds: Object.keys(state.hiddenPosts),
  });
  activeSockets.forEach((client) => {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    if (state.bannedUsers[client.uid]) {
      client.ws.send(JSON.stringify({ type: 'session:revoked', reason: state.bannedUsers[client.uid].reason }));
      client.ws.close(4003, 'Account suspended');
      return;
    }
    if (state.maintenance.enabled && !client.isOwner) {
      client.ws.send(JSON.stringify({ type: 'maintenance:locked', maintenance: state.maintenance }));
      client.ws.close(4005, 'Maintenance mode active');
      return;
    }
    client.ws.send(payload);
  });
}

function revokeUserSockets(uid: string, reason: string) {
  activeSockets.forEach((client) => {
    if (client.uid === uid && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify({ type: 'session:revoked', reason }));
      client.ws.close(4003, 'Account suspended');
    }
  });
}

async function createServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '512kb' }));
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(attachVerifiedUser);

  // Public runtime status & client sync state (maintenance + verified badges + hidden post IDs + ban check)
  app.get('/api/app/status', (req: AuthedRequest, res: Response) => {
    const uid = req.verifiedUser?.uid;
    const banRecord = uid ? state.bannedUsers[uid] || null : null;
    res.json({
      maintenance: state.maintenance,
      verifiedUids: Object.keys(state.verifiedUsers),
      hiddenPostIds: Object.keys(state.hiddenPosts),
      deletedPostIds: Object.keys(state.deletedPosts),
      banned: banRecord,
      ownerBypass: Boolean(req.verifiedUser?.isOwnerAdmin),
    });
  });

  // Telemetry & Abuse Reporting (Maintained behind Ban + Maintenance guards)
  app.post('/api/telemetry/event', requireSignedIn, requireMaintenancePass, (req: AuthedRequest, res: Response) => {
    const body = req.body as Partial<TelemetryEvent>;
    const evType = body.type;
    if (!evType || !['message_sent', 'request_opened', 'call_started'].includes(evType)) {
      res.status(400).json({ error: 'Invalid telemetry event type' });
      return;
    }
    if (evType === 'message_sent') {
      state.telemetry.totalMessages += 1;
      if (body.isPublic) state.telemetry.publicLoungeMessages += 1;
      else if (body.chatId?.includes('__')) state.telemetry.dmMessages += 1;
      else state.telemetry.groupMessages += 1;
      if (body.isRequest) state.telemetry.messageRequests += 1;
      if (body.isE2ee) state.telemetry.e2eeMessages += 1;
      if (typeof body.pairHash === 'string' && /^[a-f0-9]{12,64}$/i.test(body.pairHash)) {
        if (!state.telemetry.activePairHashes.includes(body.pairHash)) {
          state.telemetry.activePairHashes = [...state.telemetry.activePairHashes, body.pairHash].slice(-250);
        }
      }
    } else if (evType === 'request_opened') {
      state.telemetry.messageRequests += 1;
    } else if (evType === 'call_started') {
      state.telemetry.callsStarted += 1;
    }
    state.telemetry.recentEvents = [
      {
        type: evType,
        isPublic: Boolean(body.isPublic),
        isRequest: Boolean(body.isRequest),
        isE2ee: Boolean(body.isE2ee),
        ts: Date.now(),
      },
      ...state.telemetry.recentEvents,
    ].slice(0, 100);
    persistState();
    res.json({ ok: true });
  });

  // Dynamic WebRTC ICE/TURN config (short-lived HMAC-SHA1 time-limited coturn credentials)
  app.get('/api/calls/ice-config', requireSignedIn, requireMaintenancePass, (req: AuthedRequest, res: Response) => {
    const requestedPolicy = req.query.policy === 'relay' ? 'relay' : 'all';
    const rawStun = (process.env.STUN_URLS || '').trim();
    const stunUrls = (rawStun
      ? rawStun.split(',')
      : [
          'stun:stun.l.google.com:19302',
          'stun:stun1.l.google.com:19302',
          'stun:stun2.l.google.com:19302',
          'stun:stun.cloudflare.com:3478',
        ]
    )
      .map((s) => s.trim())
      .filter((s) => /^stuns?:[^\s]+$/i.test(s));

    const rawTurn = (process.env.TURN_URLS || '').trim();
    const turnUrls = rawTurn
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^turns?:[^\s]+$/i.test(s));

    const ttlRaw = Number(process.env.TURN_TTL_SECONDS);
    const ttlSec = Number.isFinite(ttlRaw) ? Math.min(Math.max(Math.floor(ttlRaw), 300), 86400) : 3600;
    const expiresAtSec = Math.floor(Date.now() / 1000) + ttlSec;

    const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [];
    if (stunUrls.length > 0) {
      iceServers.push({ urls: stunUrls });
    }

    let hasTurn = false;
    let source: 'turn_hmac' | 'turn_static' | 'stun_only' = 'stun_only';
    const turnSecret = (process.env.TURN_SECRET || '').trim();
    const staticUser = (process.env.TURN_USERNAME || '').trim();
    const staticCred = (process.env.TURN_CREDENTIAL || '').trim();

    if (turnUrls.length > 0 && turnSecret.length >= 8) {
      // Standard RFC 5766 / coturn REST ephemeral credentials (never leaks TURN_SECRET)
      const uidPart = req.verifiedUser!.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'user';
      const username = `${expiresAtSec}:${uidPart}`;
      const credential = crypto.createHmac('sha1', turnSecret).update(username).digest('base64');
      iceServers.push({ urls: turnUrls, username, credential });
      hasTurn = true;
      source = 'turn_hmac';
    } else if (turnUrls.length > 0 && staticUser && staticCred) {
      iceServers.push({ urls: turnUrls, username: staticUser, credential: staticCred });
      hasTurn = true;
      source = 'turn_static';
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      iceServers,
      iceTransportPolicy: requestedPolicy === 'relay' && hasTurn ? 'relay' : 'all',
      hasTurn,
      ttlSec,
      expiresAt: expiresAtSec * 1000,
      source,
      transports: {
        udp: turnUrls.some((u) => !/transport=tcp/i.test(u) && /^turn:/i.test(u)),
        tcp: turnUrls.some((u) => /transport=tcp/i.test(u)),
        tls443: turnUrls.some((u) => /^turns:/i.test(u) || /:443\b/.test(u)),
      },
    });
  });

  // Privacy-safe call diagnostics ingestion (metadata only: NO SDP, NO IP, NO audio, NO tokens)
  app.post('/api/calls/diagnostics', requireSignedIn, (req: AuthedRequest, res: Response) => {
    const body = req.body as Partial<CallDiagnosticEntry>;
    const allowedPhases = ['dialing', 'ringing', 'ice_checking', 'connected', 'reconnecting', 'failed', 'ended', 'declined', 'missed'];
    const allowedPairs = ['host', 'srflx', 'prflx', 'relay', 'unknown'];
    if (!body.phase || !allowedPhases.includes(body.phase)) {
      res.status(400).json({ error: 'Invalid diagnostic phase' });
      return;
    }
    const callHash =
      typeof body.callHash === 'string' && /^[a-f0-9]{6,32}$/i.test(body.callHash)
        ? body.callHash.toLowerCase()
        : crypto.createHash('sha256').update(`${req.verifiedUser!.uid}:${Date.now()}`).digest('hex').slice(0, 12);

    const entry: CallDiagnosticEntry = {
      id: `cd_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      callHash,
      direction: body.direction === 'incoming' ? 'incoming' : 'outgoing',
      phase: body.phase,
      iceConnectionState: String(body.iceConnectionState || 'new').slice(0, 24),
      connectionState: String(body.connectionState || 'new').slice(0, 24),
      candidatePairType: allowedPairs.includes(String(body.candidatePairType))
        ? (body.candidatePairType as CallDiagnosticEntry['candidatePairType'])
        : 'unknown',
      iceTransportPolicy: body.iceTransportPolicy === 'relay' ? 'relay' : 'all',
      hasTurn: Boolean(body.hasTurn),
      relayFallbackUsed: Boolean(body.relayFallbackUsed),
      queuedCandidatesFlushed: Math.min(Math.max(0, Math.floor(Number(body.queuedCandidatesFlushed) || 0)), 500),
      iceRestartCount: Math.min(Math.max(0, Math.floor(Number(body.iceRestartCount) || 0)), 20),
      rttMs:
        typeof body.rttMs === 'number' && Number.isFinite(body.rttMs) && body.rttMs >= 0
          ? Math.round(body.rttMs)
          : null,
      disconnectReason: body.disconnectReason ? String(body.disconnectReason).slice(0, 120) : undefined,
      durationMs: Math.min(Math.max(0, Math.floor(Number(body.durationMs) || 0)), 86_400_000),
      timestamp: Date.now(),
    };

    const existingIdx = state.callDiagnostics.findIndex((d) => d.callHash === callHash && d.direction === entry.direction);
    if (existingIdx >= 0) {
      state.callDiagnostics[existingIdx] = entry;
    } else {
      state.callDiagnostics = [entry, ...state.callDiagnostics].slice(0, 50);
    }
    state.callDiagnostics.sort((a, b) => b.timestamp - a.timestamp);
    persistState();
    res.status(201).json({ ok: true, id: entry.id });
  });

  app.post('/api/reports', requireSignedIn, requireMaintenancePass, (req: AuthedRequest, res: Response) => {
    const { targetType, targetId, chatId, targetUid, reason, isE2ee, metadataSummary } = req.body as {
      targetType?: 'post' | 'message' | 'user';
      targetId?: string;
      chatId?: string;
      targetUid?: string;
      reason?: string;
      isE2ee?: boolean;
      metadataSummary?: string;
    };
    if (!targetType || !['post', 'message', 'user'].includes(targetType) || !targetId || !reason?.trim()) {
      res.status(400).json({ error: 'Report requires targetType, targetId, and reason' });
      return;
    }
    const id = `rep_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    state.reports[id] = {
      id,
      targetType,
      targetId: String(targetId).slice(0, 160),
      chatId: chatId ? String(chatId).slice(0, 160) : undefined,
      reporterUid: req.verifiedUser!.uid,
      targetUid: targetUid ? String(targetUid).slice(0, 128) : undefined,
      reason: String(reason).trim().slice(0, 300),
      isE2ee: Boolean(isE2ee),
      status: 'open',
      createdAt: Date.now(),
      metadataSummary: metadataSummary ? String(metadataSummary).slice(0, 160) : undefined,
    };
    persistState();
    res.status(201).json({ ok: true, id });
  });

  // ---- Restricted Owner-Only Ops Session & Auth ----
  app.post('/api/ops/session', (req: AuthedRequest, res: Response) => {
    if (!req.verifiedUser) {
      res.status(401).json({ authorized: false, ownerCandidate: false });
      return;
    }
    if (!req.verifiedUser.isOwnerAdmin) {
      if (req.verifiedUser.isOwnerEmailCandidate) {
        const missingCodes: string[] = [];
        if (!req.verifiedUser.emailVerified) missingCodes.push('missing_email_verified');
        if (req.verifiedUser.roleClaim !== 'owner_admin') missingCodes.push('missing_custom_claim');
        res.json({
          authorized: false,
          ownerCandidate: true,
          role: null,
          uid: req.verifiedUser.uid,
          emailVerified: req.verifiedUser.emailVerified,
          hasCustomClaim: req.verifiedUser.roleClaim === 'owner_admin',
          missingCodes,
          elevated: false,
          hasPasscodeSetup: Boolean(state.passcodeHash),
          mfaEnabled: Boolean(state.mfaEnabled && state.mfaSecret),
        });
        return;
      }
      res.status(403).json({ authorized: false, ownerCandidate: false });
      return;
    }
    const adminJwt = String(req.headers['x-admin-token'] || '');
    const elevated = adminJwt ? verifyAdminJwt(adminJwt, req.verifiedUser.uid) : false;
    res.json({
      authorized: true,
      ownerCandidate: true,
      role: 'owner_admin',
      uid: req.verifiedUser.uid,
      email: req.verifiedUser.email,
      emailVerified: req.verifiedUser.emailVerified,
      missingCodes: [],
      elevated,
      hasPasscodeSetup: Boolean(state.passcodeHash),
      mfaEnabled: Boolean(state.mfaEnabled && state.mfaSecret),
    });
  });

  app.post('/api/ops/passcode/setup', requireOwnerAdmin, (req: AuthedRequest, res: Response) => {
    if (state.passcodeHash) {
      res.status(409).json({ error: 'Operational passcode already configured.' });
      return;
    }
    const passcode = String((req.body as { passcode?: string }).passcode || '').trim();
    if (passcode.length < 10 || passcode === '123456') {
      res.status(400).json({ error: 'Passcode must be at least 10 characters and non-trivial.' });
      return;
    }
    state.passcodeHash = hashPasscode(passcode);
    persistState();
    appendAudit({
      actor_id: req.verifiedUser!.uid,
      actor_email: req.verifiedUser!.email,
      target_id: req.verifiedUser!.uid,
      target_type: 'auth',
      action: 'OPS_PASSCODE_INITIALIZED',
      reason: 'Owner initialized hashed operational passcode',
    });
    const adminJwt = signAdminJwt({
      uid: req.verifiedUser!.uid,
      email: req.verifiedUser!.email,
      role: 'owner_admin',
      jti: crypto.randomBytes(8).toString('hex'),
    });
    res.json({ ok: true, elevated: true, adminJwt, expiresInSec: 900 });
  });

  app.post('/api/ops/elevate', requireOwnerAdmin, (req: AuthedRequest, res: Response) => {
    const uid = req.verifiedUser!.uid;
    const lockMsg = checkElevateRateLimit(uid);
    if (lockMsg) {
      res.status(429).json({ error: lockMsg });
      return;
    }
    if (!state.passcodeHash) {
      res.status(400).json({ error: 'Initialize your operational passcode first.' });
      return;
    }
    const { passcode, totpCode } = req.body as { passcode?: string; totpCode?: string };
    if (!passcode || !verifyScryptHash(String(passcode), state.passcodeHash)) {
      recordElevateFailure(uid);
      res.status(403).json({ error: 'Invalid operational passcode.' });
      return;
    }
    if (state.mfaEnabled && state.mfaSecret) {
      if (!totpCode || !verifyTotpCode(state.mfaSecret, String(totpCode))) {
        recordElevateFailure(uid);
        res.status(403).json({ error: 'Valid 6-digit MFA code required.' });
        return;
      }
    }
    failedElevateMap.delete(uid);
    const adminJwt = signAdminJwt({
      uid,
      email: req.verifiedUser!.email,
      role: 'owner_admin',
      jti: crypto.randomBytes(8).toString('hex'),
    });
    appendAudit({
      actor_id: uid,
      actor_email: req.verifiedUser!.email,
      target_id: uid,
      target_type: 'auth',
      action: 'OPS_SESSION_ELEVATED',
      reason: state.mfaEnabled ? 'Passcode + TOTP verified' : 'Passcode verified',
    });
    res.json({ ok: true, elevated: true, adminJwt, expiresInSec: 900 });
  });

  app.post('/api/ops/mfa/enroll', requireElevatedOwner, (req: AuthedRequest, res: Response) => {
    const { totpCode, pendingSecret } = req.body as { totpCode?: string; pendingSecret?: string };
    if (!pendingSecret && !totpCode) {
      const secret = generateBase32Secret();
      const otpauthUrl = `otpauth://totp/PulseChat%20Owner:${encodeURIComponent(req.verifiedUser!.email)}?secret=${secret}&issuer=PulseChat%20Ops`;
      res.json({ secret, otpauthUrl });
      return;
    }
    if (!pendingSecret || !totpCode || !verifyTotpCode(pendingSecret, totpCode)) {
      res.status(400).json({ error: 'Invalid verification code for MFA enrollment.' });
      return;
    }
    state.mfaSecret = pendingSecret;
    state.mfaEnabled = true;
    persistState();
    appendAudit({
      actor_id: req.verifiedUser!.uid,
      actor_email: req.verifiedUser!.email,
      target_id: req.verifiedUser!.uid,
      target_type: 'auth',
      action: 'OPS_MFA_ENABLED',
      reason: 'Owner enrolled TOTP authenticator',
    });
    res.json({ ok: true, mfaEnabled: true });
  });

  app.post('/api/ops/mfa/disable', requireElevatedOwner, (req: AuthedRequest, res: Response) => {
    const { passcode } = req.body as { passcode?: string };
    if (!passcode || !state.passcodeHash || !verifyScryptHash(String(passcode), state.passcodeHash)) {
      res.status(403).json({ error: 'Current passcode required to disable MFA.' });
      return;
    }
    state.mfaEnabled = false;
    state.mfaSecret = null;
    persistState();
    appendAudit({
      actor_id: req.verifiedUser!.uid,
      actor_email: req.verifiedUser!.email,
      target_id: req.verifiedUser!.uid,
      target_type: 'auth',
      action: 'OPS_MFA_DISABLED',
      reason: 'Owner disabled TOTP authenticator',
    });
    res.json({ ok: true, mfaEnabled: false });
  });

  // ---- Protected Owner-Only Operations Endpoints ----
  app.get('/api/ops/overview', requireElevatedOwner, (_req: AuthedRequest, res: Response) => {
    res.json({
      maintenance: state.maintenance,
      verifiedUsers: state.verifiedUsers,
      bannedUsers: state.bannedUsers,
      hiddenPosts: state.hiddenPosts,
      deletedPosts: state.deletedPosts,
      reports: Object.values(state.reports).sort((a, b) => b.createdAt - a.createdAt),
      auditLogs: state.auditLogs,
      callDiagnostics: state.callDiagnostics.slice(0, 50),
      activeWebSockets: activeSockets.size,
      mfaEnabled: Boolean(state.mfaEnabled && state.mfaSecret),
    });
  });

  app.post('/api/ops/maintenance', requireElevatedOwner, (req: AuthedRequest, res: Response) => {
    const { enabled, notice, reason } = req.body as { enabled?: boolean; notice?: string; reason?: string };
    state.maintenance = {
      enabled: Boolean(enabled),
      notice:
        (notice || '').trim().slice(0, 280) ||
        'PulseChat is undergoing scheduled maintenance. Please check back shortly.',
      updatedAt: Date.now(),
      updatedBy: req.verifiedUser!.email,
    };
    persistState();
    appendAudit({
      actor_id: req.verifiedUser!.uid,
      actor_email: req.verifiedUser!.email,
      target_id: 'maintenance',
      target_type: 'system',
      action: state.maintenance.enabled ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
      reason: (reason || '').trim().slice(0, 200) || (state.maintenance.enabled ? 'Emergency/maintenance lock' : 'Maintenance completed'),
      metadata: { enabled: state.maintenance.enabled },
    });
    broadcastAppState();
    res.json({ ok: true, maintenance: state.maintenance });
  });

  app.post('/api/ops/users/:uid/verify', requireElevatedOwner, (req: AuthedRequest, res: Response) => {
    const targetUid = String(req.params.uid || '').trim();
    const { verified, reason } = req.body as { verified?: boolean; reason?: string };
    if (!targetUid) {
      res.status(400).json({ error: 'Target uid required' });
      return;
    }
    const cleanReason = (reason || '').trim().slice(0, 200) || 'Owner verification action';
    if (verified) {
      state.verifiedUsers[targetUid] = {
        verifiedAt: Date.now(),
        grantedBy: req.verifiedUser!.email,
        reason: cleanReason,
      };
    } else {
      delete state.verifiedUsers[targetUid];
    }
    persistState();
    appendAudit({
      actor_id: req.verifiedUser!.uid,
      actor_email: req.verifiedUser!.email,
      target_id: targetUid,
      target_type: 'user',
      action: verified ? 'USER_VERIFIED_GRANTED' : 'USER_VERIFIED_REVOKED',
      reason: cleanReason,
    });
    broadcastAppState();
    res.json({ ok: true, verified: Boolean(verified), verifiedUsers: state.verifiedUsers });
  });

  app.post('/api/ops/users/:uid/ban', requireElevatedOwner, (req: AuthedRequest, res: Response) => {
    const targetUid = String(req.params.uid || '').trim();
    const { banned, reason } = req.body as { banned?: boolean; reason?: string };
    if (!targetUid || targetUid === req.verifiedUser!.uid) {
      res.status(400).json({ error: 'Invalid target uid' });
      return;
    }
    const cleanReason = (reason || '').trim().slice(0, 200);
    if (banned && cleanReason.length < 3) {
      res.status(400).json({ error: 'A ban reason (min 3 chars) is required for audit trail.' });
      return;
    }
    if (banned) {
      state.bannedUsers[targetUid] = {
        uid: targetUid,
        bannedAt: Date.now(),
        bannedBy: req.verifiedUser!.email,
        reason: cleanReason,
      };
      revokeUserSockets(targetUid, cleanReason);
    } else {
      delete state.bannedUsers[targetUid];
    }
    persistState();
    appendAudit({
      actor_id: req.verifiedUser!.uid,
      actor_email: req.verifiedUser!.email,
      target_id: targetUid,
      target_type: 'user',
      action: banned ? 'USER_BANNED_PERMANENT' : 'USER_UNBANNED',
      reason: cleanReason || 'Ban lifted by owner',
    });
    broadcastAppState();
    res.json({ ok: true, banned: Boolean(banned), bannedUsers: state.bannedUsers });
  });

  app.post('/api/ops/posts/:postId/moderate', requireElevatedOwner, (req: AuthedRequest, res: Response) => {
    const postId = String(req.params.postId || '').trim();
    const { action, reason } = req.body as { action?: 'hide' | 'unhide' | 'delete'; reason?: string };
    if (!postId || !action || !['hide', 'unhide', 'delete'].includes(action)) {
      res.status(400).json({ error: 'Valid moderation action required' });
      return;
    }
    const cleanReason = (reason || '').trim().slice(0, 240);
    if (cleanReason.length < 3) {
      res.status(400).json({ error: 'A moderation reason (min 3 chars) is required.' });
      return;
    }
    if (action === 'hide') {
      state.hiddenPosts[postId] = {
        postId,
        hiddenAt: Date.now(),
        moderatedBy: req.verifiedUser!.email,
        reason: cleanReason,
      };
    } else if (action === 'unhide') {
      delete state.hiddenPosts[postId];
    } else if (action === 'delete') {
      delete state.hiddenPosts[postId];
      state.deletedPosts[postId] = {
        postId,
        deletedAt: Date.now(),
        moderatedBy: req.verifiedUser!.email,
        reason: cleanReason,
      };
    }
    persistState();
    appendAudit({
      actor_id: req.verifiedUser!.uid,
      actor_email: req.verifiedUser!.email,
      target_id: postId,
      target_type: 'post',
      action: `POST_${action.toUpperCase()}`,
      reason: cleanReason,
    });
    broadcastAppState();
    res.json({ ok: true, hiddenPosts: state.hiddenPosts, deletedPosts: state.deletedPosts });
  });

  app.post('/api/ops/reports/:reportId/resolve', requireElevatedOwner, (req: AuthedRequest, res: Response) => {
    const reportId = String(req.params.reportId || '').trim();
    const { status, reason } = req.body as { status?: 'resolved' | 'dismissed'; reason?: string };
    const rep = state.reports[reportId];
    if (!rep || !status || !['resolved', 'dismissed'].includes(status)) {
      res.status(404).json({ error: 'Report not found' });
      return;
    }
    rep.status = status;
    persistState();
    appendAudit({
      actor_id: req.verifiedUser!.uid,
      actor_email: req.verifiedUser!.email,
      target_id: rep.targetId,
      target_type: 'message_metadata',
      action: `REPORT_${status.toUpperCase()}`,
      reason: (reason || '').trim().slice(0, 200) || `Marked ${status}`,
      metadata: { reportId },
    });
    res.json({ ok: true, report: rep });
  });

  app.get('/api/ops/telemetry', requireElevatedOwner, (_req: AuthedRequest, res: Response) => {
    const openReports = Object.values(state.reports).filter((r) => r.status === 'open').length;
    res.json({
      totalMessages: state.telemetry.totalMessages,
      dmMessages: state.telemetry.dmMessages,
      groupMessages: state.telemetry.groupMessages,
      publicLoungeMessages: state.telemetry.publicLoungeMessages,
      messageRequests: state.telemetry.messageRequests,
      e2eeMessages: state.telemetry.e2eeMessages,
      callsStarted: state.telemetry.callsStarted,
      activePairsCount: state.telemetry.activePairHashes.length,
      openReports,
      totalReports: Object.keys(state.reports).length,
      activeWebSockets: activeSockets.size,
      recentEvents: state.telemetry.recentEvents.slice(0, 30),
    });
  });

  // Policy-gated flagged non-E2EE support metadata inspection (fresh re-auth + mandatory reason + E2EE block)
  app.post('/api/ops/support-inspect', requireElevatedOwner, (req: AuthedRequest, res: Response) => {
    const { reportId, passcode, totpCode, reason } = req.body as {
      reportId?: string;
      passcode?: string;
      totpCode?: string;
      reason?: string;
    };
    const uid = req.verifiedUser!.uid;
    const cleanReason = (reason || '').trim().slice(0, 240);
    if (!reportId || cleanReason.length < 5) {
      res.status(400).json({ error: 'Report ID and inspection reason (min 5 chars) required.' });
      return;
    }
    if (!state.passcodeHash || !passcode || !verifyScryptHash(String(passcode), state.passcodeHash)) {
      recordElevateFailure(uid);
      res.status(403).json({ error: 'Fresh passcode re-authentication failed.' });
      return;
    }
    if (state.mfaEnabled && state.mfaSecret && (!totpCode || !verifyTotpCode(state.mfaSecret, String(totpCode)))) {
      res.status(403).json({ error: 'Fresh TOTP MFA code required.' });
      return;
    }
    const rep = state.reports[reportId];
    if (!rep) {
      res.status(404).json({ error: 'Flagged report not found.' });
      return;
    }
    if (rep.isE2ee) {
      appendAudit({
        actor_id: uid,
        actor_email: req.verifiedUser!.email,
        target_id: rep.targetId,
        target_type: 'message_metadata',
        action: 'SUPPORT_INSPECT_BLOCKED_E2EE',
        reason: cleanReason,
        metadata: { reportId },
      });
      res.status(403).json({
        error: 'Blocked by E2EE boundary policy: end-to-end encrypted payloads cannot be inspected.',
      });
      return;
    }
    appendAudit({
      actor_id: uid,
      actor_email: req.verifiedUser!.email,
      target_id: rep.targetId,
      target_type: 'message_metadata',
      action: 'SUPPORT_METADATA_INSPECTED',
      reason: cleanReason,
      metadata: { reportId, targetType: rep.targetType },
    });
    res.json({
      ok: true,
      inspection: {
        reportId: rep.id,
        targetType: rep.targetType,
        targetId: rep.targetId,
        chatId: rep.chatId || null,
        reporterUid: rep.reporterUid,
        targetUid: rep.targetUid || null,
        isE2ee: false,
        reportedAt: rep.createdAt,
        reportReason: rep.reason,
        metadataSummary: rep.metadataSummary || 'Non-E2EE flagged support metadata record',
      },
    });
  });

  // Block / 404 unauthorized honeypot admin/debug paths & unauthorized API ops calls
  app.use(['/api/admin', '/admin', '/debug', '/ops-debug'], (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });
  app.use('/api/ops', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Mount Vite Dev Middleware OR Production Static Dist
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/ws') {
      // Allow Vite HMR or non-app upgrade paths to pass without crashing
      return;
    }
    const token = reqUrl.searchParams.get('token') || '';
    const verified = token ? await verifyFirebaseToken(token) : null;
    if (!verified) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (state.bannedUsers[verified.uid]) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    if (state.maintenance.enabled && !verified.isOwnerAdmin) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, verified);
    });
  });

  wss.on('connection', (ws: WebSocket, _req: http.IncomingMessage, verified: VerifiedFirebaseUser) => {
    const client: TrackedSocket = {
      ws,
      uid: verified.uid,
      isOwner: verified.isOwnerAdmin,
    };
    activeSockets.add(client);
    ws.send(
      JSON.stringify({
        type: 'app:status',
        maintenance: state.maintenance,
        verifiedUids: Object.keys(state.verifiedUsers),
        hiddenPostIds: Object.keys(state.hiddenPosts),
      })
    );
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          entityKey?: string;
          emoji?: string | null;
          seq?: number;
        };
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        } else if (
          msg.type === 'reaction:emit' &&
          !state.bannedUsers[verified.uid] &&
          typeof msg.entityKey === 'string' &&
          /^(post|message):[a-zA-Z0-9_-]{1,128}$/.test(msg.entityKey) &&
          typeof msg.seq === 'number' &&
          Number.isFinite(msg.seq)
        ) {
          const out = JSON.stringify({
            type: 'reaction:sync',
            entityKey: msg.entityKey,
            uid: verified.uid,
            emoji: typeof msg.emoji === 'string' ? msg.emoji.slice(0, 16) : null,
            seq: msg.seq,
          });
          activeSockets.forEach((other) => {
            if (other.ws !== ws && !state.bannedUsers[other.uid] && other.ws.readyState === WebSocket.OPEN) {
              other.ws.send(out);
            }
          });
        }
      } catch {
        // Ignore malformed frames
      }
    });
    ws.on('close', () => {
      activeSockets.delete(client);
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`PulseChat server listening on http://0.0.0.0:${PORT} (${IS_PROD ? 'prod' : 'dev'})`);
  });
}

createServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
