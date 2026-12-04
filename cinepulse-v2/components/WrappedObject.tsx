'use client';
/**
 * Glossy, iridescent "3D" objects for Wrapped slides, drawn in SVG (sharp at any size, no image
 * files). One shared holographic gradient, rim shading and specular highlights give them a
 * chrome-and-candy look; CSS makes them float and the sheen slowly drift.
 */
import { useId, type ReactElement } from 'react';
import type { StatusObject } from '@/lib/wrappedStatus';

export function WrappedObject({ kind, size = 220 }: { kind: StatusObject; size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const iri = `iri${uid}`, rim = `rim${uid}`, gloss = `gloss${uid}`, glow = `glow${uid}`, dark = `dark${uid}`, ball = `ball${uid}`;
  const fill = `url(#${iri})`;
  const stroke = `url(#${rim})`;
  const shine = (cx: number, cy: number, rx: number, ry: number, rot = -24) => (
    <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={`url(#${gloss})`} transform={`rotate(${rot} ${cx} ${cy})`} />
  );
  const heart = (x: number, y: number, s: number) =>
    `M${x} ${y + s * 0.3} C${x} ${y - s * 0.15} ${x - s * 0.55} ${y - s * 0.2} ${x - s * 0.55} ${y + s * 0.22} C${x - s * 0.55} ${y + s * 0.55} ${x - s * 0.1} ${y + s * 0.78} ${x} ${y + s * 0.95} C${x + s * 0.1} ${y + s * 0.78} ${x + s * 0.55} ${y + s * 0.55} ${x + s * 0.55} ${y + s * 0.22} C${x + s * 0.55} ${y - s * 0.2} ${x} ${y - s * 0.15} ${x} ${y + s * 0.3}Z`;

  const shapes: Record<StatusObject, ReactElement> = {
    reel: (
      <g>
        <circle cx="100" cy="100" r="72" fill={fill} stroke={stroke} strokeWidth="5" />
        <circle cx="100" cy="100" r="58" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="2" />
        {[0, 72, 144, 216, 288].map((a) => {
          const r = (a * Math.PI) / 180;
          return <circle key={a} cx={100 + Math.cos(r) * 36} cy={100 + Math.sin(r) * 36} r="15" fill={`url(#${dark})`} stroke="rgba(255,255,255,0.5)" strokeWidth="2" />;
        })}
        <circle cx="100" cy="100" r="9" fill={`url(#${dark})`} stroke="rgba(255,255,255,0.6)" strokeWidth="2" />
        {shine(72, 66, 30, 12)}
      </g>
    ),
    ticket: (
      <g transform="rotate(-12 100 100)">
        <path d="M30 60 h140 a10 10 0 0 1 10 10 v14 a16 16 0 0 0 0 32 v14 a10 10 0 0 1 -10 10 h-140 a10 10 0 0 1 -10 -10 v-14 a16 16 0 0 0 0 -32 v-14 a10 10 0 0 1 10 -10z" fill={fill} stroke={stroke} strokeWidth="5" />
        <line x1="128" y1="66" x2="128" y2="134" stroke="rgba(255,255,255,0.7)" strokeWidth="3" strokeDasharray="6 6" />
        <path d="M78 82 l6 13 14 2 -10 10 2 14 -12 -7 -12 7 2 -14 -10 -10 14 -2z" fill="rgba(255,255,255,0.85)" />
        {shine(70, 72, 34, 8, -8)}
      </g>
    ),
    glasses: (
      <g>
        <path d="M22 86 Q22 70 40 70 H160 Q178 70 178 86" fill="none" stroke={stroke} strokeWidth="10" strokeLinecap="round" />
        <path d={heart(62, 62, 74)} fill={fill} stroke={stroke} strokeWidth="5" />
        <path d={heart(138, 62, 74)} fill={fill} stroke={stroke} strokeWidth="5" />
        <path d={heart(62, 72, 52)} fill="rgba(255,70,140,0.55)" />
        <path d={heart(138, 72, 52)} fill="rgba(70,200,255,0.55)" />
        <rect x="92" y="88" width="16" height="10" rx="5" fill={fill} stroke={stroke} strokeWidth="3" />
        {shine(52, 84, 14, 7)}
        {shine(128, 84, 14, 7)}
      </g>
    ),
    popcorn: (
      <g>
        {[[62, 60, 20], [84, 48, 22], [108, 46, 22], [132, 56, 21], [74, 74, 18], [100, 64, 20], [124, 74, 18]].map(([x, y, r], i) => (
          <circle key={i} cx={x} cy={y} r={r} fill="#fff7e8" stroke="rgba(255,200,120,0.9)" strokeWidth="2" />
        ))}
        <path d="M48 78 H152 L138 172 H62 Z" fill={fill} stroke={stroke} strokeWidth="5" strokeLinejoin="round" />
        {[0, 1, 2].map((i) => <path key={i} d={`M${66 + i * 26} 78 L${74 + i * 22} 172 H${84 + i * 22} L${80 + i * 26} 78Z`} fill="rgba(255,255,255,0.55)" />)}
        <rect x="44" y="72" width="112" height="14" rx="7" fill={fill} stroke={stroke} strokeWidth="4" />
        {shine(64, 110, 8, 30, 8)}
      </g>
    ),
    crystal: (
      <g>
        <path d="M58 150 H142 L154 176 H46 Z" fill={fill} stroke={stroke} strokeWidth="5" strokeLinejoin="round" />
        <circle cx="100" cy="92" r="62" fill={fill} stroke={stroke} strokeWidth="5" />
        <circle cx="100" cy="92" r="62" fill={`url(#${ball})`} opacity="0.55" />
        <path d="M100 72 l5 14 14 5 -14 5 -5 14 -5 -14 -14 -5 14 -5z" fill="#fff" opacity="0.9" />
        <circle cx="128" cy="70" r="4" fill="#fff" opacity="0.8" />
        {shine(76, 64, 26, 12)}
      </g>
    ),
    hourglass: (
      <g>
        <rect x="46" y="24" width="108" height="16" rx="8" fill={fill} stroke={stroke} strokeWidth="4" />
        <rect x="46" y="160" width="108" height="16" rx="8" fill={fill} stroke={stroke} strokeWidth="4" />
        <path d="M60 40 H140 C140 78 108 88 108 100 C108 112 140 122 140 160 H60 C60 122 92 112 92 100 C92 88 60 78 60 40Z" fill="rgba(255,255,255,0.12)" stroke={stroke} strokeWidth="5" />
        <path d="M74 58 H126 C122 76 104 84 100 96 C96 84 78 76 74 58Z" fill={fill} />
        <path d="M100 112 C104 126 128 136 132 156 H68 C72 136 96 126 100 112Z" fill={fill} />
        {shine(78, 64, 6, 18, 18)}
      </g>
    ),
    tv: (
      <g>
        <line x1="84" y1="44" x2="64" y2="18" stroke={stroke} strokeWidth="5" strokeLinecap="round" />
        <line x1="116" y1="44" x2="136" y2="18" stroke={stroke} strokeWidth="5" strokeLinecap="round" />
        <rect x="26" y="44" width="148" height="110" rx="24" fill={fill} stroke={stroke} strokeWidth="5" />
        <rect x="42" y="58" width="96" height="82" rx="14" fill={`url(#${dark})`} stroke="rgba(255,255,255,0.4)" strokeWidth="2" />
        <path d="M80 82 L108 99 L80 116Z" fill="#fff" opacity="0.9" />
        <circle cx="156" cy="80" r="7" fill="rgba(255,255,255,0.8)" />
        <circle cx="156" cy="104" r="7" fill="rgba(255,255,255,0.5)" />
        <rect x="70" y="154" width="60" height="12" rx="6" fill={fill} stroke={stroke} strokeWidth="3" />
        {shine(60, 66, 18, 6, -10)}
      </g>
    ),
    clapper: (
      <g>
        <g transform="rotate(-16 40 70)">
          <rect x="34" y="52" width="136" height="26" rx="6" fill={fill} stroke={stroke} strokeWidth="4" />
          {[0, 1, 2, 3].map((i) => <path key={i} d={`M${48 + i * 32} 52 l18 0 -12 26 -18 0z`} fill={`url(#${dark})`} />)}
        </g>
        <rect x="34" y="84" width="136" height="88" rx="12" fill={fill} stroke={stroke} strokeWidth="5" />
        <rect x="34" y="84" width="136" height="22" rx="8" fill={`url(#${dark})`} opacity="0.85" />
        {[0, 1, 2, 3].map((i) => <path key={i} d={`M${46 + i * 32} 84 l18 0 -10 22 -18 0z`} fill="rgba(255,255,255,0.75)" />)}
        <line x1="50" y1="130" x2="150" y2="130" stroke="rgba(255,255,255,0.6)" strokeWidth="3" />
        <line x1="50" y1="150" x2="120" y2="150" stroke="rgba(255,255,255,0.45)" strokeWidth="3" />
        {shine(64, 120, 18, 6, -6)}
      </g>
    ),
    trophy: (
      <g>
        <path d="M60 36 H140 V80 C140 108 122 124 100 124 C78 124 60 108 60 80Z" fill={fill} stroke={stroke} strokeWidth="5" />
        <path d="M60 50 H40 C38 78 50 92 66 96" fill="none" stroke={stroke} strokeWidth="8" strokeLinecap="round" />
        <path d="M140 50 H160 C162 78 150 92 134 96" fill="none" stroke={stroke} strokeWidth="8" strokeLinecap="round" />
        <rect x="90" y="122" width="20" height="26" fill={fill} stroke={stroke} strokeWidth="4" />
        <rect x="62" y="146" width="76" height="26" rx="8" fill={fill} stroke={stroke} strokeWidth="5" />
        <path d="M100 58 l6 13 14 2 -10 10 2 14 -12 -7 -12 7 2 -14 -10 -10 14 -2z" fill="rgba(255,255,255,0.85)" />
        {shine(76, 60, 8, 22, 12)}
      </g>
    ),
  };

  return (
    <div className="wo" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 200 200" width={size} height={size}>
        <defs>
          <linearGradient id={iri} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ff5fc8" />
            <stop offset="0.28" stopColor="#ffb36b" />
            <stop offset="0.5" stopColor="#d9ff7a" />
            <stop offset="0.72" stopColor="#5fe3ff" />
            <stop offset="1" stopColor="#9b7bff" />
            <animateTransform attributeName="gradientTransform" type="rotate" values="0 0.5 0.5;24 0.5 0.5;0 0.5 0.5" dur="7s" repeatCount="indefinite" />
          </linearGradient>
          <linearGradient id={rim} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffd6f4" />
            <stop offset="0.5" stopColor="#7a3cff" />
            <stop offset="1" stopColor="#1d0b4d" />
          </linearGradient>
          <radialGradient id={gloss} cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#fff" stopOpacity="0.95" />
            <stop offset="1" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={dark} cx="0.35" cy="0.3" r="0.8">
            <stop offset="0" stopColor="#3b1f7a" />
            <stop offset="1" stopColor="#0d0620" />
          </radialGradient>
          <radialGradient id={ball} cx="0.35" cy="0.3" r="0.75">
            <stop offset="0" stopColor="#fff" stopOpacity="0.7" />
            <stop offset="0.6" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
          <filter id={glow} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="9" />
          </filter>
        </defs>
        <ellipse cx="100" cy="180" rx="56" ry="8" fill="rgba(120,80,255,0.35)" filter={`url(#${glow})`} />
        <g className="wo-body">{shapes[kind]}</g>
      </svg>
    </div>
  );
}
