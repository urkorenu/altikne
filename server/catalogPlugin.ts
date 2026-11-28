import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Plugin } from "vite";

const DATA_DIR = path.resolve(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "pantry.db");
const SCAN_LOG_PATH = path.join(DATA_DIR, "scans.jsonl");

type ProductRow = {
  gtin14: string;
  barcode: string;
  name: string;
  manufacturer: string | null;
  quantity: string | null;
  unit: string | null;
  source: string;
  updated_at: string;
};

let dbInstance: DatabaseSync | null = null;

function getDb(): DatabaseSync {
  if (dbInstance) {
    return dbInstance;
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode=WAL;");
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
  `);
  dbInstance = db;
  return db;
}

function toGtin14Key(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length > 0 && digits.length <= 14) {
    return digits.padStart(14, "0");
  }
  return raw.trim();
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

export function catalogPlugin(): Plugin {
  return {
    name: "pantry-catalog-api",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const urlStr = req.url ?? "";
        if (!urlStr.startsWith("/api/")) {
          next();
          return;
        }

        const url = new URL(urlStr, "https://localhost");
        const pathname = url.pathname;

        try {
          if (req.method === "GET" && pathname === "/api/health") {
            const db = getDb();
            const row = db
              .prepare("SELECT COUNT(*) AS count FROM products")
              .get() as { count: number };
            sendJson(res, 200, { ok: true, productCount: row.count });
            return;
          }

          if (req.method === "GET" && pathname.startsWith("/api/products/")) {
            const rawBarcode = decodeURIComponent(
              pathname.slice("/api/products/".length),
            ).trim();
            if (!rawBarcode) {
              sendJson(res, 400, { error: "missing_barcode" });
              return;
            }
            const db = getDb();
            const gtin14 = toGtin14Key(rawBarcode);
            const row = db
              .prepare(
                `SELECT gtin14, barcode, name, manufacturer, quantity, unit, source, updated_at
                 FROM products
                 WHERE gtin14 = ? OR barcode = ?
                 LIMIT 1`,
              )
              .get(gtin14, rawBarcode) as ProductRow | undefined;

            if (!row) {
              sendJson(res, 404, { error: "not_found", barcode: rawBarcode });
              return;
            }
            sendJson(res, 200, row);
            return;
          }

          if (req.method === "POST" && pathname === "/api/products") {
            const body = await readJsonBody(req);
            const barcode = String(body.barcode ?? "").trim();
            const name = String(body.name ?? "").trim();
            if (!barcode || !name) {
              sendJson(res, 400, { error: "barcode_and_name_required" });
              return;
            }
            const gtin14 = toGtin14Key(barcode);
            const manufacturer = body.manufacturer
              ? String(body.manufacturer).trim() || null
              : null;
            const quantity = body.quantity
              ? String(body.quantity).trim() || null
              : null;
            const unit = body.unit ? String(body.unit).trim() || null : null;
            const source = body.source ? String(body.source).trim() : "user";
            const now = new Date().toISOString();

            const db = getDb();
            db.prepare(
              `INSERT INTO products (gtin14, barcode, name, manufacturer, quantity, unit, source, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(gtin14) DO UPDATE SET
                 name = excluded.name,
                 manufacturer = COALESCE(excluded.manufacturer, products.manufacturer),
                 quantity = COALESCE(excluded.quantity, products.quantity),
                 unit = COALESCE(excluded.unit, products.unit),
                 source = excluded.source,
                 updated_at = excluded.updated_at`,
            ).run(gtin14, barcode, name, manufacturer, quantity, unit, source, now);

            const saved: ProductRow = {
              gtin14,
              barcode,
              name,
              manufacturer,
              quantity,
              unit,
              source,
              updated_at: now,
            };
            sendJson(res, 200, saved);
            return;
          }

          if (req.method === "POST" && pathname === "/api/scan-log") {
            const body = await readJsonBody(req);
            const entry = {
              ts: new Date().toISOString(),
              barcode: String(body.barcode ?? ""),
              engine: String(body.engine ?? ""),
              format: String(body.format ?? ""),
              ms: Number(body.ms ?? 0),
              validEan13: Boolean(body.validEan13),
              productName: body.productName ? String(body.productName) : null,
              productSource: body.productSource ? String(body.productSource) : null,
            };
            fs.mkdirSync(DATA_DIR, { recursive: true });
            fs.appendFileSync(SCAN_LOG_PATH, `${JSON.stringify(entry)}\n`, "utf8");
            const label = entry.productName
              ? `${entry.productName} (${entry.productSource ?? "local"})`
              : "NOT FOUND";
            console.log(
              `[SCAN] ${entry.barcode} | ${entry.engine} | ${entry.ms}ms | ${label}`,
            );
            sendJson(res, 200, { ok: true });
            return;
          }

          if (req.method === "GET" && pathname === "/api/scan-log") {
            if (!fs.existsSync(SCAN_LOG_PATH)) {
              sendJson(res, 200, { scans: [] });
              return;
            }
            const lines = fs
              .readFileSync(SCAN_LOG_PATH, "utf8")
              .trim()
              .split("\n")
              .filter(Boolean)
              .slice(-50)
              .reverse()
              .map((line) => JSON.parse(line));
            sendJson(res, 200, { scans: lines });
            return;
          }

          sendJson(res, 404, { error: "unknown_endpoint" });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[API ERROR]", pathname, message);
          sendJson(res, 500, { error: "internal_error", message });
        }
      });
    },
  };
}

