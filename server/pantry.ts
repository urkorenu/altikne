import crypto from "node:crypto";
import { getDb, toGtin14Key, type Db } from "./db.ts";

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

const FREEZER_KEYWORDS = [
  "מוקפא",
  "מוקפ",
  "קפוא",
  "קפואי",
  "גליד",
  "ארטיק",
  "שלגון",
  "סורבה",
  "שניצל תירס",
  "צ'יפס",
  "בצק עלים",
  "מלוואח",
  "ג'חנון",
  "בורקס",
  "חטיפי פיצה",
  "פיצה קפוא",
  "אצבעות פילו",
  "קרח",
  "frozen",
  "ice cream",
];

const FRIDGE_KEYWORDS = [
  "חלב",
  "גבינ",
  "קוטג",
  "יוגורט",
  "שמנת",
  "חמאה",
  "לבן ",
  "אשל",
  "מעדן",
  "מילקי",
  "ביצים",
  "ביצה",
  "בשר",
  "עוף",
  "הודו",
  "דג ",
  "דגים",
  "סלמון",
  "פסטרמה",
  "נקניק",
  "קבב",
  "המבורגר",
  "טופו",
  "חומוס",
  "טחינה מוכנה",
  "מטבוחה",
  "סלט ",
  "מיץ סחוט",
  "עגבני",
  "מלפפונ",
  "מלפפון",
  "חסה",
  "גזר",
  "פלפל",
  "פטריות",
  "פטרוזיליה",
  "כוסברה",
  "שמיר",
  "נענע",
  "תרד",
  "ברוקולי",
  "כרובית",
  "קישוא",
  "חציל",
  "כרוב",
  "אבוקדו",
  "תות",
  "ענבים",
  "תפוח",
  "אגס",
  "בננ",
  "לימון",
  "תפוז",
  "milk",
  "cheese",
  "yogurt",
  "butter",
  "eggs",
  "chicken",
  "beef",
  "turkey",
];

export function inferLocationFromName(
  name: string | null | undefined,
): "מקפיא" | "מקרר" | "מזווה" {
  if (!name) {
    return "מזווה";
  }
  const lower = name.toLowerCase();
  if (FREEZER_KEYWORDS.some((kw) => lower.includes(kw))) {
    return "מקפיא";
  }
  if (FRIDGE_KEYWORDS.some((kw) => lower.includes(kw))) {
    return "מקרר";
  }
  return "מזווה";
}

export async function lookupProductForHousehold(
  householdId: string,
  rawBarcode: string,
  db: Db = getDb(),
): Promise<ProductRow | undefined> {
  const gtin14 = toGtin14Key(rawBarcode);

  const userProd = (await db
    .prepare(
      `SELECT gtin14, barcode, name, manufacturer, quantity, unit, updated_at
       FROM user_products
       WHERE household_id = ? AND (gtin14 = ? OR barcode = ?)
       LIMIT 1`,
    )
    .get(householdId, gtin14, rawBarcode)) as
    | Omit<ProductRow, "source">
    | undefined;

  if (userProd) {
    return { ...userProd, source: "user", source_name_he: null };
  }

  return (await db
    .prepare(
      `SELECT
         p.gtin14, p.barcode, p.name, p.manufacturer, p.quantity, p.unit,
         p.source, c.name_he AS source_name_he, p.updated_at
       FROM products p
       LEFT JOIN chains c ON c.slug = p.source
       WHERE p.gtin14 = ? OR p.barcode = ?
       LIMIT 1`,
    )
    .get(gtin14, rawBarcode)) as ProductRow | undefined;
}

