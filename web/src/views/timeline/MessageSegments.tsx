import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Gift,
  ImageOff,
  Maximize2,
  MessagesSquare,
  MicOff,
  PhoneCall,
  Smile,
  VideoOff,
} from 'lucide-react';
import { mediaUrl, thumbUrl, voiceWavUrl } from '../../api/client';
import { VoicePlayer } from '../../components/common/VoicePlayer';
import type { ChatMessage, LightboxMedia, MessageSegment } from '../../types/api';
import { formatBytes, formatDuration } from '../../utils/format';

export interface MessageSegmentsProps {
  archiveId: string;
  message: ChatMessage;
  onOpenMember: (uin: number) => void;
  onOpenLightbox: (media: LightboxMedia) => void;
  inBubble: boolean;
}

const STANDALONE_TYPES = new Set([
  'image',
  'emoji',
  'marketface',
  'voice',
  'video',
  'file',
  'forward',
  'ark',
  'wallet',
]);

const INLINE_TYPES = new Set(['text', 'at', 'face']);

export function hasReplyQuote(message: ChatMessage): boolean {
  if (message.reply_to_seq > 0 || message.reply_target) return true;
  return message.segments.some((s) => s.type === 'reply');
}

export function isBorderlessMessage(message: ChatMessage): boolean {
  if (hasReplyQuote(message)) return false;
  const contentSegs = message.segments.filter((s) => s.type !== 'reply');
  if (contentSegs.length === 0) return false;
  return contentSegs.every((s) => STANDALONE_TYPES.has(s.type));
}

const URL_RE = /(https?:\/\/[^\s<>()[\]"'，。！？；：、]+)/g;

function renderTextWithLinks(text: string, keyPrefix: string): React.ReactNode {
  const parts = text.split(URL_RE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      return (
        <a
          key={`${keyPrefix}-u-${idx}`}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--qa-mention)] hover:underline break-all"
          onClick={(e) => e.stopPropagation()}
        >
          {part}
        </a>
      );
    }
    return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{part}</React.Fragment>;
  });
}

function pickFileIcon(fileName: string) {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return FileArchive;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) return FileImage;
  if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(ext)) return FileVideo;
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a', 'amr'].includes(ext)) return FileAudio;
  if (['txt', 'md', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'json', 'csv'].includes(ext)) {
    return FileText;
  }
  return File;
}

type ImageLikeSegment = Extract<
  MessageSegment,
  { type: 'image' | 'emoji' | 'marketface' }
>;
type VideoSeg = Extract<MessageSegment, { type: 'video' }>;
type ForwardSeg = Extract<MessageSegment, { type: 'forward' }>;
type ArkSeg = Extract<MessageSegment, { type: 'ark' }>;
type FileSeg = Extract<MessageSegment, { type: 'file' }>;
type WalletSeg = Extract<MessageSegment, { type: 'wallet' }>;

