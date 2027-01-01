import React, { useEffect, useState } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  Activity,
  BadgeCheck,
  Ban,
  Eye,
  EyeOff,
  FileWarning,
  KeyRound,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlock,
  Wrench,
} from 'lucide-react';
import { db, FIREBASE_CONFIG, mapFirestoreError } from '../firebase';
import {
  AccountRequest,
  AuditLogEntry,
  CallDiagnosticRecord,
  FeedPost,
  MaintenanceConfig,
  OpsTelemetry,
  OwnerSessionState,
  ReportRecord,
  UserProfile,
  VerificationRequest,
} from '../types';
import { fmtShort } from '../utils/media';
import { Avatar, VerifiedBadge } from './Avatar';

interface OwnerDebugPanelProps {
  user: User;
  session: OwnerSessionState;
  onSessionUpdate: (next: OwnerSessionState) => void;
  usersMap: Record<string, UserProfile>;
  posts: FeedPost[];
  maintenance: MaintenanceConfig;
  verifiedUids: Set<string>;
  hiddenPostIds: Set<string>;
  localCallDiagnostics?: CallDiagnosticRecord[];
  onSendVerifyEmail?: () => void;
  onRecheckAccess?: () => void;
  onSyncStatus: () => void;
  onToast: (msg: string) => void;
}

type OpsSubTab = 'maintenance' | 'users' | 'posts' | 'requests' | 'telemetry' | 'audit';

interface OverviewResponse {
  maintenance: MaintenanceConfig;
  verifiedUsers: Record<string, { verifiedAt: number; grantedBy: string; reason: string }>;
  bannedUsers: Record<string, { uid: string; bannedAt: number; bannedBy: string; reason: string }>;
  hiddenPosts: Record<string, { postId: string; hiddenAt: number; moderatedBy: string; reason: string }>;
  deletedPosts: Record<string, { postId: string; deletedAt: number; moderatedBy: string; reason: string }>;
  reports: ReportRecord[];
  auditLogs: AuditLogEntry[];
  callDiagnostics?: CallDiagnosticRecord[];
  activeWebSockets: number;
  mfaEnabled: boolean;
}

