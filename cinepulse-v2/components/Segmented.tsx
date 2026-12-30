'use client';
import type { HTMLAttributes, ReactNode } from 'react';
import { useSlidingIndicator } from './hooks/useSlidingIndicator';

/** The filter pills (`.segmented`) with a highlight that slides to the active button. */
export function Segmented({ value, className = '', children, ...rest }: { value: string; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  const { ref, style, ready } = useSlidingIndicator<HTMLDivElement>(value);
  return (
    <div {...rest} ref={ref} style={style} className={`segmented glass ${ready ? 'has-pill' : ''} ${className}`}>
      <span className="seg-pill" aria-hidden="true" />
      {children}
    </div>
  );
}