export async function getInventoryJoined(
  householdId: string,
  gtin14: string,
  db: Db = getDb(),
): Promise<InventoryJoinedRow | undefined> {
  return (await db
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
         COALESCE(up.name, p.name) AS name,
         COALESCE(up.manufacturer, p.manufacturer) AS manufacturer,
         COALESCE(up.quantity, p.quantity) AS pack_quantity,
         COALESCE(up.unit, p.unit) AS pack_unit,
         CASE WHEN up.gtin14 IS NOT NULL THEN 'user' ELSE p.source END AS source,
         CASE WHEN up.gtin14 IS NOT NULL THEN NULL ELSE c.name_he END AS source_name_he
       FROM inventory_items i
       LEFT JOIN user_products up
         ON up.household_id = i.household_id AND up.gtin14 = i.gtin14
       LEFT JOIN products p ON p.gtin14 = i.gtin14
       LEFT JOIN chains c ON c.slug = p.source
       WHERE i.household_id = ? AND i.gtin14 = ?
       LIMIT 1`,
    )
    .get(householdId, gtin14)) as InventoryJoinedRow | undefined;
}

export async function listHouseholdInventory(
  householdId: string,
  db: Db = getDb(),
): Promise<InventoryJoinedRow[]> {
  return (await db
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
         COALESCE(up.name, p.name) AS name,
         COALESCE(up.manufacturer, p.manufacturer) AS manufacturer,
         COALESCE(up.quantity, p.quantity) AS pack_quantity,
         COALESCE(up.unit, p.unit) AS pack_unit,
         CASE WHEN up.gtin14 IS NOT NULL THEN 'user' ELSE p.source END AS source,
         CASE WHEN up.gtin14 IS NOT NULL THEN NULL ELSE c.name_he END AS source_name_he
       FROM inventory_items i
       LEFT JOIN user_products up
         ON up.household_id = i.household_id AND up.gtin14 = i.gtin14
       LEFT JOIN products p ON p.gtin14 = i.gtin14
       LEFT JOIN chains c ON c.slug = p.source
       WHERE i.household_id = ?
       ORDER BY i.updated_at DESC`,
    )
    .all(householdId)) as InventoryJoinedRow[];
}

export async function listShoppingItems(householdId: string): Promise<InventoryJoinedRow[]> {
  return (await listHouseholdInventory(householdId))
    .filter((i) => i.quantity <= i.min_quantity)
    .sort((a, b) => Number(a.quantity > 0) - Number(b.quantity > 0));
}

