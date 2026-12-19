import React, { memo, useState } from 'react';
import { Bookmark, Check, Copy, Hash } from 'lucide-react';
import { avatarUrl } from '../../api/client';
import { Avatar } from '../../components/common/Avatar';
import type { ChatMessage, LightboxMedia, ReactionItem } from '../../types/api';
import { formatChatTime, formatFullDateTime } from '../../utils/format';
import {
  hasReplyQuote,
  isBorderlessMessage,
  MessageSegments,
} from './MessageSegments';
import { ReplyQuoteBox } from './ReplyQuoteBox';

export interface MessageRowProps {
  archiveId: string;
  message: ChatMessage;
  showTimeSeparator: boolean;
  isHighlighted: boolean;
  highlightKey: number;
  avatarVersion: number;
  onOpenMember: (uin: number) => void;
  onOpenLightbox: (media: LightboxMedia) => void;
  onJumpToReply: (replySeq: number, msgId?: number) => void;
  onBookmark: (message: ChatMessage) => void;
}

function renderReactionGlyph(item: ReactionItem): string {
  // NTQQ emoji_type === 2 represents Unicode emoji codepoint in decimal
  if (item.emoji_type === 2 && /^\d+$/.test(item.emoji_id)) {
    const cp = Number(item.emoji_id);
    if (cp >= 0x100 && cp <= 0x10ffff) {
      try {
        return String.fromCodePoint(cp);
      } catch {
        // fallback below
      }
    }
  }
  return `☺ ${item.emoji_id}`;
}

function buildAvatarSrc(
  archiveId: string,
  message: ChatMessage,
  avatarVersion: number,
): string {
  if (message.sender_uin <= 0) return '';
  const base = message.avatar_url || avatarUrl(archiveId, message.sender_uin);
  if (avatarVersion > 1) {
    return `${base}${base.includes('?') ? '&' : '?'}av=${avatarVersion}`;
  }
  return base;
}

function formatShortHms(ts: number): string {
  if (!ts || ts <= 0) return '';
  const d = new Date(ts * 1000);
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function copyTextFallback(text: string): Promise<void> {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return new Promise((resolve) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch {
      // ignore
    }
    document.body.removeChild(ta);
    resolve();
  });
}

