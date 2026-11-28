import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), "data");
export const DB_PATH = path.join(DATA_DIR, "pantry.db");
export const SCAN_LOG_PATH = path.join(DATA_DIR, "scans.jsonl");

let dbInstance: DatabaseSync | null = null;

export function toGtin14Key(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length > 0 && digits.length <= 14) {
    return digits.padStart(14, "0");
  }
  return raw.trim();
}

export function getDb(): DatabaseSync {
  if (dbInstance) {
    return dbInstance;
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec("PRAGMA busy_timeout=5000;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS products (
      gtin14 TEXT PRIMARY KEY,
      barcode TEXT NOT NULL,
      name TEXT NOT NULL,
      manufacturer TEXT,
      quantity TEXT,
      unit TEXT,
      source TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);

    CREATE TABLE IF NOT EXISTS chains (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_he TEXT NOT NULL,
      product_count INTEGER NOT NULL DEFAULT 0,
      last_ingested_at TEXT
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      gtin14 TEXT PRIMARY KEY,
      barcode TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      min_quantity REAL NOT NULL DEFAULT 1,
      location TEXT NOT NULL DEFAULT 'מזווה',
      expiry_date TEXT,
      notes TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inventory_barcode ON inventory_items(barcode);

    CREATE TABLE IF NOT EXISTS scan_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      gtin14 TEXT,
      barcode TEXT NOT NULL,
      delta REAL NOT NULL,
      engine TEXT,
      ms INTEGER,
      ts TEXT NOT NULL
    );
  `);
  dbInstance = db;
  return db;
}

