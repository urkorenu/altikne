import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import { DATA_DIR, SCAN_LOG_PATH, getDb, toGtin14Key } from "./db.ts";

export type ProductRow = {
  gtin14: string;
  barcode: string;
  name: string;
  manufacturer: string | null;
  quantity: string | null;
  unit: string | null;
  source: string;
  source_name_he?: string | null;
  updated_at: string;
};

export type InventoryJoinedRow = {
  gtin14: string;
  barcode: string;
  quantity: number;
  min_quantity: number;
  location: string;
  expiry_date: string | null;
  notes: string | null;
  updated_at: string;
  name: string | null;
  manufacturer: string | null;
  pack_quantity: string | null;
  pack_unit: string | null;
  source: string | null;
  source_name_he: string | null;
};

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

function getInventoryJoined(gtin14: string): InventoryJoinedRow | undefined {
  const db = getDb();
  return db
    .prepare(
      `SELECT
         i.gtin14,
         i.barcode,
         i.quantity,
         i.min_quantity,
         i.location,
         i.expiry_date,
         i.notes,
         i.updated_at,
         p.name,
         p.manufacturer,
         p.quantity AS pack_quantity,
         p.unit AS pack_unit,
         p.source,
         c.name_he AS source_name_he
       FROM inventory_items i
       LEFT JOIN products p ON p.gtin14 = i.gtin14
       LEFT JOIN chains c ON c.slug = p.source
       WHERE i.gtin14 = ?
       LIMIT 1`,
    )
    .get(gtin14) as InventoryJoinedRow | undefined;
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const urlStr = req.url ?? "";
  if (!urlStr.startsWith("/api/")) {
    return false;
  }

  const url = new URL(urlStr, "http://localhost");
  const pathname = url.pathname;

  try {
    if (req.method === "GET" && pathname === "/api/health") {
      const db = getDb();
      const productRow = db
        .prepare("SELECT COUNT(*) AS count FROM products")
        .get() as { count: number };
      const chainRow = db
        .prepare("SELECT COUNT(*) AS count FROM chains WHERE product_count > 0")
        .get() as { count: number };
      const invRow = db
        .prepare("SELECT COUNT(*) AS count FROM inventory_items WHERE quantity > 0")
        .get() as { count: number };
      const chains = db
        .prepare("SELECT slug, name_he FROM chains")
        .all() as Array<{ slug: string; name_he: string }>;
      const chainMap: Record<string, string> = {};
      for (const c of chains) {
        chainMap[c.slug] = c.name_he;
      }
      sendJson(res, 200, {
        ok: true,
        productCount: productRow.count,
        chainCount: chainRow.count,
        inventoryCount: invRow.count,
        chains: chainMap,
      });
      return true;
    }

    if (req.method === "GET" && pathname.startsWith("/api/products/")) {
      const rawBarcode = decodeURIComponent(
        pathname.slice("/api/products/".length),
      ).trim();
      if (!rawBarcode) {
        sendJson(res, 400, { error: "missing_barcode" });
        return true;
      }
      const db = getDb();
      const gtin14 = toGtin14Key(rawBarcode);
      const row = db
        .prepare(
          `SELECT
             p.gtin14, p.barcode, p.name, p.manufacturer, p.quantity, p.unit,
             p.source, c.name_he AS source_name_he, p.updated_at
           FROM products p
           LEFT JOIN chains c ON c.slug = p.source
           WHERE p.gtin14 = ? OR p.barcode = ?
           LIMIT 1`,
        )
        .get(gtin14, rawBarcode) as ProductRow | undefined;

      if (!row) {
        sendJson(res, 404, { error: "not_found", barcode: rawBarcode });
        return true;
      }
      const inventory = getInventoryJoined(row.gtin14) ?? null;
      sendJson(res, 200, { ...row, inventory });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/products") {
      const body = await readJsonBody(req);
      const barcode = String(body.barcode ?? "").trim();
      const name = String(body.name ?? "").trim();
      if (!barcode || !name) {
        sendJson(res, 400, { error: "barcode_and_name_required" });
        return true;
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
      return true;
    }

    if (req.method === "GET" && pathname === "/api/inventory") {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT
             i.gtin14,
             i.barcode,
             i.quantity,
             i.min_quantity,
             i.location,
             i.expiry_date,
             i.notes,
             i.updated_at,
             p.name,
             p.manufacturer,
             p.quantity AS pack_quantity,
             p.unit AS pack_unit,
             p.source,
             c.name_he AS source_name_he
           FROM inventory_items i
           LEFT JOIN products p ON p.gtin14 = i.gtin14
           LEFT JOIN chains c ON c.slug = p.source
           ORDER BY i.updated_at DESC`,
        )
        .all() as InventoryJoinedRow[];
      sendJson(res, 200, { items: rows });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/inventory/adjust") {
      const body = await readJsonBody(req);
      const barcode = String(body.barcode ?? "").trim();
      const delta = Number(body.delta ?? 1);
      if (!barcode || !Number.isFinite(delta)) {
        sendJson(res, 400, { error: "valid_barcode_and_delta_required" });
        return true;
      }

      const gtin14 = toGtin14Key(barcode);
      const now = new Date().toISOString();
      const db = getDb();

      const existing = db
        .prepare("SELECT quantity, min_quantity, location, expiry_date, notes FROM inventory_items WHERE gtin14 = ?")
        .get(gtin14) as
        | {
            quantity: number;
            min_quantity: number;
            location: string;
            expiry_date: string | null;
            notes: string | null;
          }
        | undefined;

      const nextQty = Math.max(0, Number(((existing?.quantity ?? 0) + delta).toFixed(2)));
      const location =
        typeof body.location === "string" && body.location.trim()
          ? body.location.trim()
          : existing?.location ?? "מזווה";
      const minQuantity =
        body.minQuantity !== undefined && Number.isFinite(Number(body.minQuantity))
          ? Math.max(0, Number(body.minQuantity))
          : existing?.min_quantity ?? 1;
      const expiryDate =
        body.expiryDate !== undefined
          ? String(body.expiryDate || "").trim() || null
          : existing?.expiry_date ?? null;
      const notes =
        body.notes !== undefined
          ? String(body.notes || "").trim() || null
          : existing?.notes ?? null;

      db.prepare(
        `INSERT INTO inventory_items (gtin14, barcode, quantity, min_quantity, location, expiry_date, notes, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(gtin14) DO UPDATE SET
           quantity = excluded.quantity,
           min_quantity = excluded.min_quantity,
           location = excluded.location,
           expiry_date = excluded.expiry_date,
           notes = excluded.notes,
           updated_at = excluded.updated_at`,
      ).run(gtin14, barcode, nextQty, minQuantity, location, expiryDate, notes, now);

      db.prepare(
        `INSERT INTO scan_events (gtin14, barcode, delta, engine, ms, ts)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        gtin14,
        barcode,
        delta,
        body.engine ? String(body.engine) : null,
        body.ms !== undefined ? Number(body.ms) : null,
        now,
      );

      const item = getInventoryJoined(gtin14);
      sendJson(res, 200, { item });
      return true;
    }

    if (
      (req.method === "PATCH" || req.method === "DELETE") &&
      pathname.startsWith("/api/inventory/")
    ) {
      const rawBarcode = decodeURIComponent(
        pathname.slice("/api/inventory/".length),
      ).trim();
      if (!rawBarcode) {
        sendJson(res, 400, { error: "missing_barcode" });
        return true;
      }
      const gtin14 = toGtin14Key(rawBarcode);
      const db = getDb();

      if (req.method === "DELETE") {
        db.prepare("DELETE FROM inventory_items WHERE gtin14 = ? OR barcode = ?").run(
          gtin14,
          rawBarcode,
        );
        sendJson(res, 200, { ok: true });
        return true;
      }

      const body = await readJsonBody(req);
      const existing = db
        .prepare("SELECT * FROM inventory_items WHERE gtin14 = ? OR barcode = ? LIMIT 1")
        .get(gtin14, rawBarcode) as
        | {
            gtin14: string;
            barcode: string;
            quantity: number;
            min_quantity: number;
            location: string;
            expiry_date: string | null;
            notes: string | null;
          }
        | undefined;

      if (!existing) {
        sendJson(res, 404, { error: "not_found" });
        return true;
      }

      const quantity =
        body.quantity !== undefined && Number.isFinite(Number(body.quantity))
          ? Math.max(0, Number(body.quantity))
          : existing.quantity;
      const minQuantity =
        body.min_quantity !== undefined && Number.isFinite(Number(body.min_quantity))
          ? Math.max(0, Number(body.min_quantity))
          : existing.min_quantity;
      const location =
        typeof body.location === "string" && body.location.trim()
          ? body.location.trim()
          : existing.location;
      const expiryDate =
        body.expiry_date !== undefined
          ? String(body.expiry_date || "").trim() || null
          : existing.expiry_date;
      const notes =
        body.notes !== undefined
          ? String(body.notes || "").trim() || null
          : existing.notes;
      const now = new Date().toISOString();

      db.prepare(
        `UPDATE inventory_items
         SET quantity = ?, min_quantity = ?, location = ?, expiry_date = ?, notes = ?, updated_at = ?
         WHERE gtin14 = ?`,
      ).run(quantity, minQuantity, location, expiryDate, notes, now, existing.gtin14);

      const item = getInventoryJoined(existing.gtin14);
      sendJson(res, 200, { item });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/shopping-list") {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT
             i.gtin14,
             i.barcode,
             i.quantity,
             i.min_quantity,
             i.location,
             i.expiry_date,
             i.notes,
             i.updated_at,
             p.name,
             p.manufacturer,
             p.quantity AS pack_quantity,
             p.unit AS pack_unit,
             p.source,
             c.name_he AS source_name_he
           FROM inventory_items i
           LEFT JOIN products p ON p.gtin14 = i.gtin14
           LEFT JOIN chains c ON c.slug = p.source
           WHERE i.quantity <= i.min_quantity
           ORDER BY (i.quantity = 0) DESC, i.updated_at DESC`,
        )
        .all() as InventoryJoinedRow[];
      sendJson(res, 200, { items: rows });
      return true;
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
      return true;
    }

    if (req.method === "GET" && pathname === "/api/scan-log") {
      if (!fs.existsSync(SCAN_LOG_PATH)) {
        sendJson(res, 200, { scans: [] });
        return true;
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
      return true;
    }

    sendJson(res, 404, { error: "unknown_endpoint" });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[API ERROR]", pathname, message);
    sendJson(res, 500, { error: "internal_error", message });
    return true;
  }
}