const ImageOrStickerSegment: React.FC<{
  archiveId: string;
  seg: ImageLikeSegment;
  message: ChatMessage;
  onOpenLightbox: (media: LightboxMedia) => void;
  inBubble: boolean;
}> = ({ archiveId, seg, message, onOpenLightbox, inBubble }) => {
  const [failed, setFailed] = useState(false);
  const isSticker = seg.type === 'emoji' || seg.type === 'marketface';
  const relPath = seg.rel_path || '';
  const thumbPath = seg.thumb_rel_path || '';
  const hasAsset = Boolean(relPath || thumbPath);

  const displaySrc = hasAsset
    ? thumbPath
      ? thumbUrl(archiveId, thumbPath)
      : isSticker
        ? mediaUrl(archiveId, relPath)
        : thumbUrl(archiveId, relPath)
    : '';

  const fullSrc = hasAsset ? mediaUrl(archiveId, relPath || thumbPath) : '';
  const fileName = seg.type === 'marketface' ? undefined : seg.file_name;
  const stickerLabel = seg.type === 'marketface' ? seg.label : undefined;
  const label = stickerLabel || fileName || (isSticker ? '[表情]' : '[图片]');

  if (!hasAsset || failed) {
    return (
      <div
        className={[
          'inline-flex items-center gap-2 rounded-[10px] border border-[var(--qa-border)] px-3 py-2.5 text-[12px] text-[var(--qa-text-muted)]',
          inBubble ? 'bg-[var(--qa-surface-2)] my-1' : 'bg-[var(--qa-bubble)]',
        ].join(' ')}
      >
        {isSticker ? (
          <Smile className="w-4 h-4 shrink-0 opacity-75" />
        ) : (
          <ImageOff className="w-4 h-4 shrink-0 opacity-75" />
        )}
        <span className="truncate max-w-[200px]">
          {failed ? `${label} (加载失败)` : `${label} (未归档)`}
        </span>
      </div>
    );
  }

  const maxW = isSticker ? 190 : 260;
  const maxH = isSticker ? 190 : 300;
  let boxStyle: React.CSSProperties | undefined;
  if (seg.width && seg.height && seg.width > 0 && seg.height > 0) {
    const scale = Math.min(maxW / seg.width, maxH / seg.height, 1);
    const w = Math.max(48, Math.round(seg.width * scale));
    const h = Math.max(48, Math.round(seg.height * scale));
    boxStyle = { width: w, height: h };
  }

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpenLightbox({
          url: fullSrc,
          thumbUrl: displaySrc,
          mediaType: isSticker ? 'emoji' : 'image',
          fileName: fileName || stickerLabel || undefined,
          senderName: message.sender_name,
          timestamp: message.timestamp,
          msgId: message.id,
        });
      }}
      className={[
        'group/img relative block overflow-hidden rounded-[10px] border border-[var(--qa-border)]/80',
        'bg-[var(--qa-surface-2)] transition-opacity hover:opacity-95 focus:outline-none focus:ring-2 focus:ring-[var(--qa-accent)]/50',
        inBubble ? 'my-1.5' : '',
      ].join(' ')}
      title="点击查看大图"
    >
      <img
        src={displaySrc}
        alt={label}
        loading="lazy"
        decoding="async"
        style={boxStyle}
        onError={() => setFailed(true)}
        className={[
          'block object-contain',
          isSticker
            ? 'max-w-[190px] max-h-[190px] min-w-[48px] min-h-[48px]'
            : 'max-w-[260px] max-h-[300px] min-w-[56px] min-h-[56px]',
        ].join(' ')}
      />
    </button>
  );
};

const VideoSegment: React.FC<{
  archiveId: string;
  seg: VideoSeg;
  message: ChatMessage;
  onOpenLightbox: (media: LightboxMedia) => void;
  inBubble: boolean;
}> = ({ archiveId, seg, message, onOpenLightbox, inBubble }) => {
  const relPath = seg.rel_path || '';
  const thumbPath = seg.thumb_rel_path || '';

  if (!relPath) {
    return (
      <div
        className={[
          'inline-flex items-center gap-2 rounded-[10px] border border-[var(--qa-border)] px-3 py-2.5 text-[12px] text-[var(--qa-text-muted)]',
          inBubble ? 'bg-[var(--qa-surface-2)] my-1' : 'bg-[var(--qa-bubble)]',
        ].join(' ')}
      >
        <VideoOff className="w-4 h-4 shrink-0 opacity-75" />
        <span>
          [视频{seg.duration ? ` ${formatDuration(seg.duration)}` : ''} · 未归档]
        </span>
      </div>
    );
  }

  const videoSrc = mediaUrl(archiveId, relPath);
  const posterSrc = thumbPath ? mediaUrl(archiveId, thumbPath) : undefined;

  return (
    <div
      className={[
        'group/vid relative inline-block max-w-[300px] overflow-hidden rounded-[10px] border border-[var(--qa-border)] bg-black',
        inBubble ? 'my-1.5' : '',
      ].join(' ')}
    >
      <video
        src={videoSrc}
        poster={posterSrc}
        controls
        preload="metadata"
        className="block max-w-[300px] max-h-[300px] w-auto h-auto"
      />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenLightbox({
            url: videoSrc,
            thumbUrl: posterSrc,
            mediaType: 'video',
            fileName: seg.file_name || undefined,
            senderName: message.sender_name,
            timestamp: message.timestamp,
            msgId: message.id,
          });
        }}
        title="全屏查看视频"
        className="absolute top-2 right-2 p-1.5 rounded-full bg-black/55 text-white opacity-0 group-hover/vid:opacity-100 hover:bg-black/75 transition-opacity"
      >
        <Maximize2 className="w-3.5 h-3.5" />
      </button>
      {(seg.duration || seg.size) ? (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1 bg-black/80 text-[11px] text-white/80">
          <span className="truncate">{seg.file_name || '视频'}</span>
          <span className="shrink-0">
            {seg.duration ? formatDuration(seg.duration) : ''}
            {seg.duration && seg.size ? ' · ' : ''}
            {seg.size ? formatBytes(seg.size) : ''}
          </span>
        </div>
      ) : null}
    </div>
  );
};

