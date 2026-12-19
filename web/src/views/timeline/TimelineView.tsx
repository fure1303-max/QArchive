import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowLeft,
  Calendar,
  Images,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
} from 'lucide-react';
import { api } from '../../api/client';
import type {
  ArchiveSummary,
  ChatMessage,
  JumpTarget,
  LightboxMedia,
} from '../../types/api';
import { formatCount, formatDateDay } from '../../utils/format';
import { MessageRow } from './MessageRow';
import { QuickBookmarkModal } from './QuickBookmarkModal';

export interface TimelineViewProps {
  archiveId: string;
  archive: ArchiveSummary;
  jumpTarget: JumpTarget | null;
  onOpenMember: (uin: number) => void;
  onOpenLightbox: (media: LightboxMedia) => void;
  avatarVersion: number;
  returnLabel?: string | null;
  onReturn?: () => void;
  onQuickSearch?: () => void;
  onQuickGallery?: () => void;
}

const PAGE_LIMIT = 60;
const TIME_GAP_SECONDS = 300; // 5 minutes

function shouldShowTimeSeparator(
  prev: ChatMessage | undefined,
  curr: ChatMessage,
): boolean {
  if (!prev) return true;
  if (prev.date_day && curr.date_day && prev.date_day !== curr.date_day) {
    return true;
  }
  return Math.abs(curr.timestamp - prev.timestamp) > TIME_GAP_SECONDS;
}

