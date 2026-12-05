'use client';
/** Ambient tint from a poster, shared by the home hero and the title page (kept out of TitleOverview so
 * the home page doesn't download the whole title view for this one hook). */
import { useEffect, useState } from 'react';

/* ─── Colour helpers ────────────────────────────────────────────────────────── */

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h /= 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)].map((v) => Math.round(v * 255)) as [number, number, number];
}

/** Average colour of an image as "r g b" (for `rgb(var(--ambient) / a)`), or null. */
export function useAmbientColor(src: string | null | undefined): string | null {
  const [color, setColor] = useState<string | null>(null);
  useEffect(() => {
    setColor(null);
    if (!src || typeof window === 'undefined') return;
    // A tiny rendition is plenty for an average and loads instantly.
    const small = src.replace(/\/t\/p\/(w\d+|original)\//, '/t/p/w92/');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let cancelled = false;
    img.onload = () => {
      if (cancelled) return;
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        let r = 0, g = 0, b = 0, weight = 0;
        for (let i = 0; i < data.length; i += 4) {
          const pr = data[i], pg = data[i + 1], pb = data[i + 2];
          const max = Math.max(pr, pg, pb), min = Math.min(pr, pg, pb);
          // Favour saturated, mid-bright pixels so the tint is a colour, not grey or black.
          const sat = max === 0 ? 0 : (max - min) / max;
          const light = max / 255;
          const w = 0.15 + sat * 1.6 * (light > 0.15 && light < 0.95 ? 1 : 0.2);
          r += pr * w; g += pg * w; b += pb * w; weight += w;
        }
        if (!weight) return;
        r /= weight; g /= weight; b /= weight;
        // Keep the hue, but clamp saturation/lightness so the accent always reads on the
        // dark UI (a near-black poster would otherwise give an unreadable dark accent).
        const [h, s] = rgbToHsl(r, g, b);
        const sat = s < 0.08 ? 0 : Math.min(0.85, Math.max(0.45, s * 1.3));
        const [cr, cg, cb] = hslToRgb(h, sat, sat === 0 ? 0.82 : 0.7);
        setColor(`${cr} ${cg} ${cb}`);
      } catch {
        /* tainted canvas or decode issue: keep the default mint */
      }
    };
    img.src = small;
    return () => {
      cancelled = true;
    };
  }, [src]);
  return color;
}
