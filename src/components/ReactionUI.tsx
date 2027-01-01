import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ThumbsUp, X } from 'lucide-react';
import { FB_REACTIONS, UserProfile } from '../types';
import { isReducedMotionPreferred, triggerHapticPulse } from '../utils/media';
import { ReactionSummary } from '../utils/reactions';
import { Avatar, VerifiedBadge } from './Avatar';

interface ReactionBarPopoverProps {
  open: boolean;
  anchorRect: DOMRect | null;
  activeEmoji: string | null;
  onSelect: (emoji: string) => void;
  onClose: () => void;
  onBarMouseEnter?: () => void;
  onBarMouseLeave?: () => void;
}

const BAR_WIDTH = 286;
const BAR_HEIGHT = 48;

export const ReactionBarPopover: React.FC<ReactionBarPopoverProps> = React.memo(
  ({ open, anchorRect, activeEmoji, onSelect, onClose, onBarMouseEnter, onBarMouseLeave }) => {
    const barRef = useRef<HTMLDivElement>(null);
    const [hoveredEmoji, setHoveredEmoji] = useState<string | null>(null);
    const reducedMotion = isReducedMotionPreferred();

    // Register dismiss listeners ONLY when open (avoids per-row global listeners)
    useEffect(() => {
      if (!open) {
        setHoveredEmoji(null);
        return;
      }
      const onPointerDown = (e: PointerEvent) => {
        if (barRef.current && !barRef.current.contains(e.target as Node)) {
          onClose();
        }
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
      };
      const onScrollOrResize = () => onClose();

      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('keydown', onKeyDown);
      window.addEventListener('resize', onScrollOrResize);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('resize', onScrollOrResize);
      };
    }, [open, onClose]);

    const findEmojiAtPoint = useCallback((clientX: number, clientY: number): string | null => {
      const el = document.elementFromPoint(clientX, clientY);
      const btn = el?.closest('[data-rxn-emoji]') as HTMLElement | null;
      return btn?.dataset.rxnEmoji || null;
    }, []);

    if (!open || !anchorRect || typeof document === 'undefined') return null;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const canPlaceAbove = anchorRect.top >= BAR_HEIGHT + 16;
    const top = canPlaceAbove
      ? Math.max(8, anchorRect.top - BAR_HEIGHT - 8)
      : Math.min(vh - BAR_HEIGHT - 8, anchorRect.bottom + 8);
    const idealLeft = anchorRect.left + anchorRect.width / 2 - BAR_WIDTH / 2;
    const left = Math.max(10, Math.min(vw - BAR_WIDTH - 10, idealLeft));

    return createPortal(
      <div
        ref={barRef}
        role="toolbar"
        aria-label="Choose a reaction"
        onMouseEnter={onBarMouseEnter}
        onMouseLeave={() => {
          setHoveredEmoji(null);
          onBarMouseLeave?.();
        }}
        onPointerMove={(e) => {
          const hit = findEmojiAtPoint(e.clientX, e.clientY);
          if (hit !== hoveredEmoji) setHoveredEmoji(hit);
        }}
        onPointerUp={(e) => {
          const hit = findEmojiAtPoint(e.clientX, e.clientY);
          if (hit && e.pointerType === 'touch') {
            e.preventDefault();
            onSelect(hit);
          }
        }}
        style={{
          position: 'fixed',
          top: `${top}px`,
          left: `${left}px`,
          width: `${BAR_WIDTH}px`,
          maxWidth: 'calc(100vw - 24px)',
          height: `${BAR_HEIGHT}px`,
          zIndex: 90,
        }}
        className={`flex items-center justify-between px-2 rounded-full bg-[var(--pc-surface)] border border-[var(--pc-border)] shadow-2xl select-none touch-none ${
          reducedMotion ? '' : 'animate-[pc-pop_160ms_cubic-bezier(0.22,1,0.36,1)]'
        }`}
      >
        {FB_REACTIONS.map((r) => {
          const isHovered = hoveredEmoji === r.emoji;
          const isActive = activeEmoji === r.emoji;
          return (
            <button
              key={r.key}
              type="button"
              data-rxn-emoji={r.emoji}
              aria-label={r.label}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(r.emoji);
              }}
              style={{
                transform: isHovered ? 'scale(1.38) translateY(-6px)' : isActive ? 'scale(1.12)' : 'scale(1)',
                transition: reducedMotion ? 'none' : 'transform 140ms cubic-bezier(0.22,1,0.36,1)',
              }}
              className={`relative w-10 h-10 rounded-full text-[22px] flex items-center justify-center cursor-pointer ${
                isActive ? 'bg-[#1d9bf0]/15 ring-1 ring-[#1d9bf0]/40' : ''
              }`}
            >
              {isHovered && (
                <span className="absolute -top-7 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full bg-slate-900/95 text-white text-[10px] font-bold whitespace-nowrap pointer-events-none shadow">
                  {r.label}
                </span>
              )}
              <span>{r.emoji}</span>
            </button>
          );
        })}
      </div>,
      document.body
    );
  }
);

