'use client';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, ImageIcon, LoaderCircle, Share2 } from 'lucide-react';
import { Modal } from './UI';
import { useApp } from './Context';
import './share-sheet.css';

type Format = 'story' | 'square';
/** Profile cards only: the magazine cover, the newspaper front page or the member pass. */
type CardStyle = 'cover' | 'daily' | 'pass';
const CARD_STYLES: Array<[CardStyle, string]> = [['cover', 'Cover'], ['daily', 'Daily'], ['pass', 'Pass']];

export type ShareKind = 'review' | 'watched' | 'profile';

/**
 * Share a review, a "just watched" log or a profile as an image made for social apps —
 * Instagram/WhatsApp stories or a feed post — plus a link that unfurls into a rich preview.
 * For 'profile', `id` is the username and `title` the display name; `own` marks your own profile.
 */
export function ShareSheet({ kind, id, title, version, own, onClose }: { kind: ShareKind; id: string; title: string; version?: string; own?: boolean; onClose: () => void }) {
  const { toast } = useApp();
  const [format, setFormat] = useState<Format>('story');
  const [style, setStyle] = useState<CardStyle>('cover');
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [slow, setSlow] = useState(false);
  const v = encodeURIComponent(version || '1');
  const urlFor = (f: Format, st: CardStyle = style) => `/api/share/${kind}/${encodeURIComponent(id)}?format=${f}${kind === 'profile' ? `&style=${st}` : ''}&v=${v}${attempt ? `&r=${attempt}` : ''}`;
  const imageUrl = urlFor(format);
  const pageUrl = typeof window === 'undefined' ? null
    : kind === 'review' ? `${window.location.origin}/r/${encodeURIComponent(id)}`
    : kind === 'profile' ? `${window.location.origin}/u/${encodeURIComponent(id)}`
    : null;
  const text = kind === 'review' ? `My review of ${title} on CinePulse`
    : kind === 'profile' ? (own ? 'Find me on CinePulse — my films, reviews and favourite four' : `${title} (@${id}) on CinePulse`)
    : `Just watched ${title} — logged on CinePulse`;
  const heading = kind === 'review' ? 'Share your review' : kind === 'profile' ? (own ? 'Share your profile' : 'Share this profile') : 'Share what you watched';
  const loaded = loadedUrl === imageUrl;
  const imgRef = useRef<HTMLImageElement>(null);
  // Safety net: if the load event was missed (cached image), notice the finished image anyway.
  useEffect(() => {
    let tries = 0;
    const t = window.setInterval(() => {
      const img = imgRef.current;
      if (img?.complete && img.naturalWidth > 0) { setLoadedUrl(imageUrl); window.clearInterval(t); }
      else if (++tries > 60) window.clearInterval(t);
    }, 500);
    return () => window.clearInterval(t);
  }, [imageUrl]);

  // Taking far longer than usual: offer a retry instead of an endless shimmer.
  useEffect(() => {
    setSlow(false);
    if (loaded) return;
    const t = window.setTimeout(() => setSlow(true), 25_000);
    return () => window.clearTimeout(t);
  }, [imageUrl, loaded]);

  // Once one size is ready, make the other in the background so switching is instant
  // (for profiles, also the neighbouring card styles, at this size only).
  useEffect(() => {
    if (!loaded) return;
    const other = new Image();
    other.src = urlFor(format === 'story' ? 'square' : 'story');
    if (kind === 'profile') {
      const at = CARD_STYLES.findIndex(([st]) => st === style);
      for (const [st] of [CARD_STYLES[at - 1], CARD_STYLES[at + 1]].filter(Boolean)) {
        const next = new Image();
        next.src = urlFor(format, st);
      }
    }
  }, [loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const getFile = async () => {
    const res = await fetch(imageUrl, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('The image could not be made right now.');
    const blob = await res.blob();
    return new File([blob], `cinepulse-${kind}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}${kind === 'profile' ? `-${style}` : ''}-${format}.png`, { type: 'image/png' });
  };

  const shareImage = async () => {
    setBusy(true);
    try {
      const file = await getFile();
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
      if (nav.share && nav.canShare?.({ files: [file] })) {
        try { await nav.share({ files: [file], title: text, text: pageUrl ? `${text} ${pageUrl}` : text }); return; } catch (e) { if ((e as Error).name === 'AbortError') return; }
      }
      save(file);
      toast('Image saved. Post it from your gallery.');
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const save = (file: File) => {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  const download = async () => { setBusy(true); try { save(await getFile()); } catch (e) { toast((e as Error).message); } finally { setBusy(false); } };
  const copy = async () => {
    if (!pageUrl) return;
    try { await navigator.clipboard.writeText(pageUrl); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { toast(pageUrl); }
  };
  const enc = encodeURIComponent;
  const links = pageUrl ? [
    { name: 'WhatsApp', href: `https://wa.me/?text=${enc(`${text} ${pageUrl}`)}` },
    { name: 'X', href: `https://twitter.com/intent/tweet?text=${enc(text)}&url=${enc(pageUrl)}` },
    { name: 'Facebook', href: `https://www.facebook.com/sharer/sharer.php?u=${enc(pageUrl)}` },
    { name: 'Threads', href: `https://www.threads.net/intent/post?text=${enc(`${text} ${pageUrl}`)}` },
    { name: 'Telegram', href: `https://t.me/share/url?url=${enc(pageUrl)}&text=${enc(text)}` },
  ] : [];

  return (
    <Modal label={`Share ${title}`} onClose={onClose}>
      <div className="sh">
        <div className="sh-head">
          <span className="sh-icon"><Share2 size={18} /></span>
          <div><span className="eyebrow mint">SHARE</span><h2>{heading}</h2></div>
        </div>
        {kind === 'profile' && (
          <div className="sh-styles" role="group" aria-label="Card style">
            {CARD_STYLES.map(([st, label]) => (
              <button key={st} type="button" aria-pressed={style === st} className={style === st ? 'is-on' : ''} onClick={() => setStyle(st)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="sh-formats" role="tablist" aria-label="Image size">
          {(['story', 'square'] as Format[]).map((f) => (
            <button key={f} type="button" role="tab" aria-selected={format === f} className={format === f ? 'is-on' : ''} onClick={() => setFormat(f)}>
              {f === 'story' ? 'Story · 9:16' : 'Post · 4:5'}
            </button>
          ))}
        </div>
        <div className={`sh-preview is-${format}`}>
          {!loaded && <CardPlaceholder key={`placeholder:${imageUrl}`} kind={kind} cardStyle={style} slow={slow} onRetry={() => setAttempt((n) => n + 1)} />}
          <img ref={imgRef} key={`image:${imageUrl}`} src={imageUrl} alt={`Share card for ${title}`} className={loaded ? 'is-ready' : ''} onLoad={() => setLoadedUrl(imageUrl)} onError={() => { setLoadedUrl(imageUrl); toast('The image could not be made right now.'); }} />
        </div>
        <div className="sh-actions">
          <button type="button" className="button primary" onClick={() => void shareImage()} disabled={busy}>{busy ? <LoaderCircle size={16} className="spin" /> : <ImageIcon size={16} />} Share image</button>
          <button type="button" className="button secondary" onClick={() => void download()} disabled={busy}><Download size={16} /> Save</button>
          {pageUrl && <button type="button" className="button secondary" onClick={() => void copy()}>{copied ? <Check size={16} /> : <Copy size={16} />} {copied ? 'Copied' : 'Copy link'}</button>}
        </div>
        {links.length > 0 && (
          <div className="sh-links">{links.map((l) => <a key={l.name} href={l.href} target="_blank" rel="noopener noreferrer">{l.name}</a>)}</div>
        )}
        <p className="sh-hint">For Instagram, tap <b>Share image</b> on your phone and pick Instagram → Story or Post.{kind === 'review' ? ' Links show your card as a preview wherever you paste them.' : kind === 'profile' ? ' The profile link shows this card as a preview wherever you paste it.' : ''}</p>
      </div>
    </Modal>
  );
}

const MAKING_STEPS: Array<[number, string]> = [[0, 'Grabbing the poster…'], [1600, 'Setting your words…'], [3400, 'Printing your ticket…'], [6000, 'Almost there…']];
const PROFILE_STEPS: Array<[number, string]> = [[0, 'Gathering the favourites…'], [1600, 'Counting the films…'], [3400, 'Printing the member pass…'], [6000, 'Almost there…']];
const PROFILE_COVER_STEPS: Array<[number, string]> = [[0, 'Gathering the favourites…'], [1600, 'Picking your colours…'], [3400, 'Printing the cover…'], [6000, 'Almost there…']];
const PROFILE_DAILY_STEPS: Array<[number, string]> = [[0, 'Gathering the favourites…'], [1600, 'Setting the type…'], [3400, 'Printing the front page…'], [6000, 'Almost there…']];

/** A shimmering stand-in shaped like the card, with a progress bar paced to the real wait. */
function CardPlaceholder({ kind, cardStyle, slow, onRetry }: { kind: ShareKind; cardStyle: CardStyle; slow: boolean; onRetry: () => void }) {
  const [step, setStep] = useState(0);
  const steps = kind === 'profile' ? (cardStyle === 'cover' ? PROFILE_COVER_STEPS : cardStyle === 'daily' ? PROFILE_DAILY_STEPS : PROFILE_STEPS) : MAKING_STEPS;
  useEffect(() => {
    const timers = steps.slice(1).map(([at], i) => window.setTimeout(() => setStep(i + 1), at));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [steps]);
  return (
    <div className={`sh-skel ${kind === 'profile' ? 'is-profile' : ''}`} aria-busy="true">
      <div className="sh-skel-glow" />
      <div className="sh-skel-brand"><i className="ex-skel" /><b className="ex-skel" /></div>
      {kind === 'profile' ? (
        <div className="sh-skel-profile">
          <span className="sh-skel-avatar ex-skel" />
          <i className="ex-skel" />
          <div className="sh-skel-favs">{[0, 1, 2, 3].map((n) => <span key={n} className="ex-skel" />)}</div>
        </div>
      ) : <div className="sh-skel-poster ex-skel" />}
      <div className="sh-skel-ticket">
        <i className="ex-skel" /><i className="ex-skel" /><i className="ex-skel short" />
      </div>
      {slow ? (
        <span className="sh-skel-status is-slow" role="status">Taking longer than usual. <button type="button" onClick={onRetry}>Try again</button></span>
      ) : (
        <span className="sh-skel-status" role="status"><LoaderCircle size={13} className="spin" /> <span key={step} className="sh-skel-step">{steps[step][1]}</span></span>
      )}
      <div className="sh-skel-bar" aria-hidden="true"><i /></div>
    </div>
  );
}
