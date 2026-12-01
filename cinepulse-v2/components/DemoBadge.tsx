'use client';
import type { CSSProperties } from 'react';
import { DEMO_LABEL } from '@/lib/demoLabel';

/**
 * "Demo" pill shown next to every demo-crowd member's name (lib/demoCrowd.ts). CinePulse promises
 * real accounts, so sample members are always labelled; the tooltip says why they exist.
 */
export function DemoBadge({ className = '', style, size = 'sm' }: { className?: string; style?: CSSProperties; size?: 'sm' | 'md' }) {
  return (
    <span
      className={`demo-badge ${size === 'md' ? 'demo-badge-md' : ''} ${className}`.trim()}
      role="note"
      tabIndex={0}
      aria-label={`Demo member. ${DEMO_LABEL}`}
      title={DEMO_LABEL}
      style={style}
    >
      Demo
    </span>
  );
}
