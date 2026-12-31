/**
 * Admin console: the audit log (who did what to whom, readable, filterable, exportable) and the
 * activity stream (which film each visit was about, with one film's own numbers). Rows are stored
 * with ids only; names and posters are looked up when an admin reads them.
 */
import { db, realUsersOnly } from './db';
import { catalog, titleById, titleIdAvailable } from './catalog';
import { isoTime } from './time';

const clampInt = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : dflt;
};
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`).toLowerCase()}%`;
const num = (v: unknown) => Number(v || 0);
const marks = (list: unknown[]) => list.map(() => '?').join(', ');
const parse = (s: unknown): Record<string, unknown> => { try { const v = JSON.parse(String(s || '{}')); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };

// ─── Paging and date range ───────────────────────────────────────────────────

const RANGE_MS: Record<string, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000 };
const sinceOf = (range: unknown): string | null => {
  const ms = RANGE_MS[String(range ?? '')];
  return ms ? new Date(Date.now() - ms).toISOString() : null;
};
/** analytics_events keeps "YYYY-MM-DD HH:MM:SS…", so its bounds are written the same way. */
const spaced = (iso: string) => iso.replace('T', ' ').slice(0, 19);

type Where = { sql: string[]; params: unknown[] };
const clause = (w: Where) => (w.sql.length ? `WHERE ${w.sql.join(' AND ')}` : '');
/** "older than this row": the stored time plus the id, so rows written in the same instant aren't skipped. */
function olderThan(w: Where, cursor: string | null | undefined, at: string, id: string) {
  const m = /^(\d{4}-\d{2}-\d{2}[T ][0-9:.+Z-]{5,30})(?:\|([\w-]{1,80}))?$/.exec(cursor || '');
  if (!m) return;
  if (m[2]) { w.sql.push(`(${at} < ? OR (${at} = ? AND ${id} < ?))`); w.params.push(m[1], m[1], m[2]); }
  else { w.sql.push(`${at} < ?`); w.params.push(m[1]); }
}
const cursorOf = (row: any) => (row ? `${row.created_at}|${row.id}` : null);

// ─── Film names and posters ──────────────────────────────────────────────────

