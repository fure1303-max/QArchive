import React from 'react';
import { CornerLeftUp } from 'lucide-react';
import type { ChatMessage, MessageSegment, ReplyTarget } from '../../types/api';
import { formatChatTime } from '../../utils/format';

export interface ReplyQuoteBoxProps {
  message: ChatMessage;
  onJumpToReply: (replySeq: number, msgId?: number) => void;
}

type ReplySegment = Extract<MessageSegment, { type: 'reply' }>;

function getReplySegment(segments: MessageSegment[]): ReplySegment | undefined {
  return segments.find((s): s is ReplySegment => s.type === 'reply');
}

function fallbackSnippet(target: ReplyTarget | null | undefined): string {
  switch (target?.msg_type) {
    case 'image':
      return '[图片]';
    case 'emoji':
      return '[动画表情]';
    case 'voice':
      return '[语音]';
    case 'video':
      return '[视频]';
    case 'file':
      return '[文件]';
    case 'forward':
      return '[合并转发]';
    case 'wallet':
      return '[QQ红包]';
    default:
      return '[原消息]';
  }
}

export const ReplyQuoteBox: React.FC<ReplyQuoteBoxProps> = ({
  message,
  onJumpToReply,
}) => {
  const replySeg = getReplySegment(message.segments);
  const target = message.reply_target;

  const seq =
    message.reply_to_seq ||
    target?.msg_seq ||
    target?.seq ||
    replySeg?.reply_seq ||
    0;

  if (!seq && !target && !replySeg) {
    return null;
  }

  const msgId = target?.msg_id;
  const senderName =
    target?.sender_name ||
    (target?.sender_uin ? String(target.sender_uin) : '') ||
    '引用消息';

  const ts = target?.timestamp || replySeg?.reply_time || 0;
  const snippet =
    (target?.snippet && target.snippet.trim()) ||
    (replySeg?.snippet && replySeg.snippet.trim()) ||
    fallbackSnippet(target);

  const canJump = Boolean(seq || msgId);

  const handleClick = (e: React.MouseEvent) => {
    if (!canJump) return;
    e.stopPropagation();
    onJumpToReply(seq, msgId);
  };

  return (
    <div
      role={canJump ? 'button' : undefined}
      tabIndex={canJump ? 0 : undefined}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (canJump && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onJumpToReply(seq, msgId);
        }
      }}
      title={canJump ? '点击跳转至原消息' : undefined}
      className={[
        'group/quote mb-2 rounded-[8px] px-[10px] py-[8px] transition-colors',
        'bg-[var(--qa-quote-bg)] text-left select-text',
        canJump
          ? 'cursor-pointer hover:brightness-[0.97] dark:hover:brightness-110'
          : 'cursor-default',
      ].join(' ')}
    >
      <div className="flex items-center justify-between gap-2 text-[11px] leading-[1.3] text-[var(--qa-text-muted)]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-medium truncate text-[var(--qa-text-secondary)]">
            {senderName}
          </span>
          {ts > 0 && (
            <span className="shrink-0 opacity-80">{formatChatTime(ts)}</span>
          )}
        </div>
        {canJump && (
          <span
            className="shrink-0 inline-flex items-center gap-0.5 text-[var(--qa-text-muted)] group-hover/quote:text-[var(--qa-accent)] transition-colors"
            aria-label="跳转至原消息"
          >
            <CornerLeftUp className="w-3.5 h-3.5" />
          </span>
        )}
      </div>
      <div className="mt-1 text-[12px] leading-[1.45] text-[var(--qa-text-secondary)] line-clamp-2 break-words whitespace-pre-wrap">
        {snippet}
      </div>
    </div>
  );
};