const ForwardCard: React.FC<{ seg: ForwardSeg; inBubble: boolean }> = ({
  seg,
  inBubble,
}) => {
  const [expanded, setExpanded] = useState(false);
  const lines = seg.preview_lines || [];
  const hasMore = lines.length > 4;
  const visibleLines = expanded ? lines : lines.slice(0, 4);

  return (
    <div
      className={[
        'w-[280px] max-w-full rounded-[10px] border border-[var(--qa-border)] overflow-hidden text-left',
        inBubble ? 'bg-[var(--qa-surface-2)] my-1.5' : 'bg-[var(--qa-bubble)]',
      ].join(' ')}
    >
      <div className="px-3.5 pt-3 pb-2">
        <div className="flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--qa-text)]">
          <MessagesSquare className="w-4 h-4 shrink-0 text-[var(--qa-accent)]" />
          <span className="truncate">{seg.title || '聊天记录'}</span>
        </div>
        {visibleLines.length > 0 ? (
          <div className="mt-2 space-y-1 border-l-2 border-[var(--qa-border)] pl-2.5">
            {visibleLines.map((line, i) => (
              <p
                key={i}
                className="text-[12px] leading-[1.4] text-[var(--qa-text-secondary)] line-clamp-2 break-words"
              >
                {line}
              </p>
            ))}
          </div>
        ) : (
          <p className="mt-1.5 text-[12px] text-[var(--qa-text-muted)]">
            {seg.prompt || '[合并转发消息]'}
          </p>
        )}
      </div>
      <div className="flex items-center justify-between border-t border-[var(--qa-border)] px-3.5 py-1.5 text-[11px] text-[var(--qa-text-muted)]">
        <span className="truncate">{seg.summary || `共 ${lines.length || ''} 条转发记录`}</span>
        {hasMore && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            className="inline-flex items-center gap-0.5 text-[var(--qa-accent)] hover:underline shrink-0 ml-2"
          >
            <span>{expanded ? '收起' : `展开全部 (${lines.length})`}</span>
            {expanded ? (
              <ChevronUp className="w-3 h-3" />
            ) : (
              <ChevronDown className="w-3 h-3" />
            )}
          </button>
        )}
      </div>
    </div>
  );
};

