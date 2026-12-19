import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, Pause, Play } from 'lucide-react';
import { formatDuration } from '../../utils/format';

// Keep only one voice message playing at a time across the app
let activeStopper: (() => void) | null = null;

export interface VoicePlayerProps {
  src: string;
  duration?: number;
  className?: string;
}

const BAR_HEIGHTS = [40, 75, 100, 65, 85, 50, 90, 60];

export const VoicePlayer: React.FC<VoicePlayerProps> = ({
  src,
  duration = 0,
  className = '',
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'error'>('idle');
  const [progress, setProgress] = useState(0);
  const [measuredDuration, setMeasuredDuration] = useState<number>(duration || 0);

  useEffect(() => {
    setMeasuredDuration(duration || 0);
  }, [duration]);

  const stopLocal = () => {
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
    setStatus('idle');
    setProgress(0);
  };

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
        audioRef.current = null;
      }
    };
  }, []);

  const handleToggle = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!src) {
      setStatus('error');
      return;
    }

    if (status === 'playing' && audioRef.current) {
      audioRef.current.pause();
      setStatus('paused');
      return;
    }

    if (status === 'paused' && audioRef.current) {
      if (activeStopper && activeStopper !== stopLocal) {
        activeStopper();
      }
      activeStopper = stopLocal;
      try {
        await audioRef.current.play();
        setStatus('playing');
      } catch {
        setStatus('error');
      }
      return;
    }

    if (activeStopper && activeStopper !== stopLocal) {
      activeStopper();
    }
    activeStopper = stopLocal;

    setStatus('loading');
    setProgress(0);

    let audio = audioRef.current;
    if (!audio) {
      audio = new Audio();
      audio.preload = 'auto';
      audioRef.current = audio;

      audio.addEventListener('loadedmetadata', () => {
        if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
          setMeasuredDuration(Math.round(audio.duration));
        }
      });

      audio.addEventListener('timeupdate', () => {
        if (audio && Number.isFinite(audio.duration) && audio.duration > 0) {
          setProgress(Math.min(1, audio.currentTime / audio.duration));
        }
      });

      audio.addEventListener('ended', () => {
        setStatus('idle');
        setProgress(0);
        if (activeStopper === stopLocal) activeStopper = null;
      });

      audio.addEventListener('error', () => {
        setStatus('error');
        setProgress(0);
        if (activeStopper === stopLocal) activeStopper = null;
      });
    }

    if (audio.src !== new URL(src, window.location.origin).href) {
      audio.src = src;
    }

    try {
      await audio.play();
      setStatus('playing');
    } catch {
      setStatus('error');
    }
  };

  const pillWidth = Math.min(240, Math.max(122, 110 + Math.min(measuredDuration, 60) * 2.1));
  const isPlaying = status === 'playing';
  const isLoading = status === 'loading';
  const isError = status === 'error';

  return (
    <button
      type="button"
      onClick={handleToggle}
      disabled={!src}
      style={{ width: pillWidth }}
      title={isError ? '语音播放失败，点击重试' : isPlaying ? '暂停语音' : '播放语音'}
      className={`relative overflow-hidden flex items-center gap-2.5 px-3 py-2 rounded-[10px] border transition-colors text-left select-none ${
        isPlaying
          ? 'bg-[var(--qa-accent-soft)] border-[var(--qa-accent)]/40 text-[var(--qa-accent)]'
          : 'bg-[var(--qa-surface-2)] border-[var(--qa-border)] text-[var(--qa-text)] hover:border-[var(--qa-accent)]/40'
      } ${!src ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'} ${className}`}
    >
      {/* Subtle progress background */}
      {progress > 0 && (
        <span
          className="pointer-events-none absolute inset-y-0 left-0 bg-[var(--qa-accent)]/10 transition-[width] duration-150"
          style={{ width: `${Math.round(progress * 100)}%` }}
        />
      )}

      <span className="relative z-10 flex items-center justify-center w-6 h-6 rounded-full shrink-0 bg-[var(--qa-accent)] text-white">
        {isLoading ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : isError ? (
          <AlertCircle className="w-3.5 h-3.5" />
        ) : isPlaying ? (
          <Pause className="w-3 h-3 fill-current" />
        ) : (
          <Play className="w-3 h-3 fill-current ml-0.5" />
        )}
      </span>

      <span className="relative z-10 flex items-center gap-[3px] flex-1 h-4">
        {BAR_HEIGHTS.map((h, i) => (
          <span
            key={i}
            style={{
              height: `${h}%`,
              animationDelay: `${i * 0.09}s`,
            }}
            className={`w-[2.5px] rounded-full origin-center transition-colors ${
              isPlaying
                ? 'bg-[var(--qa-accent)] qa-voice-wave-playing'
                : 'bg-[var(--qa-text-muted)]/60'
            }`}
          />
        ))}
      </span>

      <span className="relative z-10 text-xs font-medium tabular-nums text-[var(--qa-text-secondary)] shrink-0">
        {isError ? '重试' : measuredDuration > 0 ? formatDuration(measuredDuration) : '语音'}
      </span>
    </button>
  );
};

export default VoicePlayer;
