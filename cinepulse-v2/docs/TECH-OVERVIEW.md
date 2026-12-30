# CinePulse: technical overview and improvement plan

Written 26 December 2026 for version 2.4.0. Counts come from the repository, timings from the live site.

## What it is

CinePulse tracks films and series, forecasts box office in public, and gives film fans a place to review, compare and argue. It runs at https://cinepulse-kohl.vercel.app as one Next.js app that serves the pages, the API and the scheduled jobs.

## How it fits together

```mermaid
flowchart LR
  B[Browser app<br/>React 19] --> P[Pages<br/>Next.js 16]
  B --> A["API dispatcher<br/>app/api/[...path]"]
  P --> L[lib/*]
  A --> R[14 route modules<br/>lib/api/routes] --> L
  C[Vercel cron, GitHub Action] --> A
  L --> DB[(Postgres on Supabase<br/>SQLite locally)]
  L --> T[TMDB and about 15 other sources]
  L --> M[Gemini, then Groq,<br/>then Workers AI, then templates]
```

| Part | Choice | Where |
| --- | --- | --- |
| Frontend | Next.js 16, React 19, TypeScript, plain CSS, no animation library | `app/`, `components/` |
| API | One dispatcher that mounts a handler per area | `app/api/[...path]/route.ts`, `lib/api/routes/` |
| Data | 73 tables; the same SQL runs on Postgres and SQLite | `migrations/pg/` (24 files), `lib/db.ts` |
| Sign-in | Email and password with one-time codes, or Google; HttpOnly session cookie | `lib/auth*` |
| Film data | TMDB first, then OMDb, Watchmode, Trakt, TVmaze, Wikidata, fanart.tv and others | `lib/catalog.ts`, `lib/fetchers/` |
| AI | Chat with tools, trailer reading, AI reviewers (labelled) | `lib/ai/` |
| Hosting | Vercel, Seoul region, 300-second function limit; a push to `main` deploys | `vercel.json` |
| Scheduled | Midnight UTC: settle calls, send alerts. Noon UTC and every 20 minutes: AI community tick | `lib/api/routes/ops.ts` |

### Size

| Folder | Files | Lines |
| --- | --- | --- |
| `app/` | 31 | 14,117 |
| `components/` | 148 | 38,869 |
| `lib/` | 182 | 42,822 |
| `tests/` | 141 | 12,851 |

TypeScript and CSS only. The largest are `app/globals.css` (11,157 lines), `components/Account.tsx` and `components/Discovery.tsx` (1,740 each), `lib/ai/chat/providers.ts` (1,670) and `lib/db.ts` (1,605).

### Speed, measured on the live site before this release

| Request | Time |
| --- | --- |
| Home page, first byte | 1.45 s cold, 0.49 s warm |
| Catalogue | about 0.2 s |
| Hype board | 1.4 to 1.8 s |
| Leaderboard | 0.44 s, with one 8.6 s spike |
| Daily Duel | 2.0 s cold, 0.45 s warm |
| First load | 334 KB compressed in 18 files, 68.5 KB of it the main stylesheet |

## What works well

- Forecasts are frozen on release day and scored in the open, including the wrong ones.
- Outside sources fail on their own: a page drops the part it can't fill and keeps the rest.
- Two databases, one set of queries, with a scanner that rejects SQL Postgres would refuse.
- 125 test files. Every push to `main` runs the type-check, the tests on SQLite, the build and browser tests.

## What this release fixed

- **Invented numbers.** The leaderboard showed made-up figures (such as 342 calls and 62% crowd confidence) when nothing had been measured, and recommendations fell back to made-up match scores. Both now say there is no data yet.
- **Followers-only lists were readable by anyone with the link**, and the names of private lists could appear in the activity feed.
- **The noon job ran past the 300-second limit** and was cut off. It now works to a time budget.
- **List shelves asked the database once per list.** They now ask once per page.
- **"Your call is settled" alerts existed but were never sent.**
- **The leaderboard waited 8 seconds for a database answer that never came.** The driver sent a second query on a connection before the first had answered, which Supabase's pooler can lose. Each connection now carries one query at a time.

## Improvement plan

Effort: S is under a day, M a few days, L a week or more, for one developer.

### Now: safety and speed

| Item | Why | Effort |
| --- | --- | --- |
| Set the second Turnstile key in Vercel | The sign-up bot check is off until both keys exist. Only the owner can do this | S |
| Test on Postgres in CI | Production runs Postgres, but CI only tests SQLite. The workflow with the Postgres and lint steps is in `cinepulse-v2/.github/`, which GitHub ignores; it reads only the repository root | S |
| Let members report lists | Lists now have a public page, but moderation only covers reviews and comments | S |
| Render the first home poster as a preloaded image | It is the slowest thing to appear on a phone | S |
| Split `globals.css` by page | 68.5 KB of CSS arrives before anything paints | M |

### Next: reasons to come back

| Item | Why | Effort |
| --- | --- | --- |
| Up-next calendar for series | TV tracking is a common request from Letterboxd users | M |
| Web push for release days, leaving-soon and new projects | Alerts only reach people who open the site | M |
| Lists made together | A natural next step for Watch Circles | M |
| Monthly recap | Wrapped already has the pieces; once a year is rare | M |
| Calendar feed to subscribe to | Puts release dates in the calendar people already use | S |

### Later: bigger bets

| Item | Why | Effort |
| --- | --- | --- |
| Search by mood ("slow, rainy, hopeful") | Embeddings over plots, reusing the chat's film tools | L |
| Hindi and Gujarati interface | Much of the catalogue and audience is Indian | L |
| Import from Trakt and IMDb | Moving history over is the main barrier to switching | M |
| A forecast model trained on settled calls | Needs a larger set of settled calls first | L |

### Code health, alongside the rest

- Break `Account.tsx` and `Discovery.tsx` into one file per section.
- Keep one copy of `CountUp`, `stagger` and the in-view hook; there are several.
- Replace scattered z-index values with a short named scale.

## Working on it

```
npm run dev          # local, SQLite
npm run typecheck
npm run lint         # includes the SQL scan
npm test
npm run build
```

- A schema change needs both a file in `migrations/pg/` and a step in `lib/db.ts`.
- A new view is registered in `lib/navigation.ts`; then `components/Cinepulse.tsx` (render it), `app/page.tsx` (title and description), `app/sitemap.ts`, `components/MoreSheet.tsx` and `lib/unifiedSearch.ts`. `tests/navigation-sections.test.ts` lists every view.
- Never commit `next-env.d.ts`; Next.js rewrites it.
