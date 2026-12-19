import React, { useEffect, useMemo, useState } from 'react';

const FALLBACK_PALETTE = [
  '#0099FF',
  '#3B82F6',
  '#6366F1',
  '#8B5CF6',
  '#EC4899',
  '#F97316',
  '#10B981',
  '#06B6D4',
  '#14B8A6',
  '#F59E0B',
];

function hashString(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export interface AvatarProps {
  src?: string;
  name?: string;
  size?: number;
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  className?: string;
  title?: string;
}

export const Avatar: React.FC<AvatarProps> = ({
  src,
  name = '',
  size = 40,
  onClick,
  className = '',
  title,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const { initial, bg } = useMemo(() => {
    const clean = (name || '').trim();
    const firstChar = clean ? Array.from(clean)[0] : '?';
    const color = FALLBACK_PALETTE[hashString(clean || src || '?') % FALLBACK_PALETTE.length];
    return { initial: firstChar.toUpperCase(), bg: color };
  }, [name, src]);

  const style: React.CSSProperties = {
    width: size,
    height: size,
    minWidth: size,
    minHeight: size,
  };

  const interactiveClasses = onClick
    ? 'cursor-pointer hover:opacity-90 active:scale-[0.97] transition-all'
    : '';

  if (src && !imgFailed) {
    return (
      <img
        src={src}
        alt={name || '头像'}
        title={title ?? name}
        loading="lazy"
        decoding="async"
        onClick={onClick}
        onError={() => setImgFailed(true)}
        style={style}
        className={`rounded-full object-cover shrink-0 select-none ring-1 ring-black/5 dark:ring-white/10 bg-[var(--qa-surface-2)] ${interactiveClasses} ${className}`}
      />
    );
  }

  return (
    <div
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      title={title ?? name}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick(e as unknown as React.MouseEvent<HTMLElement>);
              }
            }
          : undefined
      }
      style={{
        ...style,
        backgroundColor: bg,
        fontSize: Math.max(11, Math.round(size * 0.42)),
      }}
      className={`rounded-full shrink-0 select-none flex items-center justify-center font-semibold text-white ring-1 ring-black/5 dark:ring-white/10 ${interactiveClasses} ${className}`}
    >
      {initial}
    </div>
  );
};

export default Avatar;
