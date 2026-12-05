'use client';
import { useEffect, useState } from 'react';
import { Activity, Bookmark, Compass, Sparkles, ShieldCheck, CheckCircle2, ArrowRight, X } from 'lucide-react';
import type { User } from '@/lib/types';

function GoogleIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
    </svg>
  );
}

export function WelcomePopup({
  user,
  onClose,
  onNavigate,
}: {
  user: User;
  onClose: () => void;
  onNavigate?: (view: 'discover' | 'predictions' | 'library') => void;
}) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className={`welcome-popup-backdrop ${mounted ? 'visible' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
    >
      <div className="welcome-popup-card">
        <button
          className="welcome-close-btn"
          onClick={onClose}
          aria-label="Close welcome message"
        >
          <X size={18} />
        </button>

        {/* Ambient Top Glow */}
        <div className="welcome-glow-effect" aria-hidden="true" />

        <div className="welcome-header">
          <div className="welcome-badge-wrapper">
            <span className="welcome-star-icon">
              <Sparkles size={20} />
            </span>
            <div className="welcome-auth-badge">
              {user.isGoogle ? (
                <>
                  <GoogleIcon size={14} />
                  <span>Google Account Linked</span>
                </>
              ) : (
                <>
                  <ShieldCheck size={14} />
                  <span>Email Verified Member</span>
                </>
              )}
            </div>
          </div>

          <h2 id="welcome-title" className="welcome-title">
            Welcome to CinePulse,{' '}
            <span className="welcome-name-highlight">
              {user.name || 'Film Lover'}
            </span>
            !
          </h2>
          <p className="welcome-subtitle">
            You're officially set up with full access to transparent predictions,
            curated watchlists, and community pulses.
          </p>
        </div>

        <div className="welcome-perks-grid">
          <div
            className="welcome-perk-card"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as HTMLElement).click(); } }}
            onClick={() => {
              onNavigate?.('predictions');
              onClose();
            }}
          >
            <div className="welcome-perk-icon-wrap prediction-glow">
              <Activity size={20} />
            </div>
            <div>
              <div className="welcome-perk-heading">Cast Box-Office Predictions</div>
              <p className="welcome-perk-desc">
                Call hit or flop before opening night and climb community rankings.
              </p>
            </div>
          </div>

          <div
            className="welcome-perk-card"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as HTMLElement).click(); } }}
            onClick={() => {
              onNavigate?.('library');
              onClose();
            }}
          >
            <div className="welcome-perk-icon-wrap library-glow">
              <Bookmark size={20} />
            </div>
            <div>
              <div className="welcome-perk-heading">Personal Film Journal</div>
              <p className="welcome-perk-desc">
                Save watchlist titles, record watch status, and save 5-star ratings.
              </p>
            </div>
          </div>

          <div
            className="welcome-perk-card"
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as HTMLElement).click(); } }}
            onClick={() => {
              onNavigate?.('discover');
              onClose();
            }}
          >
            <div className="welcome-perk-icon-wrap discover-glow">
              <Compass size={20} />
            </div>
            <div>
              <div className="welcome-perk-heading">Explore Real TMDB Titles</div>
              <p className="welcome-perk-desc">
                Discover trending releases, cast profiles, trailers, and where to stream.
              </p>
            </div>
          </div>
        </div>

        <div className="welcome-actions">
          <button
            className="welcome-primary-btn"
            onClick={() => {
              onNavigate?.('discover');
              onClose();
            }}
          >
            <span>Dive In</span>
            <ArrowRight size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}
