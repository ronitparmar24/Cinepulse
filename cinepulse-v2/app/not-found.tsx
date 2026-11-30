import Link from 'next/link';
import { Activity, ArrowLeft, Clapperboard, Users } from 'lucide-react';
import './not-found.css';

export const metadata = { title: 'Not found — CinePulse' };

const PLACES = [
  { href: '/?view=explore', label: 'Films', hint: 'Explore and the release calendar', Icon: Clapperboard },
  { href: '/?view=predictions', label: 'Predict', hint: 'Open calls and the leaderboard', Icon: Activity },
  { href: '/?view=community', label: 'Community', hint: 'Reviews, activity and circles', Icon: Users },
];

export default function NotFound() {
  return (
    <main className="nf">
      <div className="nf-aurora" aria-hidden="true"><i /><i /><i /></div>
      <section className="nf-card" aria-labelledby="nf-title">
        <p className="nf-code" aria-hidden="true">404</p>
        <span className="eyebrow mint nf-eyebrow">PAGE NOT FOUND</span>
        <h1 id="nf-title">That page isn&apos;t in the catalogue.</h1>
        <p className="nf-sub">The link may be old, or the film or profile may have moved. Head back, or jump straight to one of these.</p>
        <Link className="button primary nf-home" href="/"><ArrowLeft size={16} aria-hidden="true" /> Back to CinePulse</Link>
        <nav className="nf-links" aria-label="Popular places">
          {PLACES.map(({ href, label, hint, Icon }) => (
            <Link key={href} href={href} className="nf-link">
              <span className="nf-link-icon"><Icon size={17} aria-hidden="true" /></span>
              <span className="nf-link-text"><b>{label}</b><small>{hint}</small></span>
            </Link>
          ))}
        </nav>
      </section>
    </main>
  );
}
