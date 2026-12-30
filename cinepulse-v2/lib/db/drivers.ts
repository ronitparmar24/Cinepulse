import type { DatabaseSync } from 'node:sqlite';
import { runAfterResponse } from '../background';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import postgres from 'postgres';
import { AsyncLock, bindValue, toPostgresPlaceholders, txScope, type Database, type Queryable } from './client';

// ─── SQLite ────────────────────────────────────────────────────────────────

/**
 * Wraps a node:sqlite connection in the async API.
 *
 * node:sqlite is synchronous and there is one connection. While a transaction is open
 * (it may await between statements), queries from other requests wait on a lock so they
 * cannot land inside — and be rolled back with — someone else's transaction.
 */
export function sqliteDatabase(raw: DatabaseSync, ready: Promise<void> = Promise.resolve()): Database {
  const lock = new AsyncLock();
  let txOpen = false;

  const direct: Queryable = {
    async get(sql, ...params) {
      return raw.prepare(sql).get(...(params.map(bindValue) as never[])) as never;
    },
    async all(sql, ...params) {
      return raw.prepare(sql).all(...(params.map(bindValue) as never[])) as never;
    },
    async run(sql, ...params) {
      const r = raw.prepare(sql).run(...(params.map(bindValue) as never[]));
      return { changes: Number(r.changes ?? 0) };
    },
    async exec(sql) {
      raw.exec(sql);
    },
  };

  const guarded = <K extends keyof Queryable>(key: K) =>
    (async (sql: string, ...params: unknown[]) => {
      await ready;
      if (txScope.getStore() || !txOpen) return (direct[key] as (s: string, ...p: unknown[]) => Promise<unknown>)(sql, ...params);
      return lock.run(() => (direct[key] as (s: string, ...p: unknown[]) => Promise<unknown>)(sql, ...params));
    }) as Queryable[K];

  return {
    dialect: 'sqlite',
    get: guarded('get'),
    all: guarded('all'),
    run: guarded('run'),
    exec: guarded('exec'),
    async transaction(fn) {
      await ready;
      if (txScope.getStore()) return fn();
      return lock.run(async () => {
        txOpen = true;
        raw.exec('BEGIN IMMEDIATE');
        try {
          const result = await txScope.run(direct, fn);
          raw.exec('COMMIT');
          return result;
        } catch (error) {
          try {
            raw.exec('ROLLBACK');
          } catch {
            /* keep the original error */
          }
          throw error;
        } finally {
          txOpen = false;
        }
      });
    },
    async close() {
      raw.close();
    },
  };
}

// ─── Postgres ──────────────────────────────────────────────────────────────

type Sql = postgres.Sql<Record<string, never>>;

/** int8 and numeric come back as strings by default; CinePulse treats them as numbers. */
const numberTypes = {
  int8: { to: 20, from: [20], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
  numeric: { to: 1700, from: [1700], serialize: (x: unknown) => String(x), parse: (x: string) => Number(x) },
};

type AnySql = Sql | postgres.TransactionSql<Record<string, never>>;

/** Read failures that say nothing about the query itself: a stalled or closed connection. */
export function isRetryableRead(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as Error & { code?: string }).code || '';
  return error.message.startsWith('Database query timed out')
    || ['CONNECTION_DESTROYED', 'CONNECTION_ENDED', 'CONNECTION_CLOSED', 'ECONNRESET', 'EPIPE'].includes(code)
    || /CONNECTION_(DESTROYED|ENDED|CLOSED)|ECONNRESET/.test(error.message);
}

/**
 * One query at a time per connection. By default postgres.js sends a query on a connection whose
 * current query has no parameters before that one has answered. A transaction-mode pooler may have
 * taken the server connection back by then, and the second query hangs until it times out.
 * `onexecute` returning false marks the connection as full until the answer arrives, as already
 * happens for queries with parameters. (`max_pipeline: 0` would do the same but breaks sql.begin.)
 */
const ONE_AT_A_TIME = { prepare: false, onexecute: () => false } as { prepare: boolean };

/**
 * `limitMs` bounds each query, including time spent waiting for a free pool connection. When it
 * runs out the query is cancelled and the call fails, so a stalled connection fails a request in
 * seconds instead of holding it until the platform's 300 s limit; `onTimeout` lets the pool
 * replace its connections (a query on a dead socket never frees its slot, even when cancelled).
 * `source` is the pool (or transaction) to use, read per query so a replaced pool takes effect.
 */