export interface TitleCard { id: string; name: string; poster: string | null; year: string | null; kind: 'movie' | 'tv' }
const cards = new Map<string, { card: TitleCard; until: number }>();
const CARD_TTL = 6 * 3_600_000, CARD_MAX = 1500, CARD_BATCH = 120;
const small = (poster: string | null | undefined) => (poster ? poster.replace(/\/t\/p\/(w\d+|original)\//, '/t/p/w185/') : null);

/** Name, year and poster for each id. Bounded in number and time; whatever can't be found is left out. */
export async function titleCards(ids: Iterable<unknown>, deadlineMs = 4500): Promise<Record<string, TitleCard>> {
  const wanted = [...new Set([...ids].filter((id): id is string => typeof id === 'string' && !!id))].slice(0, CARD_BATCH);
  const out: Record<string, TitleCard> = {};
  const todo: string[] = [];
  for (const id of wanted) {
    const hit = cards.get(id);
    if (hit && hit.until > Date.now()) out[id] = hit.card;
    else if (titleIdAvailable(id)) todo.push(id);
  }
  if (todo.length) {
    const queue = [...todo];
    const stopAt = Date.now() + deadlineMs;
    const worker = async () => {
      for (let id = queue.shift(); id && Date.now() < stopAt; id = queue.shift()) {
        try {
          const t = await titleById(id);
          const card: TitleCard = { id, name: t.title, poster: small(t.poster), year: t.releaseDate?.slice(0, 4) ?? null, kind: t.mediaType === 'tv' ? 'tv' : 'movie' };
          if (cards.size >= CARD_MAX) cards.delete(cards.keys().next().value!);
          cards.set(id, { card, until: Date.now() + CARD_TTL });
          out[id] = card;
        } catch { /* gone from the catalogue, or it is down: the stored names below still help */ }
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(Array.from({ length: 8 }, worker)), new Promise((r) => { timer = setTimeout(r, deadlineMs); })]);
    clearTimeout(timer);
  }
  const missing = wanted.filter((id) => !out[id]);
  if (missing.length) {
    // Names members' own reviews and saves already carry.
    try {
      const [saved, reviewed] = await Promise.all([
        db().all(`SELECT title_id, MAX(title_json) AS title_json FROM library WHERE title_id IN (${marks(missing)}) GROUP BY title_id`, ...missing),
        db().all(`SELECT title_id, MAX(title_name) AS title_name FROM reviews WHERE title_id IN (${marks(missing)}) GROUP BY title_id`, ...missing),
      ]) as [any[], any[]];
      const kind = (id: string) => (id.startsWith('tv-') ? 'tv' as const : 'movie' as const);
      for (const r of reviewed) if (r.title_name) out[r.title_id] = { id: r.title_id, name: String(r.title_name), poster: null, year: null, kind: kind(r.title_id) };
      for (const r of saved) {
        const t = parse(r.title_json);
        if (typeof t.title === 'string' && t.title) out[r.title_id] = { id: r.title_id, name: t.title, poster: small(typeof t.poster === 'string' ? t.poster : null), year: typeof t.releaseDate === 'string' ? t.releaseDate.slice(0, 4) : null, kind: kind(r.title_id) };
      }
    } catch { /* names are a bonus, never a reason to fail the page */ }
  }
  return out;
}

// ─── Audit log ───────────────────────────────────────────────────────────────

export interface AuditTarget {
  kind: string; id: string; label: string;
  /** The film a review, comment or crew run is about. */
  title?: TitleCard | null; titleId?: string | null;
  excerpt?: string; memberId?: string | null; hidden?: boolean; gone?: boolean;
}
export interface AuditFilters { category?: string | null; action?: string | null; actor?: string | null; target?: string | null; involves?: string | null; q?: string | null; range?: string | null }

function auditWhere(f: AuditFilters): Where {
  const w: Where = { sql: [], params: [] };
  const add = (sql: string, ...p: unknown[]) => { w.sql.push(sql); w.params.push(...p); };
  if (f.category === 'account' || f.category === 'admin') add('category = ?', f.category);
  if (f.action && /^[a-z0-9_]{2,60}$/.test(f.action)) add('action = ?', f.action);
  if (f.actor) add('actor_id = ?', String(f.actor).slice(0, 80));
  if (f.target) add('target = ?', String(f.target).slice(0, 160));
  if (f.involves) add('(actor_id = ? OR target = ?)', String(f.involves).slice(0, 80), `user:${String(f.involves).slice(0, 80)}`);
  const since = sinceOf(f.range);
  if (since) add('created_at >= ?', since);
  const q = (f.q || '').trim().replace(/^@/, '').slice(0, 80);
  if (q) {
    const people = `SELECT id FROM users WHERE LOWER(COALESCE(username, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(NULLIF(display_name, ''), name)) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(email, '')) LIKE ? ESCAPE '\\'`;
    add(`(LOWER(action) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(actor_email, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(target, '')) LIKE ? ESCAPE '\\' OR LOWER(detail_json) LIKE ? ESCAPE '\\'
          OR actor_id IN (${people}) OR target IN (SELECT 'user:' || p.id FROM (${people}) p))`,
      like(q.replace(/\s+/g, '_')), like(q), like(q), like(q), like(q), like(q), like(q), like(q), like(q), like(q));
  }
  return w;
}

/** Who or what each entry was about: member names, film names, the review or comment itself. */
async function auditTargets(targets: Array<string | null>): Promise<Map<string, AuditTarget>> {
  const out = new Map<string, AuditTarget>();
  const ids: Record<string, string[]> = {};
  for (const t of new Set(targets)) {
    const m = /^([a-z]+):(.+)$/.exec(t || '');
    if (m) (ids[m[1]] ??= []).push(m[2]);
  }
  const d = db();
  const from = (kind: string, sql: (inList: string) => string) => (ids[kind]?.length ? d.all(sql(marks(ids[kind])), ...ids[kind]) as Promise<any[]> : Promise.resolve([] as any[]));
  const person = `COALESCE(NULLIF(u.username, ''), NULLIF(u.display_name, ''), u.name)`;
  const [users, reviews, comments] = await Promise.all([
    from('user', (l) => `SELECT u.id, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name FROM users u WHERE u.id IN (${l})`),
    from('review', (l) => `SELECT r.id, r.user_id, r.title_id, r.title_name, r.body, r.hidden_at, ${person} AS author FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.id IN (${l})`),
    from('comment', (l) => `SELECT CAST(c.id AS TEXT) AS id, c.user_id, c.body, c.hidden_at, r.title_id, r.title_name, ${person} AS author
                            FROM comments c JOIN users u ON u.id = c.user_id LEFT JOIN reviews r ON c.target_type = 'review' AND r.id = c.target_id WHERE CAST(c.id AS TEXT) IN (${l})`),
  ]);
  const titles = await titleCards([...(ids.title ?? []), ...reviews.map((r) => r.title_id), ...comments.map((c) => c.title_id)]);
  for (const u of users) out.set(`user:${u.id}`, { kind: 'user', id: u.id, memberId: u.id, label: u.username ? `@${u.username}` : u.name });
  for (const [kind, rows] of [['review', reviews], ['comment', comments]] as const) {
    for (const r of rows) {
      out.set(`${kind}:${r.id}`, {
        kind, id: String(r.id), memberId: r.user_id, label: `${r.author}’s ${kind}`, titleId: r.title_id ?? null,
        title: titles[r.title_id] ?? (r.title_name ? { id: r.title_id, name: r.title_name, poster: null, year: null, kind: 'movie' } : null),
        excerpt: String(r.body || '').slice(0, 280), hidden: !!r.hidden_at,
      });
    }
  }
  for (const id of ids.title ?? []) out.set(`title:${id}`, { kind: 'title', id, titleId: id, label: titles[id]?.name ?? id, title: titles[id] ?? null });
  for (const [kind, list] of Object.entries(ids)) {
    for (const id of list) if (!out.has(`${kind}:${id}`)) out.set(`${kind}:${id}`, { kind, id, label: kind === 'user' ? 'a deleted member' : `a removed ${kind}`, gone: true });
  }
  return out;
}

export async function listAudit(opts: AuditFilters & { before?: string | null; limit?: unknown }) {
  const limit = clampInt(opts.limit, 1, 5000, 100);
  const w = auditWhere(opts);
  olderThan(w, opts.before, 'created_at', 'id');
  const found = (await db().all(
    `SELECT id, category, action, actor_id, actor_email, target, detail_json, created_at FROM audit_log ${clause(w)} ORDER BY created_at DESC, id DESC LIMIT ?`, ...w.params, limit + 1,
  )) as any[];
  const rows = found.slice(0, limit);
  const actorIds = [...new Set(rows.map((r) => r.actor_id).filter(Boolean))];
  const [targets, actors] = await Promise.all([
    auditTargets(rows.map((r) => r.target)),
    actorIds.length ? db().all(`SELECT id, username, COALESCE(NULLIF(display_name, ''), name) AS name, avatar_url FROM users WHERE id IN (${marks(actorIds)})`, ...actorIds) as Promise<any[]> : [],
  ]);
  const people = new Map(actors.map((u) => [u.id, u]));
  const items = rows.map((r) => {
    const detail = parse(r.detail_json);
    const who = people.get(r.actor_id);
    let about = r.target ? targets.get(r.target) ?? null : null;
    // A deleted member is still named by what the entry itself recorded.
    if (about?.gone && about.kind === 'user') about = { ...about, label: detail.username ? `@${detail.username}` : typeof detail.email === 'string' ? detail.email : about.label };
    return {
      id: r.id as string, category: r.category as string, action: r.action as string, actorId: r.actor_id as string | null, actor: r.actor_email as string | null,
      actorName: (who?.name ?? null) as string | null, actorUsername: (who?.username ?? null) as string | null, actorAvatar: (who?.avatar_url ?? null) as string | null, actorGone: !!r.actor_id && !who,
      target: r.target as string | null, about, detail, at: isoTime(r.created_at),
    };
  });
  return { items, nextBefore: found.length > limit ? cursorOf(rows[rows.length - 1]) : null };
}

/** Totals for the chosen range: by action, by person, and the entries worth a second look. */
export async function auditSummary(opts: AuditFilters) {
  const d = db();
  const w = auditWhere({ range: opts.range, category: opts.category, actor: opts.actor, target: opts.target, involves: opts.involves, q: opts.q });
  const staff = auditWhere({ range: opts.range, category: 'admin' });
  const [actions, admins] = await Promise.all([
    d.all(`SELECT action, category, COUNT(*) AS n FROM audit_log ${clause(w)} GROUP BY action, category ORDER BY n DESC, action LIMIT 60`, ...w.params),
    d.all(`SELECT a.actor_id, MAX(a.actor_email) AS email, MAX(COALESCE(NULLIF(u.display_name, ''), u.name)) AS name, COUNT(*) AS n
           FROM (SELECT actor_id, actor_email FROM audit_log ${clause(staff)}) a LEFT JOIN users u ON u.id = a.actor_id WHERE a.actor_id IS NOT NULL GROUP BY a.actor_id ORDER BY n DESC LIMIT 20`, ...staff.params),
  ]) as [any[], any[]];
  const byAction = actions.map((a) => ({ action: String(a.action), category: String(a.category), n: num(a.n) }));
  const count = (test: (a: { action: string; category: string }) => boolean) => byAction.filter(test).reduce((s, a) => s + a.n, 0);
  return {
    total: count(() => true),
    signIns: count((a) => a.action === 'sign_in'),
    failedSignIns: count((a) => a.action === 'sign_in_failed'),
    adminActions: count((a) => a.category === 'admin'),
    actions: byAction,
    admins: admins.map((a) => ({ id: a.actor_id as string, name: (a.name || a.email || 'Unknown') as string, n: num(a.n) })),
  };
}

export function csv(header: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
    // Spreadsheet-safe: quote everything, and neutralise leading = + - @ so cells can't run formulas.
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  return [header.join(','), ...rows.map((r) => r.map(cell).join(','))].join('\r\n');
}

type AuditRow = Partial<Awaited<ReturnType<typeof listAudit>>['items'][number]>;
export function auditCsv(items: AuditRow[]): string {
  return csv(['time', 'category', 'action', 'actor', 'target', 'about', 'film', 'detail'], items.map((a) => [a.at, a.category, a.action, a.actor, a.target, a.about?.label, a.about?.title?.name, a.detail]));
}

// ─── Activity ────────────────────────────────────────────────────────────────

const TITLE_KEYS = ['titleId', 'toTitleId', 'likedTitleId', 'fromTitleId'] as const;
/** SQL reading a text field out of the event's JSON, for either database. */
const metaText = (key: (typeof TITLE_KEYS)[number] | 'query') => (db().dialect === 'postgres' ? `(e.metadata_json::jsonb ->> '${key}')` : `json_extract(e.metadata_json, '$.${key}')`);

export interface ActivityFilters { type?: string | null; user?: string | null; title?: string | null; q?: string | null; range?: string | null }

async function activityWhere(f: ActivityFilters): Promise<Where> {
  const w: Where = { sql: [], params: [] };
  const add = (sql: string, ...p: unknown[]) => { w.sql.push(sql); w.params.push(...p); };
  if (f.type && /^[a-z_]{2,40}$/.test(f.type)) add('e.event_type = ?', f.type);
  if (f.user === 'guests') add('e.user_id IS NULL');
  else if (f.user === 'members') add('e.user_id IS NOT NULL');
  else if (f.user) add('e.user_id = ?', String(f.user).slice(0, 80));
  if (f.title) add(`(${TITLE_KEYS.map((k) => `${metaText(k)} = ?`).join(' OR ')})`, ...TITLE_KEYS.map(() => String(f.title).slice(0, 80)));
  const since = sinceOf(f.range);
  if (since) add('e.created_at >= ?', spaced(since));
  const q = (f.q || '').trim().replace(/^@/, '').slice(0, 80);
  if (q) {
    // Events hold film ids, so a film's name is looked up in the catalogue first.
    const films = await Promise.race([
      catalog({ media: 'all', collection: 'trending', search: q, page: 1 }).then((r) => r.items.map((t) => t.id).slice(0, 20)).catch(() => [] as string[]),
      new Promise<string[]>((r) => setTimeout(() => r([]), 3500)),
    ]);
    const parts = [`LOWER(COALESCE(u.username, '')) LIKE ? ESCAPE '\\'`, `LOWER(COALESCE(NULLIF(u.display_name, ''), u.name, '')) LIKE ? ESCAPE '\\'`, `LOWER(COALESCE(${metaText('query')}, '')) LIKE ? ESCAPE '\\'`, `${metaText('titleId')} = ?`];
    const p: unknown[] = [like(q), like(q), like(q), q];
    if (films.length) { parts.push(`${metaText('titleId')} IN (${marks(films)})`, `${metaText('toTitleId')} IN (${marks(films)})`); p.push(...films, ...films); }
    add(`(${parts.join(' OR ')})`, ...p);
  }
  return w;
}

const EVENTS = `FROM analytics_events e LEFT JOIN users u ON u.id = e.user_id`;

export async function listActivity(opts: ActivityFilters & { before?: string | null; limit?: unknown; names?: boolean }) {
  const limit = clampInt(opts.limit, 1, 5000, 60);
  const w = await activityWhere(opts);
  olderThan(w, opts.before, 'e.created_at', 'e.id');
  const found = (await db().all(
    `SELECT e.id, e.event_type, e.metadata_json, e.user_id, e.created_at, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, u.avatar_url
     ${EVENTS} ${clause(w)} ORDER BY e.created_at DESC, e.id DESC LIMIT ?`, ...w.params, limit + 1,
  )) as any[];
  const rows = found.slice(0, limit);
  const metas = rows.map((r) => parse(r.metadata_json));
  const titles = await titleCards(metas.flatMap((m) => TITLE_KEYS.map((k) => m[k])));
  return {
    items: rows.map((r, i) => ({
      id: r.id as string, type: r.event_type as string, userId: r.user_id as string | null, username: (r.username || null) as string | null,
      name: (r.name || null) as string | null, avatarUrl: (r.avatar_url || null) as string | null, meta: metas[i], at: isoTime(r.created_at),
    })),
    titles,
    nextBefore: found.length > limit ? cursorOf(rows[rows.length - 1]) : null,
  };
}

/** What the current filters add up to. The kinds ignore the kind filter, so the others stay on offer. */
export async function activitySummary(opts: ActivityFilters) {
  const d = db();
  const [w, any] = await Promise.all([activityWhere(opts), activityWhere({ ...opts, type: null })]);
  const film = metaText('titleId');
  const [totals, types, top] = await Promise.all([
    d.get(`SELECT COUNT(*) AS n, COUNT(DISTINCT e.user_id) AS members, SUM(CASE WHEN e.user_id IS NULL THEN 1 ELSE 0 END) AS guests, COUNT(DISTINCT ${film}) AS films ${EVENTS} ${clause(w)}`, ...w.params),
    d.all(`SELECT e.event_type, COUNT(*) AS n ${EVENTS} ${clause(any)} GROUP BY e.event_type ORDER BY n DESC LIMIT 16`, ...any.params),
    d.all(`SELECT ${film} AS title_id, COUNT(*) AS n, COUNT(DISTINCT e.user_id) AS members ${EVENTS} ${clause({ sql: [...w.sql, "e.event_type = 'movie_opened'", `${film} IS NOT NULL`], params: w.params })}
           GROUP BY ${film} ORDER BY n DESC LIMIT 12`, ...w.params),
  ]) as [any, any[], any[]];
  const titles = await titleCards(top.map((t) => t.title_id));
  return {
    total: num(totals?.n), members: num(totals?.members), guestEvents: num(totals?.guests), films: num(totals?.films),
    types: types.map((t) => ({ type: String(t.event_type), n: num(t.n) })),
    top: top.map((t) => ({ titleId: String(t.title_id), opens: num(t.n), members: num(t.members), title: titles[t.title_id] ?? null })),
  };
}

export function activityCsv(r: Pick<Awaited<ReturnType<typeof listActivity>>, 'items' | 'titles'>): string {
  const main = (m: Record<string, unknown>) => String(m.titleId ?? m.toTitleId ?? m.likedTitleId ?? '');
  return csv(['time', 'event', 'member', 'film', 'film_id', 'detail'], r.items.map((e) => [e.at, e.type, e.username ?? 'guest', r.titles[main(e.meta)]?.name, main(e.meta), e.meta]));
}

/** One film as the site sees it: opens over time, who opened it, saves, reviews and calls (real members only). */
export async function titleActivity(id: string) {
  if (!titleIdAvailable(id)) return null;
  const d = db();
  const at = (ms: number) => spaced(new Date(Date.now() - ms).toISOString());
  const film = metaText('titleId'), real = realUsersOnly('u');
  const [title, opens, own, people] = await Promise.all([
    titleById(id).catch(() => null),
    d.get(`SELECT COUNT(*) AS n, SUM(CASE WHEN e.created_at >= ? THEN 1 ELSE 0 END) AS d1, SUM(CASE WHEN e.created_at >= ? THEN 1 ELSE 0 END) AS d7, SUM(CASE WHEN e.created_at >= ? THEN 1 ELSE 0 END) AS d30,
             COUNT(DISTINCT e.user_id) AS members, SUM(CASE WHEN e.user_id IS NULL THEN 1 ELSE 0 END) AS guests
           FROM analytics_events e WHERE e.event_type = 'movie_opened' AND ${film} = ?`, at(RANGE_MS['24h']), at(RANGE_MS['7d']), at(RANGE_MS['30d']), id),
    d.get(`SELECT (SELECT COUNT(*) FROM library l JOIN users u ON u.id = l.user_id WHERE l.title_id = ? AND ${real}) AS saves,
             (SELECT COUNT(*) FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.title_id = ? AND ${real}) AS reviews,
             (SELECT COUNT(*) FROM forecasts f JOIN users u ON u.id = f.user_id WHERE f.title_id = ? AND f.choice = 'hit' AND ${real}) AS hits,
             (SELECT COUNT(*) FROM forecasts f JOIN users u ON u.id = f.user_id WHERE f.title_id = ? AND f.choice = 'flop' AND ${real}) AS flops`, id, id, id, id),
    d.all(`SELECT u.id, u.username, COALESCE(NULLIF(u.display_name, ''), u.name) AS name, u.avatar_url, COUNT(*) AS n, MAX(e.created_at) AS last
           FROM analytics_events e JOIN users u ON u.id = e.user_id WHERE e.event_type = 'movie_opened' AND ${film} = ?
           GROUP BY u.id, u.username, u.display_name, u.name, u.avatar_url ORDER BY last DESC LIMIT 12`, id),
  ]) as [Awaited<ReturnType<typeof titleById>> | null, any, any, any[]];
  const card = title ? null : (await titleCards([id]))[id] ?? null;
  return {
    id, name: title?.title ?? card?.name ?? id, poster: small(title?.poster) ?? card?.poster ?? null, backdrop: title?.backdrop ?? null,
    kind: (title?.mediaType ?? card?.kind ?? 'movie') as 'movie' | 'tv', releaseDate: title?.releaseDate ?? null, genres: title?.genres?.slice(0, 4) ?? [], director: title?.director ?? null, runtime: title?.runtime ?? null,
    opens: { day: num(opens?.d1), week: num(opens?.d7), month: num(opens?.d30), all: num(opens?.n), members: num(opens?.members), guests: num(opens?.guests) },
    saves: num(own?.saves), reviews: num(own?.reviews), hits: num(own?.hits), flops: num(own?.flops),
    people: people.map((p) => ({ id: p.id as string, username: (p.username || null) as string | null, name: p.name as string, avatarUrl: (p.avatar_url || null) as string | null, opens: num(p.n), last: isoTime(p.last) })),
  };
}
