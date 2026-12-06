/**
 * One-time migration: copy user data from the old Fly SQLite file into Postgres.
 *
 *   DATABASE_URL=postgres://... npm run import:sqlite -- ./pantry.db [--with-catalog]
 *
 * Get the file from Fly first:  fly ssh sftp get /data/pantry.db ./pantry.db
 * (stop writes / put the app in maintenance first so nothing is lost between copy and cutover).
 *
 * The product catalog is skipped by default because the ingest job rebuilds it;
 * pass --with-catalog to copy it too. Safe to re-run: rows already present are left untouched.
 */
import { DatabaseSync } from "node:sqlite";
import { closeDb, getDb } from "../server/db.ts";

// Parents before children so foreign keys are satisfied.
const USER_TABLES = [
  "users",
  "households",
  "household_members",
  "sessions",
  "subscriptions",
  "webhook_events",
  "user_products",
  "household_invites",
  "api_tokens",
  "oauth_clients",
  "oauth_auth_codes",
  "oauth_access_tokens",
  "inventory_items",
  "scan_events",
];
const CATALOG_TABLES = ["chains", "products"];

const args = process.argv.slice(2);
const sqlitePath = args.find((a) => !a.startsWith("--"));
const withCatalog = args.includes("--with-catalog");
if (!sqlitePath) {
  console.error("usage: import-sqlite.ts <pantry.db> [--with-catalog]");
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL must point at the target Postgres database");
  process.exit(2);
}

const src = new DatabaseSync(sqlitePath, { readOnly: true });
const db = getDb();
const tables = withCatalog ? [...CATALOG_TABLES, ...USER_TABLES] : USER_TABLES;
const CHUNK = 200;

for (const table of tables) {
  const exists = src
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?")
    .get(table);
  if (!exists) {
    console.log(`${table}: not in source, skipping`);
    continue;
  }
  const cols = (src.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  const rows = src.prepare(`SELECT ${cols.join(", ")} FROM ${table}`).all() as Array<
    Record<string, unknown>
  >;

  let inserted = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const placeholders = chunk
      .map(() => `(${cols.map(() => "?").join(", ")})`)
      .join(", ");
    const res = await db
      .prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES ${placeholders} ON CONFLICT DO NOTHING`)
      .run(...chunk.flatMap((row) => cols.map((c) => row[c] ?? null)));
    inserted += res.changes;
  }
  console.log(`${table}: ${inserted}/${rows.length} rows copied`);
}

// Keep the BIGSERIAL in step with the copied ids.
await db.exec(
  "SELECT setval(pg_get_serial_sequence('scan_events', 'id'), COALESCE((SELECT MAX(id) FROM scan_events), 0) + 1, false)",
);

src.close();
await closeDb();
console.log("done");