function pgQueryable(source: AnySql | { live: () => AnySql }, limitMs?: number, onTimeout?: (pool: AnySql) => void, beforeQuery?: () => void): Queryable {
  const current = 'live' in source ? source.live : () => source;
  const attempt = (text: string, params: unknown[]) => {
    const sql = current();
    const query = sql.unsafe(toPostgresPlaceholders(text), params.map(bindValue) as never[], ONE_AT_A_TIME);
    if (!limitMs) return query;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      query,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void Promise.resolve(query.cancel()).catch(() => {});
          onTimeout?.(sql);
          reject(new Error(`Database query timed out after ${limitMs / 1000}s`));
        }, limitMs);
      }),
    ]).finally(() => clearTimeout(timer));
  };
  const q = (text: string, params: unknown[]) => { beforeQuery?.(); return attempt(text, params); };
  // A read that timed out ran on a dead connection, and one that failed with a closed connection
  // was on a pool that has just been retired; either way the pool is fresh now, so try once more.
  // Writes are never retried (the first one may have gone through).
  const read = async (text: string, params: unknown[]) => {
    try {
      return await q(text, params);
    } catch (error) {
      if (limitMs && isRetryableRead(error)) return attempt(text, params);
      throw error;
    }
  };
  return {
    async get(text, ...params) {
      const rows = await read(text, params);
      return rows[0] as never;
    },
    async all(text, ...params) {
      return (await read(text, params)) as unknown as never[];
    },
    async run(text, ...params) {
      const result = await q(text, params);
      return { changes: result.count ?? 0 };
    },
    async exec(text) {
      await current().unsafe(text);
    },
  };
}

export interface PostgresOptions {
  url: string;
  schema: string;
  max?: number;
  migrationsDir?: string;
  /** Runs after migrations, on the same connection pool (seeding, backfills). */
  bootstrap?: (db: Database) => Promise<void>;
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export function postgresDatabase(options: PostgresOptions): Database {
  const schema = options.schema;
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`DATABASE_SCHEMA "${schema}" is not a valid schema name`);
  const makePool = () => postgres(options.url, {
    max: options.max ?? 5,
    prepare: false, // required by transaction-mode poolers (Supabase port 6543)
    idle_timeout: process.env.VERCEL ? 5 : 20, // serverless: hand idle connections back to the pooler quickly
    // Recycle connections every few minutes on Vercel so a long-lived instance never keeps one the
    // pooler has quietly dropped.
    max_lifetime: process.env.VERCEL ? 300 : null,
    connect_timeout: 10,
    onnotice: () => {},
    connection: { search_path: schema },
    types: numberTypes as never,
  }) as unknown as Sql;
  let sql = makePool();

  // A timed-out query usually means its connection is dead (the pooler dropped it without the
  // socket noticing). Cancelling doesn't free that slot, and with two slots per instance a couple of
  // dead ones stall every request on it. So the whole pool is swapped for a fresh one (at most every
  // 10 s). The old one is retired, not killed: queries already running on its healthy connection get
  // a few seconds to finish (killing them failed whole admin panels with CONNECTION_DESTROYED), and
  // anything still stuck after that is closed and, if it was a read, retried on the new pool.
  let lastReset = 0;
  const resetPool = (pool: AnySql) => {
    if (pool !== sql || Date.now() - lastReset < 10_000) return;
    lastReset = Date.now();
    const old = sql;
    sql = makePool();
    console.warn('[CINEPULSE DB] query timed out; replaced the connection pool');
    void old.end({ timeout: 3 }).catch(() => {});
  };

  // Serverless instances are frozen between requests. While frozen, the pooler drops idle
  // connections, but the idle timer that would have closed them on our side never runs, so on
  // wake-up the pool still holds them and the first queries hang on dead sockets. After a quiet
  // spell the pool is therefore replaced before use (new connections are cheap, same region).
  let lastActivity = 0;
  const freshAfterIdle = () => {
    const t = Date.now();
    if (process.env.VERCEL && lastActivity && t - lastActivity > 10_000) {
      const old = sql;
      sql = makePool();
      void old.end({ timeout: 5 }).catch(() => {});
    }
    lastActivity = t;
  };

  // Request queries are bounded (8 s, plus one retry for reads); housekeeping may run longer.
  const base = pgQueryable({ live: () => sql }, 8_000, resetPool, freshAfterIdle);
  // Housekeeping queries count as activity, so a long one never has its pool swapped out mid-run.
  const unbounded = pgQueryable({ live: () => sql }, undefined, undefined, () => { lastActivity = Date.now(); });
  let readyPromise: Promise<void> | null = null;
  let database: Database;
  // What bootstrap sees: the same pool, without waiting on `ready()` (it runs inside it).
  let bootstrapView: Database;