export const OwnerDebugPanel: React.FC<OwnerDebugPanelProps> = ({
  user,
  session,
  onSessionUpdate,
  usersMap,
  posts,
  maintenance,
  verifiedUids,
  hiddenPostIds,
  localCallDiagnostics = [],
  onSendVerifyEmail,
  onRecheckAccess,
  onSyncStatus,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<OpsSubTab>('maintenance');
  const [passcodeInput, setPasscodeInput] = useState('');
  const [totpInput, setTotpInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [telemetry, setTelemetry] = useState<OpsTelemetry | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [verRequests, setVerRequests] = useState<VerificationRequest[]>([]);
  const [acctRequests, setAcctRequests] = useState<AccountRequest[]>([]);

  // Maintenance state
  const [maintNotice, setMaintNotice] = useState(maintenance.notice);
  const [maintReason, setMaintReason] = useState('');

  // MFA Enrollment
  const [pendingMfaSecret, setPendingMfaSecret] = useState<string | null>(null);
  const [pendingMfaUri, setPendingMfaUri] = useState<string | null>(null);
  const [mfaConfirmCode, setMfaConfirmCode] = useState('');

  // User/Post search & moderation reasons
  const [userSearch, setUserSearch] = useState('');
  const [postSearch, setPostSearch] = useState('');
  const [actionReasons, setActionReasons] = useState<Record<string, string>>({});

  // Gated support inspection state
  const [inspectReport, setInspectReport] = useState<ReportRecord | null>(null);
  const [inspectPasscode, setInspectPasscode] = useState('');
  const [inspectTotp, setInspectTotp] = useState('');
  const [inspectReason, setInspectReason] = useState('');
  const [inspectResult, setInspectResult] = useState<Record<string, unknown> | null>(null);

  // Live Firestore admin rule preflight status
  const [fsPermCheck, setFsPermCheck] = useState<{
    checked: boolean;
    ready: boolean;
    emailVerified: boolean;
    hasCustomClaim: boolean;
    hasAdminsDoc: boolean;
    missingCodes: string[];
  }>({
    checked: false,
    ready: false,
    emailVerified: Boolean(user.emailVerified),
    hasCustomClaim: false,
    hasAdminsDoc: false,
    missingCodes: [],
  });

  const runFirestorePermPreflight = async () => {
    try {
      const tokenRes = await user.getIdTokenResult(true).catch(() => null);
      const hasCustomClaim = tokenRes?.claims?.role === 'owner_admin';
      const emailVerified = Boolean(tokenRes?.claims?.email_verified ?? user.emailVerified);
      let hasAdminsDoc = false;
      try {
        const admSnap = await getDoc(doc(db, 'admins', user.uid));
        hasAdminsDoc = admSnap.exists();
      } catch {
        hasAdminsDoc = false;
      }
      let ruleProbeOk = false;
      try {
        await getDocs(query(collection(db, 'auditLogs'), limit(1)));
        ruleProbeOk = true;
      } catch {
        ruleProbeOk = false;
      }
      const missingCodes: string[] = [];
      if (!ruleProbeOk) {
        if (!emailVerified) missingCodes.push('missing_email_verified');
        if (!hasAdminsDoc) missingCodes.push('missing_admins_doc');
        if (!hasCustomClaim) missingCodes.push('missing_custom_claim');
      }
      setFsPermCheck({
        checked: true,
        ready: ruleProbeOk,
        emailVerified,
        hasCustomClaim,
        hasAdminsDoc,
        missingCodes,
      });
      return ruleProbeOk;
    } catch {
      setFsPermCheck((prev) => ({
        ...prev,
        checked: true,
        ready: false,
        missingCodes: ['missing_email_verified', 'missing_admins_doc', 'missing_custom_claim'],
      }));
      return false;
    }
  };

  useEffect(() => {
    if (session.authorized) {
      void runFirestorePermPreflight();
    }
  }, [session.authorized, user.uid, user.emailVerified]);

  useEffect(() => {
    setMaintNotice(maintenance.notice);
  }, [maintenance.notice]);

  const callOpsApi = async <T,>(
    endpoint: string,
    options: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; adminJwt?: string | null } = {}
  ): Promise<T> => {
    const idToken = await user.getIdToken();
    const jwt = options.adminJwt !== undefined ? options.adminJwt : session.adminJwt;
    const res = await fetch(endpoint, {
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
        ...(jwt ? { 'X-Admin-Token': jwt } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      if (res.status === 403 && jwt) {
        onSessionUpdate({ ...session, adminJwt: null });
      }
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  };

  const isFirestoreMode = session.backendMode === 'firestore';

  const appendFirestoreAudit = async (entry: {
    target_id: string;
    target_type: AuditLogEntry['target_type'];
    action: string;
    reason: string;
  }) => {
    await addDoc(collection(db, 'auditLogs'), {
      actor_id: user.uid,
      actor_email: user.email || 'owner',
      target_id: entry.target_id,
      target_type: entry.target_type,
      action: entry.action,
      reason: entry.reason,
      timestamp: Date.now(),
    });
  };

  const refreshAll = async (jwtOverride?: string | null) => {
    const jwt = jwtOverride ?? session.adminJwt;
    if (!jwt) return;
    setLoadingData(true);
    try {
      const [verReqSnap, acctReqSnap] = await Promise.all([
        getDocs(query(collection(db, 'verificationRequests'), orderBy('createdAt', 'desc'), limit(50))).catch(() => null),
        getDocs(query(collection(db, 'accountRequests'), orderBy('createdAt', 'desc'), limit(50))).catch(() => null),
      ]);
      if (verReqSnap) {
        setVerRequests(
          verReqSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<VerificationRequest, 'id'>) }))
        );
      }
      if (acctReqSnap) {
        setAcctRequests(
          acctReqSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AccountRequest, 'id'>) }))
        );
      }
      if (isFirestoreMode) {
        const [maintSnap, verSnap, banSnap, hidSnap, repSnap, audSnap] = await Promise.all([
          getDoc(doc(db, 'appConfig', 'maintenance')),
          getDocs(collection(db, 'verifiedUsers')),
          getDocs(collection(db, 'bannedUsers')),
          getDocs(collection(db, 'hiddenPosts')),
          getDocs(query(collection(db, 'reports'), orderBy('createdAt', 'desc'), limit(100))).catch(() => null),
          getDocs(query(collection(db, 'auditLogs'), orderBy('timestamp', 'desc'), limit(100))).catch(() => null),
        ]);
        const maintData = maintSnap.exists()
          ? ({ ...maintenance, ...(maintSnap.data() as Partial<MaintenanceConfig>) } as MaintenanceConfig)
          : maintenance;
        const verifiedUsers: OverviewResponse['verifiedUsers'] = {};
        verSnap.docs.forEach((d) => {
          verifiedUsers[d.id] = d.data() as { verifiedAt: number; grantedBy: string; reason: string };
        });
        const bannedUsers: OverviewResponse['bannedUsers'] = {};
        banSnap.docs.forEach((d) => {
          bannedUsers[d.id] = { uid: d.id, ...(d.data() as { bannedAt: number; bannedBy: string; reason: string }) };
        });
        const hiddenPosts: OverviewResponse['hiddenPosts'] = {};
        hidSnap.docs.forEach((d) => {
          hiddenPosts[d.id] = { postId: d.id, ...(d.data() as { hiddenAt: number; moderatedBy: string; reason: string }) };
        });
        const reports = repSnap
          ? repSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ReportRecord, 'id'>) }))
          : [];
        const auditLogs = audSnap
          ? audSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLogEntry, 'id'>) }))
          : [];

        setOverview({
          maintenance: maintData,
          verifiedUsers,
          bannedUsers,
          hiddenPosts,
          deletedPosts: {},
          reports,
          auditLogs,
          activeWebSockets: 0,
          mfaEnabled: false,
        });
        setTelemetry({
          totalMessages: 0,
          dmMessages: 0,
          groupMessages: 0,
          publicLoungeMessages: 0,
          messageRequests: 0,
          e2eeMessages: 0,
          callsStarted: 0,
          activePairsCount: 0,
          openReports: reports.filter((r) => r.status === 'open').length,
          totalReports: reports.length,
          activeWebSockets: 0,
          recentEvents: [],
        });
        return;
      }

      const [ov, tel] = await Promise.all([
        callOpsApi<OverviewResponse>('/api/ops/overview', { adminJwt: jwt }),
        callOpsApi<OpsTelemetry>('/api/ops/telemetry', { adminJwt: jwt }),
      ]);
      setOverview(ov);
      setTelemetry(tel);
    } catch (err) {
      onToast((err as Error).message);
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    if (session.adminJwt) {
      refreshAll();
    }
  }, [session.adminJwt]);

  const handlePasscodeSetupOrElevate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authBusy) return;
    setAuthBusy(true);
    try {
      if (isFirestoreMode) {
        if (!user.email) throw new Error('Account email unavailable for re-authentication.');
        const cred = EmailAuthProvider.credential(user.email, passcodeInput);
        await reauthenticateWithCredential(user, cred);
        setPasscodeInput('');
        onSessionUpdate({ ...session, adminJwt: `fs_elevated_${Date.now()}` });
        onToast('Owner re-authentication verified.');
        return;
      }

      if (!session.hasPasscodeSetup) {
        const res = await callOpsApi<{ adminJwt: string }>('/api/ops/passcode/setup', {
          method: 'POST',
          body: { passcode: passcodeInput },
          adminJwt: null,
        });
        setPasscodeInput('');
        onSessionUpdate({ ...session, hasPasscodeSetup: true, adminJwt: res.adminJwt });
        onToast('Operational passcode saved & elevated.');
      } else {
        const res = await callOpsApi<{ adminJwt: string }>('/api/ops/elevate', {
          method: 'POST',
          body: { passcode: passcodeInput, totpCode: totpInput },
          adminJwt: null,
        });
        setPasscodeInput('');
        setTotpInput('');
        onSessionUpdate({ ...session, adminJwt: res.adminJwt });
        onToast('Owner elevation active (15 min).');
      }
    } catch (err) {
      onToast((err as Error).message);
    } finally {
      setAuthBusy(false);
    }
  };

  const assertFirestoreReadyOrWarn = (): boolean => {
    if (fsPermCheck.ready) return true;
    const codes = fsPermCheck.missingCodes.join(', ') || 'missing_owner_claim';
    onToast(`Firestore admin write blocked (${codes}). Verify email or add admins/${user.uid}.`);
    return false;
  };

  const handleToggleMaintenance = async (nextEnabled: boolean) => {
    const cleanReason =
      maintReason.trim() || (nextEnabled ? 'Maintenance enabled by owner' : 'Maintenance cleared');
    try {
      if (!isFirestoreMode) {
        await callOpsApi('/api/ops/maintenance', {
          method: 'POST',
          body: {
            enabled: nextEnabled,
            notice: maintNotice,
            reason: cleanReason,
          },
        });
      } else if (!assertFirestoreReadyOrWarn()) {
        return;
      }
      if (fsPermCheck.ready) {
        await setDoc(
          doc(db, 'appConfig', 'maintenance'),
          {
            enabled: nextEnabled,
            notice: maintNotice,
            updatedAt: Date.now(),
            updatedBy: user.email || 'owner',
          },
          { merge: true }
        );
        if (isFirestoreMode) {
          await appendFirestoreAudit({
            target_id: 'maintenance',
            target_type: 'system',
            action: nextEnabled ? 'MAINTENANCE_ENABLED' : 'MAINTENANCE_DISABLED',
            reason: cleanReason,
          });
        }
      }
      setMaintReason('');
      onSyncStatus();
      await refreshAll();
      onToast(
        fsPermCheck.ready
          ? nextEnabled
            ? 'Maintenance mode ENABLED for all normal users.'
            : 'Maintenance mode DISABLED.'
          : 'Updated on Express server (Firestore mirror paused until owner verification completes).'
      );
    } catch (err) {
      onToast(mapFirestoreError(err, 'ops:maintenance'));
    }
  };

  const handleToggleVerified = async (targetUid: string, nextVerified: boolean) => {
    const reason = (actionReasons[`verify_${targetUid}`] || '').trim() || 'Owner verification update';
    try {
      if (!isFirestoreMode) {
        await callOpsApi(`/api/ops/users/${encodeURIComponent(targetUid)}/verify`, {
          method: 'POST',
          body: { verified: nextVerified, reason },
        });
      } else if (!assertFirestoreReadyOrWarn()) {
        return;
      }
      if (fsPermCheck.ready) {
        if (nextVerified) {
          await setDoc(doc(db, 'verifiedUsers', targetUid), {
            verifiedAt: Date.now(),
            grantedBy: user.uid,
            reason,
          });
        } else {
          await deleteDoc(doc(db, 'verifiedUsers', targetUid));
        }
        await updateDoc(doc(db, 'users', targetUid), {
          verifiedBadge: nextVerified,
          updatedAt: Date.now(),
        }).catch(() => {});
        if (isFirestoreMode) {
          await appendFirestoreAudit({
            target_id: targetUid,
            target_type: 'user',
            action: nextVerified ? 'USER_VERIFIED_GRANTED' : 'USER_VERIFIED_REVOKED',
            reason,
          });
        }
      }
      onSyncStatus();
      await refreshAll();
      onToast(
        fsPermCheck.ready
          ? nextVerified
            ? 'Verified badge granted.'
            : 'Verified badge revoked.'
          : 'Updated on Express server (Firestore mirror paused until owner verification completes).'
      );
    } catch (err) {
      onToast(mapFirestoreError(err, 'ops:verify'));
    }
  };

  const handleToggleBan = async (targetUid: string, nextBanned: boolean) => {
    const reason = (actionReasons[`ban_${targetUid}`] || '').trim();
    if (nextBanned && reason.length < 3) {
      onToast('Enter a ban reason (at least 3 characters) before banning.');
      return;
    }
    const cleanReason = reason || 'Suspension lifted by owner';
    try {
      if (!isFirestoreMode) {
        await callOpsApi(`/api/ops/users/${encodeURIComponent(targetUid)}/ban`, {
          method: 'POST',
          body: { banned: nextBanned, reason: cleanReason },
        });
      } else if (!assertFirestoreReadyOrWarn()) {
        return;
      }
      if (fsPermCheck.ready) {
        if (nextBanned) {
          await setDoc(doc(db, 'bannedUsers', targetUid), {
            uid: targetUid,
            bannedAt: Date.now(),
            bannedBy: user.uid,
            reason: cleanReason,
          });
        } else {
          await deleteDoc(doc(db, 'bannedUsers', targetUid));
        }
        await updateDoc(doc(db, 'users', targetUid), {
          isBanned: nextBanned,
          suspended: nextBanned,
          updatedAt: Date.now(),
        }).catch(() => {});
        if (isFirestoreMode) {
          await appendFirestoreAudit({
            target_id: targetUid,
            target_type: 'user',
            action: nextBanned ? 'USER_PERMANENT_BAN' : 'USER_UNBAN',
            reason: cleanReason,
          });
        }
      }
      setActionReasons((p) => ({ ...p, [`ban_${targetUid}`]: '' }));
      onSyncStatus();
      await refreshAll();
      onToast(
        fsPermCheck.ready
          ? nextBanned
            ? 'Account permanently suspended & active sessions revoked.'
            : 'Account ban lifted.'
          : 'Updated on Express server (Firestore mirror paused until owner verification completes).'
      );
    } catch (err) {
      onToast(mapFirestoreError(err, 'ops:ban'));
    }
  };

  const handleModeratePost = async (postId: string, action: 'hide' | 'unhide' | 'delete') => {
    const reason = (actionReasons[`post_${postId}`] || '').trim();
    if (reason.length < 3) {
      onToast('Enter a moderation reason (at least 3 characters).');
      return;
    }
    try {
      if (!isFirestoreMode) {
        await callOpsApi(`/api/ops/posts/${encodeURIComponent(postId)}/moderate`, {
          method: 'POST',
          body: { action, reason },
        });
      } else if (!assertFirestoreReadyOrWarn()) {
        return;
      }
      if (fsPermCheck.ready) {
        if (action === 'hide') {
          await setDoc(doc(db, 'hiddenPosts', postId), {
            postId,
            hiddenAt: Date.now(),
            moderatedBy: user.uid,
            reason,
          });
          await updateDoc(doc(db, 'posts', postId), {
            hidden: true,
            moderatedAt: Date.now(),
            moderatedBy: user.uid,
            moderationReason: reason,
          }).catch(() => {});
        } else if (action === 'unhide') {
          await deleteDoc(doc(db, 'hiddenPosts', postId));
          await updateDoc(doc(db, 'posts', postId), {
            hidden: false,
            moderatedAt: Date.now(),
            moderatedBy: user.uid,
            moderationReason: reason,
          }).catch(() => {});
        } else if (action === 'delete') {
          await deleteDoc(doc(db, 'hiddenPosts', postId)).catch(() => {});
          await deleteDoc(doc(db, 'posts', postId));
        }
        if (isFirestoreMode) {
          await appendFirestoreAudit({
            target_id: postId,
            target_type: 'post',
            action: action === 'delete' ? 'POST_DELETED' : action === 'hide' ? 'POST_HIDDEN' : 'POST_UNHIDDEN',
            reason,
          });
        }
      }
      setActionReasons((p) => ({ ...p, [`post_${postId}`]: '' }));
      onSyncStatus();
      await refreshAll();
      onToast(
        fsPermCheck.ready
          ? `Post ${action === 'delete' ? 'deleted' : action === 'hide' ? 'hidden' : 'restored'}.`
          : 'Updated on Express server (Firestore mirror paused until owner verification completes).'
      );
    } catch (err) {
      onToast(mapFirestoreError(err, `ops:post:${action}`));
    }
  };

  const handleStartMfaEnroll = async () => {
    try {
      const res = await callOpsApi<{ secret: string; otpauthUrl: string }>('/api/ops/mfa/enroll', {
        method: 'POST',
        body: {},
      });
      setPendingMfaSecret(res.secret);
      setPendingMfaUri(res.otpauthUrl);
    } catch (err) {
      onToast((err as Error).message);
    }
  };

  const handleConfirmMfaEnroll = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingMfaSecret) return;
    try {
      await callOpsApi('/api/ops/mfa/enroll', {
        method: 'POST',
        body: { pendingSecret: pendingMfaSecret, totpCode: mfaConfirmCode },
      });
      setPendingMfaSecret(null);
      setPendingMfaUri(null);
      setMfaConfirmCode('');
      onSessionUpdate({ ...session, mfaEnabled: true });
      await refreshAll();
      onToast('TOTP 2FA enabled for owner elevation.');
    } catch (err) {
      onToast((err as Error).message);
    }
  };

  const handleSupportInspect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectReport) return;
    try {
      if (isFirestoreMode) {
        if (!user.email) throw new Error('Account email unavailable.');
        const cred = EmailAuthProvider.credential(user.email, inspectPasscode);
        await reauthenticateWithCredential(user, cred);
        await appendFirestoreAudit({
          target_id: inspectReport.id,
          target_type: 'message_metadata',
          action: 'SUPPORT_METADATA_INSPECTED',
          reason: inspectReason,
        });
        setInspectResult({
          reportId: inspectReport.id,
          targetType: inspectReport.targetType,
          targetId: inspectReport.targetId,
          reporterUid: inspectReport.reporterUid,
          targetUid: inspectReport.targetUid || null,
          isE2ee: inspectReport.isE2ee,
          metadataSummary: inspectReport.metadataSummary || 'Metadata only',
          note: 'Private E2EE payloads are excluded by design.',
        });
        setInspectPasscode('');
        await refreshAll();
        onToast('Flagged metadata inspection logged.');
        return;
      }

      const res = await callOpsApi<{ inspection: Record<string, unknown> }>('/api/ops/support-inspect', {
        method: 'POST',
        body: {
          reportId: inspectReport.id,
          passcode: inspectPasscode,
          totpCode: inspectTotp,
          reason: inspectReason,
        },
      });
      setInspectResult(res.inspection);
      setInspectPasscode('');
      setInspectTotp('');
      await refreshAll();
      onToast('Flagged metadata inspection logged.');
    } catch (err) {
      onToast((err as Error).message);
      await refreshAll();
    }
  };

  const handleResolveReport = async (reportId: string, status: 'resolved' | 'dismissed') => {
    try {
      if (isFirestoreMode) {
        if (!assertFirestoreReadyOrWarn()) return;
        await updateDoc(doc(db, 'reports', reportId), { status });
        await appendFirestoreAudit({
          target_id: reportId,
          target_type: 'message_metadata',
          action: status === 'resolved' ? 'REPORT_RESOLVED' : 'REPORT_DISMISSED',
          reason: `Report ${status} by owner`,
        });
      } else {
        await callOpsApi(`/api/ops/reports/${encodeURIComponent(reportId)}/resolve`, {
          method: 'POST',
          body: { status, reason: `Report ${status} by owner` },
        });
      }
      await refreshAll();
      onToast(`Report marked ${status}.`);
    } catch (err) {
      onToast(mapFirestoreError(err, 'ops:report'));
    }
  };

  const handleReviewVerification = async (
    req: VerificationRequest,
    decision: 'approved' | 'rejected'
  ) => {
    try {
      if (!assertFirestoreReadyOrWarn()) return;
      const now = Date.now();
      if (decision === 'approved') {
        await setDoc(doc(db, 'verifiedUsers', req.uid), {
          verifiedAt: now,
          grantedBy: user.uid,
          reason: `Approved verification request (${req.category})`,
        });
        await updateDoc(doc(db, 'users', req.uid), {
          verifiedBadge: true,
          updatedAt: now,
        }).catch(() => {});
      }
      await updateDoc(doc(db, 'verificationRequests', req.id), {
        status: decision,
        reviewedBy: user.uid,
        reviewedAt: now,
        updatedAt: now,
      });
      await appendFirestoreAudit({
        target_id: req.uid,
        target_type: 'user',
        action: decision === 'approved' ? 'VERIFICATION_APPROVED' : 'VERIFICATION_REJECTED',
        reason: `Request ${req.id} (${req.category}) ${decision}`,
      });
      onSyncStatus();
      await refreshAll();
      onToast(`Verification request ${decision}.`);
    } catch (err) {
      onToast(mapFirestoreError(err, 'ops:verificationRequests'));
    }
  };

  const handleReviewAccountRequest = async (
    req: AccountRequest,
    decision: 'completed' | 'rejected'
  ) => {
    try {
      if (!assertFirestoreReadyOrWarn()) return;
      const now = Date.now();
      await updateDoc(doc(db, 'accountRequests', req.id), {
        status: decision,
        reviewedBy: user.uid,
        reviewedAt: now,
        updatedAt: now,
      });
      await appendFirestoreAudit({
        target_id: req.uid,
        target_type: 'user',
        action: `ACCOUNT_REQUEST_${req.type.toUpperCase()}_${decision.toUpperCase()}`,
        reason: req.reason || `Request ${req.id} marked ${decision}`,
      });
      await refreshAll();
      onToast(`Account ${req.type} request marked ${decision}.`);
    } catch (err) {
      onToast(mapFirestoreError(err, 'ops:accountRequests'));
    }
  };

  if (!session.authorized) return null;

  // Step-up elevation / passcode setup gate
  if (!session.adminJwt) {
    return (
      <div className="p-4 sm:p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-display text-xl font-extrabold">Developer Operations Panel</h2>
            <p className="text-xs text-[var(--pc-muted)]">
              Verified owner role active · Step-up elevation required
            </p>
          </div>
        </div>

        <form
          onSubmit={handlePasscodeSetupOrElevate}
          className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-bold">
            <KeyRound className="w-4 h-4 text-[#1d9bf0]" />
            <span>
              {isFirestoreMode
                ? 'Re-enter Owner Account Password to Unlock Controls'
                : session.hasPasscodeSetup
                  ? 'Verify Operational Passcode to Unlock Controls'
                  : 'Initialize Strong Operational Passcode (First Run)'}
            </span>
          </div>
          <p className="text-xs text-[var(--pc-muted)] leading-relaxed">
            {isFirestoreMode
              ? 'Firebase Hosting mode uses Firebase Auth re-authentication and Firestore security rules (isOwnerAdmin).'
              : session.hasPasscodeSetup
                ? 'Elevation grants a short-lived 15-minute signed admin session kept strictly in memory.'
                : 'Choose a strong passcode (minimum 10 characters). It is salted and scrypt-hashed on the server and never stored in browser storage.'}
          </p>
          <input
            type="password"
            value={passcodeInput}
            onChange={(e) => setPasscodeInput(e.target.value)}
            minLength={isFirestoreMode ? 6 : session.hasPasscodeSetup ? 4 : 10}
            required
            placeholder={
              isFirestoreMode
                ? 'Enter your Firebase account password...'
                : session.hasPasscodeSetup
                  ? 'Enter operational passcode...'
                  : 'Create operational passcode (10+ characters)...'
            }
            className="w-full h-11 px-4 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
          />
          {!isFirestoreMode && session.hasPasscodeSetup && session.mfaEnabled && (
            <input
              type="text"
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              value={totpInput}
              onChange={(e) => setTotpInput(e.target.value)}
              required
              placeholder="6-digit TOTP authenticator code..."
              className="w-full h-11 px-4 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
            />
          )}
          <button
            type="submit"
            disabled={authBusy}
            className="px-5 py-2.5 rounded-full bg-[#1d9bf0] text-white text-xs font-bold disabled:opacity-50"
          >
            {authBusy
              ? 'Verifying...'
              : isFirestoreMode || session.hasPasscodeSetup
                ? 'Unlock Operations Panel'
                : 'Set Passcode & Unlock'}
          </button>
        </form>
      </div>
    );
  }

  const bannedMap = overview?.bannedUsers || {};
  const userList = Object.values(usersMap).filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      u.displayName.toLowerCase().includes(q) ||
      (u.username || '').toLowerCase().includes(q) ||
      u.uid.toLowerCase().includes(q)
    );
  });

  const filteredPosts = posts.filter((p) => {
    const q = postSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (p.caption || '').toLowerCase().includes(q) ||
      (p.authorName || '').toLowerCase().includes(q) ||
      p.id.toLowerCase().includes(q)
    );
  });

  return (
    <div className="divide-y divide-[var(--pc-border)]">
      {/* Header */}
      <div className="p-4 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-500 flex items-center justify-center">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-lg font-extrabold">Owner Operations Panel</h2>
            <p className="text-xs text-[var(--pc-muted)]">
              Role: owner_admin · {overview?.activeWebSockets ?? 0} live sockets
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void runFirestorePermPreflight();
              void refreshAll();
            }}
            disabled={loadingData}
            className="px-3 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-semibold hover:bg-[var(--pc-hover)]"
          >
            {loadingData ? 'Syncing...' : 'Refresh'}
          </button>
          <button
            type="button"
            onClick={() => onSessionUpdate({ ...session, adminJwt: null })}
            className="px-3 py-1.5 rounded-full border border-amber-500/40 text-amber-500 text-xs font-bold flex items-center gap-1"
          >
            <Lock className="w-3.5 h-3.5" /> Lock Panel
          </button>
        </div>
      </div>

      {fsPermCheck.checked && !fsPermCheck.ready && (
        <div className="p-4 bg-amber-500/10 border-b border-amber-500/30 space-y-2 text-xs">
          <div className="font-bold text-amber-500">
            Firestore Admin Write Gate Not Satisfied · DB: {FIREBASE_CONFIG.firestoreDatabaseId}
          </div>
          <div className="font-mono text-[11px] text-[var(--pc-text)]">
            Missing: {fsPermCheck.missingCodes.join(', ') || 'missing_owner_claim'}
          </div>
          <p className="text-[var(--pc-muted)] leading-relaxed">
            Direct Firestore writes to <code>users</code>, <code>appConfig/maintenance</code>, <code>posts</code>, and <code>auditLogs</code> require at least one of: verified email (<code>email_verified: true</code>), document <code>admins/{user.uid}</code> in Firestore <code>(default)</code>, or custom claim <code>role: &apos;owner_admin&apos;</code>.
          </p>
          <div className="flex flex-wrap gap-2">
            {!fsPermCheck.emailVerified && onSendVerifyEmail && (
              <button
                type="button"
                onClick={onSendVerifyEmail}
                className="px-3 py-1.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white font-bold"
              >
                Send Verification Email
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                onRecheckAccess?.();
                const ok = await runFirestorePermPreflight();
                onToast(ok ? 'Firestore admin permissions verified!' : 'Still missing owner verification or admins/{uid} doc.');
              }}
              className="px-3 py-1.5 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] text-white font-bold"
            >
              Re-check Permissions
            </button>
          </div>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="px-4 py-2.5 flex items-center gap-1.5 overflow-x-auto pc-scroll">
        {(
          [
            { id: 'maintenance', label: 'Maintenance & 2FA' },
            { id: 'users', label: `Users (${userList.length})` },
            { id: 'posts', label: `Posts (${filteredPosts.length})` },
            {
              id: 'requests',
              label: `Requests (${
                verRequests.filter((r) => r.status === 'pending').length +
                acctRequests.filter((r) => r.status === 'pending').length
              })`,
            },
            { id: 'telemetry', label: `Telemetry (${overview?.reports.filter((r) => r.status === 'open').length || 0})` },
            { id: 'audit', label: `Audit Logs (${overview?.auditLogs.length || 0})` },
          ] as Array<{ id: OpsSubTab; label: string }>
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-colors ${
              subTab === t.id
                ? 'bg-[#1d9bf0] text-white'
                : 'bg-[var(--pc-surface-2)] text-[var(--pc-muted)] hover:text-[var(--pc-text)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* 1. MAINTENANCE & MFA */}
      {subTab === 'maintenance' && (
        <div className="p-4 space-y-4">
          <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Wrench className="w-4 h-4 text-amber-500" />
                <div>
                  <div className="font-bold text-sm">Global Maintenance Mode</div>
                  <div className="text-xs text-[var(--pc-muted)]">
                    Blocks normal users across API, WebSocket, Firestore &amp; SPA. Verified owner bypasses.
                  </div>
                </div>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
                  maintenance.enabled
                    ? 'bg-amber-500/15 text-amber-500'
                    : 'bg-emerald-500/15 text-emerald-500'
                }`}
              >
                {maintenance.enabled ? 'LOCKED' : 'LIVE'}
              </span>
            </div>

            <textarea
              rows={2}
              value={maintNotice}
              onChange={(e) => setMaintNotice(e.target.value)}
              maxLength={280}
              placeholder="Custom maintenance notice displayed to blocked users..."
              className="w-full p-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-sm outline-none focus:border-[#1d9bf0]"
            />

            <input
              type="text"
              value={maintReason}
              onChange={(e) => setMaintReason(e.target.value)}
              maxLength={200}
              placeholder="Audit reason (optional)..."
              className="w-full h-9 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none focus:border-[#1d9bf0]"
            />

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleToggleMaintenance(!maintenance.enabled)}
                className={`px-4 py-2 rounded-full text-xs font-bold text-white ${
                  maintenance.enabled ? 'bg-emerald-600' : 'bg-amber-600'
                }`}
              >
                {maintenance.enabled ? 'Disable Maintenance (Restore Access)' : 'Enable Maintenance Lock'}
              </button>
              <button
                type="button"
                onClick={() => handleToggleMaintenance(maintenance.enabled)}
                className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-semibold"
              >
                Save Notice
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-bold text-sm">Owner Authenticator MFA (TOTP)</div>
                <div className="text-xs text-[var(--pc-muted)]">
                  Optional second factor for elevation &amp; sensitive metadata inspection
                </div>
              </div>
              <span className="text-xs font-bold text-[#1d9bf0]">
                {overview?.mfaEnabled || session.mfaEnabled ? 'Enabled' : 'Off'}
              </span>
            </div>

            {isFirestoreMode ? (
              <p className="text-xs text-[var(--pc-muted)]">
                Firebase Hosting mode uses Firebase Auth account re-authentication and server-verified Firestore security rules (`isOwnerAdmin`). TOTP enrollment is available when running the Node Express backend (`npm start`).
              </p>
            ) : pendingMfaSecret ? (
              <form onSubmit={handleConfirmMfaEnroll} className="space-y-2.5 pt-1">
                <div className="p-3 rounded-xl bg-[var(--pc-surface-2)] text-xs break-all space-y-1">
                  <div className="font-bold">Setup Key (Base32): {pendingMfaSecret}</div>
                  {pendingMfaUri && <div className="text-[11px] text-[var(--pc-muted)]">{pendingMfaUri}</div>}
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={mfaConfirmCode}
                    onChange={(e) => setMfaConfirmCode(e.target.value)}
                    placeholder="Enter 6-digit code from app"
                    className="flex-1 h-9 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none"
                  />
                  <button type="submit" className="px-4 h-9 rounded-full bg-[#1d9bf0] text-white text-xs font-bold">
                    Verify &amp; Enable
                  </button>
                </div>
              </form>
            ) : !(overview?.mfaEnabled || session.mfaEnabled) ? (
              <button
                type="button"
                onClick={handleStartMfaEnroll}
                className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-bold hover:bg-[var(--pc-hover)]"
              >
                Enroll TOTP Authenticator
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  const pw = window.prompt('Enter operational passcode to disable MFA:');
                  if (!pw) return;
                  try {
                    await callOpsApi('/api/ops/mfa/disable', { method: 'POST', body: { passcode: pw } });
                    onSessionUpdate({ ...session, mfaEnabled: false });
                    await refreshAll();
                    onToast('TOTP MFA disabled.');
                  } catch (err) {
                    onToast((err as Error).message);
                  }
                }}
                className="px-4 py-2 rounded-full border border-rose-500/40 text-rose-500 text-xs font-bold"
              >
                Disable TOTP MFA
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2. USER MODERATION & VERIFICATION */}
      {subTab === 'users' && (
        <div className="p-4 space-y-3">
          <input
            type="search"
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
            placeholder="Filter users by name, @handle, or UID..."
            className="w-full h-10 px-4 rounded-full bg-[var(--pc-surface-2)] text-xs outline-none focus:ring-2 focus:ring-[#1d9bf0]"
          />
          <div className="space-y-2.5">
            {userList.map((u) => {
              const isVerified = verifiedUids.has(u.uid) || Boolean(overview?.verifiedUsers?.[u.uid]);
              const isBanned = Boolean(bannedMap[u.uid]);
              const isSelf = u.uid === user.uid;
              return (
                <div
                  key={u.uid}
                  className="p-3 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar src={u.photoURL} name={u.displayName} size="sm" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1 font-bold text-sm truncate">
                          <span className="truncate">{u.displayName}</span>
                          {isVerified && <VerifiedBadge size={14} />}
                          {isBanned && (
                            <span className="px-1.5 py-0.5 rounded-full bg-rose-500/15 text-rose-500 text-[10px] font-bold">
                              BANNED
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--pc-muted)] truncate">
                          @{u.username || u.uid.slice(0, 8)} · {u.uid}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleVerified(u.uid, !isVerified)}
                      className={`px-3 py-1.5 rounded-full text-xs font-bold flex items-center gap-1 shrink-0 ${
                        isVerified
                          ? 'border border-[#1d9bf0]/40 text-[#1d9bf0]'
                          : 'bg-[#1d9bf0]/15 text-[#1d9bf0]'
                      }`}
                    >
                      <BadgeCheck className="w-3.5 h-3.5" />
                      {isVerified ? 'Revoke Badge' : 'Verify'}
                    </button>
                  </div>

                  {!isSelf && (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={actionReasons[`ban_${u.uid}`] || ''}
                        onChange={(e) =>
                          setActionReasons((p) => ({ ...p, [`ban_${u.uid}`]: e.target.value }))
                        }
                        placeholder={isBanned ? `Banned: ${bannedMap[u.uid].reason}` : 'Audit reason for ban/unban...'}
                        className="flex-1 h-8 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleToggleBan(u.uid, !isBanned)}
                        className={`px-3 h-8 rounded-full text-xs font-bold flex items-center gap-1 shrink-0 ${
                          isBanned
                            ? 'bg-emerald-600 text-white'
                            : 'bg-rose-600 text-white'
                        }`}
                      >
                        {isBanned ? <Unlock className="w-3.5 h-3.5" /> : <Ban className="w-3.5 h-3.5" />}
                        {isBanned ? 'Unban' : 'Ban User'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. POST MODERATION */}
      {subTab === 'posts' && (
        <div className="p-4 space-y-3">
          <input
            type="search"
            value={postSearch}
            onChange={(e) => setPostSearch(e.target.value)}
            placeholder="Search posts by caption, author, or post ID..."
            className="w-full h-10 px-4 rounded-full bg-[var(--pc-surface-2)] text-xs outline-none focus:ring-2 focus:ring-[#1d9bf0]"
          />
          <div className="space-y-2.5">
            {filteredPosts.map((p) => {
              const isHidden = hiddenPostIds.has(p.id) || Boolean(overview?.hiddenPosts?.[p.id]);
              return (
                <div
                  key={p.id}
                  className="p-3 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-bold">
                        <span>{usersMap[p.authorId]?.displayName || p.authorName || 'User'}</span>
                        <span className="text-[var(--pc-muted)]">· {fmtShort(p.createdAt)}</span>
                        {isHidden && (
                          <span className="px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-500 text-[10px]">
                            HIDDEN
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--pc-text)] mt-1 line-clamp-2">
                        {p.caption || `(Image post · ${p.images?.length || 0} photo)`}
                      </p>
                      <div className="text-[10px] text-[var(--pc-muted)] mt-0.5">ID: {p.id}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <input
                      type="text"
                      value={actionReasons[`post_${p.id}`] || ''}
                      onChange={(e) =>
                        setActionReasons((prev) => ({ ...prev, [`post_${p.id}`]: e.target.value }))
                      }
                      placeholder="Moderation reason (min 3 chars)..."
                      className="flex-1 min-w-[160px] h-8 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleModeratePost(p.id, isHidden ? 'unhide' : 'hide')}
                      className="px-3 h-8 rounded-full border border-amber-500/40 text-amber-500 text-xs font-bold flex items-center gap-1"
                    >
                      {isHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      {isHidden ? 'Unhide' : 'Hide'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModeratePost(p.id, 'delete')}
                      className="px-3 h-8 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3b. VERIFICATION & ACCOUNT REQUEST QUEUE */}
      {subTab === 'requests' && (
        <div className="p-4 space-y-5">
          <div className="space-y-2.5">
            <h3 className="font-display text-sm font-bold">
              Verification Requests ({verRequests.length})
            </h3>
            {verRequests.length === 0 ? (
              <p className="text-xs text-[var(--pc-muted)]">No verification requests submitted yet.</p>
            ) : (
              verRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-3.5 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-bold">
                      {req.displayName || usersMap[req.uid]?.displayName || req.uid}{' '}
                      <span className="text-[var(--pc-muted)] font-normal">
                        @{req.handle || usersMap[req.uid]?.username || req.uid.slice(0, 8)} · {req.category}
                      </span>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        req.status === 'approved'
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : req.status === 'rejected'
                          ? 'bg-rose-500/15 text-rose-500'
                          : 'bg-amber-500/15 text-amber-500'
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>
                  <p className="text-[var(--pc-muted)]">{req.reason}</p>
                  {req.status === 'pending' && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleReviewVerification(req, 'approved')}
                        className="px-3 py-1.5 rounded-full bg-emerald-600 text-white font-bold"
                      >
                        Approve &amp; Grant Badge
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReviewVerification(req, 'rejected')}
                        className="px-3 py-1.5 rounded-full border border-rose-500/40 text-rose-500 font-bold"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="space-y-2.5">
            <h3 className="font-display text-sm font-bold">
              Account Requests ({acctRequests.length})
            </h3>
            {acctRequests.length === 0 ? (
              <p className="text-xs text-[var(--pc-muted)]">No archive or deactivation requests.</p>
            ) : (
              acctRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-3.5 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-bold uppercase">
                      {req.type} · {usersMap[req.uid]?.displayName || req.uid.slice(0, 8)}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        req.status === 'completed'
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : req.status === 'rejected'
                          ? 'bg-rose-500/15 text-rose-500'
                          : 'bg-amber-500/15 text-amber-500'
                      }`}
                    >
                      {req.status}
                    </span>
                  </div>
                  <p className="text-[var(--pc-muted)]">{req.reason || 'No reason provided.'}</p>
                  {req.status === 'pending' && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleReviewAccountRequest(req, 'completed')}
                        className="px-3 py-1.5 rounded-full bg-[#1d9bf0] text-white font-bold"
                      >
                        Mark Completed
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReviewAccountRequest(req, 'rejected')}
                        className="px-3 py-1.5 rounded-full border border-rose-500/40 text-rose-500 font-bold"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 4. MESSAGE ANALYTICS & METADATA (WITH E2EE PRIVACY GUARDRAILS) */}
      {subTab === 'telemetry' && (
        <div className="p-4 space-y-4">
          <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 text-xs leading-relaxed">
            <strong className="text-emerald-500">Privacy Guardrail Active:</strong> Messaging analytics show aggregate metadata only (counts, timestamps, delivery/request stats, active hashed pairs). Private E2EE payloads cannot be decrypted or inspected.
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {[
              { label: 'Total Messages', val: telemetry?.totalMessages ?? 0 },
              { label: 'DM Messages', val: telemetry?.dmMessages ?? 0 },
              { label: 'Group / Lounge', val: (telemetry?.groupMessages ?? 0) + (telemetry?.publicLoungeMessages ?? 0) },
              { label: 'Active Pairs', val: telemetry?.activePairsCount ?? 0 },
              { label: 'Message Requests', val: telemetry?.messageRequests ?? 0 },
              { label: 'Calls Initiated', val: telemetry?.callsStarted ?? 0 },
            ].map((m) => (
              <div
                key={m.label}
                className="p-3 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)]"
              >
                <div className="text-[11px] text-[var(--pc-muted)]">{m.label}</div>
                <div className="font-display text-xl font-extrabold tabular-nums mt-0.5">{m.val}</div>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-sm">
                <Activity className="w-4 h-4 text-[#1d9bf0]" />
                <span>
                  Read-Only WebRTC Call Diagnostics (
                  {(overview?.callDiagnostics?.length ? overview.callDiagnostics : localCallDiagnostics).length})
                </span>
              </div>
              <span className="text-[10px] font-semibold text-[var(--pc-muted)]">
                Metadata only · No SDP/IP/Audio
              </span>
            </div>
            {(() => {
              const diags = overview?.callDiagnostics?.length ? overview.callDiagnostics : localCallDiagnostics;
              if (diags.length === 0) {
                return (
                  <p className="text-xs text-[var(--pc-muted)]">
                    No call diagnostic snapshots recorded yet. Place a call to populate ICE, candidate pair, and relay telemetry.
                  </p>
                );
              }
              return (
                <div className="space-y-2">
                  {diags.slice(0, 15).map((d) => (
                    <div
                      key={d.id}
                      className="p-3 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-bold uppercase">
                          #{d.callHash.slice(0, 8)} · {d.direction} ·{' '}
                          <span
                            className={
                              d.phase === 'connected' || d.phase === 'ended'
                                ? 'text-emerald-500'
                                : d.phase === 'failed'
                                ? 'text-rose-500'
                                : 'text-amber-500'
                            }
                          >
                            {d.phase}
                          </span>
                        </span>
                        <span className="text-[11px] text-[var(--pc-muted)] tabular-nums">
                          {new Date(d.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px] text-[var(--pc-muted)] tabular-nums">
                        <span>ICE: <strong className="text-[var(--pc-text)]">{d.iceConnectionState}</strong></span>
                        <span>PC: <strong className="text-[var(--pc-text)]">{d.connectionState}</strong></span>
                        <span>Pair: <strong className="text-[var(--pc-text)]">{d.candidatePairType}</strong></span>
                        <span>Policy: <strong className="text-[var(--pc-text)]">{d.iceTransportPolicy}</strong></span>
                        <span>TURN: <strong className="text-[var(--pc-text)]">{d.hasTurn ? 'Yes' : 'STUN only'}</strong></span>
                        <span>Relay Retry: <strong className="text-[var(--pc-text)]">{d.relayFallbackUsed ? 'Yes' : 'No'}</strong></span>
                        <span>ICE Restarts: <strong className="text-[var(--pc-text)]">{d.iceRestartCount}</strong></span>
                        <span>Queued Flushed: <strong className="text-[var(--pc-text)]">{d.queuedCandidatesFlushed}</strong></span>
                      </div>
                      {(d.rttMs !== null && d.rttMs !== undefined) || d.disconnectReason ? (
                        <div className="text-[11px] text-[var(--pc-muted)] flex items-center justify-between gap-2 flex-wrap">
                          <span>{d.rttMs !== null && d.rttMs !== undefined ? `RTT: ${d.rttMs} ms` : ''}</span>
                          {d.disconnectReason && <span className="text-rose-400">Reason: {d.disconnectReason}</span>}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 font-bold text-sm">
              <FileWarning className="w-4 h-4 text-amber-500" />
              <span>Flagged / Reported Items ({overview?.reports.length ?? 0})</span>
            </div>
            {(!overview || overview.reports.length === 0) ? (
              <p className="text-xs text-[var(--pc-muted)]">No flagged items reported yet.</p>
            ) : (
              overview.reports.map((rep) => (
                <div
                  key={rep.id}
                  className="p-3 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold uppercase">
                      {rep.targetType} · {rep.status} {rep.isE2ee ? '· E2EE' : ''}
                    </span>
                    <span className="text-[var(--pc-muted)]">{fmtShort(rep.createdAt)}</span>
                  </div>
                  <p className="text-xs">Reason: {rep.reason}</p>
                  <div className="text-[11px] text-[var(--pc-muted)]">
                    Target: {rep.targetId} · Reporter: {rep.reporterUid}
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => {
                        setInspectReport(rep);
                        setInspectResult(null);
                        setInspectReason('');
                      }}
                      className="px-3 py-1 rounded-full bg-[#1d9bf0]/15 text-[#1d9bf0] text-xs font-bold"
                    >
                      Inspect Support Metadata
                    </button>
                    {rep.status === 'open' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleResolveReport(rep.id, 'resolved')}
                          className="px-3 py-1 rounded-full bg-emerald-600 text-white text-xs font-bold"
                        >
                          Resolve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleResolveReport(rep.id, 'dismissed')}
                          className="px-3 py-1 rounded-full border border-[var(--pc-border)] text-xs font-semibold"
                        >
                          Dismiss
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {inspectReport && (
            <form
              onSubmit={handleSupportInspect}
              className="rounded-2xl border border-[#1d9bf0]/40 bg-[var(--pc-surface)] p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-bold">
                  <Activity className="w-4 h-4 text-[#1d9bf0]" />
                  <span>Gated Support Metadata Inspection ({inspectReport.id})</span>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectReport(null)}
                  className="text-xs text-[var(--pc-muted)]"
                >
                  Close
                </button>
              </div>
              <input
                type="text"
                required
                minLength={5}
                value={inspectReason}
                onChange={(e) => setInspectReason(e.target.value)}
                placeholder="Explicit policy justification (min 5 chars, logged)..."
                className="w-full h-9 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none"
              />
              <input
                type="password"
                required
                value={inspectPasscode}
                onChange={(e) => setInspectPasscode(e.target.value)}
                placeholder={isFirestoreMode ? 'Fresh account password re-auth...' : 'Fresh re-auth passcode...'}
                className="w-full h-9 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none"
              />
              {!isFirestoreMode && session.mfaEnabled && (
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={inspectTotp}
                  onChange={(e) => setInspectTotp(e.target.value)}
                  placeholder="6-digit TOTP code..."
                  className="w-full h-9 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-bg)] text-xs outline-none"
                />
              )}
              <button type="submit" className="px-4 py-1.5 rounded-full bg-[#1d9bf0] text-white text-xs font-bold">
                Run Audited Inspection
              </button>
              {inspectResult && (
                <pre className="p-3 rounded-xl bg-[var(--pc-bg)] border border-[var(--pc-border)] text-[11px] overflow-x-auto">
                  {JSON.stringify(inspectResult, null, 2)}
                </pre>
              )}
            </form>
          )}
        </div>
      )}

      {/* 5. IMMUTABLE AUDIT LOGS */}
      {subTab === 'audit' && (
        <div className="p-4 space-y-2.5">
          {(!overview || overview.auditLogs.length === 0) ? (
            <p className="text-xs text-[var(--pc-muted)]">No audit events recorded yet.</p>
          ) : (
            overview.auditLogs.map((log) => (
              <div
                key={log.id}
                className="p-3 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#1d9bf0]">{log.action}</span>
                  <span className="text-[var(--pc-muted)] tabular-nums">
                    {new Date(log.timestamp).toLocaleString()}
                  </span>
                </div>
                <div>
                  Target: <strong>{log.target_type}</strong> ({log.target_id})
                </div>
                <div className="text-[var(--pc-muted)]">Reason: {log.reason}</div>
                <div className="text-[10px] text-[var(--pc-muted)]">
                  Actor: {log.actor_email} ({log.actor_id})
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