interface ReactionTriggerProps {
  activeEmoji: string | null;
  totalCount?: number;
  variant: 'feed' | 'inbox';
  disabled?: boolean;
  onQuickToggle: () => void;
  onSelectEmoji: (emoji: string) => void;
  iconFallback?: React.ReactNode;
  className?: string;
}

export const ReactionTrigger: React.FC<ReactionTriggerProps> = React.memo(
  ({
    activeEmoji,
    totalCount = 0,
    variant,
    disabled = false,
    onQuickToggle,
    onSelectEmoji,
    iconFallback,
    className = '',
  }) => {
    const btnRef = useRef<HTMLButtonElement>(null);
    const [open, setOpen] = useState(false);
    const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
    const openTimerRef = useRef<number | null>(null);
    const closeTimerRef = useRef<number | null>(null);
    const longPressTimerRef = useRef<number | null>(null);
    const longPressedRef = useRef(false);

    const clearTimers = useCallback(() => {
      if (openTimerRef.current) {
        clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    }, []);

    useEffect(() => () => clearTimers(), [clearTimers]);

    const openPickerNow = useCallback(() => {
      if (disabled || !btnRef.current) return;
      setAnchorRect(btnRef.current.getBoundingClientRect());
      setOpen(true);
    }, [disabled]);

    const scheduleOpen = () => {
      if (disabled) return;
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (open) return;
      openTimerRef.current = window.setTimeout(openPickerNow, 260);
    };

    const scheduleClose = () => {
      if (openTimerRef.current) {
        clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      closeTimerRef.current = window.setTimeout(() => setOpen(false), 240);
    };

    const handlePointerDown = (e: React.PointerEvent) => {
      if (disabled) return;
      longPressedRef.current = false;
      if (e.pointerType === 'touch') {
        longPressTimerRef.current = window.setTimeout(() => {
          longPressedRef.current = true;
          triggerHapticPulse(14);
          openPickerNow();
        }, 360);
      }
    };

    const handlePointerUpOrCancel = () => {
      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    };

    const activeMeta = activeEmoji
      ? FB_REACTIONS.find((r) => r.emoji === activeEmoji) || FB_REACTIONS[0]
      : null;

    return (
      <>
        <button
          ref={btnRef}
          type="button"
          disabled={disabled}
          onMouseEnter={scheduleOpen}
          onMouseLeave={scheduleClose}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUpOrCancel}
          onPointerCancel={handlePointerUpOrCancel}
          onContextMenu={(e) => {
            if (e.shiftKey) return;
            e.preventDefault();
            openPickerNow();
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (longPressedRef.current) {
              longPressedRef.current = false;
              return;
            }
            setOpen(false);
            clearTimers();
            onQuickToggle();
          }}
          aria-label={activeMeta ? `${activeMeta.label} reaction` : 'React'}
          style={variant === 'feed' && activeMeta ? { color: activeMeta.color } : undefined}
          className={
            className ||
            (variant === 'feed'
              ? 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs font-semibold hover:bg-[#1d9bf0]/10 hover:text-[#1d9bf0] transition-colors select-none'
              : 'p-1 rounded-full text-[var(--pc-muted)] hover:text-[#1d9bf0] hover:bg-[#1d9bf0]/10 transition-colors select-none')
          }
        >
          {variant === 'feed' ? (
            <>
              {activeMeta ? (
                <span className="text-[15px] leading-none">{activeMeta.emoji}</span>
              ) : (
                iconFallback || <ThumbsUp className="w-4 h-4" />
              )}
              <span>
                {activeMeta ? activeMeta.label : 'Like'}
                {totalCount > 0 && !activeMeta ? '' : ''}
              </span>
            </>
          ) : activeMeta ? (
            <span className="text-sm leading-none">{activeMeta.emoji}</span>
          ) : (
            iconFallback || <ThumbsUp className="w-3.5 h-3.5" />
          )}
        </button>

        <ReactionBarPopover
          open={open}
          anchorRect={anchorRect}
          activeEmoji={activeEmoji}
          onSelect={(emoji) => {
            setOpen(false);
            clearTimers();
            onSelectEmoji(emoji);
          }}
          onClose={() => setOpen(false)}
          onBarMouseEnter={() => {
            if (closeTimerRef.current) {
              clearTimeout(closeTimerRef.current);
              closeTimerRef.current = null;
            }
          }}
          onBarMouseLeave={scheduleClose}
        />
      </>
    );
  }
);

interface ReactionSummaryClusterProps {
  summary: ReactionSummary;
  compact?: boolean;
  onClick?: () => void;
}

export const ReactionSummaryCluster: React.FC<ReactionSummaryClusterProps> = React.memo(
  ({ summary, compact = false, onClick }) => {
    if (summary.totalCount <= 0) return null;
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onClick?.();
        }}
        title={`${summary.totalCount} reaction${summary.totalCount === 1 ? '' : 's'}`}
        className={
          compact
            ? 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[var(--pc-surface)] border border-[var(--pc-border)] shadow-sm text-[11px] font-bold text-[var(--pc-text)] hover:scale-105 transition-transform'
            : 'inline-flex items-center gap-1.5 px-2 py-1 rounded-full hover:bg-[var(--pc-hover)] text-xs text-[var(--pc-muted)] transition-colors'
        }
      >
        <span className="inline-flex items-center -space-x-1">
          {summary.topTypes.map((emoji) => (
            <span
              key={emoji}
              className={`inline-flex items-center justify-center rounded-full bg-[var(--pc-bg)] ring-1 ring-[var(--pc-border)] ${
                compact ? 'w-4 h-4 text-[10px]' : 'w-[18px] h-[18px] text-[11px]'
              }`}
            >
              {emoji}
            </span>
          ))}
        </span>
        <span className="tabular-nums font-semibold">{summary.totalCount}</span>
      </button>
    );
  }
);

