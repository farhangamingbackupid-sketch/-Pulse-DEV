import React, { useMemo, useState } from 'react';
import { addDoc, collection, deleteDoc, doc, updateDoc } from 'firebase/firestore';
import {
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Settings,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { db, mapFirestoreError } from '../firebase';
import { CallRecord, CallScheduleRecord, UserProfile } from '../types';
import { fmtDur, fmtTime, toMillis } from '../utils/media';
import { Avatar, VerifiedBadge } from './Avatar';

interface CallsViewProps {
  meUid: string;
  calls: CallRecord[];
  schedules?: CallScheduleRecord[];
  mutualUids?: string[];
  usersMap: Record<string, UserProfile>;
  verifiedMap?: Record<string, boolean>;
  isOnline: (uid: string) => boolean;
  onCallBack: (peerUid: string, callType?: 'audio' | 'video') => void;
  onOpenSettings?: () => void;
  onToast: (msg: string) => void;
}

function isSameCalendarDay(aMs: number, bDate: Date): boolean {
  const a = new Date(aMs);
  return (
    a.getFullYear() === bDate.getFullYear() &&
    a.getMonth() === bDate.getMonth() &&
    a.getDate() === bDate.getDate()
  );
}

function toDateInputValue(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const CallsView: React.FC<CallsViewProps> = ({
  meUid,
  calls,
  schedules = [],
  mutualUids = [],
  usersMap,
  verifiedMap,
  isOnline,
  onCallBack,
  onOpenSettings,
  onToast,
}) => {
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [showAllLogs, setShowAllLogs] = useState(false);
  const [scheduleDropdownOpen, setScheduleDropdownOpen] = useState(false);
  const [newCallModalOpen, setNewCallModalOpen] = useState(false);
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);

  // Schedule form state
  const [schedTitle, setSchedTitle] = useState('');
  const [schedPeerUid, setSchedPeerUid] = useState('');
  const [schedDate, setSchedDate] = useState(() => toDateInputValue(new Date()));
  const [schedTime, setSchedTime] = useState('14:00');
  const [schedDuration, setSchedDuration] = useState(30);
  const [schedType, setSchedType] = useState<'audio' | 'video'>('audio');
  const [schedNotes, setSchedNotes] = useState('');
  const [savingSched, setSavingSched] = useState(false);

  const isToday = isSameCalendarDay(Date.now(), selectedDate);
  const isNewYearsDay = selectedDate.getMonth() === 0 && selectedDate.getDate() === 1;

  const formattedDate = selectedDate.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  const shiftDay = (delta: number) => {
    setSelectedDate((prev) => {
      const next = new Date(prev);
      next.setDate(next.getDate() + delta);
      return next;
    });
  };

  const daySchedules = useMemo(
    () =>
      schedules
        .filter((s) => (showAllLogs ? true : isSameCalendarDay(s.scheduledAt, selectedDate)))
        .sort((a, b) => a.scheduledAt - b.scheduledAt),
    [schedules, selectedDate, showAllLogs]
  );

  const dayCalls = useMemo(
    () =>
      calls.filter((c) => {
        if (showAllLogs) return true;
        const ts = toMillis(c.createdAt) || c.clientCreatedAt || 0;
        return ts ? isSameCalendarDay(ts, selectedDate) : false;
      }),
    [calls, selectedDate, showAllLogs]
  );

  const normOutcome = (st: CallRecord['status']) => {
    if (st === 'missed' || st === 'ringing' || st === 'dialing') return 'missed';
    if (st === 'declined') return 'declined';
    if (st === 'failed' || st === 'ice_checking' || st === 'reconnecting') return 'failed';
    return 'ended';
  };

  const removeCall = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'calls', id));
      onToast('Call log deleted.');
    } catch (err) {
      onToast('Could not delete call log: ' + (err as Error).message);
    }
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = schedTitle.trim();
    if (!cleanTitle) {
      onToast('Please enter a call title.');
      return;
    }
    const scheduledMs = new Date(`${schedDate}T${schedTime}:00`).getTime();
    if (!Number.isFinite(scheduledMs)) {
      onToast('Choose a valid date and time.');
      return;
    }
    setSavingSched(true);
    try {
      const participants = schedPeerUid && schedPeerUid !== meUid ? [meUid, schedPeerUid] : [meUid];
      await addDoc(collection(db, 'callSchedules'), {
        creatorUid: meUid,
        participantIds: participants,
        title: cleanTitle.slice(0, 100),
        scheduledAt: scheduledMs,
        durationMin: Math.min(Math.max(5, Number(schedDuration) || 30), 240),
        callType: schedType,
        notes: schedNotes.trim().slice(0, 300),
        status: 'scheduled',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      setSchedTitle('');
      setSchedNotes('');
      setScheduleModalOpen(false);
      setSelectedDate(new Date(scheduledMs));
      onToast('Call scheduled!');
    } catch (err) {
      onToast(mapFirestoreError(err, 'callSchedules'));
    } finally {
      setSavingSched(false);
    }
  };

  const handleCancelSchedule = async (s: CallScheduleRecord) => {
    try {
      await updateDoc(doc(db, 'callSchedules', s.id), {
        status: s.status === 'cancelled' ? 'scheduled' : 'cancelled',
        updatedAt: Date.now(),
      });
      onToast(s.status === 'cancelled' ? 'Call restored.' : 'Scheduled call cancelled.');
    } catch (err) {
      onToast(mapFirestoreError(err, 'callSchedules'));
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'callSchedules', id));
      onToast('Schedule deleted.');
    } catch (err) {
      onToast(mapFirestoreError(err, 'callSchedules'));
    }
  };

  const openScheduleModal = () => {
    setSchedDate(toDateInputValue(selectedDate));
    setScheduleDropdownOpen(false);
    setScheduleModalOpen(true);
  };

  return (
    <div className="min-h-full p-4 sm:p-5 space-y-4">
      {/* Top Header Bar matching reference screenshot */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <Calendar className="w-5 h-5 text-[var(--pc-muted)] shrink-0" />
          <h2 className="font-display text-lg sm:text-xl font-extrabold whitespace-nowrap">
            {formattedDate}
          </h2>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                setShowAllLogs(false);
                shiftDay(-1);
              }}
              aria-label="Previous day"
              className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--pc-hover)] text-[var(--pc-muted)] hover:text-[var(--pc-text)]"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAllLogs(false);
                shiftDay(1);
              }}
              aria-label="Next day"
              className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--pc-hover)] text-[var(--pc-muted)] hover:text-[var(--pc-text)]"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setNewCallModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[var(--pc-text)] text-[var(--pc-bg)] text-sm font-bold hover:opacity-90 whitespace-nowrap"
          >
            <Video className="w-4 h-4" />
            <span>New Call</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedDate(new Date());
              setShowAllLogs(false);
            }}
            className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-sm font-bold hover:bg-[var(--pc-hover)] whitespace-nowrap"
          >
            Today
          </button>

          <div className="relative">
            <button
              type="button"
              onClick={() => setScheduleDropdownOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border border-[var(--pc-border)] text-sm font-bold hover:bg-[var(--pc-hover)] whitespace-nowrap"
            >
              <span>Schedule</span>
              <ChevronDown className="w-4 h-4" />
            </button>
            {scheduleDropdownOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-52 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-xl p-1 z-30">
                <button
                  type="button"
                  onClick={openScheduleModal}
                  className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold hover:bg-[var(--pc-hover)] flex items-center gap-2"
                >
                  <Clock className="w-4 h-4 text-[#1d9bf0]" /> Schedule a call
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAllLogs((v) => !v);
                    setScheduleDropdownOpen(false);
                  }}
                  className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold hover:bg-[var(--pc-hover)]"
                >
                  {showAllLogs ? 'Filter by selected day' : 'Show all history & schedules'}
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => onOpenSettings?.()}
            aria-label="Call settings"
            className="w-9 h-9 rounded-full border border-[var(--pc-border)] flex items-center justify-center hover:bg-[var(--pc-hover)] shrink-0"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Subtle Date Label */}
      <div className="flex items-center gap-2 text-xs text-[var(--pc-muted)]">
        {isNewYearsDay && <span>New Year&apos;s Day</span>}
        {showAllLogs && <span>Showing all call logs &amp; scheduled calls</span>}
      </div>

      {/* Main Content Container */}
      <div className="rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-surface)]/50 min-h-[320px] p-4 sm:p-6 flex flex-col">
        {daySchedules.length === 0 && dayCalls.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center py-12 gap-3">
            <div className="w-12 h-12 rounded-full bg-[var(--pc-surface-2)] flex items-center justify-center text-[var(--pc-muted)]">
              <Video className="w-6 h-6" />
            </div>
            <h3 className="font-display text-lg font-extrabold">
              {isToday ? 'No calls today' : 'No calls on this day'}
            </h3>
            <p className="text-sm text-[var(--pc-muted)] max-w-xs">
              Start one now, or schedule it for later.
            </p>
            <button
              type="button"
              onClick={openScheduleModal}
              className="mt-1 inline-flex items-center gap-2 px-5 py-2 rounded-full border border-[var(--pc-border)] text-sm font-bold hover:bg-[var(--pc-hover)]"
            >
              <Clock className="w-4 h-4" />
              <span>Schedule</span>
            </button>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Scheduled Calls */}
            {daySchedules.length > 0 && (
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold text-[var(--pc-muted)]">Scheduled Calls</h4>
                {daySchedules.map((s) => {
                  const peerUid = s.participantIds.find((u) => u !== meUid);
                  const peer = peerUid ? usersMap[peerUid] : undefined;
                  const timeStr = new Date(s.scheduledAt).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  });
                  return (
                    <div
                      key={s.id}
                      className="p-3.5 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] flex items-center justify-between gap-3 flex-wrap"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-sm flex items-center gap-2">
                          <span className={s.status === 'cancelled' ? 'line-through text-[var(--pc-muted)]' : ''}>
                            {s.title}
                          </span>
                          <span className="text-[11px] text-[var(--pc-muted)] font-normal tabular-nums">
                            · {timeStr} ({s.durationMin}m)
                          </span>
                        </div>
                        <div className="text-xs text-[var(--pc-muted)] mt-0.5">
                          {peer ? `With ${peer.displayName}` : 'Personal reminder'} ·{' '}
                          {s.callType === 'video' ? 'Video/Audio' : 'Audio'} · {s.status}
                        </div>
                        {s.notes && <div className="text-xs text-[var(--pc-muted)] mt-1">{s.notes}</div>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {peerUid && s.status === 'scheduled' && (
                          <button
                            type="button"
                            onClick={() => onCallBack(peerUid, s.callType)}
                            className="px-3.5 py-1.5 rounded-full bg-emerald-600 text-white text-xs font-bold"
                          >
                            Start
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleCancelSchedule(s)}
                          className="px-3 py-1.5 rounded-full border border-[var(--pc-border)] text-xs font-semibold hover:bg-[var(--pc-hover)]"
                        >
                          {s.status === 'cancelled' ? 'Restore' : 'Cancel'}
                        </button>
                        {s.creatorUid === meUid && (
                          <button
                            type="button"
                            onClick={() => handleDeleteSchedule(s.id)}
                            aria-label="Delete schedule"
                            className="p-2 rounded-full text-[var(--pc-muted)] hover:text-rose-500"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Recent Call Logs */}
            {dayCalls.length > 0 && (
              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold text-[var(--pc-muted)]">Call Logs</h4>
                {dayCalls.map((entry) => {
                  const isOut = entry.callerUid === meUid;
                  const peerUid = isOut ? entry.calleeUid : entry.callerUid;
                  const peer = usersMap[peerUid];
                  const peerName = peer?.displayName || (isOut ? entry.calleeName : entry.callerName) || 'Contact';
                  const peerPhoto = peer?.photoURL || (isOut ? '' : entry.callerPhoto || '');
                  const outcome = normOutcome(entry.status);
                  return (
                    <div
                      key={entry.id}
                      className="p-3 rounded-2xl border border-[var(--pc-border)] bg-[var(--pc-bg)] flex items-center gap-3"
                    >
                      <Avatar src={peerPhoto} name={peerName} size="md" online={isOnline(peerUid)} />
                      <div className="flex-1 min-w-0">
                        <div className="font-bold text-sm truncate flex items-center gap-1">
                          <span className="truncate">{peerName}</span>
                          {verifiedMap?.[peerUid] && <VerifiedBadge size={14} />}
                        </div>
                        <div className="text-xs flex items-center gap-1.5 mt-0.5">
                          <span
                            className={
                              outcome === 'missed'
                                ? 'text-amber-500 font-semibold'
                                : outcome === 'declined' || outcome === 'failed'
                                ? 'text-rose-500 font-semibold'
                                : 'text-emerald-500 font-semibold'
                            }
                          >
                            {outcome === 'missed'
                              ? "Didn't pick up"
                              : outcome === 'declined'
                              ? 'Busy'
                              : outcome === 'failed'
                              ? 'Failed'
                              : isOut
                              ? 'Outgoing call'
                              : 'Incoming call'}
                          </span>
                          <span className="text-[var(--pc-muted)] tabular-nums">
                            · {fmtTime(toMillis(entry.createdAt) || entry.clientCreatedAt)}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onCallBack(peerUid, 'audio')}
                        aria-label={`Call ${peerName}`}
                        className="p-2 rounded-full text-emerald-500 hover:bg-emerald-500/10"
                      >
                        <Phone className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeCall(entry.id)}
                        aria-label="Delete call log"
                        className="p-2 rounded-full text-[var(--pc-muted)] hover:text-rose-500 hover:bg-rose-500/10"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* New Call Modal */}
      {newCallModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setNewCallModalOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-bg)] overflow-hidden shadow-2xl">
            <div className="px-4 py-3 border-b border-[var(--pc-border)] flex items-center justify-between">
              <h3 className="font-display font-bold text-base">Start a New Call</h3>
              <button
                type="button"
                onClick={() => setNewCallModalOpen(false)}
                aria-label="Close"
                className="p-1.5 rounded-full hover:bg-[var(--pc-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto pc-scroll p-3 space-y-1.5">
              {mutualUids.length === 0 ? (
                <p className="p-6 text-center text-sm text-[var(--pc-muted)]">
                  Calling unlocks after a mutual accepted follow. Follow someone back to call them.
                </p>
              ) : (
                mutualUids.map((uid) => {
                  const u = usersMap[uid] || { uid, displayName: 'Contact' };
                  return (
                    <div
                      key={uid}
                      className="px-3 py-2.5 rounded-2xl hover:bg-[var(--pc-hover)] flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar src={u.photoURL} name={u.displayName} size="md" online={isOnline(uid)} />
                        <div className="min-w-0">
                          <div className="font-bold text-sm truncate flex items-center gap-1">
                            <span className="truncate">{u.displayName}</span>
                            {verifiedMap?.[uid] && <VerifiedBadge size={13} />}
                          </div>
                          <div className="text-xs text-[var(--pc-muted)] truncate">
                            @{u.username || uid.slice(0, 8)}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setNewCallModalOpen(false);
                          onCallBack(uid, 'audio');
                        }}
                        className="px-4 py-1.5 rounded-full bg-emerald-600 text-white text-xs font-bold shrink-0"
                      >
                        Call
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Schedule Call Modal */}
      {scheduleModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setScheduleModalOpen(false);
          }}
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleCreateSchedule}
            className="w-full max-w-md rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-bg)] overflow-hidden shadow-2xl"
          >
            <div className="px-4 py-3 border-b border-[var(--pc-border)] flex items-center justify-between">
              <h3 className="font-display font-bold text-base">Schedule a Call</h3>
              <button
                type="button"
                onClick={() => setScheduleModalOpen(false)}
                aria-label="Close"
                className="p-1.5 rounded-full hover:bg-[var(--pc-hover)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block text-xs text-[var(--pc-muted)] mb-1">Title</label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={schedTitle}
                  onChange={(e) => setSchedTitle(e.target.value)}
                  placeholder="Weekly catch-up"
                  className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-sm outline-none focus:border-[#1d9bf0]"
                />
              </div>
              <div>
                <label className="block text-xs text-[var(--pc-muted)] mb-1">Participant (optional)</label>
                <select
                  value={schedPeerUid}
                  onChange={(e) => setSchedPeerUid(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-sm outline-none"
                >
                  <option value="">Personal reminder (only me)</option>
                  {mutualUids.map((uid) => (
                    <option key={uid} value={uid}>
                      {usersMap[uid]?.displayName || uid}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs text-[var(--pc-muted)] mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={schedDate}
                    onChange={(e) => setSchedDate(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-sm outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--pc-muted)] mb-1">Time</label>
                  <input
                    type="time"
                    required
                    value={schedTime}
                    onChange={(e) => setSchedTime(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-sm outline-none"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs text-[var(--pc-muted)] mb-1">Duration (min)</label>
                  <input
                    type="number"
                    min={5}
                    max={240}
                    value={schedDuration}
                    onChange={(e) => setSchedDuration(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-sm outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--pc-muted)] mb-1">Type</label>
                  <select
                    value={schedType}
                    onChange={(e) => setSchedType(e.target.value as 'audio' | 'video')}
                    className="w-full h-10 px-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-sm outline-none"
                  >
                    <option value="audio">Audio</option>
                    <option value="video">Video / Audio</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs text-[var(--pc-muted)] mb-1">Notes</label>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={schedNotes}
                  onChange={(e) => setSchedNotes(e.target.value)}
                  placeholder="Optional agenda..."
                  className="w-full p-3 rounded-xl border border-[var(--pc-border)] bg-[var(--pc-surface)] text-sm outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setScheduleModalOpen(false)}
                  className="px-4 py-2 rounded-full border border-[var(--pc-border)] text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingSched}
                  className="px-5 py-2 rounded-full bg-[var(--pc-text)] text-[var(--pc-bg)] text-xs font-bold disabled:opacity-50"
                >
                  {savingSched ? 'Saving...' : 'Save Schedule'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export interface ActiveCallSession {
  id: string;
  chatId: string;
  peerUid: string;
  peerName: string;
  peerPhoto: string;
  direction: 'outgoing' | 'incoming';
  status: 'dialing' | 'ringing' | 'ice_checking' | 'connected' | 'reconnecting' | 'failed';
  startedAt: number;
  connectedAt: number;
  muted: boolean;
  speakerOn: boolean;
  audioRoute?: string;
  iceConnectionState?: string;
  candidatePairType?: string;
  iceTransportPolicy?: 'all' | 'relay';
  hasTurn?: boolean;
  relayFallbackUsed?: boolean;
  failureReason?: string;
  rttMs?: number | null;
}

interface CallOverlayProps {
  session: ActiveCallSession | null;
  elapsedSec: number;
  onAccept: () => void;
  onDecline: () => void;
  onHangup: () => void;
  onRetry?: (policy: 'all' | 'relay') => void;
  onFallbackVoiceNote?: (peerUid: string) => void;
  onDismissFailed?: () => void;
  onToggleMute: () => void;
  onToggleSpeaker: () => void;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  session,
  elapsedSec,
  onAccept,
  onDecline,
  onHangup,
  onRetry,
  onFallbackVoiceNote,
  onDismissFailed,
  onToggleMute,
  onToggleSpeaker,
}) => {
  if (!session) return null;
  const isIncomingRing = session.direction === 'incoming' && session.status === 'ringing';
  const isFailed = session.status === 'failed';
  const isChecking = session.status === 'ice_checking' || session.status === 'dialing';
  const isReconnecting = session.status === 'reconnecting';

  const statusLabel = (() => {
    if (session.status === 'connected') return fmtDur(elapsedSec);
    if (session.status === 'dialing') return 'Dialing...';
    if (isIncomingRing) return 'Incoming audio call...';
    if (session.status === 'ringing') return `Ringing · ${Math.max(0, 25 - elapsedSec)}s`;
    if (session.status === 'ice_checking') {
      return session.relayFallbackUsed
        ? 'Checking relay route (TURN)...'
        : 'Establishing direct audio route...';
    }
    if (session.status === 'reconnecting') return 'Reconnecting audio...';
    return session.failureReason || 'Call connection failed across networks.';
  })();

  const routeBadge =
    session.status === 'connected' && session.candidatePairType && session.candidatePairType !== 'unknown'
      ? `${session.candidatePairType.toUpperCase()}${session.rttMs ? ` · ${session.rttMs}ms` : ''}`
      : session.iceTransportPolicy === 'relay'
      ? 'RELAY MODE'
      : session.hasTurn
      ? 'TURN READY'
      : '';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Live audio call"
      className="fixed inset-0 z-50 h-[100dvh] bg-[#0b141a] text-white flex flex-col justify-between px-5 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] overflow-hidden"
    >
      <div className="flex flex-col items-center gap-1 pt-2 text-center">
        <span className="text-xs text-slate-300">Encrypted peer-to-peer WebRTC audio</span>
        {routeBadge && (
          <span className="text-[10px] font-semibold tracking-wider text-emerald-300/90 tabular-nums">
            {routeBadge}
            {session.audioRoute && session.audioRoute !== 'default' ? ` · ${session.audioRoute.toUpperCase()}` : ''}
          </span>
        )}
      </div>

      <div className="flex flex-col items-center text-center px-4">
        <div
          className={`mb-5 rounded-full ring-4 p-1 transition-colors ${
            isFailed
              ? 'ring-rose-500/40'
              : isReconnecting || isChecking
              ? 'ring-amber-400/40 animate-pulse'
              : 'ring-emerald-500/30'
          }`}
        >
          <Avatar src={session.peerPhoto} name={session.peerName} size="xl" />
        </div>
        <h3 className="font-display text-2xl font-bold">{session.peerName}</h3>
        <p
          className={`mt-2 text-sm tabular-nums max-w-xs ${
            isFailed
              ? 'text-rose-400 font-semibold'
              : isReconnecting || isChecking
              ? 'text-amber-300 font-medium'
              : 'text-emerald-400'
          }`}
        >
          {statusLabel}
        </p>
        {isFailed && !session.hasTurn && (
          <p className="mt-2 text-xs text-slate-400 max-w-xs leading-relaxed">
            Strict NAT/mobile networks require a TURN relay server. You can retry or send a voice note instead.
          </p>
        )}
      </div>

      <div className="max-w-sm w-full mx-auto bg-[#1f2c34] rounded-3xl p-5 flex items-center justify-around gap-2 flex-wrap">
        {isFailed ? (
          <>
            {onRetry && (
              <button
                type="button"
                onClick={() => onRetry(session.hasTurn ? 'relay' : 'all')}
                className="flex flex-col items-center gap-1.5 text-[11px] font-semibold"
              >
                <span className="w-12 h-12 rounded-full bg-emerald-600 hover:bg-emerald-500 flex items-center justify-center">
                  <Phone className="w-5 h-5" />
                </span>
                <span>{session.hasTurn ? 'Retry Relay' : 'Retry'}</span>
              </button>
            )}
            {onFallbackVoiceNote && (
              <button
                type="button"
                onClick={() => onFallbackVoiceNote(session.peerUid)}
                className="flex flex-col items-center gap-1.5 text-[11px] font-semibold"
              >
                <span className="w-12 h-12 rounded-full bg-[#1d9bf0] hover:bg-[#1a8cd8] flex items-center justify-center">
                  <Mic className="w-5 h-5" />
                </span>
                <span>Voice Note</span>
              </button>
            )}
            <button
              type="button"
              onClick={onDismissFailed || onHangup}
              className="flex flex-col items-center gap-1.5 text-[11px] font-semibold"
            >
              <span className="w-12 h-12 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center">
                <PhoneOff className="w-5 h-5" />
              </span>
              <span>Close</span>
            </button>
          </>
        ) : isIncomingRing ? (
          <>
            <button
              type="button"
              onClick={onDecline}
              className="flex flex-col items-center gap-2 text-xs font-medium"
            >
              <span className="w-14 h-14 rounded-full bg-rose-600 flex items-center justify-center">
                <PhoneOff className="w-6 h-6" />
              </span>
              <span>Decline</span>
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="flex flex-col items-center gap-2 text-xs font-medium"
            >
              <span className="w-14 h-14 rounded-full bg-emerald-500 flex items-center justify-center">
                <Phone className="w-6 h-6" />
              </span>
              <span>Accept</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onToggleSpeaker}
              aria-label="Toggle speaker"
              className={`w-12 h-12 rounded-full flex items-center justify-center ${
                session.speakerOn ? 'bg-white/20' : 'bg-white/5'
              }`}
            >
              {session.speakerOn ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={onToggleMute}
              aria-label="Toggle microphone"
              className={`w-12 h-12 rounded-full flex items-center justify-center ${
                session.muted ? 'bg-white/20' : 'bg-white/5'
              }`}
            >
              {session.muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>
            <button
              type="button"
              onClick={onHangup}
              aria-label="End call"
              className="w-14 h-14 rounded-full bg-rose-600 flex items-center justify-center"
            >
              <PhoneOff className="w-6 h-6" />
            </button>
          </>
        )}
      </div>
    </div>
  );
};
