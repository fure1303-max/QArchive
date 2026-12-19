import React, { useEffect, useState } from 'react';
import {
  Download,
  ExternalLink,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { LightboxMedia } from '../../types/api';
import { formatFullDateTime } from '../../utils/format';

export interface MediaLightboxProps {
  media: LightboxMedia | null;
  onClose: () => void;
  onJumpToMessage?: (msgId: number) => void;
}

export const MediaLightbox: React.FC<MediaLightboxProps> = ({
  media,
  onClose,
  onJumpToMessage,
}) => {
  const [scale, setScale] = useState(1);

  useEffect(() => {
    setScale(1);
  }, [media?.url]);

  useEffect(() => {
    if (!media) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (media.mediaType !== 'video') {
        if (e.key === '+' || e.key === '=') {
          setScale((s) => Math.min(4, +(s + 0.25).toFixed(2)));
        } else if (e.key === '-') {
          setScale((s) => Math.max(0.5, +(s - 0.25).toFixed(2)));
        } else if (e.key === '0') {
          setScale(1);
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [media, onClose]);

  if (!media) return null;

  const isVideo = media.mediaType === 'video';

  const handleWheel = (e: React.WheelEvent) => {
    if (isVideo) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.18 : -0.18;
    setScale((s) => Math.min(4, Math.max(0.5, +(s + delta).toFixed(2))));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/90 backdrop-blur-sm select-none"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      {/* Top Bar */}
      <div
        className="flex items-center justify-between px-5 py-3 text-white/90 bg-gradient-to-b from-black/60 to-transparent"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1 pr-4">
          <div className="text-sm font-medium truncate">
            {media.fileName || (isVideo ? '视频预览' : '图片预览')}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {!isVideo && (
            <>
              <button
                type="button"
                onClick={() => setScale((s) => Math.max(0.5, +(s - 0.25).toFixed(2)))}
                title="缩小 (-)"
                className="p-2 rounded-lg hover:bg-white/15 transition-colors"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs tabular-nums min-w-[44px] text-center text-white/80">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setScale((s) => Math.min(4, +(s + 0.25).toFixed(2)))}
                title="放大 (+)"
                className="p-2 rounded-lg hover:bg-white/15 transition-colors"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setScale(1)}
                title="重置比例 (0)"
                className="p-2 rounded-lg hover:bg-white/15 transition-colors"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <div className="w-px h-4 bg-white/20 mx-1" />
            </>
          )}

          <a
            href={media.url}
            download={media.fileName || true}
            title="下载原文件"
            className="p-2 rounded-lg hover:bg-white/15 transition-colors"
          >
            <Download className="w-4 h-4" />
          </a>

          <button
            type="button"
            onClick={onClose}
            title="关闭 (Esc)"
            className="p-2 rounded-lg hover:bg-white/15 transition-colors ml-1"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Main Media Stage */}
      <div
        className="flex-1 flex items-center justify-center overflow-auto p-6"
        onWheel={handleWheel}
      >
        <div onClick={(e) => e.stopPropagation()} className="flex items-center justify-center">
          {isVideo ? (
            <video
              src={media.url}
              poster={media.thumbUrl}
              controls
              autoPlay
              className="max-h-[78vh] max-w-[90vw] rounded-xl shadow-2xl bg-black"
            />
          ) : (
            <img
              src={media.url}
              alt={media.fileName || '媒体预览'}
              onClick={() => setScale((s) => (s === 1 ? 1.75 : 1))}
              style={{
                transform: `scale(${scale})`,
                transition: 'transform 140ms ease-out',
              }}
              className="max-h-[78vh] max-w-[90vw] object-contain rounded-lg shadow-2xl cursor-zoom-in"
            />
          )}
        </div>
      </div>

      {/* Bottom Footer */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5 text-white/90 bg-gradient-to-t from-black/70 to-transparent"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 text-xs sm:text-sm text-white/80 min-w-0">
          {media.senderName && (
            <span className="font-medium text-white truncate max-w-[240px]">
              {media.senderName}
            </span>
          )}
          {media.timestamp ? (
            <span className="tabular-nums text-white/70">
              {formatFullDateTime(media.timestamp)}
            </span>
          ) : null}
        </div>

        {media.msgId && onJumpToMessage && (
          <button
            type="button"
            onClick={() => {
              const targetId = media.msgId!;
              onClose();
              onJumpToMessage(targetId);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-medium bg-[#0099FF] hover:bg-[#0086E0] text-white transition-colors shadow-sm"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            回到当时现场
          </button>
        )}
      </div>
    </div>
  );
};

export default MediaLightbox;