  // Requests wait for migrations only (normally a single read, see migratePostgres), and never
  // for long: a stuck start fails in seconds and the next request retries, instead of every
  // request on the instance hanging until the platform's 300 s limit.
  const ready = () => {
    if (!readyPromise) {
      readyPromise = withTimeout(
        migratePostgres(sql, schema, options.migrationsDir ?? join(process.cwd(), 'migrations', 'pg')),
        25_000,
        'Database start-up timed out',
      ).then(() => {
        if (options.bootstrap) runAfterResponse('db bootstrap', runBootstrap); // kept alive past the response
      }).catch((error) => {
        readyPromise = null; // let the next request retry
        throw error;
      });
    }
    return readyPromise;
  };

  // Housekeeping (cache cleanup, backfills, seed checks) runs in the background, at most once per
  // 15 minutes across instances. It used to run on every cold start before any request was
  // served, so a deploy that started dozens of instances ran it dozens of times at once.
  let bootstrapStarted = false;
  const runBootstrap = async () => {
    if (bootstrapStarted || !options.bootstrap) return;
    bootstrapStarted = true;
    try {
      const key = `bootstrap:${schema}`;
      const nowMs = Date.now();
      const claimed = await base.run(
        `INSERT INTO api_cache(cache_key, value, expires_at) VALUES (?, '1', ?)
         ON CONFLICT(cache_key) DO UPDATE SET value = '1', expires_at = excluded.expires_at
         WHERE api_cache.expires_at < ?`,
        key, nowMs + 15 * 60_000, nowMs,
      );
      if (!claimed.changes) return; // another instance ran it recently
      await options.bootstrap(bootstrapView);
    } catch (error) {
      console.warn('[CINEPULSE DB] background bootstrap failed:', error instanceof Error ? error.message : error);
    }
  };

  const scoped = <K extends keyof Queryable>(key: K) =>
    (async (text: string, ...params: unknown[]) => {
      const tx = txScope.getStore();
      if (tx) return (tx[key] as (s: string, ...p: unknown[]) => Promise<unknown>)(text, ...params);
      await ready();
      return (base[key] as (s: string, ...p: unknown[]) => Promise<unknown>)(text, ...params);
    }) as Queryable[K];

  database = {
    dialect: 'postgres',
    get: scoped('get'),
    all: scoped('all'),
    run: scoped('run'),
    exec: scoped('exec'),
    async transaction(fn) {
      if (txScope.getStore()) return fn();
      await ready();
      freshAfterIdle();
      // Bounded like single queries: a transaction stuck on a dead connection would otherwise hold
      // one of the instance's two connections until the platform's limit.
      const pool = sql;
      try {
        return (await withTimeout(pool.begin((tx) => txScope.run(pgQueryable(tx as never), fn)), 20_000, 'Database transaction timed out after 20s')) as never;
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Database transaction timed out')) resetPool(pool);
        throw error;
      }
    },
    async close() {
      await sql.end({ timeout: 5 });
    },
  };
  bootstrapView = {
    ...database,
    get: unbounded.get,
    all: unbounded.all,
    run: unbounded.run,
    exec: unbounded.exec,
    async transaction(fn) {
      if (txScope.getStore()) return fn();
      return (await sql.begin((tx) => txScope.run(pgQueryable(tx as never), fn))) as never;
    },
  };
  return database;
}

/**
 * Applies migrations/pg/*.sql in name order, once each, under an advisory lock so two
 * serverless instances starting together cannot both run them.
 */
export async function migratePostgres(sql: Sql, schema: string, dir: string): Promise<string[]> {
  const applied: string[] = [];
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
    : [];
  // Fast path: when every migration is already recorded (almost always), skip the advisory lock,
  // which otherwise makes every cold start wait its turn behind the others.
  try {
    const rows = await sql.unsafe(`SELECT name FROM ${schema}.schema_migrations`);
    const recorded = new Set(rows.map((r) => String((r as unknown as { name: string }).name)));
    if (files.every((f) => recorded.has(f))) return applied;
  } catch {
    // First run (no table yet): fall through to the locked path.
  }
  await sql.begin(async (tx) => {
    await tx.unsafe(`SELECT pg_advisory_xact_lock(hashtext('cinepulse-migrations:${schema}'))`);
    await tx.unsafe(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
    await tx.unsafe(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
    const done = new Set(
      (await tx.unsafe(`SELECT name FROM schema_migrations`)).map((r) => String((r as unknown as { name: string }).name)),
    );
    for (const file of files) {
      if (done.has(file)) continue;
      await tx.unsafe(readFileSync(join(dir, file), 'utf8'));
      await tx.unsafe(`INSERT INTO schema_migrations(name, applied_at) VALUES ($1, $2)`, [file, new Date().toISOString()]);
      applied.push(file);
    }
  });
  return applied;
}