interface ReactorsModalProps {
  open: boolean;
  summary: ReactionSummary;
  usersMap: Record<string, UserProfile>;
  verifiedMap?: Record<string, boolean>;
  onOpenProfile: (uid: string) => void;
  onClose: () => void;
}

export const ReactorsModal: React.FC<ReactorsModalProps> = React.memo(
  ({ open, summary, usersMap, verifiedMap, onOpenProfile, onClose }) => {
    const [activeTab, setActiveTab] = useState<string>('all');

    useEffect(() => {
      if (!open) {
        setActiveTab('all');
        return;
      }
      const onEsc = (e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
      };
      document.addEventListener('keydown', onEsc);
      return () => document.removeEventListener('keydown', onEsc);
    }, [open, onClose]);

    const orderedTabs = useMemo(
      () =>
        FB_REACTIONS.filter((r) => (summary.countsByType[r.emoji] || 0) > 0).map((r) => ({
          emoji: r.emoji,
          label: r.label,
          count: summary.countsByType[r.emoji] || 0,
        })),
      [summary.countsByType]
    );

    if (!open || typeof document === 'undefined') return null;

    const list =
      activeTab === 'all' ? summary.allReactors : summary.reactorsByType[activeTab] || [];

    return createPortal(
      <div
        role="dialog"
        aria-modal="true"
        aria-label="People who reacted"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      >
        <div className="w-full max-w-md rounded-3xl border border-[var(--pc-border)] bg-[var(--pc-bg)] shadow-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--pc-border)] flex items-center justify-between">
            <h3 className="font-display text-base font-extrabold">Reactions</h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close reactions list"
              className="p-1.5 rounded-full hover:bg-[var(--pc-hover)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="px-3 py-2 border-b border-[var(--pc-border)] flex items-center gap-1.5 overflow-x-auto pc-scroll">
            <button
              type="button"
              onClick={() => setActiveTab('all')}
              className={`px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap transition-colors ${
                activeTab === 'all'
                  ? 'bg-[#1d9bf0] text-white'
                  : 'text-[var(--pc-muted)] hover:bg-[var(--pc-hover)]'
              }`}
            >
              All ({summary.totalCount})
            </button>
            {orderedTabs.map((t) => (
              <button
                key={t.emoji}
                type="button"
                onClick={() => setActiveTab(t.emoji)}
                className={`px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap flex items-center gap-1 transition-colors ${
                  activeTab === t.emoji
                    ? 'bg-[#1d9bf0] text-white'
                    : 'text-[var(--pc-muted)] hover:bg-[var(--pc-hover)]'
                }`}
              >
                <span>{t.emoji}</span>
                <span className="tabular-nums">{t.count}</span>
              </button>
            ))}
          </div>

          <div className="max-h-80 overflow-y-auto pc-scroll divide-y divide-[var(--pc-border)]">
            {list.length === 0 ? (
              <p className="p-6 text-center text-sm text-[var(--pc-muted)]">No reactions yet.</p>
            ) : (
              list.map((r) => {
                const u = usersMap[r.uid] || { uid: r.uid, displayName: 'PulseChat User' };
                return (
                  <button
                    key={`${r.uid}_${r.emoji}`}
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenProfile(r.uid);
                    }}
                    className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--pc-hover)]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar src={u.photoURL} name={u.displayName} size="sm" />
                      <div className="min-w-0">
                        <div className="text-sm font-bold truncate flex items-center gap-1">
                          <span className="truncate">{u.displayName}</span>
                          {verifiedMap?.[r.uid] && <VerifiedBadge size={14} />}
                        </div>
                        <div className="text-xs text-[var(--pc-muted)] truncate">
                          @{u.username || r.uid.slice(0, 8)}
                        </div>
                      </div>
                    </div>
                    <span className="text-lg shrink-0">{r.emoji}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>,
      document.body
    );
  }
);