const ArkCard: React.FC<{ seg: ArkSeg; inBubble: boolean }> = ({
  seg,
  inBubble,
}) => {
  const title = seg.title || seg.prompt || '[卡片消息]';
  const desc = seg.desc || '';
  const source = seg.source || seg.app || '分享卡片';
  const safeUrl =
    seg.jump_url && /^https?:\/\//i.test(seg.jump_url) ? seg.jump_url : '';

  const content = (
    <div
      className={[
        'w-[280px] max-w-full rounded-[10px] border border-[var(--qa-border)] overflow-hidden text-left transition-colors',
        inBubble ? 'bg-[var(--qa-surface-2)] my-1.5' : 'bg-[var(--qa-bubble)]',
        safeUrl ? 'hover:border-[var(--qa-accent)]/60' : '',
      ].join(' ')}
    >
      <div className="px-3.5 py-2.5">
        <div className="text-[13.5px] font-medium leading-[1.4] text-[var(--qa-text)] line-clamp-2 break-words">
          {title}
        </div>
        {desc && (
          <p className="mt-1 text-[12px] leading-[1.45] text-[var(--qa-text-secondary)] line-clamp-3 break-words">
            {desc}
          </p>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-[var(--qa-border)] px-3.5 py-1.5 text-[11px] text-[var(--qa-text-muted)]">
        <span className="truncate">{source}</span>
        {safeUrl && <ExternalLink className="w-3 h-3 shrink-0 text-[var(--qa-accent)]" />}
      </div>
    </div>
  );

  if (safeUrl) {
    return (
      <a
        href={safeUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="block"
      >
        {content}
      </a>
    );
  }
  return content;
};

const FileCard: React.FC<{
  archiveId: string;
  seg: FileSeg;
  inBubble: boolean;
}> = ({ archiveId, seg, inBubble }) => {
  const fileName = seg.file_name || '未命名文件';
  const Icon = pickFileIcon(fileName);
  const hasFile = Boolean(seg.rel_path);
  const href = hasFile ? mediaUrl(archiveId, seg.rel_path!) : undefined;

  return (
    <div
      className={[
        'w-[268px] max-w-full rounded-[10px] border border-[var(--qa-border)] p-3 flex items-center gap-3',
        inBubble ? 'bg-[var(--qa-surface-2)] my-1.5' : 'bg-[var(--qa-bubble)]',
      ].join(' ')}
    >
      <div className="w-10 h-10 rounded-[8px] bg-[var(--qa-accent-soft)] text-[var(--qa-accent)] flex items-center justify-center shrink-0">
        <Icon className="w-5 h-5" />
      </div>
      <div className="min-w-0 flex-1">
        <div
          className="text-[13px] font-medium text-[var(--qa-text)] truncate"
          title={fileName}
        >
          {fileName}
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--qa-text-muted)]">
          <span>{seg.size ? formatBytes(seg.size) : '未知大小'}</span>
          {!hasFile && <span>· 未归档</span>}
        </div>
      </div>
      {hasFile && href && (
        <a
          href={href}
          download={fileName}
          onClick={(e) => e.stopPropagation()}
          title="下载文件"
          className="p-2 rounded-lg text-[var(--qa-text-secondary)] hover:text-[var(--qa-accent)] hover:bg-[var(--qa-accent-soft)] transition-colors shrink-0"
        >
          <Download className="w-4 h-4" />
        </a>
      )}
    </div>
  );
};

const WalletCard: React.FC<{ seg: WalletSeg; inBubble: boolean }> = ({
  seg,
  inBubble,
}) => (
  <div
    className={[
      'w-[248px] max-w-full rounded-[10px] overflow-hidden border border-[#E54B37]/25 select-none',
      inBubble ? 'my-1.5' : '',
    ].join(' ')}
  >
    <div className="bg-gradient-to-br from-[#F76B45] to-[#E23E2E] px-3.5 py-3 flex items-center gap-3 text-white">
      <div className="w-9 h-9 rounded-[8px] bg-[#FFD465]/25 flex items-center justify-center shrink-0">
        <Gift className="w-5 h-5 text-[#FFE58F]" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium truncate">
          {seg.title || '恭喜发财，大吉大利'}
        </div>
        <div className="text-[11px] text-white/85 truncate mt-0.5">
          {seg.notice || '查看红包'}
        </div>
      </div>
    </div>
    <div className="bg-[var(--qa-bubble)] px-3 py-1.5 text-[11px] text-[var(--qa-text-muted)]">
      QQ红包
    </div>
  </div>
);

export const MessageSegments: React.FC<MessageSegmentsProps> = ({
  archiveId,
  message,
  onOpenMember,
  onOpenLightbox,
  inBubble,
}) => {
  const segments = message.segments.filter((s) => s.type !== 'reply');

  if (segments.length === 0) {
    if (!message.plain_text) return null;
    return (
      <div className="text-[14.5px] leading-[1.55] text-[var(--qa-text)] whitespace-pre-wrap break-words">
        {renderTextWithLinks(message.plain_text, `m-${message.id}`)}
      </div>
    );
  }

  // Group consecutive inline segments (text / at / face) into unified paragraphs
  const blocks: Array<
    | { kind: 'inline'; items: Array<{ seg: MessageSegment; idx: number }> }
    | { kind: 'block'; seg: MessageSegment; idx: number }
  > = [];

  segments.forEach((seg, idx) => {
    if (INLINE_TYPES.has(seg.type)) {
      const last = blocks[blocks.length - 1];
      if (last && last.kind === 'inline') {
        last.items.push({ seg, idx });
      } else {
        blocks.push({ kind: 'inline', items: [{ seg, idx }] });
      }
    } else {
      blocks.push({ kind: 'block', seg, idx });
    }
  });

  return (
    <div className="space-y-1.5">
      {blocks.map((block, bIdx) => {
        if (block.kind === 'inline') {
          return (
            <div
              key={`in-${bIdx}`}
              className="text-[14.5px] leading-[1.55] text-[var(--qa-text)] whitespace-pre-wrap break-words"
            >
              {block.items.map(({ seg, idx }) => {
                if (seg.type === 'text') {
                  return (
                    <React.Fragment key={idx}>
                      {renderTextWithLinks(seg.text || '', `m-${message.id}-${idx}`)}
                    </React.Fragment>
                  );
                }
                if (seg.type === 'at') {
                  const uin = seg.uin || 0;
                  const label = seg.text || (seg.at_type === 1 ? '@全体成员' : '@某人');
                  if (uin > 0) {
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenMember(uin);
                        }}
                        title={`查看 ${label} 的群友资料`}
                        className="inline font-medium text-[var(--qa-mention)] hover:underline cursor-pointer"
                      >
                        {label}
                      </button>
                    );
                  }
                  return (
                    <span
                      key={idx}
                      className="font-medium text-[var(--qa-mention)]"
                    >
                      {label}
                    </span>
                  );
                }
                if (seg.type === 'face') {
                  return (
                    <span
                      key={idx}
                      className="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded-[6px] text-[12px] leading-tight bg-[var(--qa-quote-bg)] text-[var(--qa-text-secondary)] align-baseline"
                    >
                      {seg.text || `[表情${seg.face_id ?? ''}]`}
                    </span>
                  );
                }
                return null;
              })}
            </div>
          );
        }

        const { seg, idx } = block;
        switch (seg.type) {
          case 'image':
          case 'emoji':
          case 'marketface':
            return (
              <ImageOrStickerSegment
                key={idx}
                archiveId={archiveId}
                seg={seg}
                message={message}
                onOpenLightbox={onOpenLightbox}
                inBubble={inBubble}
              />
            );

          case 'voice':
            if (seg.rel_path) {
              return (
                <div key={idx} className={inBubble ? 'my-1' : ''}>
                  <VoicePlayer
                    src={voiceWavUrl(archiveId, seg.rel_path)}
                    duration={seg.duration || 0}
                  />
                </div>
              );
            }
            return (
              <div
                key={idx}
                className={[
                  'inline-flex items-center gap-2 rounded-[10px] border border-[var(--qa-border)] px-3 py-2 text-[12.5px] text-[var(--qa-text-muted)]',
                  inBubble ? 'bg-[var(--qa-surface-2)] my-1' : 'bg-[var(--qa-bubble)]',
                ].join(' ')}
              >
                <MicOff className="w-4 h-4 shrink-0 opacity-75" />
                <span>
                  语音 {seg.duration ? formatDuration(seg.duration) : ''} · 未归档
                </span>
              </div>
            );

          case 'video':
            return (
              <VideoSegment
                key={idx}
                archiveId={archiveId}
                seg={seg}
                message={message}
                onOpenLightbox={onOpenLightbox}
                inBubble={inBubble}
              />
            );

          case 'file':
            return (
              <FileCard
                key={idx}
                archiveId={archiveId}
                seg={seg}
                inBubble={inBubble}
              />
            );

          case 'forward':
            return <ForwardCard key={idx} seg={seg} inBubble={inBubble} />;

          case 'ark':
            return <ArkCard key={idx} seg={seg} inBubble={inBubble} />;

          case 'wallet':
            return <WalletCard key={idx} seg={seg} inBubble={inBubble} />;

          case 'av_call':
            return (
              <div
                key={idx}
                className="inline-flex items-center gap-1.5 text-[13.5px] text-[var(--qa-text-secondary)]"
              >
                <PhoneCall className="w-4 h-4 text-[var(--qa-accent)] shrink-0" />
                <span>{seg.text || '[音视频通话]'}</span>
              </div>
            );

          case 'system':
            return (
              <div
                key={idx}
                className="text-[12.5px] text-[var(--qa-text-muted)] italic"
              >
                {seg.text || '[系统提示]'}
              </div>
            );

          default: {
            const unknownText =
              seg.type === 'unknown' ? seg.text : undefined;
            return (
              <div
                key={idx}
                className="inline-flex items-center rounded-[6px] bg-[var(--qa-quote-bg)] px-2 py-1 text-[12px] text-[var(--qa-text-muted)]"
              >
                {unknownText || '[暂不支持的消息类型]'}
              </div>
            );
          }
        }
      })}
    </div>
  );
};
