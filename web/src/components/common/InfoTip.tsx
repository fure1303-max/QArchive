import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

export interface InfoTipProps {
  text: string;
  title?: string;
  className?: string;
}

interface TooltipCoords {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
  arrowLeft: number;
}

const VIEWPORT_PADDING = 12;
const GAP = 8;

export const InfoTip: React.FC<InfoTipProps> = ({ text, title, className = '' }) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const open = hovered || pinned;

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const tip = tooltipRef.current;
    if (!trigger || !tip) return;

    const tr = trigger.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const triggerCenterX = tr.left + tr.width / 2;
    let left = triggerCenterX - tipRect.width / 2;
    left = Math.max(VIEWPORT_PADDING, Math.min(left, vw - tipRect.width - VIEWPORT_PADDING));

    const spaceAbove = tr.top - VIEWPORT_PADDING;
    const spaceBelow = vh - tr.bottom - VIEWPORT_PADDING;
    const placeBottom = spaceAbove < tipRect.height + GAP && spaceBelow > spaceAbove;

    let top = placeBottom ? tr.bottom + GAP : tr.top - tipRect.height - GAP;
    top = Math.max(VIEWPORT_PADDING, Math.min(top, vh - tipRect.height - VIEWPORT_PADDING));

    const arrowLeft = Math.max(14, Math.min(triggerCenterX - left, tipRect.width - 14));

    setCoords({
      top,
      left,
      placement: placeBottom ? 'bottom' : 'top',
      arrowLeft,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    updatePosition();
    const raf = window.requestAnimationFrame(updatePosition);
    return () => window.cancelAnimationFrame(raf);
  }, [open, text, title, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => updatePosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPinned(false);
        setHovered(false);
      }
    };
    const onDocPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        tooltipRef.current?.contains(target)
      ) {
        return;
      }
      setPinned(false);
      setHovered(false);
    };

    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onDocPointerDown);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onDocPointerDown);
    };
  }, [open, updatePosition]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={title || '说明'}
        aria-expanded={open}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        onClick={(e) => {
          e.stopPropagation();
          setPinned((p) => !p);
        }}
        className={`inline-flex items-center justify-center rounded-full p-0.5 text-[var(--qa-text-muted)] hover:text-[var(--qa-accent)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--qa-accent)]/50 transition-colors align-middle shrink-0 ${className}`}
      >
        <Info className="w-[14px] h-[14px]" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tooltipRef}
            role="tooltip"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: coords ? coords.top : -9999,
              left: coords ? coords.left : -9999,
              opacity: coords ? 1 : 0,
            }}
            className="z-[100] max-w-[270px] rounded-xl bg-[var(--qa-surface)] text-[var(--qa-text)] border border-[var(--qa-border)] shadow-lg px-3 py-2 text-xs leading-relaxed transition-opacity duration-100"
          >
            {title && (
              <div className="font-semibold text-[var(--qa-text)] mb-0.5 text-[12px]">
                {title}
              </div>
            )}
            <div className="text-[var(--qa-text-secondary)] whitespace-pre-line">
              {text}
            </div>
            {coords && (
              <span
                style={{ left: coords.arrowLeft }}
                className={`pointer-events-none absolute -translate-x-1/2 w-2 h-2 rotate-45 bg-[var(--qa-surface)] border-[var(--qa-border)] ${
                  coords.placement === 'top'
                    ? '-bottom-[5px] border-r border-b'
                    : '-top-[5px] border-l border-t'
                }`}
              />
            )}
          </div>,
          document.body,
        )}
    </>
  );
};

export default InfoTip;
