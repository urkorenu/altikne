import fs from "node:fs";
import path from "node:path";
import { SCHEMA_SQL } from "./schema.ts";

/**
 * Postgres access layer.
 *  - Production (Vercel): `DATABASE_URL` -> Neon via `pg` (pooled connection string).
 *  - Local dev / tests (no DATABASE_URL): embedded Postgres (PGlite) stored in DATA_DIR/pgdata.
 *
 * The statement API (`prepare(sql).get/all/run`) deliberately mirrors the old node:sqlite one
 * (with `?` placeholders), but every call is async.
 */

export function getDataDir(): string {
  return process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.resolve(process.cwd(), "data");
}

export function toGtin14Key(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length > 0 && digits.length <= 14) {
    return digits.padStart(14, "0");
  }
  return raw.trim();
}

type QueryResult = { rows: any[]; rowCount: number };

interface Driver {
  query(sql: string, params: unknown[]): Promise<QueryResult>;
  /** Run `fn` on a single connection inside BEGIN/COMMIT. */
  transaction<T>(fn: (q: Driver) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface Statement {
  get(...params: unknown[]): Promise<any | undefined>;
  all(...params: unknown[]): Promise<any[]>;
  run(...params: unknown[]): Promise<{ changes: number }>;
}

export interface Db {
  prepare(sql: string): Statement;
  /** Execute one or more statements with no parameters. */
  exec(sql: string): Promise<void>;
  /** Atomic unit of work; the callback receives a Db bound to one connection. */
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}

/** Convert `?` placeholders to `$1, $2, ...` (ignores `?` inside single-quoted literals). */
export function toPgPlaceholders(sql: string): string {
  let out = "";
  let n = 0;
  let inQuote = false;
  for (const ch of sql) {
    if (ch === "'") {
      inQuote = !inQuote;
      out += ch;
    } else if (ch === "?" && !inQuote) {
      out += `$${++n}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function wrap(driver: Driver, ready: () => Promise<void>): Db {
  const db: Db = {
    prepare(sql) {
      const text = toPgPlaceholders(sql);
      return {
        async get(...params) {
          await ready();
          const r = await driver.query(text, params);
          return r.rows[0];
        },
        async all(...params) {
          await ready();
          return (await driver.query(text, params)).rows;
        },
        async run(...params) {
          await ready();
          const r = await driver.query(text, params);
          return { changes: r.rowCount ?? 0 };
        },
      };
    },
    async exec(sql) {
      await ready();
      await driver.query(sql, []);
    },
    transaction(fn) {
      return driver.transaction((q) => fn(wrap(q, async () => {})));
    },
  };
  return db;
}

async function createPgDriver(url: string): Promise<Driver> {
  const pg = (await import("pg")).default;
  // COUNT(*) etc. come back as int8 strings by default.
  pg.types.setTypeParser(20, (v: string) => Number(v));
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.PG_POOL_MAX || 5),
    idleTimeoutMillis: 10_000,
  });
  const make = (client: { query: (...a: any[]) => Promise<any> }): Driver => ({
    async query(sql, params) {
      const r = await client.query(sql, params.length ? params : undefined);
      return { rows: r.rows ?? [], rowCount: r.rowCount ?? 0 };
    },
    async transaction() {
      throw new Error("Nested transactions are not supported");
    },
    async close() {},
  });
  const root = make(pool);
  return {
    query: root.query,
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(make(client));
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function createPgliteDriver(dir: string): Promise<Driver> {
  const { PGlite } = await import("@electric-sql/pglite");
  fs.mkdirSync(dir, { recursive: true });
  const pglite = new PGlite(dir);
  await pglite.waitReady;
  const norm = (r: { rows: any[]; affectedRows?: number }): QueryResult => ({
    rows: r.rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v]),
      ),
    ),
    rowCount: r.affectedRows ?? r.rows.length,
  });
  const make = (q: {
    query: (sql: string, params?: unknown[]) => Promise<any>;
    exec: (sql: string) => Promise<any>;
  }): Driver => ({
    async query(sql, params) {
      if (params.length === 0 && sql.includes(";") && /;\s*\S/.test(sql)) {
        await q.exec(sql);
        return { rows: [], rowCount: 0 };
      }
      return norm(await q.query(sql, params));
    },
    async transaction() {
      throw new Error("Nested transactions are not supported");
    },
    async close() {},
  });
  const root = make(pglite);
  return {
    query: root.query,
    transaction: (fn) => pglite.transaction((tx) => fn(make(tx as any))),
    close: () => pglite.close(),
  };
}

let state: { db: Db; driver: Promise<Driver>; key: string } | null = null;

function driverKey(): string {
  return process.env.DATABASE_URL ? `pg:${process.env.DATABASE_URL}` : `pglite:${getDataDir()}`;
}

export function getDb(): Db {
  const key = driverKey();
  if (state && state.key === key) {
    return state.db;
  }
  if (state) {
    void closeDb();
  }

  const url = process.env.DATABASE_URL;
  if (!url && process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is required in production");
  }
  const driverPromise = url
    ? createPgDriver(url)
    : createPgliteDriver(path.join(getDataDir(), "pgdata"));

  let readyPromise: Promise<void> | null = null;
  const ready = () => {
    readyPromise ??= (async () => {
      const driver = await driverPromise;
      await driver.query(SCHEMA_SQL, []);
    })();
    // Allow retry after a failed init (e.g. transient network error on cold start).
    readyPromise.catch(() => {
      readyPromise = null;
    });
    return readyPromise;
  };

  const lazyDriver: Driver = {
    async query(sql, params) {
      return (await driverPromise).query(sql, params);
    },
    async transaction(fn) {
      return (await driverPromise).transaction(fn);
    },
    async close() {
      await (await driverPromise).close();
    },
  };

  const db = wrap(lazyDriver, ready);
  // Transactions must also wait for schema readiness.
  const baseTx = db.transaction;
  db.transaction = async (fn) => {
    await ready();
    return baseTx(fn);
  };
  state = { db, driver: driverPromise, key };
  return db;
}

export async function closeDb(): Promise<void> {
  if (!state) {
    return;
  }
  const { driver } = state;
  state = null;
  try {
    await (await driver).close();
  } catch {
    // already closed
  }
}