export async function searchHouseholdInventory(
  householdId: string,
  query: string,
): Promise<InventoryJoinedRow[]> {
  const q = query.trim().toLowerCase();
  const items = await listHouseholdInventory(householdId);
  if (!q) {
    return items;
  }
  return items.filter((item) => {
    const hay = [item.name, item.manufacturer, item.barcode, item.location, item.notes]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

export async function getExpiringItems(
  householdId: string,
  withinDays = 7,
): Promise<Array<InventoryJoinedRow & { days_until_expiry: number }>> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const items = await listHouseholdInventory(householdId);
  const out: Array<InventoryJoinedRow & { days_until_expiry: number }> = [];

  for (const item of items) {
    if (!item.expiry_date || item.quantity <= 0) {
      continue;
    }
    const exp = new Date(`${item.expiry_date}T00:00:00`);
    if (Number.isNaN(exp.getTime())) {
      continue;
    }
    const diffDays = Math.ceil((exp.getTime() - today.getTime()) / 86_400_000);
    if (diffDays <= withinDays) {
      out.push({ ...item, days_until_expiry: diffDays });
    }
  }

  return out.sort((a, b) => a.days_until_expiry - b.days_until_expiry);
}

export async function adjustHouseholdInventory(
  householdId: string,
  userId: string | null,
  params: {
    barcode: string;
    delta: number;
    location?: string | null;
    minQuantity?: number;
    expiryDate?: string | null;
    notes?: string | null;
    engine?: string | null;
    ms?: number | null;
  },
  db: Db = getDb(),
): Promise<InventoryJoinedRow> {
  const gtin14 = toGtin14Key(params.barcode);
  const now = new Date().toISOString();

  const existing = (await db
    .prepare(
      `SELECT quantity, min_quantity, location, expiry_date, notes
       FROM inventory_items
       WHERE household_id = ? AND gtin14 = ?`,
    )
    .get(householdId, gtin14)) as
    | {
        quantity: number;
        min_quantity: number;
        location: string;
        expiry_date: string | null;
        notes: string | null;
      }
    | undefined;

  const nextQty = Math.min(
    9999,
    Math.max(0, Number(((existing?.quantity ?? 0) + params.delta).toFixed(2))),
  );

  let location: string;
  if (
    params.location &&
    params.location !== "auto" &&
    params.location !== "אוטומטי"
  ) {
    location = params.location;
  } else if (existing?.location) {
    location = existing.location;
  } else {
    const product = await lookupProductForHousehold(householdId, params.barcode, db);
    location = inferLocationFromName(product?.name);
  }

  const minQuantity =
    params.minQuantity !== undefined && Number.isFinite(params.minQuantity)
      ? Math.min(999, Math.max(0, params.minQuantity))
      : existing?.min_quantity ?? 1;

  const expiryDate =
    params.expiryDate !== undefined
      ? params.expiryDate
      : existing?.expiry_date ?? null;

  const notes =
    params.notes !== undefined ? params.notes : existing?.notes ?? null;

  await db.prepare(
    `INSERT INTO inventory_items (household_id, gtin14, barcode, quantity, min_quantity, location, expiry_date, notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(household_id, gtin14) DO UPDATE SET
       quantity = excluded.quantity,
       min_quantity = excluded.min_quantity,
       location = excluded.location,
       expiry_date = excluded.expiry_date,
       notes = excluded.notes,
       updated_at = excluded.updated_at`,
  ).run(
    householdId,
    gtin14,
    params.barcode,
    nextQty,
    minQuantity,
    location,
    expiryDate,
    notes,
    now,
  );

  await db.prepare(
    `INSERT INTO scan_events (household_id, user_id, gtin14, barcode, delta, engine, ms, ts)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    householdId,
    userId,
    gtin14,
    params.barcode,
    params.delta,
    params.engine ?? null,
    params.ms ?? null,
    now,
  );

  return (await getInventoryJoined(householdId, gtin14, db))!;
}

/**
 * Add or increment a non-barcode item (e.g., tomatoes, eggs, onions).
 * Reuses an existing manual item with the same normalized name in the household.
 */
export async function addManualPantryItem(
  householdId: string,
  userId: string | null,
  params: {
    name: string;
    quantity?: number;
    unit?: string | null;
    location?: string | null;
    minQuantity?: number;
    expiryDate?: string | null;
    notes?: string | null;
    engine?: string | null;
  },
  db: Db = getDb(),
): Promise<InventoryJoinedRow> {
  const cleanName = params.name.trim().slice(0, 160);
  const now = new Date().toISOString();

  // Check if this household already has an item with the exact same name (case-insensitive)
  const existingItem = (await listHouseholdInventory(householdId, db)).find(
    (i) => (i.name || "").trim().toLowerCase() === cleanName.toLowerCase(),
  );

  let barcode: string;
  if (existingItem) {
    barcode = existingItem.barcode;
  } else {
    const hash = crypto
      .createHash("sha256")
      .update(`${householdId}:${cleanName.toLowerCase()}`)
      .digest("hex")
      .slice(0, 12);
    barcode = `manual_${hash}`;
    const gtin14 = toGtin14Key(barcode);
    await db.prepare(
      `INSERT INTO user_products (household_id, gtin14, barcode, name, manufacturer, quantity, unit, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)
       ON CONFLICT(household_id, gtin14) DO UPDATE SET
         name = excluded.name,
         unit = COALESCE(excluded.unit, user_products.unit),
         updated_at = excluded.updated_at`,
    ).run(householdId, gtin14, barcode, cleanName, params.unit ?? null, now);
  }

  const delta =
    params.quantity !== undefined && Number.isFinite(params.quantity)
      ? params.quantity
      : 1;

  const resolvedLocation =
    params.location && params.location !== "auto" && params.location !== "אוטומטי"
      ? params.location
      : existingItem?.location ?? inferLocationFromName(cleanName);

  return adjustHouseholdInventory(
    householdId,
    userId,
    {
      barcode,
      delta,
      location: resolvedLocation,
      minQuantity: params.minQuantity,
      expiryDate: params.expiryDate,
      notes: params.notes,
      engine: params.engine ?? "manual-item",
    },
    db,
  );
}
