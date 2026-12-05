'use client';
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ratingLabel } from '@/lib/rating';

/**
 * Half-star rating input. Click the left or right half of a star (on touch, tap or slide a finger
 * along the row); or focus it and use the arrow keys (½ star per press), Home/End, and
 * Delete/Backspace to clear. Exposed as a slider.
 *
 * The whole row is one pointer target, padded past the stars with an invisible layer, so a finger
 * gets a 44px-tall hit area while the stars keep their size.
 */
export function StarRating({
  value,
  onChange,
  disabled = false,
  size = 26,
  label = 'Your rating',
  allowClear = true,
}: {
  value: number;
  onChange: (next: number) => void;
  disabled?: boolean;
  size?: number;
  label?: string;
  allowClear?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover ?? value;
  const rowRef = useRef<HTMLDivElement>(null);
  const pressed = useRef<number | null>(null);
  // A committed rating pops the filled stars one after another (not on hover, not on first render).
  const [popKey, setPopKey] = useState(0);
  const lastValue = useRef(value);
  useEffect(() => {
    if (value !== lastValue.current && value > 0) setPopKey((k) => k + 1);
    lastValue.current = value;
  }, [value]);

  /** The half-star value under a pointer x position: left half of star n is n−½, right half is n. */
  function valueAt(x: number): number {
    const stars = [...(rowRef.current?.querySelectorAll<HTMLElement>('.star-rating-star') ?? [])];
    for (let i = 0; i < stars.length; i++) {
      const r = stars[i].getBoundingClientRect();
      if (x < r.left + r.width / 2) return i + 0.5;
      const next = stars[i + 1]?.getBoundingClientRect().left;
      if (next === undefined || x < (r.right + next) / 2) return i + 1;
    }
    return 5;
  }
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault(); // keep focus where it is (the slider is focused by keyboard only)
    pressed.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setHover(valueAt(e.clientX));
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (disabled) return;
    if (e.pointerType === 'mouse' || pressed.current === e.pointerId) setHover(valueAt(e.clientX));
  }
  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    if (pressed.current !== e.pointerId) return;
    pressed.current = null;
    set(valueAt(e.clientX));
    if (e.pointerType !== 'mouse') setHover(null);
  }
  function endPointer(e: PointerEvent<HTMLDivElement>) {
    if (pressed.current === e.pointerId) pressed.current = null;
    if (e.type === 'pointercancel' || e.pointerType === 'mouse') setHover(null);
  }

  function set(next: number) {
    if (disabled) return;
    const clamped = Math.max(allowClear ? 0 : 0.5, Math.min(5, Math.round(next * 2) / 2));
    onChange(allowClear && clamped === value ? 0 : clamped);
  }
  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    const step: Record<string, number> = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 };
    if (e.key in step) { e.preventDefault(); onChange(Math.max(allowClear ? 0 : 0.5, Math.min(5, (value || 0) + step[e.key]))); }
    else if (e.key === 'Home') { e.preventDefault(); onChange(0.5); }
    else if (e.key === 'End') { e.preventDefault(); onChange(5); }
    else if (allowClear && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); onChange(0); }
  }

  return (
    <div
      ref={rowRef}
      className={`star-rating${disabled ? ' is-disabled' : ''}`}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0.5}
      aria-valuemax={5}
      aria-valuenow={value || undefined}
      aria-valuetext={value ? ratingLabel(value) : 'Not rated'}
      aria-disabled={disabled || undefined}
      onKeyDown={onKey}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={endPointer}
      onPointerLeave={endPointer}
      style={{ position: 'relative', cursor: disabled ? undefined : 'pointer', touchAction: 'pan-y' }}
    >
      {/* Invisible padding around the stars that widens the tap target without changing the look. */}
      <span aria-hidden="true" style={{ position: 'absolute', inset: '-10px -6px', touchAction: 'pan-y' }} />
      {[1, 2, 3, 4, 5].map((star) => {
        const fill = shown >= star ? 1 : shown >= star - 0.5 ? 0.5 : 0;
        return (
          <span key={`${star}-${fill > 0 && hover === null ? popKey : 0}`} className={`star-rating-star${popKey && fill > 0 && hover === null ? ' is-pop' : ''}`} style={{ width: size, height: size, animationDelay: `${(star - 1) * 45}ms` }}>
            <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
              <defs>
                <linearGradient id={`sr-${star}-${fill}`}>
                  <stop offset={fill === 1 ? '100%' : fill === 0.5 ? '50%' : '0%'} stopColor="currentColor" />
                  <stop offset={fill === 1 ? '100%' : fill === 0.5 ? '50%' : '0%'} stopColor="transparent" />
                </linearGradient>
              </defs>
              <path d="M12 2.5l2.94 6.08 6.56.95-4.75 4.62 1.12 6.53L12 17.6l-5.87 3.08 1.12-6.53L2.5 9.53l6.56-.95z" fill={`url(#sr-${star}-${fill})`} stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
          </span>
        );
      })}
    </div>
  );
}