export const TimelineView: React.FC<TimelineViewProps> = ({
  archiveId,
  archive,
  jumpTarget,
  onOpenMember,
  onOpenLightbox,
  avatarVersion,
  returnLabel,
  onReturn,
  onQuickSearch,
  onQuickGallery,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasOlder, setHasOlder] = useState(false);
  const [hasNewer, setHasNewer] = useState(false);
  const [firstId, setFirstId] = useState<number | null>(null);
  const [lastId, setLastId] = useState<number | null>(null);

  const [initialLoading, setInitialLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [highlightMsgId, setHighlightMsgId] = useState<number | null>(null);
  const [highlightKey, setHighlightKey] = useState(0);

  const [visibleDate, setVisibleDate] = useState<string>('');
  const [showFloatingDate, setShowFloatingDate] = useState(false);
  const [dateInput, setDateInput] = useState<string>('');
  const [bookmarkTarget, setBookmarkTarget] = useState<ChatMessage | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const loadingOlderRef = useRef(false);
  const loadingNewerRef = useRef(false);
  const lastHandledNonceRef = useRef<number | null>(null);
  const lastArchiveIdRef = useRef<string | null>(null);

  // Suppress auto infinite-scroll triggers briefly during programmatic jumps
  const suppressAutoLoadUntilRef = useRef(0);
  // Keep jumped anchor / bottom pinned while async images & thumbnails finish decoding
  const activePinRef = useRef<
    | { kind: 'anchor'; msgId: number; expiresAt: number }
    | { kind: 'bottom'; expiresAt: number }
    | null
  >(null);

  // Scroll positioning instructions executed right after DOM commit
  const pendingScrollRef = useRef<
    | { kind: 'bottom' }
    | { kind: 'top' }
    | { kind: 'preserve-prepend'; prevScrollHeight: number; prevScrollTop: number }
    | { kind: 'anchor'; msgId: number }
    | null
  >(null);

  const floatingTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const dateMeasureRafRef = useRef<number | null>(null);

  const minDate = useMemo(
    () => (archive.first_ts ? formatDateDay(archive.first_ts) : ''),
    [archive.first_ts],
  );
  const maxDate = useMemo(
    () => (archive.last_ts ? formatDateDay(archive.last_ts) : ''),
    [archive.last_ts],
  );

  const showToastMessage = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 2400);
  }, []);

  const centerElementInContainer = useCallback(
    (container: HTMLDivElement, msgId: number, smooth = false): boolean => {
      const targetEl = container.querySelector<HTMLElement>(
        `[data-msg-id="${msgId}"]`,
      );
      if (!targetEl) return false;
      const containerRect = container.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const offsetWithinScroll = targetRect.top - containerRect.top + container.scrollTop;
      const desiredTop = Math.max(
        0,
        offsetWithinScroll - Math.max(0, (container.clientHeight - targetRect.height) / 2),
      );
      if (smooth) {
        container.scrollTo({ top: desiredTop, behavior: 'smooth' });
      } else {
        container.scrollTop = desiredTop;
      }
      return true;
    },
    [],
  );

  const triggerHighlight = useCallback((msgId: number) => {
    if (highlightTimerRef.current) {
      window.clearTimeout(highlightTimerRef.current);
    }
    setHighlightMsgId(msgId);
    setHighlightKey((k) => k + 1);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightMsgId((cur) => (cur === msgId ? null : cur));
    }, 4500);
  }, []);

  const releasePinOnUserInteract = useCallback(() => {
    activePinRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      if (floatingTimerRef.current) window.clearTimeout(floatingTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      if (dateMeasureRafRef.current) window.cancelAnimationFrame(dateMeasureRafRef.current);
    };
  }, []);

  // Keep jumped anchor / bottom locked when images above finish async decoding
  useEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const pin = activePinRef.current;
      const container = scrollRef.current;
      if (!pin || !container) return;
      if (performance.now() > pin.expiresAt) {
        activePinRef.current = null;
        return;
      }
      if (pin.kind === 'anchor') {
        suppressAutoLoadUntilRef.current = Math.max(
          suppressAutoLoadUntilRef.current,
          performance.now() + 250,
        );
        centerElementInContainer(container, pin.msgId, false);
      } else if (pin.kind === 'bottom') {
        suppressAutoLoadUntilRef.current = Math.max(
          suppressAutoLoadUntilRef.current,
          performance.now() + 250,
        );
        container.scrollTop = container.scrollHeight;
      }
    });
    ro.observe(contentEl);
    return () => ro.disconnect();
  }, [centerElementInContainer]);

  // Preserve scroll position on prepend or scroll to target after messages update
  useLayoutEffect(() => {
    if (initialLoading) return;
    const action = pendingScrollRef.current;
    const container = scrollRef.current;
    if (!action || !container) return;
    pendingScrollRef.current = null;

    if (action.kind === 'preserve-prepend') {
      const delta = container.scrollHeight - action.prevScrollHeight;
      container.scrollTop = action.prevScrollTop + delta;
    } else if (action.kind === 'bottom') {
      suppressAutoLoadUntilRef.current = performance.now() + 900;
      activePinRef.current = { kind: 'bottom', expiresAt: performance.now() + 1400 };
      container.scrollTop = container.scrollHeight;
    } else if (action.kind === 'top') {
      suppressAutoLoadUntilRef.current = performance.now() + 900;
      activePinRef.current = null;
      container.scrollTop = 0;
    } else if (action.kind === 'anchor') {
      suppressAutoLoadUntilRef.current = performance.now() + 1100;
      activePinRef.current = {
        kind: 'anchor',
        msgId: action.msgId,
        expiresAt: performance.now() + 1800,
      };
      centerElementInContainer(container, action.msgId, false);
    }
  }, [messages, highlightKey, initialLoading, centerElementInContainer]);

  const loadLatest = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    loadingOlderRef.current = false;
    loadingNewerRef.current = false;
    setLoadingOlder(false);
    setLoadingNewer(false);
    setInitialLoading(true);
    setError(null);
    setHighlightMsgId(null);

    try {
      const res = await api.getTimeline(archiveId, { limit: PAGE_LIMIT });
      if (seq !== requestSeqRef.current) return;
      pendingScrollRef.current = { kind: 'bottom' };
      setMessages(res.messages);
      setHasOlder(res.has_older);
      setHasNewer(res.has_newer);
      setFirstId(res.first_id);
      setLastId(res.last_id);
      const lastMsg = res.messages[res.messages.length - 1];
      if (lastMsg?.date_day) {
        setVisibleDate(lastMsg.date_day);
        setDateInput(lastMsg.date_day);
      }
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载时间线失败');
    } finally {
      if (seq === requestSeqRef.current) {
        setInitialLoading(false);
      }
    }
  }, [archiveId]);

  const jumpToDateDay = useCallback(
    async (dateDay: string) => {
      if (!dateDay) return;
      const seq = ++requestSeqRef.current;
      loadingOlderRef.current = false;
      loadingNewerRef.current = false;
      setLoadingOlder(false);
      setLoadingNewer(false);
      setInitialLoading(true);
      setError(null);
      setHighlightMsgId(null);
      setDateInput(dateDay);

      try {
        const res = await api.getTimeline(archiveId, {
          date_day: dateDay,
          limit: PAGE_LIMIT,
        });
        if (seq !== requestSeqRef.current) return;
        pendingScrollRef.current = { kind: 'top' };
        setMessages(res.messages);
        setHasOlder(res.has_older);
        setHasNewer(res.has_newer);
        setFirstId(res.first_id);
        setLastId(res.last_id);
        const firstMsg = res.messages[0];
        if (firstMsg?.date_day) {
          setVisibleDate(firstMsg.date_day);
        } else {
          setVisibleDate(dateDay);
        }
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : '按日期跳转失败');
      } finally {
        if (seq === requestSeqRef.current) {
          setInitialLoading(false);
        }
      }
    },
    [archiveId],
  );

  const jumpToContext = useCallback(
    async (params: { msgId?: number; msgSeq?: number }) => {
      const seq = ++requestSeqRef.current;
      loadingOlderRef.current = false;
      loadingNewerRef.current = false;
      setLoadingOlder(false);
      setLoadingNewer(false);
      setInitialLoading(true);
      setError(null);

      try {
        const res = await api.getContext(archiveId, {
          msg_id: params.msgId,
          msg_seq: params.msgSeq,
          before: 30,
          after: 30,
        });
        if (seq !== requestSeqRef.current) return;
        pendingScrollRef.current = { kind: 'anchor', msgId: res.anchor_id };
        setMessages(res.messages);
        setHasOlder(res.has_older);
        setHasNewer(res.has_newer);
        setFirstId(res.first_id);
        setLastId(res.last_id);
        triggerHighlight(res.anchor_id);
        const anchorMsg = res.messages.find((m) => m.id === res.anchor_id);
        if (anchorMsg?.date_day) {
          setVisibleDate(anchorMsg.date_day);
          setDateInput(anchorMsg.date_day);
        }
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        const msg =
          err instanceof Error ? err.message : '目标消息不存在或不在当前存档中';
        showToastMessage(msg);
      } finally {
        if (seq === requestSeqRef.current) {
          setInitialLoading(false);
        }
      }
    },
    [archiveId, showToastMessage, triggerHighlight],
  );

  // Unified effect for archive switching and external jumpTarget
  useEffect(() => {
    const archiveChanged = lastArchiveIdRef.current !== archiveId;
    lastArchiveIdRef.current = archiveId;

    if (jumpTarget && jumpTarget.nonce !== lastHandledNonceRef.current) {
      lastHandledNonceRef.current = jumpTarget.nonce;
      if (jumpTarget.msgId !== undefined || jumpTarget.msgSeq !== undefined) {
        void jumpToContext({
          msgId: jumpTarget.msgId,
          msgSeq: jumpTarget.msgSeq,
        });
        return;
      }
      if (jumpTarget.dateDay) {
        void jumpToDateDay(jumpTarget.dateDay);
        return;
      }
    }

    if (archiveChanged) {
      void loadLatest();
    }
  }, [archiveId, jumpTarget, jumpToContext, jumpToDateDay, loadLatest]);

  const loadOlder = useCallback(async () => {
    if (loadingOlderRef.current || !hasOlder || firstId === null) return;
    const container = scrollRef.current;
    const seq = requestSeqRef.current;
    loadingOlderRef.current = true;
    setLoadingOlder(true);

    try {
      const res = await api.getTimeline(archiveId, {
        before_id: firstId,
        limit: PAGE_LIMIT,
      });
      if (seq !== requestSeqRef.current) return;
      if (res.messages.length > 0) {
        if (container) {
          pendingScrollRef.current = {
            kind: 'preserve-prepend',
            prevScrollHeight: container.scrollHeight,
            prevScrollTop: container.scrollTop,
          };
        }
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const uniqueOlder = res.messages.filter((m) => !existingIds.has(m.id));
          return [...uniqueOlder, ...prev];
        });
        setFirstId(res.first_id);
      }
      setHasOlder(res.has_older);
    } catch (err) {
      if (seq === requestSeqRef.current) {
        showToastMessage(err instanceof Error ? err.message : '加载更早消息失败');
      }
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [archiveId, firstId, hasOlder, showToastMessage]);

  const loadNewer = useCallback(async () => {
    if (loadingNewerRef.current || !hasNewer || lastId === null) return;
    const seq = requestSeqRef.current;
    loadingNewerRef.current = true;
    setLoadingNewer(true);

    try {
      const res = await api.getTimeline(archiveId, {
        after_id: lastId,
        limit: PAGE_LIMIT,
      });
      if (seq !== requestSeqRef.current) return;
      if (res.messages.length > 0) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const uniqueNewer = res.messages.filter((m) => !existingIds.has(m.id));
          return [...prev, ...uniqueNewer];
        });
        setLastId(res.last_id);
      }
      setHasNewer(res.has_newer);
    } catch (err) {
      if (seq === requestSeqRef.current) {
        showToastMessage(err instanceof Error ? err.message : '加载更新消息失败');
      }
    } finally {
      loadingNewerRef.current = false;
      setLoadingNewer(false);
    }
  }, [archiveId, hasNewer, lastId, showToastMessage]);

  // Jump when clicking a reply quote box inside a bubble
  const handleJumpToReply = useCallback(
    (replySeq: number, msgId?: number) => {
      // Fast path: target message is already rendered in the current window
      const existing = messages.find(
        (m) => (msgId && m.id === msgId) || (replySeq > 0 && m.msg_seq === replySeq),
      );
      if (existing && scrollRef.current) {
        suppressAutoLoadUntilRef.current = performance.now() + 900;
        activePinRef.current = null;
        if (centerElementInContainer(scrollRef.current, existing.id, true)) {
          triggerHighlight(existing.id);
          return;
        }
      }

      void jumpToContext(msgId ? { msgId } : { msgSeq: replySeq });
    },
    [messages, jumpToContext, centerElementInContainer, triggerHighlight],
  );

  // Measure the topmost visible message date for the floating date pill
  const updateVisibleDateFromScroll = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    const containerTop = container.getBoundingClientRect().top;
    const nodes = container.querySelectorAll<HTMLElement>('[data-date-day]');
    for (let i = 0; i < nodes.length; i += 1) {
      const rect = nodes[i].getBoundingClientRect();
      if (rect.bottom >= containerTop + 16) {
        const day = nodes[i].dataset.dateDay;
        if (day) {
          setVisibleDate(day);
        }
        break;
      }
    }
  }, []);

  const handleScroll = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;

    // Show floating date pill while actively scrolling
    setShowFloatingDate(true);
    if (floatingTimerRef.current) {
      window.clearTimeout(floatingTimerRef.current);
    }
    floatingTimerRef.current = window.setTimeout(() => {
      setShowFloatingDate(false);
    }, 1200);

    if (dateMeasureRafRef.current === null) {
      dateMeasureRafRef.current = window.requestAnimationFrame(() => {
        dateMeasureRafRef.current = null;
        updateVisibleDateFromScroll();
      });
    }

    // Do not hijack programmatic jumps or initial anchor centering
    if (performance.now() < suppressAutoLoadUntilRef.current) {
      return;
    }

    // Near top -> load older messages
    if (container.scrollTop < 220 && hasOlder && !loadingOlderRef.current) {
      void loadOlder();
    }

    // Near bottom -> load newer messages
    const distToBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distToBottom < 260 && hasNewer && !loadingNewerRef.current) {
      void loadNewer();
    }
  }, [hasOlder, hasNewer, loadOlder, loadNewer, updateVisibleDateFromScroll]);

  const handleDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setDateInput(val);
    if (val) {
      void jumpToDateDay(val);
    }
  };

  return (
    <div className="relative flex flex-col h-full w-full bg-[var(--qa-bg)] overflow-hidden">
      {/* Top sticky chat header bar */}
      <header className="shrink-0 z-20 flex items-center justify-between gap-3 px-4 sm:px-6 h-14 border-b border-[var(--qa-border)] bg-[var(--qa-surface)]">
        <div className="min-w-0 flex items-center gap-2.5">
          {returnLabel && onReturn && (
            <button
              type="button"
              onClick={onReturn}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--qa-accent-soft)] hover:bg-[var(--qa-accent)] text-[var(--qa-accent)] hover:text-white px-3 py-1.5 text-[12px] font-medium transition-colors shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
              <span className="max-w-[140px] truncate">{returnLabel}</span>
            </button>
          )}
          <div className="min-w-0">
            <h1 className="text-[15px] font-semibold text-[var(--qa-text)] truncate leading-snug">
              {archive.group_name}
            </h1>
            <p className="text-[11.5px] text-[var(--qa-text-muted)] truncate leading-tight mt-0.5">
              {formatCount(archive.total_messages)} 条消息 · {formatCount(archive.members_count)} 位群友
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onQuickSearch && (
            <button
              type="button"
              onClick={onQuickSearch}
              title="搜索聊天记录"
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface-2)] hover:border-[var(--qa-accent)]/60 hover:text-[var(--qa-accent)] px-2.5 py-1.5 text-[12px] text-[var(--qa-text-secondary)] transition-colors"
            >
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">搜索</span>
            </button>
          )}

          {onQuickGallery && (
            <button
              type="button"
              onClick={onQuickGallery}
              title="查看群相册与媒体"
              className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface-2)] hover:border-[var(--qa-accent)]/60 hover:text-[var(--qa-accent)] px-2.5 py-1.5 text-[12px] text-[var(--qa-text-secondary)] transition-colors"
            >
              <Images className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">相册</span>
            </button>
          )}

          {/* Quick date jump input */}
          <label
            className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface-2)] px-2.5 py-1.5 text-[12px] text-[var(--qa-text-secondary)] hover:border-[var(--qa-accent)]/60 transition-colors cursor-pointer"
            title="按日期快速跳转"
          >
            <Calendar className="w-3.5 h-3.5 text-[var(--qa-text-muted)] shrink-0" />
            <input
              type="date"
              value={dateInput}
              min={minDate || undefined}
              max={maxDate || undefined}
              onChange={handleDateChange}
              aria-label="选择跳转日期"
              className="bg-transparent text-[12px] text-[var(--qa-text)] outline-none cursor-pointer w-[112px]"
            />
          </label>

          {/* Back to latest button when viewing historical window */}
          {hasNewer && (
            <button
              type="button"
              onClick={() => void loadLatest()}
              className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--qa-accent)] hover:bg-[var(--qa-accent-hover)] text-white px-3 py-1.5 text-[12px] font-medium transition-colors shadow-sm"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" />
              <span>回到最新</span>
            </button>
          )}
        </div>
      </header>

      {/* Floating date pill while scrolling */}
      <div
        className={[
          'pointer-events-none absolute top-[66px] left-1/2 -translate-x-1/2 z-10 transition-all duration-200',
          showFloatingDate && visibleDate
            ? 'opacity-100 translate-y-0'
            : 'opacity-0 -translate-y-1',
        ].join(' ')}
      >
        <div className="rounded-full border border-[var(--qa-border)] bg-[var(--qa-surface)]/95 backdrop-blur-sm px-3.5 py-1 text-[12px] font-medium text-[var(--qa-text-secondary)] shadow-sm tabular-nums">
          {visibleDate}
        </div>
      </div>

      {/* Main chat scroll viewport */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={releasePinOnUserInteract}
        onTouchStart={releasePinOnUserInteract}
        onPointerDown={releasePinOnUserInteract}
        className="flex-1 overflow-y-auto overflow-x-hidden"
      >
        <div ref={contentRef} className="mx-auto w-full max-w-[920px] pb-8 pt-2">
          {/* Top older-messages indicator */}
          {!initialLoading && !error && messages.length > 0 && (
            <div className="flex justify-center py-3">
              {loadingOlder ? (
                <div className="inline-flex items-center gap-1.5 text-[12px] text-[var(--qa-text-muted)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在加载更早的消息...</span>
                </div>
              ) : hasOlder ? (
                <button
                  type="button"
                  onClick={() => void loadOlder()}
                  className="text-[12px] text-[var(--qa-accent)] hover:underline px-3 py-1 rounded-full hover:bg-[var(--qa-accent-soft)] transition-colors"
                >
                  加载更早的消息
                </button>
              ) : (
                <span className="text-[11.5px] text-[var(--qa-text-muted)] select-none">
                  已到达最早的一条记录
                </span>
              )}
            </div>
          )}

          {/* Initial loading state */}
          {initialLoading && (
            <div className="flex flex-col items-center justify-center py-24 gap-3 text-[var(--qa-text-muted)]">
              <Loader2 className="w-6 h-6 animate-spin text-[var(--qa-accent)]" />
              <span className="text-[13px]">正在加载聊天记录...</span>
            </div>
          )}

          {/* Error state */}
          {!initialLoading && error && (
            <div className="flex flex-col items-center justify-center py-24 gap-3 text-center px-6">
              <AlertCircle className="w-7 h-7 text-red-500/80" />
              <p className="text-[13.5px] text-[var(--qa-text-secondary)]">{error}</p>
              <button
                type="button"
                onClick={() => void loadLatest()}
                className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--qa-text)] hover:border-[var(--qa-accent)] transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>重新加载</span>
              </button>
            </div>
          )}

          {/* Empty state */}
          {!initialLoading && !error && messages.length === 0 && (
            <div className="flex flex-col items-center justify-center py-24 gap-2.5 text-[var(--qa-text-muted)]">
              <MessageSquare className="w-8 h-8 opacity-45" />
              <p className="text-[13.5px]">该日期范围内没有消息记录</p>
              <button
                type="button"
                onClick={() => void loadLatest()}
                className="mt-1 text-[12.5px] text-[var(--qa-accent)] hover:underline"
              >
                返回最新消息
              </button>
            </div>
          )}

          {/* Message rows */}
          {!initialLoading &&
            !error &&
            messages.map((msg, idx) => (
              <MessageRow
                key={msg.id}
                archiveId={archiveId}
                message={msg}
                showTimeSeparator={shouldShowTimeSeparator(messages[idx - 1], msg)}
                isHighlighted={highlightMsgId === msg.id}
                highlightKey={highlightKey}
                avatarVersion={avatarVersion}
                onOpenMember={onOpenMember}
                onOpenLightbox={onOpenLightbox}
                onJumpToReply={handleJumpToReply}
                onBookmark={setBookmarkTarget}
              />
            ))}

          {/* Bottom newer-messages indicator */}
          {!initialLoading && !error && messages.length > 0 && hasNewer && (
            <div className="flex justify-center py-4">
              {loadingNewer ? (
                <div className="inline-flex items-center gap-1.5 text-[12px] text-[var(--qa-text-muted)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在加载后续消息...</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => void loadNewer()}
                  className="text-[12px] text-[var(--qa-accent)] hover:underline px-3 py-1 rounded-full hover:bg-[var(--qa-accent-soft)] transition-colors"
                >
                  加载后续消息
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Subtle floating toast */}
      {toast && (
        <div className="pointer-events-none absolute bottom-5 left-1/2 -translate-x-1/2 z-30">
          <div className="rounded-full bg-black/75 dark:bg-white/15 backdrop-blur-md text-white px-4 py-1.5 text-[12.5px] shadow-lg">
            {toast}
          </div>
        </div>
      )}

      {/* Quick Bookmark Modal */}
      {bookmarkTarget && (
        <QuickBookmarkModal
          archiveId={archiveId}
          message={bookmarkTarget}
          onClose={() => setBookmarkTarget(null)}
          onSaved={() => showToastMessage('已收藏到名场面')}
        />
      )}
    </div>
  );
};