const MessageRowInner: React.FC<MessageRowProps> = ({
  archiveId,
  message,
  showTimeSeparator,
  isHighlighted,
  highlightKey,
  avatarVersion,
  onOpenMember,
  onOpenLightbox,
  onJumpToReply,
  onBookmark,
}) => {
  const [copiedKind, setCopiedKind] = useState<'text' | 'meta' | null>(null);

  const handleCopy = (kind: 'text' | 'meta') => {
    const payload =
      kind === 'text'
        ? message.plain_text || ''
        : `[${formatFullDateTime(message.timestamp)}] ${message.sender_name} (#${message.id})`;
    copyTextFallback(payload).then(() => {
      setCopiedKind(kind);
      window.setTimeout(() => {
        setCopiedKind((prev) => (prev === kind ? null : prev));
      }, 1400);
    });
  };

  const timeLabel = formatChatTime(message.timestamp) || message.date_day;
  const isSystem = message.msg_type === 'system';

  if (isSystem) {
    return (
      <div
        data-msg-id={message.id}
        data-date-day={message.date_day}
        className="px-4 sm:px-6"
      >
        {showTimeSeparator && timeLabel && (
          <div className="flex justify-center py-3 select-none">
            <span className="text-[11.5px] leading-none text-[var(--qa-text-muted)] px-2.5 py-1 rounded-full">
              {timeLabel}
            </span>
          </div>
        )}
        <div
          key={isHighlighted ? `hl-${highlightKey}` : 'sys'}
          className={[
            'flex justify-center py-1.5 px-2',
            isHighlighted ? 'qa-anchor-highlight' : '',
          ].join(' ')}
        >
          <span className="text-[12px] leading-[1.45] text-[var(--qa-text-muted)] text-center max-w-[560px] break-words">
            {message.plain_text ||
              message.segments
                .map((s) => ('text' in s && s.text ? s.text : ''))
                .filter(Boolean)
                .join(' ') ||
              '[系统消息]'}
          </span>
        </div>
      </div>
    );
  }

  const borderless = isBorderlessMessage(message);
  const showReply = hasReplyQuote(message);
  const canOpenMember = message.sender_uin > 0;
  const avatarSrc = buildAvatarSrc(archiveId, message, avatarVersion);

  // Subtle QQ role pill: NTQQ group_member3 uses role=3 for admin (e.g. Q群管家),
  // while role=4 is the default regular member in real archives.
  const roleBadge =
    message.sender_role === 3
      ? {
          label: '管理员',
          cls: 'bg-[#00B8A9]/15 text-[#008C80] dark:bg-[#2DD4BF]/15 dark:text-[#2DD4BF]',
        }
      : null;

  return (
    <div
      data-msg-id={message.id}
      data-date-day={message.date_day}
      className="px-4 sm:px-6"
    >
      {showTimeSeparator && timeLabel && (
        <div className="flex justify-center pt-4 pb-2.5 select-none">
          <span className="text-[11.5px] leading-none text-[var(--qa-text-muted)] px-2.5 py-1 rounded-full">
            {timeLabel}
          </span>
        </div>
      )}

      <div
        key={isHighlighted ? `hl-${highlightKey}` : 'row'}
        className={[
          'group relative flex items-start gap-2.5 py-[6px] -mx-2 px-2 transition-colors',
          isHighlighted ? 'qa-anchor-highlight' : '',
        ].join(' ')}
      >
        {/* Left circular 38px avatar */}
        <div className="pt-0.5 shrink-0">
          <Avatar
            src={avatarSrc}
            name={message.sender_name}
            size={38}
            onClick={canOpenMember ? () => onOpenMember(message.sender_uin) : undefined}
          />
        </div>

        {/* Right column: sender name + bubble + reactions */}
        <div className="flex flex-col items-start min-w-0 flex-1 max-w-[calc(100%-52px)]">
          {/* Sender meta line */}
          <div className="flex items-center gap-1.5 mb-[4px] max-w-full">
            {roleBadge && (
              <span
                className={`inline-flex items-center px-1.5 py-[1px] rounded-[4px] text-[10px] font-medium leading-[1.4] shrink-0 select-none ${roleBadge.cls}`}
              >
                {roleBadge.label}
              </span>
            )}
            {canOpenMember ? (
              <button
                type="button"
                onClick={() => onOpenMember(message.sender_uin)}
                className="text-[12px] leading-[1.3] text-[var(--qa-text-muted)] hover:text-[var(--qa-accent)] transition-colors truncate max-w-[280px] sm:max-w-[380px] text-left cursor-pointer"
                title={`查看 ${message.sender_name} (${message.sender_uin})`}
              >
                {message.sender_name}
              </button>
            ) : (
              <span className="text-[12px] leading-[1.3] text-[var(--qa-text-muted)] truncate max-w-[280px]">
                {message.sender_name}
              </span>
            )}
            <span className="text-[11px] leading-none text-[var(--qa-text-muted)]/65 opacity-0 group-hover:opacity-100 transition-opacity select-none shrink-0 tabular-nums">
              {formatShortHms(message.timestamp)}
            </span>
          </div>

          {/* Bubble + Hover Toolbar */}
          <div className="flex items-center gap-2 max-w-full">
            <div className="min-w-0 max-w-[min(100%,640px)]">
              {borderless ? (
                <MessageSegments
                  archiveId={archiveId}
                  message={message}
                  onOpenMember={onOpenMember}
                  onOpenLightbox={onOpenLightbox}
                  inBubble={false}
                />
              ) : (
                <div className="bg-[var(--qa-bubble)] rounded-[12px] px-3.5 py-2.5 text-[var(--qa-text)] max-w-full">
                  {showReply && (
                    <ReplyQuoteBox
                      message={message}
                      onJumpToReply={onJumpToReply}
                    />
                  )}
                  <MessageSegments
                    archiveId={archiveId}
                    message={message}
                    onOpenMember={onOpenMember}
                    onOpenLightbox={onOpenLightbox}
                    inBubble={true}
                  />
                </div>
              )}
            </div>

            {/* Hover action toolbar */}
            <div className="shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-0.5 rounded-[8px] border border-[var(--qa-border)] bg-[var(--qa-surface)] px-1 py-0.5 shadow-sm">
              <button
                type="button"
                onClick={() => onBookmark(message)}
                title="收藏到名场面"
                className="p-1.5 rounded-[6px] text-[var(--qa-text-muted)] hover:text-[var(--qa-accent)] hover:bg-[var(--qa-surface-2)] transition-colors"
              >
                <Bookmark className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleCopy('text')}
                title="复制消息文本"
                className="p-1.5 rounded-[6px] text-[var(--qa-text-muted)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-surface-2)] transition-colors"
              >
                {copiedKind === 'text' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => handleCopy('meta')}
                title="复制时间与消息编号"
                className="p-1.5 rounded-[6px] text-[var(--qa-text-muted)] hover:text-[var(--qa-text)] hover:bg-[var(--qa-surface-2)] transition-colors"
              >
                {copiedKind === 'meta' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Hash className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {/* Reactions pills beneath the bubble */}
          {message.reactions && message.reactions.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {message.reactions.map((rx, idx) => (
                <span
                  key={`${rx.emoji_id}-${idx}`}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--qa-border)] bg-[var(--qa-surface)] px-2 py-0.5 text-[11px] leading-tight text-[var(--qa-text-secondary)] select-none"
                >
                  <span>{renderReactionGlyph(rx)}</span>
                  <span className="tabular-nums font-medium">{rx.count}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export const MessageRow = memo(MessageRowInner);
